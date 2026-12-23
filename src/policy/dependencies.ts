import { satisfies } from 'semver';
import { legacyLockedRequirements, lockedRequirements } from './locked-requirements.js';
import { isDeepStrictEqual as equal } from 'node:util';
import { parseDocument } from 'yaml';

interface Bump { name: string; current: string; wanted: string }
type JsonObject = Record<string, unknown>;
const sections = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function version(text: string): number[] | null {
  if (typeof text !== 'string' || !versionPattern.test(text)) return null;
  const parts = text.split('.').map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}
export function bumpKind(item: Bump): 'patch' | 'minor' | null {
  if (typeof item.name !== 'string' || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(item.name) || item.name.length > 214) return null;
  const before = version(item.current);
  const after = version(item.wanted);
  if (!before || !after || before[0] !== after[0]) return null;
  const oldMinor = before[1] as number;
  const newMinor = after[1] as number;
  if (newMinor > oldMinor) return 'minor';
  if (newMinor === oldMinor && (after[2] as number) > (before[2] as number)) return 'patch';
  return null;
}
function object(value: unknown): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid dependency data');
  return value as JsonObject;
}
function json(text: string): JsonObject {
  // JSON.parse enforces JSON syntax; YAML's JSON-compatible mapping catches duplicate keys.
  const result: unknown = JSON.parse(text);
  const doc = parseDocument(text, { uniqueKeys: true, strict: true });
  if (doc.errors.length || doc.warnings.length) throw new Error('Invalid dependency data');
  return object(result);
}
function without(data: JsonObject, keys: readonly string[]): JsonObject {
  return Object.fromEntries(Object.entries(data).filter(([key]) => !keys.includes(key)));
}
function spec(value: unknown, expected: string, installed = false): string | null {
  if (typeof value !== 'string') return null;
  const prefix = /^[~^]/.test(value) ? value[0] as string : '';
  if (version(value.slice(prefix.length)) === null) return null;
  // npm's installed version can be newer than a declared range's lower bound.
  const matches = installed ? satisfies(expected, value) : value.slice(prefix.length) === expected;
  return matches ? prefix : null;
}
function changedDependency(before: JsonObject, after: JsonObject, item: Bump): string {
  let found: string | undefined;
  for (const section of sections) {
    const oldDeps = object(before[section] ?? {});
    const newDeps = object(after[section] ?? {});
    if (!Object.hasOwn(oldDeps, item.name)) {
      if (!equal(before[section], after[section])) throw new Error('Invalid dependency data');
      continue;
    }
    if (found !== undefined) throw new Error('Invalid dependency data');
    const prefix = spec(oldDeps[item.name], item.current, true);
    if (prefix === null || spec(newDeps[item.name], item.wanted) !== prefix
      || !equal(without(oldDeps, [item.name]), without(newDeps, [item.name]))) throw new Error('Invalid dependency data');
    found = section;
  }
  if (found === undefined || !equal(without(before, sections), without(after, sections))) throw new Error('Invalid dependency data');
  return found;
}
function registryEntry(before: unknown, after: unknown, item: Bump, requirementField?: 'dependencies' | 'requires'): boolean {
  const a = object(before);
  const b = object(after);
  const basename = item.name.split('/').at(-1) as string;
  const resolved = (v: string): string => `https://registry.npmjs.org/${item.name}/-/${basename}-${v}.tgz`;
  const integrity = (value: unknown): boolean => typeof value === 'string' && /^sha512-[A-Za-z0-9+/]{86}==$/.test(value);
  return a.version === item.current && b.version === item.wanted
    && a.resolved === resolved(item.current) && b.resolved === resolved(item.wanted)
    && integrity(a.integrity) && integrity(b.integrity) && a.integrity !== b.integrity
    && !Object.hasOwn(a, 'link') && !Object.hasOwn(b, 'link')
    && equal(without(a, artifactFields(requirementField)), without(b, artifactFields(requirementField)));
}
function artifactFields(requirementField?: 'dependencies' | 'requires'): string[] {
  return ['version', 'resolved', 'integrity', ...(requirementField ? [requirementField] : [])];
}

/** Deliberately refuses transitive churn: only the direct package's artifact may move. */
export function verifyDependencyFiles(item: Bump, manifestBefore: string, manifestAfter: string, lockBefore: string, lockAfter: string,
  allowLockedRequirementChanges = false): boolean {
  try {
    if (bumpKind(item) === null) return false;
    const before = json(manifestBefore);
    const after = json(manifestAfter);
    const section = changedDependency(before, after, item);
    const a = json(lockBefore);
    const b = json(lockAfter);
    if ((a.lockfileVersion !== 2 && a.lockfileVersion !== 3) || a.lockfileVersion !== b.lockfileVersion) return false;
    if (a.name !== before.name || b.name !== after.name || a.version !== before.version || b.version !== after.version) return false;
    const oldPackages = object(a.packages);
    const newPackages = object(b.packages);
    const oldRoot = object(oldPackages['']);
    const newRoot = object(newPackages['']);
    if (changedDependency(oldRoot, newRoot, item) !== section
      || oldRoot.name !== before.name || newRoot.name !== after.name
      || oldRoot.version !== before.version || newRoot.version !== after.version
      || sections.some((key) => !equal(oldRoot[key], before[key]) || !equal(newRoot[key], after[key]))) return false;
    const target = `node_modules/${item.name}`;
    const requirements = allowLockedRequirementChanges;
    if (!registryEntry(oldPackages[target], newPackages[target], item, requirements ? 'dependencies' : undefined)
      || !equal(without(oldPackages, ['', target]), without(newPackages, ['', target]))) return false;
    if (requirements && !lockedRequirements(oldPackages, newPackages, target)) return false;
    if (a.lockfileVersion === 2) {
      const oldDeps = object(a.dependencies);
      const newDeps = object(b.dependencies);
      if (object(oldDeps[item.name]).integrity !== object(oldPackages[target]).integrity
        || object(newDeps[item.name]).integrity !== object(newPackages[target]).integrity
        || !registryEntry(oldDeps[item.name], newDeps[item.name], item, requirements ? 'requires' : undefined)
        || !equal(without(oldDeps, [item.name]), without(newDeps, [item.name]))) return false;
      if (requirements && !legacyLockedRequirements(oldPackages, newPackages, oldDeps, newDeps, item.name)) return false;
    }
    const mutable = a.lockfileVersion === 2 ? ['packages', 'dependencies'] : ['packages'];
    return equal(without(a, mutable), without(b, mutable));
  } catch { return false; }
}

// Explain a rejection only. No diagnostic can authorize a change.
export function lockConflict(name: string, before: string, after: string) {
  try {
    const original = object(json(before).packages);
    const proposed = object(json(after).packages);
    const target = 'node_modules/' + name;
    const a = object(original[target]);
    const b = object(proposed[target]);
    if (!equal(a.dependencies, b.dependencies)) return 'DEPENDENCY_REQUIREMENTS_CHANGED';
    if (!equal(without(original, ['', target]), without(proposed, ['', target]))) return 'OTHER_PACKAGES_CHANGED';
    if (!equal(without(a, ['version', 'resolved', 'integrity']), without(b, ['version', 'resolved', 'integrity']))) {
      return 'PACKAGE_METADATA_CHANGED';
    }
  } catch { return 'INVALID_LOCK_ENTRY'; }
  return undefined;
}
