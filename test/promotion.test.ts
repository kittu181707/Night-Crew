import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { branchFor } from '../src/adapters/github.js';
import type { Options, State } from '../src/crew/contracts.js';
import { runCrew } from '../src/crew/run.js';
import { Journal } from '../src/state/journal.js';
import { fixture, modelFor } from './crew-fixture.js';
import { counts, dependency, dependencyChanges, shaA, shaB, sonar, source } from './policy-fixtures.js';

function promotion(t: TestContext) {
  const setup = fixture(t, 2);
  const { options, services, remote, calls } = setup;
  const policy = options.lock.policy;
  options.lock = { ...options.lock, policy: { ...policy, min_minutes_between_items: 0,
    limits: { ...policy.limits, max_prs_per_night: 1, max_merges_per_night: 1, max_diff_lines: 80 } } };
  options.maxItems = 1;
  options.promotions = [{ item: { ...dependency }, base: shaA, head: shaB, pr: 17, sourceRun: 'prior-level-one' }];
  const name = branchFor(dependency.id, shaA);
  const repo = { full_name: policy.target.repo };
  remote.head = shaB;
  remote.pull = { number: 17, state: 'open', merged_at: null, merge_commit_sha: null,
    head: { ref: name, sha: shaB, repo }, base: { ref: policy.target.base_branch, sha: shaA, repo } };
  const changes = dependencyChanges();
  let refreshes = 0;
  const tested: string[] = [];
  const gates: (number | string)[] = [];
  services.docker.audit = async () => [{ ...dependency }];
  services.sonar.scout = async () => [];
  services.git.file = async (_, path) => changes.find(change => change.path === path)!.before!;
  services.tirion.edit = async () => { calls.fixes++; return changes[0]!.after!; };
  services.docker.refresh = async () => { refreshes++; return changes[1]!.after!; };
  services.git.diff = async () => changes.toReversed();
  services.git.prepare = async () => { assert.fail('promotion must not prepare'); };
  services.git.publish = async () => { assert.fail('promotion must not publish'); };
  services.git.open = async () => { assert.fail('promotion must not open'); };
  services.docker.test = async (_, sha) => { tested.push(sha); return counts; };
  services.sonar.gate = async (target, head) => { gates.push(target); return { head, status: 'OK', newIssues: 0 }; };
  return { ...setup, changes, tested, gates, refreshes: () => refreshes };
}

function saved(options: Options) {
  const journal = new Journal(options.directory, options.runId, options.lock.hash);
  try { return journal.load<State>()!; } finally { journal.close(); }
}

test('promotion regenerates and verifies an existing dependency PR with zero new publications', async t => {
  const { options, calls, tested, gates, refreshes } = promotion(t);
  const [receipt] = await runCrew(options);
  assert.equal(receipt?.verdict, 'merged');
  assert.equal(receipt?.pr, 17);
  assert.equal(receipt?.url, 'https://github.com/' + options.lock.policy.target.repo + '/pull/17');
  assert.deepEqual(receipt?.promotion, options.promotions![0]);
  assert.deepEqual(tested, [shaA, shaB]);
  assert.deepEqual(gates, [17, 17, options.lock.policy.target.base_branch]);
  assert.equal(calls.fixes, 1);
  assert.equal(refreshes(), 1);
  assert.equal(calls.refs + calls.pulls, 0);
  assert.equal(calls.merges, 1);
  assert.notEqual(receipt?.author?.id, receipt?.verifier?.id);
  assert.deepEqual(saved(options).usage, { prs: 1, merges: 1 });
  assert.deepEqual(await runCrew(options), [receipt]);
  assert.equal(calls.merges, 1);
});

test('triage fails closed on changed branches, PR pins, scope, source and missing approvals', async t => {
  for (const cause of ['branch', 'missing-branch', 'number', 'closed', 'base', 'head', 'ref', 'repo', 'scope', 'source', 'none', 'ambiguous']) {
    const { options, services, remote, calls, tested } = promotion(t);
    if (cause === 'branch') remote.head = 'e'.repeat(40);
    if (cause === 'missing-branch') delete remote.head;
    if (cause === 'number') remote.pull!.number++;
    if (cause === 'closed') remote.pull!.state = 'closed';
    if (cause === 'base') remote.pull!.base.sha = shaB;
    if (cause === 'head') remote.pull!.head.sha = shaA;
    if (cause === 'ref') remote.pull!.head.ref = 'other';
    if (cause === 'repo') remote.pull!.head.repo = { full_name: 'other/repo' };
    if (cause === 'scope') services.docker.audit = async () => [{ ...dependency, name: 'other' }];
    if (cause === 'source') {
      services.docker.audit = async () => [];
      services.sonar.scout = async () => [sonar];
      services.git.file = async () => source.before!;
    }
    if (cause === 'none') options.promotions = [];
    if (cause === 'ambiguous') options.promotions = [options.promotions![0]!, options.promotions![0]!];
    const [receipt] = await runCrew(options);
    assert.equal(receipt?.verdict, 'refused', cause);
    assert.equal(calls.fixes + calls.refs + calls.pulls + calls.merges, 0, cause);
    assert.deepEqual(tested, [], cause);
  }
});

