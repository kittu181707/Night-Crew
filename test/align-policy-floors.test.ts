import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { triage, verifyChange } from '../src/policy/check.js';
import type { FileChange, WorkItem } from '../src/policy/check.js';
import { alignLockFloor, discoverDevFloors } from '../src/policy/floors.js';
import { parsePolicy } from '../src/policy/loader.js';
import { context, dependency, dependencyChanges, policy } from './policy-fixtures.js';

type Data = Record<string, unknown>;
const refused = { ok: false, reason: 'REFUSED_BY_TRIAGE' };
const oversized = { ok: false, reason: 'DIFF_TOO_LARGE' };
const json = (value: unknown): string => JSON.stringify(value, null, 2) + '\n';
const data = (text: string): Data => JSON.parse(text) as Data;
const child = (value: Data, key: string): Data => value[key] as Data;
function opted(options: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}) {
  const base = policy();
  return policy({ ...overrides, classes: { ...base.classes, dependency_bumps: {
    ...base.classes.dependency_bumps, dev_floor_alignment: { max_trust_level: 1, max_per_run: 2 }, ...options,
  } } });
}
function fixture(v = 3, prefix = '^', name = '@scope/tool', current = '1.2.3', wanted = '1.3.4') {
  const manifest = { name: 'sample', version: '1.0.0', scripts: { test: 'node --test' }, devDependencies: { [name]: prefix + current } };
  const artifact = { version: wanted, resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-${wanted}.tgz`,
    integrity: 'sha512-' + 'A'.repeat(86) + '==', dev: true };
  const lock = { name: manifest.name, version: manifest.version, lockfileVersion: v, requires: true,
    packages: { '': manifest, [`node_modules/${name}`]: artifact, 'node_modules/other': { version: '5.0.0' } },
    ...(v === 2 ? { dependencies: { [name]: artifact, other: { version: '5.0.0' } } } : {}) };
  return { manifest: json(manifest), lock: json(lock), name, current, wanted };
}
function prepared(f = fixture()) {
  const item = discoverDevFloors(f.manifest, f.lock)[0];
  assert.ok(item && item.class === 'dependency_bumps');
  const before = data(f.manifest);
  child(before, 'devDependencies')[f.name] = (child(before, 'devDependencies')[f.name] as string).charAt(0) + f.wanted;
  const changes: FileChange[] = [
    { path: 'package.json', before: f.manifest, after: json(before) },
    { path: 'package-lock.json', before: f.lock, after: alignLockFloor(item, f.lock) },
  ];
  return { ...f, item, changes };
}
function edit(changes: FileChange[], path: string, side: 'before' | 'after', mutate: (value: Data) => void): FileChange[] {
  return changes.map(change => {
    if (change.path !== path) return change;
    const value = data(change[side] as string);
    mutate(value);
    return { ...change, [side]: json(value) };
  });
}

test('floor opt-in is absent by default and is a strict bounded object', () => {
  assert.equal(Object.hasOwn(parsePolicy('target: {repo: owner/repo}').classes.dependency_bumps, 'dev_floor_alignment'), false);
  for (const max_trust_level of [1, 2]) for (const max_per_run of [1, 2, 3]) {
    const option = { max_trust_level, max_per_run };
    assert.deepEqual(opted({ dev_floor_alignment: option }).classes.dependency_bumps.dev_floor_alignment, option);
  }
  for (const value of [null, false, {}, [], { max_trust_level: 1 }, { max_per_run: 1 },
    ...[0, 3, '1', true].map(max_trust_level => ({ max_trust_level, max_per_run: 1 })),
    ...[0, 4, -1, 1.5, '2', null].map(max_per_run => ({ max_trust_level: 1, max_per_run })),
    { max_trust_level: 1, max_per_run: 1, enabled: true }]) {
    assert.throws(() => opted({ dev_floor_alignment: value }), /Invalid policy/);
  }
});

test('live discovery and exact replay support scoped names, v2/v3, caret/tilde and compatible patch/minor floors', () => {
  for (const v of [2, 3]) for (const prefix of ['^', '~']) for (const name of ['tool', '@scope/tool']) {
    const f = prepared(fixture(v, prefix, name, '1.2.3', prefix === '~' ? '1.2.9' : '1.3.4'));
    const expectedId = 'floor-' + createHash('sha256').update(JSON.stringify([name, f.current, f.wanted])).digest('hex').slice(0, 16);
    assert.deepEqual(f.item, { id: expectedId, class: 'dependency_bumps', kind: 'dev_floor', name, current: f.current, wanted: f.wanted });
    assert.deepEqual(verifyChange(opted(), f.item, f.changes, context), { ok: true, files: 2, lines: 4 });
    assert.equal(f.changes[1]?.after, f.lock.replace(JSON.stringify(prefix + f.current), JSON.stringify(prefix + f.wanted)));
    assert.deepEqual(discoverDevFloors(f.changes[0]?.after as string, f.changes[1]?.after as string), []);
    assert.throws(() => alignLockFloor(f.item, f.changes[1]?.after as string));
    assert.deepEqual(discoverDevFloors(f.manifest, f.lock), [f.item]);
  }
  assert.equal(prepared(fixture(3, '^', 'tool', '0.2.1', '0.2.9')).item.kind, 'dev_floor');
});

test('floor identity, explicit owner consent, enabled class and allowed bump kinds are mandatory', () => {
  const { item, changes, lock } = prepared();
  assert.deepEqual(triage(policy(), item), refused);
  assert.deepEqual(verifyChange(policy(), item, changes, context), refused);
  assert.deepEqual(triage(opted({ enabled: false }), item), refused);
  assert.deepEqual(triage(opted({ allow: ['patch'] }), item), refused);
  assert.deepEqual(verifyChange(opted({}, { trust_level: 0 }), item, changes, context), refused);
  for (const bad of [{ ...item, id: 'floor-0000000000000000' }, { ...item, current: '1.2.2' },
    { ...item, wanted: '1.3.5' }, { ...item, name: 'other' }, { ...item, kind: 'standard' }, { ...item, extra: true }]) {
    assert.deepEqual(triage(opted(), bad as WorkItem), refused);
    assert.deepEqual(verifyChange(opted(), bad as WorkItem, changes, context), refused);
  }
  assert.throws(() => alignLockFloor({ ...item, id: 'wrong' }, lock));
  assert.throws(() => alignLockFloor(dependency, lock));
  // Standard dependency bump semantics remain unchanged, with or without the new opt-in.
  assert.equal(verifyChange(policy(), dependency, dependencyChanges(), context).ok, true);
  assert.equal(verifyChange(opted(), dependency, dependencyChanges(), context).ok, true);
});

test('floor merge ceiling 1 refuses and ceiling 2 retains normal authority and file checks', () => {
  const f = prepared();
  const merge = { action: 'merge', usage: { prs: 1, merges: 0 } } as const;
  for (const max_trust_level of [1, 2]) {
    const p = opted({ dev_floor_alignment: { max_trust_level, max_per_run: 3 } });
    assert.equal(verifyChange(p, f.item, f.changes, context).ok, true);
    assert.deepEqual(verifyChange(p, f.item, f.changes, merge), max_trust_level === 1
      ? refused : { ok: true, files: 2, lines: 4 });
  }
  const p = opted({ dev_floor_alignment: { max_trust_level: 2, max_per_run: 3 } });
  for (const trust_level of [0, 1]) {
    assert.deepEqual(verifyChange(policy({ ...p, trust_level }), f.item, f.changes, merge), refused);
  }
  for (const usage of [
    { prs: 0, merges: 0 }, { prs: 1, merges: 1 }, { prs: 1, merges: -1 },
    { prs: 1.5, merges: 0 }, { prs: 1, merges: Number.NaN },
    { prs: p.limits.max_prs_per_night + 1, merges: 0 },
    { prs: p.limits.max_prs_per_night, merges: p.limits.max_merges_per_night },
  ]) {
    assert.deepEqual(verifyChange(p, f.item, f.changes, { action: 'merge', usage }), refused);
  }
  assert.deepEqual(verifyChange(policy({ ...p, blocked_paths: ['package-lock.json'] }), f.item, f.changes, merge),
    { ok: false, reason: 'BLOCKED_PATH' });
  assert.deepEqual(verifyChange(policy({ ...p, limits: { ...p.limits, max_diff_lines: 3 } }), f.item, f.changes, merge), oversized);
  assert.deepEqual(verifyChange(p, f.item, f.changes.map(c => c.path === 'package-lock.json'
    ? { ...c, after: c.before } : c), merge), refused);
});

test('discovery reuses one lock across candidates without trusting invalid neighboring entries', () => {
  for (const version of [2, 3]) {
    const f = fixture(version, '^', 'first');
    const manifest = data(f.manifest);
    const lock = data(f.lock);
    const root = child(child(lock, 'packages'), '');
    for (const name of ['invalid', '@scope/second']) {
      child(manifest, 'devDependencies')[name] = '^1.2.3';
      child(root, 'devDependencies')[name] = '^1.2.3';
      const entry = { ...child(child(lock, 'packages'), 'node_modules/first'),
        resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-${f.wanted}.tgz`,
        ...(name === 'invalid' ? { integrity: 'invalid' } : {}) };
      child(lock, 'packages')[`node_modules/${name}`] = entry;
      if (version === 2) child(lock, 'dependencies')[name] = { ...entry };
    }
    const items = discoverDevFloors(json(manifest), json(lock));
    assert.deepEqual(items.map(item => item.class === 'dependency_bumps' ? item.name : null), ['first', '@scope/second']);
    for (const item of items) {
      assert.ok(alignLockFloor(item, json(lock)).includes('"^1.3.4"'));
    }
    assert.deepEqual(discoverDevFloors(json(manifest), json(lock)), items);
  }
});

