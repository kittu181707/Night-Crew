import { diffLines } from 'diff';
import { isDeepStrictEqual as equal } from 'node:util';
import { valid, validRange } from 'semver';
import type { FileChange } from '../policy/check.js';
import type { DependencyImpact, ImpactCounts, ImpactEvidence } from './contracts.js';

type ObjectData = Record<string, unknown>;
const sections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;
const MAX_BYTES = 1024 * 1024;
const MAX_ENTRIES = 10000;
const MAX_LINES = 20000;
const observed = <T>(value: T): ImpactEvidence<T> => ({ status: 'observed', value });
const missing = { status: 'missing' } as const;
const invalid = { status: 'invalid' } as const;
const limit = { status: 'limit' } as const;
function object(value: unknown): value is ObjectData {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function own(data: ObjectData, key: string): unknown {
  return Object.hasOwn(data, key) ? data[key] : undefined;
}
function safeName(name: string): boolean {
  return name.length <= 214 && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)
    && !['__proto__', 'constructor', 'prototype'].includes(name);
}

/** Bound work before parsing; reject duplicate (including escaped) JSON keys. */
function parse(text: string | null | undefined): ImpactEvidence<ObjectData> {
  if (text === null || text === undefined) return missing;
  if (typeof text !== 'string') return invalid;
  if (text.length > MAX_BYTES || Buffer.byteLength(text) > MAX_BYTES) return limit;
  const stack: (Set<string> | null)[] = [];
  let tokens = 0;
  try {
    let i = 0;
    while (i < text.length) {
      const char = text[i];
      if (char === '"') {
        const start = i++;
        while (i < text.length && text[i] !== '"') {
          i += text[i] === '\\' ? 2 : 1;
        }
        if (i >= text.length) return invalid;
        let next = i + 1;
        while (/\s/.test(text[next] ?? '') && next < text.length) next++;
        if (text[next] === ':') {
          const key: unknown = JSON.parse(text.slice(start, i + 1));
          const keys = stack.at(-1);
          if (!keys || typeof key !== 'string' || keys.has(key)) return invalid;
          keys.add(key);
        }
        tokens++;
      } else if (char === '{' || char === '[') {
        stack.push(char === '{' ? new Set<string>() : null);
        if (stack.length > 32) return limit;
        tokens++;
      } else if (char === '}' || char === ']') {
        stack.pop();
      } else if (char === ',' || char === ':') tokens++;
      i++;
      if (tokens > 100000) return limit;
    }
    const data: unknown = JSON.parse(text);
    return object(data) ? observed(data) : invalid;
  } catch { return invalid; }
}

function declaration(data: ImpactEvidence<ObjectData>, name: string): DependencyImpact['declared']['before'] {
  if (data.status !== 'observed') return data;
  let result: { section: string; requirement: string } | undefined;
  for (const section of sections) {
    const deps = own(data.value, section);
    if (deps === undefined) continue;
    if (!object(deps)) return invalid;
    if (!Object.hasOwn(deps, name)) continue;
    const value = own(deps, name);
    // Registry semver ranges only; never echo aliases, paths, URLs, tags or prose.
    if (typeof value !== 'string' || value.length > 128
      || !/^[0-9.xX*~^<>=| +-]+$/.test(value) || validRange(value) === null || result) return invalid;
    result = { section, requirement: value };
  }
  return result ? observed(result) : missing;
}

function packages(data: ImpactEvidence<ObjectData>): ImpactEvidence<ObjectData> {
  if (data.status !== 'observed') return data;
  if (![2, 3].includes(own(data.value, 'lockfileVersion') as number)) return invalid;
  const entries = own(data.value, 'packages');
  if (entries === undefined) return missing;
  if (!object(entries)) return invalid;
  if (Object.keys(entries).length > MAX_ENTRIES) return limit;
  if (!Object.values(entries).every(object)) return invalid;
  return observed(entries);
}
function target(data: ImpactEvidence<ObjectData>, name: string): ImpactEvidence<ObjectData> {
  if (data.status !== 'observed') return data;
  const entry = own(data.value, 'node_modules/' + name);
  return entry === undefined ? missing : object(entry) ? observed(entry) : invalid;
}
function locked(data: ImpactEvidence<ObjectData>): ImpactEvidence<string> {
  if (data.status !== 'observed') return data;
  const value = own(data.value, 'version');
  if (value === undefined) return missing;
  return typeof value === 'string' && value.length <= 128 && valid(value) === value ? observed(value) : invalid;
}
function counts(a: ObjectData, b: ObjectData, exclude: readonly string[] = []): ImpactCounts {
  const result = { added: 0, removed: 0, changed: 0 };
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (exclude.includes(key)) continue;
    if (!Object.hasOwn(a, key)) result.added++;
    else if (!Object.hasOwn(b, key)) result.removed++;
    else if (!equal(a[key], b[key])) result.changed++;
  }
  return result;
}