test('an exact regenerated proposal and ordinary diff policy are both required', async t => {
  for (const cause of ['proposal', 'blocked', 'scope']) {
    const { options, services, changes, calls, tested } = promotion(t);
    if (cause === 'proposal') services.tirion.edit = async () => changes[0]!.after! + '\n';
    if (cause === 'blocked') services.git.diff = async () => [{ ...changes[0]!, path: '.github/workflow.yml' }];
    if (cause === 'scope') services.git.diff = async () => [changes[0]!];
    const [receipt] = await runCrew(options);
    assert.equal(receipt?.reason, cause === 'proposal' ? 'DUPLICATE_WORK' : cause === 'blocked' ? 'BLOCKED_PATH' : 'REFUSED_BY_TRIAGE');
    assert.equal(calls.merges + calls.pulls + calls.refs, 0);
    assert.deepEqual(tested, []);
  }
});

test('open rechecks the exact PR after Docker and gate failures still block merging', async t => {
  for (const cause of ['number', 'branch', 'missing', 'build', 'gate']) {
    const { options, services, remote, calls } = promotion(t);
    if (cause === 'gate') services.sonar.gate = async (_, head) => ({ head, status: 'ERROR', newIssues: 0 });
    services.docker.test = async (_, sha) => {
      if (cause === 'build') throw new Error('BUILD_FAILED');
      if (sha === shaB && cause === 'number') remote.pull!.number++;
      if (sha === shaB && cause === 'branch') remote.head = shaA;
      if (sha === shaB && cause === 'missing') delete remote.pull;
      return counts;
    };
    assert.equal((await runCrew(options))[0]?.verdict, 'failed', cause);
    assert.equal(calls.merges + calls.refs + calls.pulls, 0, cause);
  }
});

test('branch drift after triage or before merger never grants write authority', async t => {
  for (const stage of ['verifier', 'merger']) {
    const { options, remote, calls } = promotion(t);
    options.model = modelFor((role, actions) => {
      if (role === stage) remote.head = 'e'.repeat(40);
      return actions[0]!;
    });
    assert.equal((await runCrew(options))[0]?.reason, 'DUPLICATE_WORK');
    assert.equal(calls.merges + calls.refs + calls.pulls, 0);
  }
});

test('recovery rejects changed or removed promotion pins before resuming tools', async t => {
  for (const field of ['head', 'base', 'pr', 'sourceRun', 'item', 'removed']) {
    const { options, services, calls, changes } = promotion(t);
    let edits = 0;
    // A service interruption in verification leaves the job and its proposal durable.
    services.tirion.edit = async () => { edits++; return changes[0]!.after!; };
    services.git.diff = async () => { throw new Error('interrupted diff'); };
    await assert.rejects(runCrew(options), /interrupted diff/);
    const pin = options.promotions![0]!;
    if (field === 'removed') delete options.promotions;
    else options.promotions = [{ ...pin,
      ...(field === 'head' && { head: 'e'.repeat(40) }),
      ...(field === 'base' && { base: 'e'.repeat(40) }),
      ...(field === 'pr' && { pr: 18 }),
      ...(field === 'sourceRun' && { sourceRun: 'another-prior-run' }),
      ...(field === 'item' && { item: { ...dependency, wanted: '1.2.5' } }),
    }];
    await assert.rejects(runCrew(options), /Promotion pins changed/, field);
    assert.equal(edits, 1);
    assert.equal(calls.merges + calls.refs + calls.pulls, 0);
  }
});

test('unchanged promotion resumes a lost merge response without publishing or merging twice', async t => {
  const { options, services, calls } = promotion(t);
  const merge = services.git.merge;
  services.git.merge = async (...args) => { await merge(...args); throw new Error('lost merge response'); };
  await assert.rejects(runCrew(options), /lost merge response/);
  assert.equal((await runCrew(options))[0]?.verdict, 'merged');
  assert.equal(calls.merges, 1);
  assert.equal(calls.refs + calls.pulls, 0);
  assert.deepEqual(saved(options).usage, { prs: 1, merges: 1 });
});

test('promotion keeps the ordinary revert-on-red watch path', async t => {
  const { options, services, calls } = promotion(t);
  services.sonar.gate = async (target, head) => ({ head, status: typeof target === 'string' ? 'ERROR' : 'OK', newIssues: 0 });
  assert.equal((await runCrew(options))[0]?.verdict, 'reverted');
  assert.equal(calls.merges, 1);
  assert.equal(calls.reverts, 1);
  assert.equal(calls.refs + calls.pulls, 0);
});

test('incompatible promotion options and invalid provenance fail before discovery', async t => {
  for (const cause of ['level', 'maxItems', 'prs', 'merges', 'overnight', 'recovery', 'sourceRun', 'self', 'source']) {
    const { options, services } = promotion(t);
    let audits = 0;
    services.docker.audit = async () => { audits++; return []; };
    const policy = options.lock.policy;
    if (cause === 'level') options.lock = { ...options.lock, policy: { ...policy, trust_level: 1 } };
    if (cause === 'maxItems') delete options.maxItems;
    if (cause === 'prs') options.lock = { ...options.lock, policy: { ...policy, limits: { ...policy.limits, max_prs_per_night: 2 } } };
    if (cause === 'merges') options.lock = { ...options.lock, policy: { ...policy, limits: { ...policy.limits, max_merges_per_night: 2 } } };
    if (cause === 'overnight') options.overnight = { until: 1, intervalMs: 1, now: () => 0, sleep: async () => {} };
    if (cause === 'recovery') options.recoverDependencies = true;
    const pin = options.promotions![0]!;
    if (cause === 'sourceRun') options.promotions = [{ ...pin, sourceRun: '' }];
    if (cause === 'self') options.promotions = [{ ...pin, sourceRun: options.runId }];
    if (cause === 'source') options.promotions = [{ ...pin, item: sonar }];
    await assert.rejects(runCrew(options), /Incompatible promotion options|Invalid promotion pin/, cause);
    assert.equal(audits, 0);
  }
});
