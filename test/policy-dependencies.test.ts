import assert from 'node:assert/strict';
import { test } from 'node:test';
import { triage, verifyChange } from '../src/policy/check.js';
import type { FileChange } from '../src/policy/check.js';
import { bumpKind, verifyDependencyFiles } from '../src/policy/dependencies.js';
import { context, dependency, dependencyChanges, editJson, policy, source } from './policy-fixtures.js';

const refused = { ok: false, reason: 'REFUSED_BY_TRIAGE' };
const check = (changes: readonly FileChange[], item = dependency) => verifyChange(policy(), item, changes, context);
type Data = Record<string, unknown>;
function nested(data: Data, key: string): Data { return data[key] as Data; }
function target(data: Data): Data { return nested(nested(data, 'packages'), 'node_modules/library'); }
function rejects(changes: readonly FileChange[]): void { assert.deepEqual(check(changes), refused); }

test('Chunk 5: stable same-major patch/minor triage refuses major, downgrade, URL and prerelease specs', () => {
  assert.equal(bumpKind(dependency), 'patch');
  assert.equal(bumpKind({ ...dependency, wanted: '1.3.0' }), 'minor');
  assert.equal(bumpKind({ ...dependency, current: '0.1.0', wanted: '0.2.0' }), 'minor');
  for (const wanted of ['2.0.0', '1.2.2', '1.1.99', '1.2.3', '1.2.4-rc.1', '1.2.4+build', '^1.2.4', '~1.2.4',
    'latest', '*', 'https://registry.npmjs.org/a.tgz', 'git+https://host/repo', 'file:../x', 'npm:other@1.2.4', '01.2.4', '1.2', '1.2.9007199254740992']) {
    assert.deepEqual(triage(policy(), { ...dependency, wanted }), refused, wanted);
  }
  for (const current of ['1.2.3-beta', '^1.2.3', 'https://host', '1.2.03']) {
    assert.deepEqual(triage(policy(), { ...dependency, current }), refused);
  }
  for (const name of ['', '../escape', '@scope', '@scope/../x', 'Library', 'http://host/a', 'a'.repeat(215)]) {
    assert.deepEqual(triage(policy(), { ...dependency, name }), refused);
  }
  assert.deepEqual(triage(policy({ classes: { ...policy().classes, dependency_bumps: { enabled: false, allow: ['patch'] } } }), dependency), refused);
  assert.deepEqual(triage(policy({ classes: { ...policy().classes, dependency_bumps: { enabled: true, allow: ['minor'] } } }), dependency), refused);
});

test('Chunk 5: direct prod/dev/optional deps support exact, tilde and caret specs with npm lockfile v2/v3', () => {
  for (const lockVersion of [2, 3]) {
    for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      for (const prefix of ['', '~', '^']) {
        for (const name of ['library', '@scope/library']) {
          const changes = dependencyChanges(lockVersion, section, name, prefix);
          assert.equal(check(changes, { ...dependency, name }).ok, true, `${lockVersion}/${section}/${prefix}/${name}`);
        }
      }
    }
  }
  const minor = dependencyChanges().map((change) => ({ ...change, after: change.after?.replaceAll('1.2.4', '1.3.0') ?? null }));
  assert.equal(check(minor, { ...dependency, wanted: '1.3.0' }).ok, true);
  // Property order and whitespace are not semantic manifest changes.
  const reordered = editJson(dependencyChanges(), 'package.json', 'after', (data) => {
    const deps = data.dependencies;
    delete data.dependencies;
    data.dependencies = deps;
  });
  assert.equal(check(reordered).ok, true);
});

test('Chunk 5: require exactly the existing root manifest and matching npm lockfile', () => {
  const valid = dependencyChanges();
  rejects([valid[0] as FileChange]);
  rejects([valid[1] as FileChange]);
  rejects([...valid, source]);
  rejects(valid.map((change) => ({ ...change, path: `nested/${change.path}` })));
  rejects(valid.map((change) => change.path === 'package-lock.json' ? { ...change, path: 'yarn.lock' } : change));
  rejects(valid.map((change) => ({ ...change, before: null })));
  rejects(valid.map((change) => change.path === 'package-lock.json' ? { ...change, after: change.before } : change));
  for (const path of ['package.json', 'package-lock.json']) {
    for (const after of ['null', '[]', '{', '{"name":"a","name":"b"}']) {
      rejects(valid.map((change) => change.path === path ? { ...change, after } : change));
    }
  }
  const before = valid[0]?.before as string;
  const after = valid[0]?.after as string;
  assert.equal(verifyDependencyFiles({ ...dependency, wanted: '2.0.0' }, before, after, '{}', '{}'), false);
});

