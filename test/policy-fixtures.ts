import { readFileSync } from 'node:fs';
import { stringify } from 'yaml';
import { parsePolicy } from '../src/policy/loader.js';
import type { Policy } from '../src/policy/loader.js';
import type { FileChange, WorkItem } from '../src/policy/check.js';

export const ownerText = readFileSync('nightcrew.yml', 'utf8');
export function policyData(): Record<string, unknown> {
  // Copy the real owner policy, never a hard-coded target.
  return JSON.parse(JSON.stringify(parsePolicy(ownerText))) as Record<string, unknown>;
}
export function policy(overrides: Record<string, unknown> = {}): Policy {
  return parsePolicy(stringify({ ...policyData(), trust_level: 2, ...overrides }));
}
export const sonar: WorkItem & { class: 'sonar_fixes' } = {
  id: 'sonar-0123456789abcdef', class: 'sonar_fixes', rule: 'javascript:S8786', severity: 'MINOR', type: 'CODE_SMELL', path: 'src/lib.js', line: 1,
};
export const dependency: WorkItem & { class: 'dependency_bumps' } = {
  id: 'dep-library-1.2.3-to-1.2.4', class: 'dependency_bumps', name: 'library', current: '1.2.3', wanted: '1.2.4',
};
export const source: FileChange = { path: sonar.path, before: 'export const value = 1;\n', after: 'export const value = 2;\n' };
export const context = { action: 'pr', usage: { prs: 0, merges: 0 } } as const;
export const shaA = 'a'.repeat(40);
export const shaB = 'b'.repeat(40);
export const counts = { total: 20, failed: 0, skipped: 0, assertions: 30 };

export function dependencyChanges(lockVersion = 3, section = 'dependencies', name = dependency.name, prefix = '^'): FileChange[] {
  const item = { ...dependency, name };
  const baseName = name.split('/').at(-1) as string;
  const entry = (version: string, marker: string): Record<string, unknown> => ({
    version, resolved: `https://registry.npmjs.org/${name}/-/${baseName}-${version}.tgz`, integrity: `sha512-${marker.repeat(86)}==`,
  });
  const manifest = (version: string): Record<string, unknown> => ({ name: 'sample', version: '1.0.0', scripts: { test: 'node --test' }, [section]: { [name]: `${prefix}${version}` } });
  const lock = (version: string, marker: string): Record<string, unknown> => ({
    name: 'sample', version: '1.0.0', lockfileVersion: lockVersion, requires: true,
    packages: { '': manifest(version), [`node_modules/${name}`]: entry(version, marker), 'node_modules/unrelated': { version: '2.0.0' } },
    ...(lockVersion === 2 ? { dependencies: { [name]: entry(version, marker), unrelated: { version: '2.0.0' } } } : {}),
  });
  return [
    { path: 'package.json', before: JSON.stringify(manifest(item.current), null, 2), after: JSON.stringify(manifest(item.wanted), null, 2) },
    { path: 'package-lock.json', before: JSON.stringify(lock(item.current, 'A'), null, 2), after: JSON.stringify(lock(item.wanted, 'B'), null, 2) },
  ];
}
export function editJson(changes: readonly FileChange[], path: string, side: 'before' | 'after', edit: (value: Record<string, unknown>) => void): FileChange[] {
  return changes.map((change) => {
    if (change.path !== path) return { ...change };
    const value = JSON.parse(change[side] as string) as Record<string, unknown>;
    edit(value);
    return { ...change, [side]: JSON.stringify(value, null, 2) };
  });
}
