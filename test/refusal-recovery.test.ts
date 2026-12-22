import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCrew } from '../src/crew/run.js';
import type { Options, State } from '../src/crew/contracts.js';
import { Journal } from '../src/state/journal.js';
import { fixture, modelFor } from './crew-fixture.js';
import { dependency, dependencyChanges, shaA, shaB } from './policy-fixtures.js';

function recovery(t: TestContext) {
  const setup = fixture(t, 2);
  const { options, services } = setup;
  const original = options.lock.policy;
  options.lock = { ...options.lock, policy: { ...original,
    min_minutes_between_items: 0,
    limits: { ...original.limits, max_prs_per_night: 1, max_merges_per_night: 1, max_diff_lines: 80 },
    classes: { ...original.classes, sonar_fixes: { ...original.classes.sonar_fixes, enabled: false },
      dependency_bumps: { ...original.classes.dependency_bumps, enabled: true, allow: ['patch', 'minor'] } },
  } };
  options.recoverDependencies = true;
  options.scoutWindow = Number.MAX_SAFE_INTEGER;
  const changes = dependencyChanges();
  const first = { ...dependency, id: 'dep-first' };
  const second = { ...dependency, id: 'dep-second' };
  let discoveries = 0;
  const edits: string[] = [];
  const choices: string[][] = [];
  let oversized = false;
  services.docker.audit = async () => { discoveries++; return [first, second]; };
  services.git.file = async (_, path) => changes.find(change => change.path === path)!.before!;
  services.git.diff = async () => changes;
  services.tirion.edit = async (_, item) => {
    edits.push(item.id);
    oversized = item.id === first.id;
    return changes[0]!.after!;
  };
  services.docker.refresh = async () => changes[1]!.after! + (oversized ? '\n'.repeat(100) : '');
  options.model = modelFor((role, actions) => {
    if (role === 'scout') choices.push([...actions]);
    return actions[0]!;
  });
  return { ...setup, changes, first, second, edits, choices, discoveries: () => discoveries };
}

function saved(options: Options) {
  const journal = new Journal(options.directory, options.runId, options.lock.hash);
  try { return journal.load<State>()!; } finally { journal.close(); }
}

test('pre-publication refusal continues through normal Scout and preserves both receipts on one merge', async t => {
  const { options, calls, edits, choices, discoveries, first, second } = recovery(t);
  const result = await runCrew(options);
  assert.deepEqual(result.map(r => [r.item.id, r.verdict, r.reason]), [
    [first.id, 'refused', 'DIFF_TOO_LARGE'], [second.id, 'merged', undefined],
  ]);
  assert.equal(result[0]!.head, undefined);
  assert.equal(result[0]!.pr, undefined);
  assert.equal(result[0]!.attempts.length, 1);
  assert.ok(result[1]!.merged);
  assert.deepEqual(edits, [first.id, second.id]);
  assert.deepEqual(choices, [[first.id, second.id]]);
  assert.equal(result[1]?.decisions?.find(d => d.role === 'scout')?.source, 'constraint');
  assert.equal(discoveries(), 1);
  assert.equal(calls.pulls, 1);
  assert.equal(calls.merges, 1);
  for (const receipt of result) {
    assert.deepEqual(JSON.parse(readFileSync(join(options.directory, options.runId, receipt.item.id + '-' + shaA + '.json'), 'utf8')), receipt);
  }
  assert.deepEqual(await runCrew(options), result);
  assert.equal(calls.merges, 1);
  assert.equal(discoveries(), 1);
});

test('Scout may choose a different eligible item first without a seeded selection', async t => {
  const { options, first, second, calls, edits } = recovery(t);
  options.model = modelFor((role, actions) => role === 'scout' ? actions.at(-1)! : actions[0]!);
  assert.deepEqual((await runCrew(options)).map(r => r.item.id), [second.id]);
  assert.deepEqual(edits, [second.id]);
  assert.notEqual(first.id, second.id);
  assert.equal(calls.merges, 1);
});

