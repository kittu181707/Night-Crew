import { isDeepStrictEqual as equal } from 'node:util';
import { satisfies, valid, validRange } from 'semver';

type Data = Record<string, unknown>;
function object(value: unknown): Data {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid requirements');
  return value as Data;
}
function packageName(name: string): boolean {
  return name.length <= 214 && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name);
}
function stableRange(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
    && !/\d-[\da-z]|\+/i.test(value) && validRange(value) !== null;
}
function installed(packages: Data, target: string, name: string): unknown {
  // The direct target can resolve a nested install before the root install.
  const nested = `${target}/node_modules/${name}`;
  return Object.hasOwn(packages, nested) ? packages[nested] : packages[`node_modules/${name}`];
}
function registry(entry: Data, name: string): entry is Data & { version: string } {
  const version = entry.version;
  const basename = name.split('/').at(-1) as string;
  return typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) && valid(version) === version
    && !Object.hasOwn(entry, 'link') && (!Object.hasOwn(entry, 'name') || entry.name === name)
    && entry.resolved === `https://registry.npmjs.org/${name}/-/${basename}-${version}.tgz`
    && typeof entry.integrity === 'string' && /^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity);
}
function satisfied(before: Data, after: Data, target: string, name: string, oldRange: unknown, newRange: unknown): boolean {
  if (!packageName(name) || !stableRange(oldRange) || !stableRange(newRange)) return false;
  const a = object(installed(before, target, name));
  const b = object(installed(after, target, name));
  return equal(a, b) && registry(a, name) && satisfies(a.version, oldRange) && satisfies(a.version, newRange);
}

/** Resolve the legacy tree without falling through a malformed or incompatible shadow. */
function legacyInstalled(dependencies: Data, target: string, name: string, packages: Data): Data {
  const entry = object(dependencies[target]);
  const nested = entry.dependencies === undefined ? {} : object(entry.dependencies);
  const shadowed = Object.hasOwn(nested, name);
  if (shadowed !== Object.hasOwn(packages, `node_modules/${target}/node_modules/${name}`)) {
    throw new Error('Inconsistent legacy shadow');
  }
  return object(shadowed ? nested[name] : dependencies[name]);
}

/** v2 duplicates requirements and installations; neither representation may disagree. */
export function legacyLockedRequirements(before: Data, after: Data, oldLegacy: Data, newLegacy: Data, name: string): boolean {
  const target = `node_modules/${name}`;
  const oldDeps = object(before[target]).dependencies;
  const newDeps = object(after[target]).dependencies;
  if (!equal(object(oldLegacy[name]).requires, oldDeps) || !equal(object(newLegacy[name]).requires, newDeps)) return false;
  if (equal(oldDeps, newDeps)) return true;
  const a = object(oldDeps);
  const b = object(newDeps);
  return Object.keys(a).every(requirement => {
    if (equal(a[requirement], b[requirement])) return true;
    const oldEntry = legacyInstalled(oldLegacy, name, requirement, before);
    const newEntry = legacyInstalled(newLegacy, name, requirement, after);
    const modern = object(installed(before, target, requirement));
    return equal(oldEntry, newEntry) && registry(oldEntry, requirement) && registry(newEntry, requirement)
      && ['version', 'resolved', 'integrity'].every(field => oldEntry[field] === modern[field]);
  });
}

/** Only existing dependency range values on the direct target may differ. */
export function lockedRequirements(before: Data, after: Data, target: string): boolean {
  const a = object(before[target]).dependencies;
  const b = object(after[target]).dependencies;
  if (equal(a, b)) return true;
  const oldDeps = object(a);
  const newDeps = object(b);
  if (!equal(Object.keys(oldDeps).sort((a, b) => a.localeCompare(b)), Object.keys(newDeps).sort((a, b) => a.localeCompare(b)))) return false;
  return Object.keys(oldDeps).every(name => equal(oldDeps[name], newDeps[name])
    || satisfied(before, after, target, name, oldDeps[name], newDeps[name]));
}
