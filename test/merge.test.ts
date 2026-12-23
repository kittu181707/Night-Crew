import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCrew } from '../src/crew/run.js';
import { dependencyFixture } from './crew-fixture.js';
import { dependency, shaA, shaB } from './policy-fixtures.js';

test('Level 2 saves evidence before merging the exact head, then checks the squash', async (t) => {
  const { options, calls, services } = dependencyFixture(t);
  const merge = services.git.merge;
  const heads: string[] = [];
  services.sonar.gate = async (_, head) => {
    heads.push(head);
    return { head, status: 'OK', newIssues: 0 };
  };
  services.git.merge = async (name, pull) => {
    const file = join(options.directory, options.runId, dependency.id + '-' + shaA + '.json');
    const approval = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(approval.gate.head, pull.head.sha);
    assert.equal(approval.tests.after.failed, 0);
    assert.equal(approval.verdict, 'pr_open');
    assert.notEqual(approval.author.id, approval.verifier.id);
    return merge(name, pull);
  };
  const [r] = await runCrew(options);
  assert.equal(r?.verdict, 'merged');
  assert.deepEqual(heads, [shaB, shaB, r!.merged]);
  assert.equal(calls.merges, 1);
});

test('a lost merge response is reconciled then an exact red result causes one revert', async (t) => {
  const { services, options, calls } = dependencyFixture(t);
  const merge = services.git.merge;
  services.git.merge = async (name, pr) => {
    await merge(name, pr);
    throw new Error('lost response');
  };
  services.sonar.gate = async (target, head) => ({ head, status: target === 'main' ? 'ERROR' : 'OK', newIssues: 0 });
  await assert.rejects(runCrew(options), /lost response/);
  const [r] = await runCrew(options);
  assert.equal(r?.verdict, 'reverted');
  assert.equal(r?.postMerge?.status, 'ERROR');
  assert.ok(r?.reverted);
  assert.equal(calls.merges, 1);
  assert.equal(calls.reverts, 1);
  assert.equal(calls.pulls, 1);
});

test('reverting survives lost responses and refuses to overwrite concurrent unrelated work', async (t) => {
  for (const unrelated of [true, false]) {
    const { services, options, calls } = dependencyFixture(t);
    const revert = services.git.revert;
    services.git.revert = async (...args) => {
      await revert(...args);
      throw new Error('lost revert');
    };
    services.sonar.gate = async (target, head) => ({ head, status: target === 'main' ? 'ERROR' : 'OK', newIssues: 0 });
    await assert.rejects(runCrew(options), /lost revert/);
    services.git.matches = async (at) => at === 'c'.repeat(40) || !unrelated;
    const [r] = await runCrew(options);
    assert.equal(r?.verdict, unrelated ? 'needs_human' : 'reverted');
    assert.equal(calls.merges, 1);
    assert.equal(calls.reverts, 1);
  }
});

test('fails closed on head drift, new PR issues, stale main, timeouts or an unexpected squash', async (t) => {
  for (const cause of ['head', 'new', 'timeout', 'stale', 'tree', 'unavailable']) {
    const { services, options, calls, remote } = dependencyFixture(t);
    let polls = 0;
    services.sonar.gate = async (target, head) => {
      polls++;
      if ((cause === 'timeout' && target === 'main') || (cause === 'unavailable' && polls === 2)) throw new Error();
      if (cause === 'stale' && target === 'main') return { head: shaB, status: 'ERROR', newIssues: 0 };
      if (cause === 'head' && remote.pull) remote.pull.head.sha = shaA;
      return { head, status: 'OK', newIssues: cause === 'new' && polls === 2 ? 1 : 0 };
    };
    if (cause === 'tree') services.git.matches = async () => false;
    const [r] = await runCrew(options);
    assert.equal(r?.verdict, calls.merges ? 'needs_human' : 'failed');
    assert.equal(calls.merges, ['head', 'new', 'unavailable'].includes(cause) ? 0 : 1);
    assert.equal(calls.reverts, 0);
  }
});