function pair<T>(a: ImpactEvidence<T>, b: ImpactEvidence<T>): ImpactEvidence<[T, T]> {
  if (a.status !== 'observed') return a;
  if (b.status !== 'observed') return b;
  return observed([a.value, b.value]);
}

function requirements(data: ImpactEvidence<ObjectData>): ImpactEvidence<ObjectData> {
  if (data.status !== 'observed') return data;
  const result: ObjectData = Object.create(null) as ObjectData;
  for (const section of sections) {
    const deps = own(data.value, section);
    if (deps === undefined) continue;
    if (!object(deps)) return invalid;
    if (Object.keys(deps).length > MAX_ENTRIES) return limit;
    for (const [name, value] of Object.entries(deps)) {
      if (typeof value !== 'string') return invalid;
      // Keep values private, solely for equality comparisons.
      result[section + ':' + name] = value;
    }
  }
  return observed(result);
}

function lineCounts(changes: readonly FileChange[]): DependencyImpact['lines'] {
  if (changes.length !== 2 || new Set(changes.map(c => c.path)).size !== 2
    || changes.some(c => !['package.json', 'package-lock.json'].includes(c.path))) return invalid;
  let added = 0;
  let removed = 0;
  for (const change of changes) {
    if (change.before === null || change.after === null) return missing;
    for (const text of [change.before, change.after]) {
      if (typeof text !== 'string') return invalid;
      if (text.length > MAX_BYTES || Buffer.byteLength(text) > MAX_BYTES) return limit;
      let lines = 1;
      for (const char of text) if (char === '\n' && ++lines > MAX_LINES) return limit;
    }
    // Same diffLines defaults and added+removed definition as verifyChange, but
    // independent work bounds: a policy refusal must still have observed evidence.
    const parts = diffLines(change.before, change.after, { maxEditLength: MAX_LINES, timeout: 100 });
    if (!parts) return limit;
    for (const part of parts) {
      if (part.added) added += part.count;
      if (part.removed) removed += part.count;
    }
  }
  return observed({ added, removed, total: added + removed });
}

/** Descriptive only. Does not replace any policy, build, gate or agent decision. */
export function assessDependencyImpact(name: string, changes: readonly FileChange[], lineCap: number): DependencyImpact {
  const file = (path: string, side: 'before' | 'after') => {
    const matches = changes.filter(c => c.path === path);
    return matches.length > 1 ? invalid : parse(matches[0]?.[side]);
  };
  const mb = file('package.json', 'before');
  const ma = file('package.json', 'after');
  const lb = file('package-lock.json', 'before');
  const la = file('package-lock.json', 'after');
  const pb = packages(lb);
  const pa = packages(la);
  const tb = safeName(name) ? target(pb, name) : invalid;
  const ta = safeName(name) ? target(pa, name) : invalid;
  const packagePair = pair(pb, pa);
  const requirementPair = pair(requirements(tb), requirements(ta));
  let requirementChanges: DependencyImpact['requirements'] = requirementPair.status !== 'observed' ? requirementPair : invalid;
  if (requirementPair.status === 'observed') {
    const [a, b] = requirementPair.value;
    const changedKeys = [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .filter(key => !Object.hasOwn(a, key) || !Object.hasOwn(b, key) || a[key] !== b[key]);
    const sample = [...new Set(changedKeys.map(key => key.slice(key.indexOf(':') + 1)).filter(safeName))].sort((left, right) => left.localeCompare(right, 'en')).slice(0, 5);
    requirementChanges = observed({ ...counts(a, b), sample });
  }
  return {
    declared: { before: safeName(name) ? declaration(mb, name) : invalid, after: safeName(name) ? declaration(ma, name) : invalid },
    locked: { before: locked(tb), after: locked(ta) },
    inputs: { manifestBefore: mb.status, manifestAfter: ma.status, lockBefore: lb.status, lockAfter: la.status },
    lines: lineCounts(changes), lineCap,
    packages: packagePair.status === 'observed'
      ? observed(counts(packagePair.value[0], packagePair.value[1], ['', 'node_modules/' + name])) : packagePair,
    requirements: requirementChanges,
  };
}
