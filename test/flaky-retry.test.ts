import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { diagnostics, TestsFailed } from '../src/adapters/results.js';
import { runCrew } from '../src/crew/run.js';
import type { Context, Receipt, State } from '../src/crew/contracts.js';
import { verify } from '../src/crew/steps.js';
import { fixture } from './crew-fixture.js';
import { counts, shaA, shaB, sonar } from './policy-fixtures.js';

const mocha = `  41 passing (2s)
  1 failing

  1) timing sensitive test:
     Error: Timeout of 2000ms exceeded. For async tests and hooks, ensure "done()" is called; if returning a Promise, ensure it resolves.
      at listOnTimeout (node:internal/timers:588:17)
`;
const failure = () => new TestsFailed(diagnostics(mocha, 'SONAR_TOKEN=private-secret'), 1);
const read = (path: string) => readFileSync(path, 'utf8');

for (const scope of ['baseline', 'candidate'] as const) {
  for (const retryPasses of [true, false]) {
    test(`${scope}: exactly one fresh retry; ${retryPasses ? 'pass remains visible' : 'both failures remain TESTS_FAILED'}`, async t => {
      const { options, services, calls } = fixture(t);
      const target = scope === 'baseline' ? shaA : shaB;
      const heads: string[] = [];
      let attempts = 0;
      services.docker.test = async (_, sha) => {
        heads.push(sha);
        if (sha !== target) return counts;
        if (++attempts === 1) throw failure();
        const db = new DatabaseSync(join(options.directory, '.nightcrew', 'journal.sqlite'), { readOnly: true });
        try {
          const row = db.prepare('SELECT state FROM runs WHERE run = ?').get('trial') as { state: string };
          const saved = JSON.parse(row.state) as State;
          const history = saved.active?.receipt.flaky_retry?.[0];
          assert.equal(history?.runs[0]?.result, 'TESTS_FAILED');
          assert.equal(history?.retryStarted, true);
          assert.ok(!row.state.includes('private-secret') && !row.state.includes('listOnTimeout'));
        } finally { db.close(); }
        if (!retryPasses) throw new TestsFailed(diagnostics('', 'TypeError: private-secret'), 2);
        return counts;
      };
      const [r] = await runCrew(options);
      assert.equal(attempts, 2);
      assert.deepEqual(heads, scope === 'baseline'
        ? retryPasses ? [shaA, shaA, shaB] : [shaA, shaA]
        : [shaA, shaB, shaB]);
      assert.equal(r?.verdict, retryPasses ? 'pr_open' : 'failed');
      if (!retryPasses) assert.equal(r?.reason, 'TESTS_FAILED');
      const history = r?.flaky_retry?.[0];
      assert.equal(history?.scope, scope);
      assert.equal(history?.runs.length, 2);
      assert.deepEqual(history?.runs[0], { result: 'TESTS_FAILED', failure: { testName: 'timing sensitive test', name: 'Error', message: 'Timeout of 2000ms exceeded.' }, diagnostics: diagnostics(mocha, 'SONAR_TOKEN=private-secret'), exitCode: 1 });
      assert.equal(history?.runs[1]?.result, retryPasses ? 'pass' : 'TESTS_FAILED');
      if (!retryPasses && history?.runs[1]?.result === 'TESTS_FAILED') assert.equal(history.runs[1].failure.name, 'TypeError');
      for (const file of ['index.html', `${sonar.id}-${shaA}.html`]) {
        const html = read(join(options.directory, 'trial', file));
        assert.match(html, /flaky_retry/);
        assert.match(html, /Timeout of 2000ms exceeded/);
        assert.match(html, /timing sensitive test/);
        assert.match(html, /Run 1/);
        assert.match(html, /Run 2/);
        assert.ok(!html.includes('private-secret') && !html.includes('listOnTimeout'));
      }
      assert.equal(calls.merges, 0);
      assert.equal(calls.pulls, retryPasses ? 1 : 0);
      await runCrew(options);
      assert.equal(attempts, 2);
    });
  }
}

