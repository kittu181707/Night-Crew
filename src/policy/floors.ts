import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { satisfies } from 'semver';
import { isScalar, parseDocument } from 'yaml';
import type { WorkItem } from './check.js';
import { bumpKind } from './dependencies.js';

type Data = Record<string, unknown>;
type Dependency = Extract<WorkItem, { class: 'dependency_bumps' }>;
const sections = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;
function invalid(): never { throw new Error('Invalid development floor alignment'); }
function object(value: unknown): Data {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Data;
}
function parse(text: string) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 1024 * 1024) invalid();
  const data = object(JSON.parse(text) as unknown);
  const doc = parseDocument(text, { uniqueKeys: true, strict: true });
  if (doc.errors.length || doc.warnings.length) invalid();
  return { data, doc };
}
function floorId(name: string, current: string, wanted: string): string {
  return 'floor-' + createHash('sha256').update(JSON.stringify([name, current, wanted])).digest('hex').slice(0, 16);
}
export function validFloorItem(item: WorkItem): item is Dependency {
  return item.class === 'dependency_bumps' && item.kind === 'dev_floor' && bumpKind(item) !== null
    && item.id === floorId(item.name, item.current, item.wanted);
}
function requirement(root: Data, item: Dependency): string {
  for (const section of sections) {
    const deps = object(root[section] ?? {});
    if (section !== 'devDependencies' && Object.hasOwn(deps, item.name)) invalid();
  }
  const value = object(root.devDependencies)[item.name];
  if (typeof value !== 'string' || !/^[~^]/.test(value)
    || value.slice(1) !== item.current || !satisfies(item.wanted, value)) invalid();
  return value;
}
function artifact(value: unknown, item: Dependency): Data {
  const entry = object(value);
  const basename = item.name.split('/').at(-1) as string;
  if (entry.version !== item.wanted
    || entry.resolved !== `https://registry.npmjs.org/${item.name}/-/${basename}-${item.wanted}.tgz`
    || typeof entry.integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity)
    || Object.hasOwn(entry, 'link') || (Object.hasOwn(entry, 'name') && entry.name !== item.name)) invalid();
  return entry;
}
function locked(parsed: ReturnType<typeof parse>, item: Dependency) {
  if (!validFloorItem(item)) invalid();
  const lock = parsed.data;
  if (lock.lockfileVersion !== 2 && lock.lockfileVersion !== 3) invalid();
  const packages = object(lock.packages);
  const root = object(packages['']);
  if (lock.name !== root.name || lock.version !== root.version) invalid();
  const old = requirement(root, item);
  const installed = artifact(packages[`node_modules/${item.name}`], item);
  if (lock.lockfileVersion === 2) {
    const legacy = artifact(object(lock.dependencies)[item.name], item);
    if (legacy.integrity !== installed.integrity || !equal(legacy.requires, installed.dependencies)
      || ['dev', 'optional', 'devOptional'].some(key => !equal(legacy[key], installed[key]))) invalid();
  }
  return { ...parsed, root, old };
}
function replaceToken(text: string, path: string[], old: string, wanted: string): string {
  const { doc } = parse(text);
  const node = doc.getIn(path, true);
  if (!isScalar(node) || node.value !== old || !node.range) invalid();
  const [start, end] = node.range;
  // Only the scalar token is mutable, never its key, surrounding whitespace or comments.
  return text.slice(0, start) + JSON.stringify(wanted) + text.slice(end);
}

/** No install, registry query or policy authority: candidates come only from these live files. */
export function discoverDevFloors(manifest: string, lock: string): WorkItem[] {
  try {
    const root = parse(manifest).data;
    const parsedLock = parse(lock);
    const packages = object(parsedLock.data.packages);
    const result: WorkItem[] = [];
    for (const [name, declared] of Object.entries(object(root.devDependencies ?? {}))) {
      try {
        if (typeof declared !== 'string') continue;
        const current = declared.slice(1);
        const wanted = object(packages[`node_modules/${name}`]).version;
        if (typeof wanted !== 'string') continue;
        const item: Dependency = { id: floorId(name, current, wanted), class: 'dependency_bumps', kind: 'dev_floor', name, current, wanted };
        const checked = locked(parsedLock, item);
        requirement(root, item);
        if (root.name !== checked.root.name || root.version !== checked.root.version
          || sections.some(section => !equal(root[section], checked.root[section]))) continue;
        result.push(item);
      } catch { /* An untrusted or incompatible entry is not a candidate. */ }
    }
    return result;
  } catch { return []; }
}

/** Replays exactly one root declaration edit; all installed artifact bytes remain untouched. */
export function alignLockFloor(item: WorkItem, lock: string): string {
  if (!validFloorItem(item)) invalid();
  const { old } = locked(parse(lock), item);
  return replaceToken(lock, ['packages', '', 'devDependencies', item.name], old, old.charAt(0) + item.wanted);
}

export function verifyFloorFiles(item: WorkItem, manifestBefore: string, manifestAfter: string, lockBefore: string, lockAfter: string): boolean {
  try {
    if (!validFloorItem(item) || !discoverDevFloors(manifestBefore, lockBefore).some(candidate => candidate.id === item.id)) return false;
    const old = requirement(parse(manifestBefore).data, item);
    if (manifestAfter !== replaceToken(manifestBefore, ['devDependencies', item.name], old, old.charAt(0) + item.wanted)
      || lockAfter !== alignLockFloor(item, lockBefore)) return false;
    // Validate both resulting documents and trusted artifacts, not just the edit replay.
    const after = parse(manifestAfter).data;
    const lock = parse(lockAfter).data;
    const root = object(object(lock.packages)['']);
    const installed = artifact(object(lock.packages)[`node_modules/${item.name}`], item);
    if (lock.lockfileVersion === 2 && artifact(object(lock.dependencies)[item.name], item).integrity !== installed.integrity) return false;
    return sections.every(section => equal(after[section], root[section]));
  } catch { return false; }
}