test('discovery rejects unsupported requirements, non-increases, unsafe versions and ambiguous dependency sections', () => {
  for (const [prefix, current, wanted] of [
    ['', '1.2.3', '1.2.4'], ['>=', '1.2.3', '1.3.4'], ['^', '1.2.3', '2.0.0'],
    ['^', '1.2.3', '1.2.3'], ['^', '1.2.3', '1.2.2'], ['~', '1.2.3', '1.3.0'],
    ['^', '0.2.1', '0.3.0'], ['^', '1.2.3', '1.3.0-rc.1'], ['^', '1.2.3', '1.3.0+build'],
    ['^', '01.2.3', '1.3.0'], ['^', '1.2.3', '1.3.9007199254740992'],
    ['npm:other@^', '1.2.3', '1.3.4'], ['file:', '1.2.3', '1.3.4'],
  ]) {
    const f = fixture(3, prefix, 'tool', current, wanted);
    assert.deepEqual(discoverDevFloors(f.manifest, f.lock), [], `${prefix}${current} -> ${wanted}`);
  }
  const f = fixture();
  for (const section of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const overlap of [true, false]) {
      const manifest = data(f.manifest);
      const lock = data(f.lock);
      const root = child(child(lock, 'packages'), '');
      manifest[section] = root[section] = { [f.name]: '^1.2.3' };
      if (!overlap) { delete manifest.devDependencies; delete root.devDependencies; }
      assert.deepEqual(discoverDevFloors(json(manifest), json(lock)), []);
    }
  }
  for (const side of ['manifest', 'lock'] as const) {
    const value = data(f[side]);
    const root = side === 'manifest' ? value : child(child(value, 'packages'), '');
    root.peerDependencies = { [f.name]: '^1.2.3' };
    assert.deepEqual(discoverDevFloors(side === 'manifest' ? json(value) : f.manifest, side === 'lock' ? json(value) : f.lock), []);
  }
});