test('cached baseline carries its retry history into the next receipt and report', async t => {
  const { options, services, remote } = fixture(t);
  services.sonar.scout = async () => [sonar, { ...sonar, id: 'sonar-fedcba9876543210' }];
  const heads = new Map<string, string>();
  const publish = services.git.publish;
  services.git.publish = async (name, sha) => { heads.set(name, sha); await publish(name, sha); };
  services.git.head = async name => heads.get(name);
  services.git.find = async name => remote.pull?.head.ref === name ? remote.pull : undefined;
  let baselineRuns = 0;
  services.docker.test = async (_, sha) => {
    if (sha === shaA && ++baselineRuns === 1) throw failure();
    return counts;
  };
  const results = await runCrew(options);
  assert.equal(baselineRuns, 2);
  assert.deepEqual(results.map(r => r.verdict), ['pr_open', 'pr_open']);
  assert.deepEqual(results[1]?.flaky_retry, results[0]?.flaky_retry);
  const html = read(join(options.directory, 'trial', `sonar-fedcba9876543210-${shaA}.html`));
  assert.match(html, /flaky_retry · baseline/);
  assert.match(html, /Timeout of 2000ms exceeded/);
});

test('an interrupted dispatched retry is never dispatched again on resume', async t => {
  const { options, services } = fixture(t);
  let suites = 0;
  services.docker.test = async () => { suites++; throw failure(); };
  const receipt: Receipt = { item: sonar, policyHash: options.lock.hash, base: shaA, head: shaB,
    pr: 1, started: new Date().toISOString(), attempts: [{ n: 1, strategy: 'test' }] };
  const state: State = { base: shaA, receipts: [], usage: { prs: 0, merges: 0 }, active: { receipt } };
  const ctx: Context = { ...options, state, record() {}, save() {
    if (receipt.flaky_retry?.[0]?.retryStarted) throw new Error('power loss');
  } };
  await assert.rejects(verify(ctx, state.active!, 'verify'), /power loss/);
  assert.equal(suites, 1);
  const resumed = JSON.parse(JSON.stringify(state)) as State;
  ctx.state = resumed;
  ctx.save = () => {};
  await verify(ctx, resumed.active!, 'verify');
  assert.equal(suites, 1);
  assert.equal(resumed.active?.receipt.reason, 'TESTS_FAILED');
  assert.equal(resumed.active?.receipt.flaky_retry?.[0]?.runs.length, 1);
});

test('build failures are not retried, including a build failure on the retry', async t => {
  for (const firstFailsTests of [false, true]) {
    const { options, services, calls } = fixture(t);
    let attempts = 0;
    services.docker.test = async () => {
      if (++attempts === 1 && firstFailsTests) throw failure();
      throw new Error('BUILD_FAILED');
    };
    const [r] = await runCrew(options);
    assert.equal(r?.reason, 'BUILD_FAILED');
    assert.equal(attempts, firstFailsTests ? 2 : 1);
    assert.equal(r?.flaky_retry?.[0]?.runs[1]?.result, firstFailsTests ? 'BUILD_FAILED' : undefined);
    assert.equal(calls.pulls + calls.merges, 0);
  }
});

test('a passing retry does not waive decreased test counts or merge safeguards', async t => {
  const { options, services, calls } = fixture(t, 2);
  let attempts = 0;
  services.docker.test = async (_, sha) => {
    if (sha === shaA) return counts;
    if (++attempts === 1) throw failure();
    return { ...counts, total: counts.total - 1 };
  };
  const [r] = await runCrew(options);
  assert.equal(r?.reason, 'TESTS_FAILED');
  assert.equal(r?.flaky_retry?.[0]?.runs[1]?.result, 'pass');
  assert.equal(calls.pulls + calls.merges, 0);
});
