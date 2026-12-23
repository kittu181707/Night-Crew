import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { fixture, modelFor } from './crew-fixture.js';
import { runCrew } from '../src/crew/run.js';
import { merge } from '../src/crew/merge.js';
import { turn } from '../src/crew/decisions.js';
import type { Context, Job } from '../src/crew/contracts.js';
import { sonarItemId } from '../src/adapters/sonar.js';
import { receiptPage } from '../src/receipts/view.js';
import { shaA, shaB, sonar } from './policy-fixtures.js';

function guardedFixture(t: TestContext, level = 2) {
  const f = fixture(t, level);
  const item = { ...sonar, id: sonarItemId('original-key') };
  f.services.sonar.scout = async () => [item];
  f.services.sonar.finding = async (_, pr, head) => ({ status: 'fixed', itemId: item.id,
    rule: item.rule, component: f.options.lock.policy.target.sonar_project_key + ':' + item.path,
    pr, head, revisionBefore: head, revisionAfter: head, resolution: 'FIXED' });
  return { ...f, item };
}

test('Sonar stays PR-only at both write trust levels, including restart', async t => {
  for (const level of [1, 2]) {
    const { options, services, calls } = guardedFixture(t, level);
    let findings = 0;
    const finding = services.sonar.finding!;
    services.sonar.finding = async (...args) => { findings++; return finding(...args); };
    const [r] = await runCrew(options);
    assert.equal(r?.verdict, 'pr_open');
    assert.equal(r.finding?.status, 'fixed');
    assert.equal(r.attempts[0]?.result, 'pass');
    assert.equal(calls.merges, 0);
    assert.equal(calls.pulls, 1);
    assert.equal(findings, 1);
    assert.equal(r.decisions?.some(d => d.role === 'merger'), false);
    assert.deepEqual(await runCrew(options), [r]);
    assert.equal(findings, 1);
    assert.equal(calls.merges, 0);
  }
});

test('unavailable or mismatched affirmative evidence leaves a green PR for a human', async t => {
  for (const cause of ['missing', 'throws', 'empty', 'id', 'rule', 'component', 'pr', 'head', 'before', 'after', 'resolution']) {
    const { options, services, calls } = guardedFixture(t);
    const finding = services.sonar.finding!;
    if (cause === 'missing') delete services.sonar.finding;
    else if (cause === 'throws') services.sonar.finding = async () => { throw new Error('private'); };
    else services.sonar.finding = async (...args) => {
      const e = await finding(...args);
      switch (cause) {
        case 'empty': delete e.resolution; return { ...e, status: 'unverified', reason: 'FINDING_NOT_RETURNED' };
        case 'id': return { ...e, itemId: sonarItemId('other') };
        case 'rule': return { ...e, rule: 'other' };
        case 'component': return { ...e, component: 'other:src/lib.js' };
        case 'pr': return { ...e, pr: 2 };
        case 'head': return { ...e, head: shaA };
        case 'before': return { ...e, revisionBefore: shaA };
        case 'after': return { ...e, revisionAfter: shaA };
        default: delete e.resolution; return e;
      }
    };
    const [r] = await runCrew(options);
    assert.equal(r?.verdict, 'needs_human', cause);
    assert.equal(r.reason, 'FINDING_UNVERIFIED');
    assert.equal(r.attempts.at(-1)?.result, 'FINDING_UNVERIFIED');
    assert.equal(r.gate?.status, 'OK');
    assert.equal(r.gate?.newIssues, 0);
    assert.equal(r.finding?.status, 'unverified');
    assert.ok(r.finding);
    assert.ok(r.finding.reason);
    assert.equal(calls.pulls, 1);
    assert.equal(calls.merges, 0);
    assert.equal(calls.fixes, 1);
    assert.doesNotMatch(JSON.stringify(r), /private/);
  }
});

test('actual gate failures keep GATE_FAILED and never request finding proof or merge', async t => {
  for (const cause of ['red', 'none', 'issues', 'stale', 'throws']) {
    const { options, services, calls } = guardedFixture(t);
    let findings = 0;
    services.sonar.finding = async () => { findings++; throw new Error('unexpected'); };
    services.sonar.gate = async (_, head) => {
      if (cause === 'throws') throw new Error('unavailable');
      return { head: cause === 'stale' ? shaA : head,
        status: cause === 'red' ? 'ERROR' : cause === 'none' ? 'NONE' : 'OK',
        newIssues: cause === 'issues' ? 1 : 0 };
    };
    const [r] = await runCrew(options);
    assert.equal(r?.reason, 'GATE_FAILED', cause);
    assert.equal(r.verdict, 'failed', cause);
    assert.equal(findings, 0, cause);
    assert.equal(calls.merges, 0, cause);
  }
});

test('even legacy or interrupted Sonar merge checkpoints cannot reach squash', async t => {
  const { options, item, calls } = guardedFixture(t);
  const job: Job = { merging: true, receipt: { item, base: shaA, head: shaB, pr: 1,
    policyHash: options.lock.hash, started: '', verdict: 'pr_open', attempts: [] } };
  const ctx: Context = { ...options, state: { base: shaA, receipts: [], usage: { prs: 1, merges: 0 }, active: job },
    save() {}, record() {} };
  assert.deepEqual((await turn(ctx, 'merger')).choices, ['skip']);
  await merge(ctx, job, 'merge');
  await merge(ctx, job, 'reconcile');
  assert.equal(calls.merges, 0);
  assert.equal(job.receipt.verdict, 'pr_open');
  assert.doesNotThrow(() => receiptPage(job.receipt, []));
});

test('dependency merge choices remain available and model holds have a real bounded reason', async t => {
  const { options, services, calls } = guardedFixture(t);
  const { dependency, dependencyChanges } = await import('./policy-fixtures.js');
  const changes = dependencyChanges();
  services.sonar.scout = async () => [];
  services.docker.audit = async () => [dependency];
  services.git.file = async (_, path) => changes.find(c => c.path === path)!.before!;
  services.tirion.edit = async () => changes[0]!.after!;
  services.docker.refresh = async () => changes[1]!.after!;
  services.git.diff = async () => changes;
  options.model = modelFor((role, choices) => role === 'merger' ? 'hold'
    : role === 'hold_reason' ? 'COMPATIBILITY_RISK' : choices[0]!);
  const [r] = await runCrew(options);
  assert.equal(r?.verdict, 'needs_human');
  assert.deepEqual(r.hold, { role: 'merger', source: 'model', reason: 'COMPATIBILITY_RISK' });
  assert.equal(r.decisions?.find(d => d.role === 'merger')?.reason, 'COMPATIBILITY_RISK');
  assert.equal(calls.merges, 0);
});