test('before and after artifacts must be trusted, exact, non-link, non-alias and v2 duplicates consistent', () => {
  for (const v of [2, 3]) {
    const f = prepared(fixture(v));
    const attacks: ((value: Data) => void)[] = [
      value => { value.lockfileVersion = 1; }, value => { value.lockfileVersion = 4; },
      value => { value.name = 'different'; }, value => { value.version = '2.0.0'; },
      value => { delete child(value, 'packages')['']; },
      ...['version', 'resolved', 'integrity', 'link', 'name'].map(key => (value: Data) => {
        const replacements: Data = {
          version: '1.3.5', resolved: 'https://evil.invalid/a.tgz', integrity: 'sha512-invalid', link: false, name: 'alias-target',
        };
        child(child(value, 'packages'), `node_modules/${f.name}`)[key] = replacements[key];
      }),
    ];
    if (v === 2) attacks.push(
      value => { delete value.dependencies; },
      value => { child(child(value, 'dependencies'), f.name).version = '1.3.5'; },
      value => { child(child(value, 'dependencies'), f.name).resolved = 'http://registry.npmjs.org/a.tgz'; },
      value => { child(child(value, 'dependencies'), f.name).integrity = 'sha512-' + 'B'.repeat(86) + '=='; },
      value => { child(child(value, 'dependencies'), f.name).link = true; },
      value => { child(child(value, 'dependencies'), f.name).name = 'alias-target'; },
      value => { child(child(value, 'dependencies'), f.name).requires = { surprise: '^2.0.0' }; },
      value => { child(child(value, 'dependencies'), f.name).dev = false; },
    );
    for (const attack of attacks) {
      const bad = data(f.lock);
      attack(bad);
      assert.deepEqual(discoverDevFloors(f.manifest, json(bad)), []);
      assert.throws(() => alignLockFloor(f.item, json(bad)));
      for (const side of ['before', 'after'] as const) {
        assert.equal(verifyChange(opted(), f.item, edit(f.changes, 'package-lock.json', side, attack), context).ok, false);
      }
    }
  }
});