test('refusal exhaustion skips duplicate IDs, never retries refused items, and ends without rediscovery', async t => {
  const { options, services, edits, first, second, calls } = recovery(t);
  let audits = 0;
  services.docker.audit = async () => { audits++; return [first, first, second]; };
  services.docker.refresh = async () => '{}\n'.repeat(100);
  const result = await runCrew(options);
  assert.deepEqual(result.map(r => r.reason), ['DIFF_TOO_LARGE', 'DIFF_TOO_LARGE']);
  assert.deepEqual(edits, [first.id, second.id]);
  assert.equal(audits, 1);
  assert.equal(calls.refs + calls.pulls + calls.merges, 0);
  assert.deepEqual(saved(options).queue, []);
  assert.equal(saved(options).finished, true);
});

test('empty recovery queue ends without a candidate or publication', async t => {
  const { options, services, calls, edits } = recovery(t);
  services.docker.audit = async () => [];
  assert.deepEqual(await runCrew(options), []);
  assert.deepEqual(edits, []);
  assert.equal(calls.pulls + calls.merges, 0);
});

test('triage policy refusals can continue but are never retried', async t => {
  const { options, services, first, second, edits } = recovery(t);
  services.docker.audit = async () => [{ ...first, wanted: '2.0.0' }, second];
  const result = await runCrew(options);
  assert.deepEqual(result.map(r => r.verdict), ['refused', 'merged']);
  assert.equal(result[0]!.reason, 'REFUSED_BY_TRIAGE');
  assert.equal(result[0]!.attempts.length, 0);
  assert.deepEqual(edits, [second.id]);
});

test('a second Scout model turn sees the remaining pool after a lockfile refusal', async t => {
  const { options, services, first, second, changes, calls } = recovery(t);
  const last = { ...second, id:'dep-last' };
  services.docker.audit = async () => [first, second, last];
  const seen: string[][] = [];
  options.model = modelFor((role, actions) => {
    if (role !== 'scout') return actions[0]!;
    seen.push([...actions]);
    return seen.length === 1 ? first.id : last.id;
  });
  let count = 0;
  services.docker.refresh = async () => {
    const lock = JSON.parse(changes[1]!.after!);
    if (++count === 1) lock.packages['node_modules/' + first.name].dependencies = {helper:'^1.0.0'};
    return JSON.stringify(lock, null, 2);
  };
  const results = await runCrew(options);
  assert.deepEqual(seen, [[first.id, second.id, last.id], [second.id, last.id]]);
  assert.equal(results[0]?.lockConflict, 'DEPENDENCY_REQUIREMENTS_CHANGED');
  assert.equal(results[1]?.item.id, last.id);
  assert.equal(results[1]?.verdict, 'merged');
  assert.equal(calls.merges, 1);
});

test('failures, deferrals, other refusals and published refusals stop before another item', async t => {
  for (const cause of ['build', 'gate', 'defer', 'hold', 'worker', 'suppression', 'published', 'revert']) {
    const { options, services, changes, first, second, edits, calls, discoveries } = recovery(t);
    services.tirion.edit = async (_, item) => { edits.push(item.id); return changes[0]!.after!; };
    services.docker.refresh = async () => changes[1]!.after!;
    if (cause === 'build') services.docker.test = async () => { throw new Error('BUILD_FAILED'); };
    if (cause === 'gate' || cause === 'revert') services.sonar.gate = async (target, head) => ({
      head, status: cause === 'gate' || typeof target === 'string' ? 'ERROR' : 'OK', newIssues: 0,
    });
    if (cause === 'defer') options.model = modelFor((role, actions) => role === 'triage' ? 'defer' : actions[0]!);
    if (cause === 'hold') options.model = modelFor((role, actions) => role === 'merger' ? 'hold' : actions[0]!);
    if (cause === 'worker') services.tirion.edit = async (_, item) => { edits.push(item.id); throw new Error('fixture worker failed'); };
    if (cause === 'suppression') services.docker.refresh = async () => changes[1]!.after! + '\nNOSONAR';
    if (cause === 'published') services.git.diff = async () => [
      changes[0]!, { ...changes[1]!, after: changes[1]!.after! + '\n'.repeat(100) },
    ];
    const result = await runCrew(options);
    assert.equal(result.length, 1, cause);
    assert.equal(result[0]!.item.id, first.id);
    assert.ok(!edits.includes(second.id));
    assert.equal(discoveries(), 1);
    assert.equal(calls.merges, cause === 'revert' ? 1 : 0);
    if (cause === 'published') {
      assert.equal(result[0]!.reason, 'DIFF_TOO_LARGE');
      assert.equal(result[0]!.head, shaB);
    }
    if (cause === 'gate') assert.ok(result[0]!.pr);
    if (cause === 'revert') assert.equal(result[0]!.verdict, 'reverted');
  }
});

