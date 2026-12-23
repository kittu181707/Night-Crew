import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffLines } from 'diff';
import { stringify } from 'yaml';
import { parsePolicy } from '../src/policy/loader.js';
import { verifyChange } from '../src/policy/check.js';
import { context, dependency, dependencyChanges, policy, sonar, source } from './policy-fixtures.js';

const refused = { ok: false, reason: 'REFUSED_BY_TRIAGE' };
const oversized = { ok: false, reason: 'DIFF_TOO_LARGE' };
function configured(options: Record<string, unknown>, max = 80) {
  const base = policy();
  return policy({ limits: { ...base.limits, max_diff_lines: max },
    classes: { ...base.classes, dependency_bumps: { ...base.classes.dependency_bumps, ...options } } });
}

test('owner opt-ins are optional and absent from old serialized policy shapes', () => {
  const minimal = parsePolicy('target: {repo: owner/repo}');
  assert.deepEqual(minimal.classes.dependency_bumps, { enabled: false, allow: [] });
  assert.equal(Object.hasOwn(minimal.classes.sonar_fixes, 'max_trust_level'), false);
  for (const trust_level of [0, 1, 2]) {
    const old = policy({ trust_level });
    const parsed = parsePolicy(stringify(old));
    assert.equal(JSON.stringify(parsed), JSON.stringify(old));
    assert.equal(Object.hasOwn(parsed.classes.dependency_bumps, 'allow_locked_requirement_changes'), false);
    assert.equal(Object.hasOwn(parsed.classes.dependency_bumps, 'max_lockfile_diff_lines'), false);
    assert.equal(configured({ allow_locked_requirement_changes: false }).classes.dependency_bumps.allow_locked_requirement_changes, false);
  }
});

test('owner opt-ins reject wrong types and out-of-bounds limits', () => {
  for (const value of [1, 160]) assert.equal(configured({ max_lockfile_diff_lines: value }).classes.dependency_bumps.max_lockfile_diff_lines, value);
  for (const value of [0, -1, 161, 1.5, '80', null, true, [], {}]) {
    assert.throws(() => configured({ max_lockfile_diff_lines: value }), /Invalid policy/);
  }
  for (const value of [0, 1, 'true', null, [], {}]) {
    assert.throws(() => configured({ allow_locked_requirement_changes: value }), /Invalid policy/);
  }
  for (const value of [0, 2, '1', null, false]) {
    assert.throws(() => policy({ classes: { ...policy().classes,
      sonar_fixes: { ...policy().classes.sonar_fixes, max_trust_level: value } } }), /Invalid policy/);
  }
});

test('separate lockfile cap is inclusive, preserves total reporting, and does not borrow manifest budget', () => {
  const changes = dependencyChanges();
  const sizes = changes.map(change => diffLines(change.before as string, change.after as string)
    .reduce((sum, part) => sum + (part.added || part.removed ? part.count : 0), 0));
  const manifest = sizes[0] as number;
  const lock = sizes[1] as number;
  assert.equal(verifyChange(configured({}, manifest), dependency, changes, context).ok, false);
  assert.deepEqual(verifyChange(configured({ max_lockfile_diff_lines: lock }, manifest), dependency, changes, context),
    { ok: true, files: 2, lines: manifest + lock });
  assert.deepEqual(verifyChange(configured({ max_lockfile_diff_lines: lock - 1 }), dependency, changes, context), oversized);
  assert.deepEqual(verifyChange(configured({ max_lockfile_diff_lines: 160 }, manifest - 1), dependency, changes, context), oversized);
  assert.deepEqual(verifyChange(configured({ max_lockfile_diff_lines: 1 }), dependency, changes, context), oversized);
  const padded = changes.map(change => change.path === 'package-lock.json'
    ? { ...change, after: '\n'.repeat(160 - lock) + change.after } : change);
  const capped = configured({ max_lockfile_diff_lines: 160 }, manifest);
  assert.deepEqual(verifyChange(capped, dependency, padded, context), { ok: true, files: 2, lines: manifest + 160 });
  const overflow = padded.map(change => change.path === 'package-lock.json' ? { ...change, after: '\n' + change.after } : change);
  assert.deepEqual(verifyChange(capped, dependency, overflow, context), oversized);
});

test('dependency opt-ins cannot relax other classes or existing file and safety guards', () => {
  const opted = configured({ max_lockfile_diff_lines: 160, allow_locked_requirement_changes: true }, 1);
  assert.deepEqual(verifyChange(opted, sonar, [source], context), oversized);
  const base = configured({ max_lockfile_diff_lines: 160, allow_locked_requirement_changes: true });
  assert.deepEqual(verifyChange(base, dependency, [...dependencyChanges(), source], context), refused);
  assert.deepEqual(verifyChange(policy({ ...base, blocked_paths: ['package-lock.json'] }), dependency, dependencyChanges(), context),
    { ok: false, reason: 'BLOCKED_PATH' });
  assert.deepEqual(verifyChange(policy({ ...base, limits: { ...base.limits, max_files_per_change: 1 } }), dependency, dependencyChanges(), context), oversized);
  assert.deepEqual(verifyChange(base, dependency, dependencyChanges(), { ...context, action: 'merge' }), refused);
  const suppressed = dependencyChanges().map(change => change.path === 'package-lock.json'
    ? { ...change, after: (change.after as string).replace('"requires": true', '"requires": true, "NOSONAR": true') } : change);
  assert.deepEqual(verifyChange(base, dependency, suppressed, context), { ok: false, reason: 'SUPPRESSION_ADDED' });
});

test('optional Sonar PR-only ceiling blocks merge but leaves dependency merge and old configs alone', () => {
  const old = policy();
  const capped = policy({ classes: { ...old.classes, sonar_fixes: { ...old.classes.sonar_fixes, max_trust_level: 1 } } });
  const merge = { action: 'merge', usage: { prs: 1, merges: 0 } } as const;
  assert.equal(verifyChange(capped, sonar, [source], context).ok, true);
  assert.deepEqual(verifyChange(capped, sonar, [source], merge), refused);
  assert.equal(verifyChange(old, sonar, [source], merge).ok, true);
  assert.equal(verifyChange(capped, dependency, dependencyChanges(), merge).ok, true);
  assert.deepEqual(verifyChange(policy({ ...capped, trust_level: 0 }), sonar, [source], context), refused);
});