test('only the two scalar tokens may change: no whitespace, ordering, metadata, artifacts or legacy churn', () => {
  const f = prepared(fixture(2));
  const check = (changes: FileChange[]) => verifyChange(opted({ max_lockfile_diff_lines: 160, allow_locked_requirement_changes: true }), f.item, changes, context);
  for (const path of ['package.json', 'package-lock.json']) {
    for (const transform of [(s: string) => ' ' + s, (s: string) => s + '\n',
      (s: string) => s.replace('"name": ', '"name" : '), (s: string) => s.replaceAll('\n', '\r\n'),
      (s: string) => s.replace('"sample"', '"s\\u0061mple"'),
      (s: string) => s.replace('"^1.3.4"', '"^1.3.4" '),
      (s: string) => json(Object.fromEntries(Object.entries(data(s)).reverse()))]) {
      assert.equal(check(f.changes.map(c => c.path === path ? { ...c, after: transform(c.after as string) } : c)).ok, false);
    }
  }
  for (const attack of [
    (value: Data) => { value.requires = false; },
    (value: Data) => { child(child(value, 'packages'), '').license = 'MIT'; },
    (value: Data) => { child(child(value, 'packages'), `node_modules/${f.name}`).integrity = 'sha512-' + 'B'.repeat(86) + '=='; },
    (value: Data) => { child(child(value, 'packages'), 'node_modules/other').version = '5.0.1'; },
    (value: Data) => { child(child(value, 'dependencies'), 'other').version = '5.0.1'; },
  ]) assert.equal(check(edit(f.changes, 'package-lock.json', 'after', attack)).ok, false);
  assert.deepEqual(check(f.changes.slice(0, 1)), refused);
  assert.deepEqual(check([...f.changes, { path: 'README.md', before: 'a', after: 'b' }]), refused);
  assert.equal(check(f.changes.map(c => ({ ...c, before: null }))).ok, false);
  assert.deepEqual(check(f.changes.map(c => ({ ...c, path: 'nested/' + c.path }))), refused);
  const unsynced = f.changes.map(c => c.path === 'package-lock.json' ? { ...c, after: c.before } : c);
  assert.deepEqual(check(unsynced), refused);
  assert.deepEqual(check(edit(f.changes, 'package.json', 'after', value => { child(value, 'devDependencies')[f.name] = '~1.3.4'; })), refused);
});

