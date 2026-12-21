import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { linkSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { stringify } from 'yaml';
import { loadPolicy, parsePolicy } from '../src/policy/loader.js';
import { ownerText, policyData } from './policy-fixtures.js';

const minimal = 'target:\n  repo: someone/another-repo\n';
function rejects(text: string): void { assert.throws(() => parsePolicy(text), { message: 'Invalid policy' }); }

test('Chunk 5: actual owner YAML is accepted without granting writes or baking in a target', () => {
  const owner = parsePolicy(ownerText);
  assert.equal(owner.trust_level, 0);
  assert.deepEqual(owner.classes.sonar_fixes.allowed_rules, ['javascript:S8786']);
  assert.deepEqual(owner.classes.sonar_fixes.include_directories, ['src/']);
  assert.equal(owner.classes.sonar_fixes.extensions[0], '.js');
  const other = parsePolicy(minimal);
  assert.equal(other.target.repo, 'someone/another-repo');
  assert.equal(other.target.base_branch, 'main');
  assert.equal(other.trust_level, 0);
  assert.equal(other.limits.max_prs_per_night, 0);
  assert.equal(other.limits.max_merges_per_night, 0);
  assert.equal(other.classes.sonar_fixes.enabled, false);
  assert.equal(other.classes.dependency_bumps.enabled, false);
  assert.equal(other.verifier.require_sonar_gate, true);
  assert.equal(other.post_merge.revert_on_red, true);
  assert.ok(Object.isFrozen(owner));
  assert.ok(Object.isFrozen(owner.classes.sonar_fixes.allowed_rules));
  assert.throws(() => Object.defineProperty(owner.target, 'repo', { value: 'attacker/repo' }));
});

test('item pacing defaults to zero and accepts only integer minutes from zero through one day', () => {
  assert.equal(parsePolicy(minimal).min_minutes_between_items, 0);
  for (const trust_level of [0, 1, 2]) {
    const data: Record<string, unknown> = { ...policyData(), trust_level };
    delete data.min_minutes_between_items;
    assert.equal(parsePolicy(stringify(data)).min_minutes_between_items, 0);
    for (const value of [0, 1, 1440]) {
      assert.equal(parsePolicy(stringify({ ...data, min_minutes_between_items: value })).min_minutes_between_items, value);
    }
    for (const value of [-1, 1441, 0.5, '1', null, true, NaN, Infinity, [], {}]) {
      rejects(stringify({ ...data, min_minutes_between_items: value }));
    }
  }
});

test('Chunk 5: strict YAML rejects aliases, anchors, tags, duplicate keys, directives and multiple documents', () => {
  for (const text of [
    '', 'null', '[]', '42', 'target: {}', 'target: {repo: a/b, repo: c/d}',
    `${minimal}trust_level: 0\ntrust_level: 2`, `${minimal}---\ntarget: {repo: a/b}`,
    'target: &target {repo: a/b}\n', 'target: {repo: &repo a/b}\ncopy: *repo',
    'target: {repo: !!str a/b}', 'target: !custom {repo: a/b}',
    '%YAML 1.2\n---\ntarget: {repo: a/b}', '%TAG !e! tag:example.com,2026:\n---\ntarget: {repo: a/b}',
    'target: {repo: a/b}\nextra: {<<: {repo: a/b}}', 'target: [', `${minimal}\0`,
    ' '.repeat(65537), `${minimal}unknown: true`, 'target: {repo: a/b, token: secret}',
    `${minimal}__proto__: {trust_level: 2}`, `${minimal}roles: {verifier: fixer}`,
  ]) rejects(text);
  rejects(null as unknown as string);
});

test('Chunk 5: unknown keys fail at every policy level; write levels require explicit settings', () => {
  const data = policyData();
  for (const section of ['target', 'schedule', 'limits', 'classes', 'verifier', 'post_merge']) {
    const changed = structuredClone(data);
    (changed[section] as Record<string, unknown>).unknown = true;
    rejects(stringify(changed));
  }
  for (const section of ['sonar_fixes', 'dependency_bumps', 'flaky_tests', 'docs_drift']) {
    const changed = structuredClone(data);
    ((changed.classes as Record<string, unknown>)[section] as Record<string, unknown>).unknown = true;
    rejects(stringify(changed));
  }
  for (const trust_level of [1, 2]) {
    assert.equal(parsePolicy(stringify({ ...data, trust_level })).trust_level, trust_level);
    rejects(`${minimal}trust_level: ${trust_level}`);
    const complete = { ...data, trust_level };
    for (const field of Object.keys(complete)) {
      const changed: Record<string, unknown> = structuredClone(complete);
      delete changed[field];
      // Omitting trust_level reduces authority; pacing remains optional at every level.
      if (field !== 'trust_level' && field !== 'min_minutes_between_items') rejects(stringify(changed));
    }
    for (const section of ['target', 'schedule', 'limits', 'verifier', 'post_merge', 'classes']) {
      for (const field of Object.keys(data[section] as object)) {
        const changed = structuredClone(complete) as Record<string, unknown>;
        delete (changed[section] as Record<string, unknown>)[field];
        rejects(stringify(changed));
      }
    }
  }
});

test('Chunk 5: paths, enums, schedules, timezone and bounded numeric limits fail closed', () => {
  const invalid: Record<string, unknown>[] = [
    { version: 2 }, { trust_level: 3 }, { trust_level: '0' },
    ...['../repo', 'https://host/a/b', 'a/b.git', 'a/..', 'a/b.', 'a/b/c', 'a b/c'].map((repo) => ({ target: { repo } })),
    ...['../main', 'C:main', 'refs\\main', '/main', 'main.lock', 'a..b', 'a*'].map((base_branch) => ({ target: { repo: 'a/b', base_branch } })),
    ...['Invalid/Zone', ''].map((timezone) => ({ schedule: { timezone, window: '00:00-06:00' } })),
    ...['24:00-06:00', '00:00-00:00', '1:00-06:00', '00:00-06:60', 'nonsense'].map((window) => ({ schedule: { timezone: 'UTC', window } })),
    ...['../**', '/absolute/**', 'C:/foo', 'a\\b', '!src/**', '***', 'a//b', 'a/./b', 'con/file', '.env*\n'].map((path) => ({ blocked_paths: [path] })),
    { classes: { flaky_tests: { enabled: true } } }, { classes: { docs_drift: { enabled: true } } },
    { classes: { dependency_bumps: { allow: ['major'] } } },
    { classes: { sonar_fixes: { allowed_rules: ['typescript:S123'] } } },
    { classes: { sonar_fixes: { severities: ['HIGH'] } } },
    { classes: { sonar_fixes: { types: ['HOTSPOT'] } } },
    { classes: { sonar_fixes: { include_directories: ['src/../'] } } },
    { classes: { sonar_fixes: { include_directories: ['src'] } } },
    { classes: { sonar_fixes: { extensions: ['.ts'] } } },
    { classes: { dependency_bumps: { allow: ['patch', 'patch'] } } },
    { blocked_paths: ['src/**', 'src/**'] },
    { post_merge: { poll_gate_minutes: 0 } }, { post_merge: { poll_gate_minutes: 61 } },
    { limits: { max_prs_per_night: 0, max_merges_per_night: 1 } },
  ];
  for (const key of ['max_prs_per_night', 'max_merges_per_night', 'max_diff_lines', 'max_files_per_change', 'max_attempts_per_item']) {
    for (const value of [-1, 1.5, '3', 10001, null]) invalid.push({ limits: { [key]: value } });
  }
  invalid.push({ limits: { max_attempts_per_item: 4 } });
  for (const override of invalid) rejects(stringify({ target: { repo: 'a/b' }, ...override }));
  assert.equal(parsePolicy(`${minimal}schedule: {timezone: UTC, window: '23:00-01:00'}`).schedule.window, '23:00-01:00');
});

test('Chunk 5: guards cannot be disabled and suppression defaults cannot be weakened', () => {
  for (const field of ['fresh_clone_build', 'require_sonar_gate', 'forbid_test_count_decrease']) {
    rejects(stringify({ target: { repo: 'a/b' }, verifier: { [field]: false } }));
  }
  rejects(stringify({ target: { repo: 'a/b' }, post_merge: { revert_on_red: false } }));
  const policy = parsePolicy(`${minimal}verifier: {forbid_suppressions: []}`);
  for (const token of ['NOSONAR', '@ts-ignore', '@ts-expect-error', 'eslint-disable']) assert.ok(policy.verifier.forbid_suppressions.includes(token));
  for (const trust_level of [1, 2]) {
    const data = policyData();
    const limits = data.limits as Record<string, unknown>;
    limits.max_prs_per_night = 0;
    limits.max_merges_per_night = 0;
    rejects(stringify({ ...data, trust_level }));
  }
  const data = policyData();
  (data.limits as Record<string, unknown>).max_merges_per_night = 0;
  rejects(stringify({ ...data, trust_level: 2 }));
});

test('Chunk 5: exact byte hash and immutable lock detect edits, removal and same-byte replacement', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'night-crew-policy-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'policy.yml');
  writeFileSync(path, minimal);
  const locked = loadPolicy(path);
  assert.equal(locked.hash, createHash('sha256').update(Buffer.from(minimal)).digest('hex'));
  assert.ok(Object.isFrozen(locked));
  locked.assertUnchanged();
  writeFileSync(path, `${minimal}# changed bytes only\n`);
  assert.throws(() => locked.assertUnchanged(), { message: 'Policy unavailable or changed' });
  writeFileSync(path, minimal);
  const restored = loadPolicy(path);
  const replacement = join(directory, 'replacement.yml');
  writeFileSync(replacement, minimal);
  renameSync(path, join(directory, 'old.yml'));
  renameSync(replacement, path);
  assert.throws(() => restored.assertUnchanged(), { message: 'Policy unavailable or changed' });
  const replaced = loadPolicy(path);
  rmSync(path);
  assert.throws(() => replaced.assertUnchanged(), { message: 'Policy unavailable or changed' });
  assert.throws(() => loadPolicy(path), { message: 'Policy unavailable or invalid' });
  assert.throws(() => loadPolicy(directory), { message: 'Policy unavailable or invalid' });
  for (const bytes of [Buffer.from([0xff]), Buffer.from('bad: ['), Buffer.alloc(65537, 32)]) {
    writeFileSync(path, bytes);
    assert.throws(() => loadPolicy(path), { message: 'Policy unavailable or invalid' });
  }
  writeFileSync(path, minimal);
  linkSync(path, join(directory, 'hard-link.yml'));
  assert.throws(() => loadPolicy(path), { message: 'Policy unavailable or invalid' });
});

test('Chunk 5: policy symlinks are refused where the OS permits creating them', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'night-crew-policy-link-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const target = join(directory, 'target.yml');
  const link = join(directory, 'link.yml');
  writeFileSync(target, minimal);
  try { symlinkSync(target, link); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    t.skip('Windows account cannot create file symlinks');
    return;
  }
  assert.throws(() => loadPolicy(link), { message: 'Policy unavailable or invalid' });
});
