import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyChange } from '../src/policy/check.js';
import type { FileChange } from '../src/policy/check.js';
import { context, dependency, dependencyChanges, editJson, policy } from './policy-fixtures.js';

type Data = Record<string, unknown>;
const refused = { ok: false, reason: 'REFUSED_BY_TRIAGE' };
const object = (value: unknown) => value as Data;
const packages = (data: Data) => object(data.packages);
const target = (data: Data) => object(packages(data)['node_modules/library']);
const requirements = (data: Data) => object(target(data).dependencies);
const registry = (name: string, version = '2.4.0'): Data => ({ version,
  resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-${version}.tgz`,
  integrity: `sha512-${'C'.repeat(86)}==` });
function fixture(lockVersion = 3, name = 'transitive', nested = false): FileChange[] {
  let changes = dependencyChanges(lockVersion);
  for (const side of ['before', 'after'] as const) {
    changes = editJson(changes, 'package-lock.json', side, data => {
      target(data).dependencies = { [name]: side === 'before' ? '^2.0.0' : '^2.3.0' };
      packages(data)[`${nested ? 'node_modules/library/' : ''}node_modules/${name}`] = registry(name);
    });
  }
  return changes;
}
const legacy = (data: Data) => object(data.dependencies);
const legacyTarget = (data: Data) => object(legacy(data).library);
function v2Fixture(name = 'transitive', nested = false): FileChange[] {
  let changes = fixture(2, name, nested);
  for (const side of ['before', 'after'] as const) {
    changes = edit(changes, data => {
      legacyTarget(data).requires = { ...requirements(data) };
      if (nested) legacyTarget(data).dependencies = { [name]: registry(name) };
      else legacy(data)[name] = registry(name);
    }, side);
  }
  return changes;
}
function both(changes: readonly FileChange[], attack: (data: Data) => void): FileChange[] {
  return edit(edit(changes, attack, 'before'), attack);
}
function check(changes: readonly FileChange[], optIn: boolean | 'absent' = true) {
  const base = policy();
  const options = optIn === 'absent' ? {} : { allow_locked_requirement_changes: optIn };
  return verifyChange(policy({ classes: { ...base.classes,
    dependency_bumps: { ...base.classes.dependency_bumps, ...options } } }), dependency, changes, context);
}
function edit(changes: readonly FileChange[], attack: (data: Data) => void, side: 'before' | 'after' = 'after') {
  return editJson(changes, 'package-lock.json', side, attack);
}

test('existing target requirements may change only with explicit opt-in on npm v3', () => {
  for (const name of ['transitive', '@scope/transitive']) {
    for (const nested of [false, true]) assert.equal(check(fixture(3, name, nested)).ok, true);
  }
  assert.deepEqual(check(fixture(), 'absent'), refused);
  assert.deepEqual(check(fixture(), false), refused);
  assert.deepEqual(check(fixture(2)), refused);
  assert.equal(check(dependencyChanges(2)).ok, true);
  assert.equal(check(dependencyChanges(3)).ok, true);
});

test('v2 opt-in accepts synchronized existing requirements and nearest registry installations', () => {
  for (const name of ['transitive', '@scope/transitive']) {
    for (const nested of [false, true]) {
      const changes = v2Fixture(name, nested);
      assert.equal(check(changes).ok, true, `${name}/${nested}`);
      assert.deepEqual(check(changes, false), refused);
      assert.deepEqual(check(changes, 'absent'), refused);
      if (nested) {
        assert.equal(check(both(changes, data => {
          packages(data)[`node_modules/${name}`] = registry(name, '9.0.0');
          legacy(data)[name] = registry(name, '9.0.0');
        })).ok, true);
      }
    }
  }
  let changes = v2Fixture();
  for (const side of ['before', 'after'] as const) {
    changes = edit(changes, data => {
      requirements(data).second = side === 'before' ? '^4.0.0' : '~4.2.0';
      object(legacyTarget(data).requires).second = requirements(data).second;
      packages(data)['node_modules/second'] = registry('second', '4.2.1');
      legacy(data).second = registry('second', '4.2.1');
    }, side);
  }
  assert.equal(check(changes).ok, true);
  assert.deepEqual(check(edit(changes, data => {
    requirements(data).second = '^5.0.0';
    object(legacyTarget(data).requires).second = '^5.0.0';
  })), refused);
});

test('v2 accepts stable range syntax without changing other existing requirements', () => {
  for (const range of ['~2.4.0', '>=2.0.0 <3.0.0', '2.0.0 - 2.9.0', '2.x', '*', '2.4.0 || ^3.0.0']) {
    const changes = both(v2Fixture(), data => {
      requirements(data).unchanged = 'npm:other@1.0.0';
      object(legacyTarget(data).requires).unchanged = 'npm:other@1.0.0';
    });
    assert.equal(check(edit(changes, data => {
      requirements(data).transitive = range;
      object(legacyTarget(data).requires).transitive = range;
    })).ok, true, range);
  }
});

test('v2 requires exact before and after legacy requirements and forbids all other changes', () => {
  const attacks: ((data: Data) => void)[] = [
    data => { delete legacyTarget(data).requires; },
    data => { legacyTarget(data).requires = {}; },
    data => { object(legacyTarget(data).requires).transitive = '^2.1.0'; },
    data => { object(legacyTarget(data).requires).extra = '*'; },
    data => { legacyTarget(data).requires = null; },
    data => { legacyTarget(data).requires = []; },
    data => { legacyTarget(data).requires = 'invalid'; },
    data => { delete data.dependencies; },
    data => { data.dependencies = []; },
    data => { legacy(data).library = null; },
    data => { legacyTarget(data).dev = true; },
    data => { legacyTarget(data).dependencies = {}; },
    data => { legacy(data).extra = registry('extra'); },
    data => { object(legacy(data).unrelated).version = '3.0.0'; },
    data => { object(legacy(data).transitive).integrity = `sha512-${'D'.repeat(86)}==`; },
    data => { target(data).engines = { node: '>=22' }; },
    data => { target(data).optionalDependencies = { transitive: '*' }; },
  ];
  for (const attack of attacks) {
    for (const side of ['before', 'after'] as const) {
      assert.deepEqual(check(edit(v2Fixture(), attack, side)), refused);
    }
  }
  for (const side of ['before', 'after'] as const) {
    assert.deepEqual(check(edit(v2Fixture(), data => {
      requirements(data).extra = '*';
      object(legacyTarget(data).requires).extra = '*';
    }, side)), refused);
    assert.deepEqual(check(edit(v2Fixture(), data => {
      delete requirements(data).transitive;
      delete object(legacyTarget(data).requires).transitive;
    }, side)), refused);
  }
});

test('v2 rejects malformed, aliased, unstable or divergent legacy registry entries', () => {
  for (const nested of [false, true]) {
    for (const entry of [null, [], 'invalid', { link: true },
      { ...registry('transitive'), name: 'other' }, registry('other'),
      registry('transitive', '2.4.0-rc.1'), registry('transitive', '2.4.0+build'),
      registry('transitive', '2.2.0'), registry('transitive', '2.5.0'),
      { ...registry('transitive'), integrity: 'sha512-bad' },
      { ...registry('transitive'), integrity: `sha512-${'D'.repeat(86)}==` },
      { ...registry('transitive'), resolved: 'https://evil.invalid/file.tgz' }]) {
      assert.deepEqual(check(both(v2Fixture('transitive', nested), data => {
        const container = nested ? object(legacyTarget(data).dependencies) : legacy(data);
        container.transitive = entry;
      })), refused);
    }
  }
  for (const range of ['', 'latest', 'npm:other@^2', 'file:../dep', '^3.0.0', '^2.4.0-beta.1', null, [], {}]) {
    for (const side of ['before', 'after'] as const) {
      assert.deepEqual(check(edit(v2Fixture(), data => {
        requirements(data).transitive = range;
        object(legacyTarget(data).requires).transitive = range;
      }, side)), refused);
    }
  }
});

test('v2 malformed legacy JSON and matching but incompatible artifacts fail closed', () => {
  for (const side of ['before', 'after'] as const) {
    const changes = v2Fixture();
    const lock = changes.find(change => change.path === 'package-lock.json') as FileChange;
    const text = lock[side] as string;
    const index = text.lastIndexOf('"requires": {');
    assert.notEqual(index, -1);
    const duplicate = `${text.slice(0, index)}"requires": {}, ${text.slice(index)}`;
    for (const malformed of [duplicate, text.slice(0, -1)]) {
      assert.deepEqual(check(changes.map(change => change === lock ? { ...change, [side]: malformed } : change)), refused);
    }
  }
  for (const version of ['2.2.0', '2.4.0-beta.1', '2.4.0+build']) {
    assert.deepEqual(check(both(v2Fixture(), data => {
      packages(data)['node_modules/transitive'] = registry('transitive', version);
      legacy(data).transitive = registry('transitive', version);
    })), refused);
  }
});

test('v2 nested shadows must match both representations and nested legacy dependencies stay untouched', () => {
  for (const name of ['transitive', '@scope/transitive']) {
    for (const side of ['before', 'after'] as const) {
      assert.deepEqual(check(edit(v2Fixture(name, true), data => {
        object(object(legacyTarget(data).dependencies)[name]).dev = true;
      }, side)), refused);
    }
    for (const shadow of [registry(name), registry(name, '2.1.0'), { link: true }, null]) {
      assert.deepEqual(check(both(v2Fixture(name), data => {
        legacyTarget(data).dependencies = { [name]: shadow };
      })), refused);
      assert.deepEqual(check(both(v2Fixture(name), data => {
        packages(data)[`node_modules/library/node_modules/${name}`] = shadow;
      })), refused);
    }
    assert.deepEqual(check(both(v2Fixture(name, true), data => {
      delete object(legacyTarget(data).dependencies)[name];
      legacy(data)[name] = registry(name);
    })), refused);
    assert.deepEqual(check(both(v2Fixture(name), data => { delete legacy(data)[name]; })), refused);
  }
  for (const malformed of [null, [], 'invalid']) {
    assert.deepEqual(check(both(v2Fixture(), data => { legacyTarget(data).dependencies = malformed; })), refused);
  }
  const withChildren = both(v2Fixture('transitive', true), data => {
    const entry = object(object(legacyTarget(data).dependencies).transitive);
    entry.requires = { child: '^1.0.0' };
    entry.dependencies = { child: registry('child', '1.0.0') };
  });
  assert.equal(check(withChildren).ok, true);
  for (const attack of [
    (entry: Data) => { object(entry.requires).child = '^1.1.0'; },
    (entry: Data) => { object(entry.dependencies).child = registry('child', '1.0.1'); },
  ]) {
    assert.deepEqual(check(edit(withChildren, data => {
      attack(object(object(legacyTarget(data).dependencies).transitive));
    })), refused);
  }
});

test('stable semver range syntax is supported without permitting non-registry or prerelease specs', () => {
  for (const range of ['~2.4.0', '>=2.0.0 <3.0.0', '2.0.0 - 2.9.0', '2.x', '*', '2.4.0 || ^3.0.0']) {
    assert.equal(check(edit(fixture(), data => { requirements(data).transitive = range; })).ok, true, range);
  }
  for (const range of ['', ' ', 'latest', 'npm:transitive@^2.0.0', 'file:../dep', 'link:../dep', 'workspace:*',
    'git+https://host/repo', 'https://host/file.tgz', '^2.4.0-beta.1', '>=2.0.0-0', '2.4.0+build', 'not-a-range', '^3.0.0']) {
    for (const side of ['before', 'after'] as const) {
      assert.deepEqual(check(edit(fixture(), data => { requirements(data).transitive = range; }, side)), refused, `${side}/${range}`);
    }
  }
  for (const range of [null, 24, {}, []]) {
    assert.deepEqual(check(edit(fixture(), data => { requirements(data).transitive = range; })), refused);
  }
});

test('requirement keys, containers and all other target metadata remain immutable', () => {
  const attacks: ((data: Data) => void)[] = [
    data => { requirements(data).extra = '^2.0.0'; },
    data => { delete requirements(data).transitive; },
    data => { delete target(data).dependencies; },
    data => { target(data).dependencies = []; },
    data => { target(data).optionalDependencies = { transitive: '^2.0.0' }; },
    data => { target(data).peerDependencies = { transitive: '^2.0.0' }; },
    data => { target(data).engines = { node: '>=22' }; },
    data => { target(data).hasInstallScript = true; },
    data => { target(data).link = false; },
    data => { packages(data)['node_modules/extra'] = registry('extra'); },
    data => { object(packages(data)['']).dependencies = { library: '^1.2.3' }; },
  ];
  for (const attack of attacks) assert.deepEqual(check(edit(fixture(), attack)), refused);
  assert.deepEqual(check(edit(fixture(), data => { delete target(data).dependencies; }, 'before')), refused);
  assert.deepEqual(check(edit(fixture(), data => { target(data).dependencies = {}; }, 'before')), refused);
  for (const section of ['optionalDependencies', 'peerDependencies', 'engines']) {
    const existing = edit(fixture(), data => { target(data)[section] = { transitive: '^2.0.0' }; }, 'before');
    assert.deepEqual(check(edit(existing, data => { target(data)[section] = { transitive: '^2.3.0' }; })), refused);
  }
});

test('installed entries must be unchanged canonical stable registry artifacts satisfying both ranges', () => {
  const attacks: ((entry: Data) => void)[] = [
    entry => { entry.link = false; },
    entry => { entry.name = 'alias'; },
    entry => { entry.version = '2.4.0-rc.1'; },
    entry => { entry.version = '2.4.0+build'; },
    entry => { entry.version = '2.2.0'; },
    entry => { entry.resolved = 'https://evil.invalid/transitive.tgz'; },
    entry => { entry.resolved = 'http://registry.npmjs.org/transitive/-/transitive-2.4.0.tgz'; },
    entry => { entry.integrity = 'sha512-bad'; },
  ];
  for (const attack of attacks) {
    let changes = fixture();
    for (const side of ['before', 'after'] as const) {
      changes = edit(changes, data => { attack(object(packages(data)['node_modules/transitive'])); }, side);
    }
    assert.deepEqual(check(changes), refused);
  }
  assert.deepEqual(check(edit(fixture(), data => { object(packages(data)['node_modules/transitive']).dev = true; })), refused);
  let missing = fixture();
  for (const side of ['before', 'after'] as const) missing = edit(missing, data => { delete packages(data)['node_modules/transitive']; }, side);
  assert.deepEqual(check(missing), refused);
  for (const version of ['2.4.0-rc.1', '2.4.0+build']) {
    let unstable = fixture();
    for (const side of ['before', 'after'] as const) {
      unstable = edit(unstable, data => { packages(data)['node_modules/transitive'] = registry('transitive', version); }, side);
    }
    assert.deepEqual(check(unstable), refused);
  }
});

test('nearest nested installation shadows root, including scoped requirements, without fallback', () => {
  for (const name of ['transitive', '@scope/transitive']) {
    let changes = fixture(3, name, true);
    for (const side of ['before', 'after'] as const) {
      changes = edit(changes, data => { packages(data)[`node_modules/${name}`] = registry(name, '9.0.0'); }, side);
    }
    assert.equal(check(changes).ok, true);
    for (const shadow of [registry(name, '2.1.0'), { link: true }, null]) {
      let invalid = fixture(3, name);
      for (const side of ['before', 'after'] as const) {
        invalid = edit(invalid, data => { packages(data)[`node_modules/library/node_modules/${name}`] = shadow; }, side);
      }
      assert.deepEqual(check(invalid), refused);
    }
  }
});

test('every changed requirement must pass and unrelated requirement values stay untouched', () => {
  let changes = fixture();
  for (const side of ['before', 'after'] as const) {
    changes = edit(changes, data => {
      requirements(data).second = side === 'before' ? '^4.0.0' : '~4.2.0';
      packages(data)['node_modules/second'] = registry('second', '4.2.1');
    }, side);
  }
  assert.equal(check(changes).ok, true);
  assert.deepEqual(check(edit(changes, data => { requirements(data).second = '^5.0.0'; })), refused);
  assert.deepEqual(check(edit(changes, data => { requirements(data).second = 'npm:other@4.2.1'; })), refused);
});