test('Chunk 5: no manifest fields other than the single target direct dependency may change', () => {
  const attacks: ((data: Data) => void)[] = [
    (data) => { data.name = 'other'; }, (data) => { data.version = '2.0.0'; },
    (data) => { nested(data, 'scripts').test = 'exit 0'; }, (data) => { data.scripts = {}; },
    (data) => { data.overrides = { transitive: '9.0.0' }; }, (data) => { data.peerDependencies = { library: '1.2.4' }; },
    (data) => { nested(data, 'dependencies').other = '1.0.0'; },
    (data) => { nested(data, 'dependencies').library = '~1.2.4'; },
    (data) => { nested(data, 'dependencies').library = 'https://host/library-1.2.4.tgz'; },
    (data) => { delete data.dependencies; data.devDependencies = { library: '^1.2.4' }; },
    (data) => { data.devDependencies = {}; },
  ];
  for (const attack of attacks) rejects(editJson(dependencyChanges(), 'package.json', 'after', attack));
  // A second direct declaration is ambiguous, even if both are bumped.
  let duplicate = editJson(dependencyChanges(), 'package.json', 'before', (data) => { data.devDependencies = { library: '^1.2.3' }; });
  duplicate = editJson(duplicate, 'package.json', 'after', (data) => { data.devDependencies = { library: '^1.2.4' }; });
  rejects(duplicate);
  for (const current of ['*', '>=1.2.3', 'latest', 'npm:library@1.2.3', 'file:../library', '1.2.3-beta']) {
    rejects(editJson(dependencyChanges(), 'package.json', 'before', (data) => { nested(data, 'dependencies').library = current; }));
  }
});

test('locked version may differ from a compatible lower bound in both roots', () => {
  const range = (value: string) => dependencyChanges(2).map(change => ({
    ...change, before: change.before?.replaceAll('^1.2.3', value) ?? null,
  }));
  assert.equal(check(range('^1.0.0')).ok, true);
  assert.deepEqual(check(range('^1.3.0')), refused);
  assert.deepEqual(check(range('^0.9.0')), refused);
});

test('Chunk 5: lockfile metadata, exact versions and artifact locations must match', () => {
  const attacks: ((data: Data) => void)[] = [
    (data) => { data.lockfileVersion = 1; }, (data) => { data.lockfileVersion = 4; },
    (data) => { data.lockfileVersion = 2; }, (data) => { data.name = 'other'; },
    (data) => { data.version = '9.0.0'; }, (data) => { data.requires = false; },
    (data) => { data.packages = []; }, (data) => { delete nested(data, 'packages')['']; },
    (data) => { delete nested(data, 'packages')['node_modules/library']; },
    (data) => { nested(nested(nested(data, 'packages'), ''), 'dependencies').library = '^1.2.3'; },
    (data) => { nested(nested(data, 'packages'), '').scripts = {}; },
    (data) => { target(data).version = '2.0.0'; },
    (data) => { target(data).resolved = 'https://attacker.invalid/library-1.2.4.tgz'; },
    (data) => { target(data).resolved = 'http://registry.npmjs.org/library/-/library-1.2.4.tgz'; },
    (data) => { target(data).resolved = 'https://registry.npmjs.org/library/-/library-1.2.3.tgz'; },
    (data) => { target(data).integrity = 'sha512-fake'; },
    (data) => { target(data).integrity = `sha512-${'A'.repeat(86)}==`; },
    (data) => { target(data).link = true; }, (data) => { target(data).dev = true; },
    (data) => { target(data).dependencies = { unrelated: '^2.0.0' }; },
    (data) => { nested(nested(data, 'packages'), 'node_modules/unrelated').version = '2.0.1'; },
    (data) => { nested(data, 'packages')['node_modules/extra'] = { version: '1.0.0' }; },
    (data) => { delete nested(data, 'packages')['node_modules/unrelated']; },
  ];
  for (const attack of attacks) rejects(editJson(dependencyChanges(), 'package-lock.json', 'after', attack));
  rejects(editJson(dependencyChanges(), 'package-lock.json', 'before', (data) => { target(data).version = '1.0.0'; }));
  rejects(editJson(dependencyChanges(), 'package-lock.json', 'before', (data) => { data.lockfileVersion = 1; }));
});

test('Chunk 5: npm v2 legacy map cannot diverge or hide unrelated edits', () => {
  const attacks: ((data: Data) => void)[] = [
    (data) => { delete data.dependencies; },
    (data) => { nested(nested(data, 'dependencies'), 'library').version = '1.2.3'; },
    (data) => { nested(nested(data, 'dependencies'), 'library').resolved = 'https://host/artifact'; },
    (data) => { nested(nested(data, 'dependencies'), 'unrelated').version = '2.0.1'; },
    (data) => { nested(data, 'dependencies').extra = { version: '1.0.0' }; },
    (data) => { nested(nested(data, 'dependencies'), 'library').requires = { extra: '^1.0.0' }; },
  ];
  for (const attack of attacks) rejects(editJson(dependencyChanges(2), 'package-lock.json', 'after', attack));
  let changed = editJson(dependencyChanges(2), 'package-lock.json', 'before', (data) => { target(data).link = false; });
  changed = editJson(changed, 'package-lock.json', 'after', (data) => { target(data).link = false; });
  rejects(changed);
});

test('npm v2 cannot substitute a different but well-formed integrity in the legacy map', () => {
  const legacy = (data: Data) => nested(nested(data, 'dependencies'), 'library');
  for (const side of ['before', 'after'] as const) {
    rejects(editJson(dependencyChanges(2), 'package-lock.json', side, data => {
      legacy(data).integrity = 'sha512-' + 'C'.repeat(86) + '==';
    }));
  }
});