test('service errors abort and resume preserves the original refusal without rediscovery', async t => {
  const { options, services, first, second, calls, discoveries } = recovery(t);
  const prepare = services.git.prepare;
  services.git.prepare = async () => { throw new Error('fixture preparation failed'); };
  await assert.rejects(runCrew(options), /fixture preparation failed/);
  const state = saved(options);
  assert.equal(state.receipts.length, 1);
  assert.equal(state.receipts[0]!.item.id, first.id);
  assert.equal(state.active!.receipt.item.id, second.id);
  assert.equal(calls.pulls + calls.merges, 0);
  services.git.prepare = prepare;
  const result = await runCrew(options);
  assert.deepEqual(result.map(r => r.verdict), ['refused', 'merged']);
  assert.deepEqual(result[0], state.receipts[0]);
  assert.equal(discoveries(), 1);
  assert.equal(calls.merges, 1);
});

test('base drift after refusal aborts before another selection or discovery', async t => {
  const { options, remote, edits, first, discoveries, calls } = recovery(t);
  options.model = modelFor((role, actions) => {
    if (role === 'reporter') remote.base = shaB;
    return actions[0]!;
  });
  await assert.rejects(runCrew(options), /Target changed/);
  assert.deepEqual(edits, [first.id]);
  assert.equal(saved(options).receipts[0]!.verdict, 'refused');
  assert.equal(discoveries(), 1);
  assert.equal(calls.pulls + calls.merges, 0);
});

test('base drift during discovery cannot refresh the recovery baseline', async t => {
  const { options, services, remote, first, second, edits } = recovery(t);
  services.docker.audit = async () => { remote.base = shaB; return [first, second]; };
  await assert.rejects(runCrew(options), /Target changed/);
  assert.equal(saved(options).base, shaA);
  assert.deepEqual(edits, []);
});

test('incompatible recovery configurations are rejected before discovery', async t => {
  for (const cause of ['maxItems', 'overnight', 'level', 'prs', 'merges', 'source', 'disabled']) {
    const { options, discoveries } = recovery(t);
    const policy = JSON.parse(JSON.stringify(options.lock.policy));
    options.lock = { ...options.lock, policy };
    if (cause === 'maxItems') options.maxItems = 1;
    if (cause === 'overnight') options.overnight = { until: 1, intervalMs: 1, now: () => 0, sleep: async () => {} };
    if (cause === 'level') policy.trust_level = 1;
    if (cause === 'prs') policy.limits.max_prs_per_night = 2;
    if (cause === 'merges') policy.limits.max_merges_per_night = 2;
    if (cause === 'source') policy.classes.sonar_fixes.enabled = true;
    if (cause === 'disabled') policy.classes.dependency_bumps.enabled = false;
    await assert.rejects(runCrew(options), /Incompatible refusal recovery/);
    assert.equal(discoveries(), 0);
  }
});