test('strict JSON parsing rejects duplicate and escaped duplicate keys anywhere, before or after', () => {
  const f = prepared();
  for (const path of ['package.json', 'package-lock.json']) {
    for (const side of ['before', 'after'] as const) {
      for (const transform of [
        (s: string) => s.replace('"name": "sample"', '"name": "sample", "name": "sample"'),
        (s: string) => s.replace('"name": "sample"', '"name": "sample", "n\\u0061me": "sample"'),
        (s: string) => s.replace('"devDependencies": {', '"devDependencies": {}, "devDependencies": {'),
        (s: string) => s.replace('"scripts": {', '"scripts": {"test":"safe",'),
      ]) {
        const changes = f.changes.map(c => c.path === path ? { ...c, [side]: transform(c[side] as string) } : c);
        // The scripts fixture occurs in the lock root too.
        assert.equal(verifyChange(opted(), f.item, changes, context).ok, false);
        if (side === 'before') {
          const manifest = changes.find(c => c.path === 'package.json')?.before as string;
          const lock = changes.find(c => c.path === 'package-lock.json')?.before as string;
          assert.deepEqual(discoverDevFloors(manifest, lock), []);
          if (path === 'package-lock.json') assert.throws(() => alignLockFloor(f.item, lock));
        }
      }
      for (const invalid of ['null', '[]', '{', '{"x":NaN}', '---\nname: sample', '{"x":1,}']) {
        assert.equal(verifyChange(opted(), f.item, f.changes.map(c => c.path === path ? { ...c, [side]: invalid } : c), context).ok, false);
      }
    }
  }
});

test('token replay preserves compact JSON, CRLF and escaped package keys without reserializing', () => {
  const f = fixture(2);
  for (const transform of [(s: string) => JSON.stringify(data(s)),
    (s: string) => s.replaceAll('\n', '\r\n'),
    (s: string) => s.replaceAll('"@scope/tool"', '"@scope/too\\u006c"')]) {
    const manifest = transform(f.manifest);
    const lock = transform(f.lock);
    const item = discoverDevFloors(manifest, lock)[0];
    assert.ok(item);
    const changes: FileChange[] = [
      { path: 'package.json', before: manifest, after: manifest.replace('"^1.2.3"', '"^1.3.4"') },
      { path: 'package-lock.json', before: lock, after: lock.replace('"^1.2.3"', '"^1.3.4"') },
    ];
    assert.equal(alignLockFloor(item, lock), changes[1]?.after);
    assert.deepEqual(verifyChange(opted(), item, changes, context), { ok: true, files: 2, lines: 4 });
  }
});

test('floor edits retain generic guards, two changed lines per file and a shared total policy budget', () => {
  const f = prepared();
  const base = opted();
  assert.deepEqual(verifyChange(opted({ max_lockfile_diff_lines: 160 }, { limits: { ...base.limits, max_diff_lines: 3 } }), f.item, f.changes, context), oversized);
  assert.equal(verifyChange(opted({}, { limits: { ...base.limits, max_diff_lines: 4 } }), f.item, f.changes, context).ok, true);
  assert.deepEqual(verifyChange(opted({}, { limits: { ...base.limits, max_files_per_change: 1 } }), f.item, f.changes, context), oversized);
  assert.deepEqual(verifyChange(opted({}, { blocked_paths: ['package-lock.json'] }), f.item, f.changes, context), { ok: false, reason: 'BLOCKED_PATH' });
  assert.deepEqual(verifyChange(base, f.item, f.changes, { action: 'pr', usage: { prs: base.limits.max_prs_per_night, merges: 0 } }), refused);
  const padded = f.changes.map(c => c.path === 'package-lock.json' ? { ...c, after: c.after + '\n' } : c);
  assert.deepEqual(verifyChange(opted({ max_lockfile_diff_lines: 160 }), f.item, padded, context), oversized);
  const suppressed = f.changes.map(c => c.path === 'package.json'
    ? { ...c, after: (c.after as string).replace('"^1.3.4"', '"NOSONAR"') } : c);
  assert.deepEqual(verifyChange(base, f.item, suppressed, context), { ok: false, reason: 'SUPPRESSION_ADDED' });
});
