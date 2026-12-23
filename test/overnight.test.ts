import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Options, State } from '../src/crew/contracts.js';
import { runCrew } from '../src/crew/run.js';
import { Journal } from '../src/state/journal.js';
import { parseRunLog } from '../src/state/run-log.js';
import { dependencyFixture, modelFor } from './crew-fixture.js';
import { dependency, dependencyChanges, shaA, shaB, sonar } from './policy-fixtures.js';

function scheduled(t: TestContext, until = 25) {
  const setup = dependencyFixture(t);
  let time = 0;
  const sleeps: number[] = [];
  setup.options.overnight = {
    until, intervalMs: 10, now: () => time,
    async sleep(ms) { sleeps.push(ms); time += ms; },
  };
  return { ...setup, sleeps, now: () => time, setTime: (value: number) => { time = value; } };
}

function events(options: Options) {
  return parseRunLog(readFileSync(join(options.directory, options.runId + '.jsonl'), 'utf8'));
}

function saved(options: Options) {
  const journal = new Journal(options.directory, options.runId, options.lock.hash);
  try { return journal.load<State>()!; } finally { journal.close(); }
}

function history(options: Options) {
  return readFileSync(join(options.directory, options.runId, 'observe.jsonl'), 'utf8')
    .trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

test('empty overnight watches use bounded waits and persist only real HEAD measurements', async (t) => {
  const setup = scheduled(t);
  const { options, services, remote, sleeps, now } = setup;
  let audits = 0;
  let scouts = 0;
  services.docker.audit = async () => { audits++; return []; };
  services.sonar.scout = async () => { scouts++; return []; };
  services.measure = async (sha) => ({ sha, at: new Date(now()).toISOString(), sonar: scouts, outdated: audits });
  options.overnight!.sleep = async (ms) => {
    sleeps.push(ms);
    setup.setTime(now() + ms);
    remote.base = shaB;
  };
  assert.deepEqual(await runCrew(options), []);
  assert.deepEqual(sleeps, [10, 10, 5]);
  assert.equal(audits, 3);
  assert.equal(scouts, 3);
  const samples = history(options);
  assert.deepEqual(samples.map(s => s.sha), [shaA, shaB, shaB, shaB]);
  assert.deepEqual(samples.map(s => s.at), [0, 10, 20, 25].map(ms => new Date(ms).toISOString()));
  assert.deepEqual(saved(options).observations, samples);
  assert.equal(events(options).filter(e => e.event === 'waiting').length, 3);
  assert.ok(events(options).every(e => e.agent === 'system'));
  assert.equal(events(options).at(-1)?.event, 'completed');
  assert.deepEqual(await runCrew(options), []);
  assert.deepEqual(sleeps, [10, 10, 5]);
});

test('same-HEAD rediscovery finds live work and never reprocesses completed IDs', async (t) => {
  const { options, services, calls, now, sleeps } = scheduled(t, 30);
  let audits = 0;
  let scouts = 0;
  services.docker.audit = async () => { audits++; return now() >= 10 ? [dependency] : []; };
  services.sonar.scout = async () => { scouts++; return []; };
  const receipts = await runCrew(options);
  assert.equal(receipts[0]?.verdict, 'merged');
  assert.equal(receipts.length, 1);
  assert.equal(calls.fixes, 1);
  assert.equal(calls.pulls, 1);
  assert.equal(calls.merges, 1);
  assert.ok(audits >= 3 && scouts >= 3);
  assert.deepEqual(sleeps, [10, 10, 10]);
  assert.deepEqual(saved(options).usage, { prs: 1, merges: 1 });
});

test('live audit refresh discovers new dependencies without a branch change', async (t) => {
  const { options, services, calls, now } = scheduled(t);
  services.sonar.scout = async () => [];
  services.docker.audit = async () => now() >= 10 ? [{ ...dependency, wanted: '2.0.0' }] : [];
  const receipts = await runCrew(options);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0]?.item.id, dependency.id);
  assert.equal(receipts[0]?.reason, 'REFUSED_BY_TRIAGE');
  assert.equal(calls.fixes + calls.pulls + calls.merges, 0);
});

test('measurement failures leave only actual successful samples in the journal and history', async (t) => {
  const { options, services, now } = scheduled(t);
  services.sonar.scout = async () => [];
  services.docker.audit = async () => [];
  services.measure = async sha => {
    if (now() > 0) throw new Error('measurement unavailable');
    return { sha, at: new Date(now()).toISOString(), sonar: null, outdated: null };
  };
  await assert.rejects(runCrew(options), /measurement unavailable/);
  assert.equal(history(options).length, 1);
  assert.deepEqual(saved(options).observations, history(options));
  assert.equal(saved(options).finished, undefined);
  assert.equal(events(options).at(-1)?.event, 'failed');
});

test('PR exhaustion preserves usage and records unstarted findings separately', async (t) => {
  const { options, services, remote, sleeps, now, setTime } = scheduled(t);
  const usage = { prs: options.lock.policy.limits.max_prs_per_night, merges: 1 };
  const journal = new Journal(options.directory, options.runId, options.lock.hash);
  journal.save<State>({ base: shaA, queue: [sonar], receipts: [], usage });
  journal.close();
  // The branch may already differ from the persisted item's base on restart.
  remote.base = shaB;
  services.sonar.scout = async () => { assert.fail('budget watch must not discover'); };
  services.docker.audit = async () => { assert.fail('budget watch must not audit'); };
  services.measure = async sha => ({ sha, at: new Date(now()).toISOString(), sonar: 2, outdated: null });
  options.overnight!.sleep = async ms => {
    sleeps.push(ms);
    setTime(now() + ms);
    remote.base = 'c'.repeat(40);
  };
  await runCrew(options);
  assert.deepEqual(sleeps, [10, 10, 5]);
  const remaining = JSON.parse(readFileSync(join(options.directory, options.runId, 'unstarted.txt'), 'utf8'));
  assert.deepEqual(remaining.unstarted, [sonar.id]);
  assert.deepEqual(history(options).map(s => s.sha), [shaB, ...Array<string>(3).fill('c'.repeat(40))]);
  assert.deepEqual(saved(options).usage, usage);
  assert.equal(saved(options).finished, true);
  assert.equal(events(options).at(-1)?.event, 'completed');
  await runCrew(options);
  assert.deepEqual(saved(options).usage, usage);
});

test('in-flight Level 2 work finishes safely beyond expiry without starting another item', async (t) => {
  const { options, services, calls, setTime, sleeps } = scheduled(t, 5);
  services.docker.audit = async () => [dependency, { ...dependency, id: 'later' }];
  services.tirion.edit = async () => { calls.fixes++; setTime(6); return dependencyChanges()[0]!.after!; };
  await runCrew(options);
  const state = saved(options);
  assert.equal(state.receipts[0]?.verdict, 'merged');
  assert.equal(state.receipts.length, 1);
  assert.equal(state.queue?.[0]?.id, 'later');
  assert.equal(calls.fixes, 1);
  assert.equal(calls.merges, 1);
  assert.deepEqual(sleeps, []);
  assert.equal(state.finished, true);
  assert.ok(events(options).some(e => e.agent === 'system' && e.event === 'completed'));
});

test('provider outages resume verifier or reporter checkpoints without repeated actions', async (t) => {
  for (const role of ['verifier', 'reporter']) {
    await t.test(role, async (t) => {
      const { options, calls, sleeps, now, setTime } = scheduled(t, 20);
      let unavailable = true;
      options.model = modelFor((agent, choices) => {
        if (agent === role && unavailable) throw new Error('private provider details');
        return choices[0]!;
      });
      options.overnight!.sleep = async ms => {
        sleeps.push(ms);
        setTime(now() + ms);
        unavailable = false;
      };
      assert.equal((await runCrew(options))[0]?.verdict, 'merged');
      assert.deepEqual(calls, { fixes: 1, refs: 1, pulls: 1, merges: 1, reverts: 0, tests: 2 });
      assert.deepEqual(sleeps, [10, 10]);
      const log = events(options);
      assert.ok(log.some(e => e.agent === 'system' && e.event === 'failed'));
      assert.ok(log.some(e => e.agent === 'system' && e.event === 'resumed'));
      assert.ok(!JSON.stringify(log).includes('private'));
    });
  }
});

test('an outage at expiry remains resumable and never reports false completion', async (t) => {
  const { options, calls, sleeps, now } = scheduled(t, 5);
  options.model = modelFor((role, choices) => {
    if (role === 'verifier') throw new Error('offline');
    return choices[0]!;
  });
  await assert.rejects(runCrew(options), /deadline.*unfinished/);
  const state = saved(options);
  assert.equal(state.finished, undefined);
  assert.deepEqual(state.active?.proposal, dependencyChanges());
  assert.deepEqual(state.checkpoint?.nextNodeIds, ['verifier']);
  assert.equal(calls.fixes, 1);
  assert.equal(calls.pulls, 0);
  assert.deepEqual(sleeps, [5]);
  assert.equal(now(), 5);
  assert.equal(events(options).at(-1)?.event, 'failed');
  options.model = modelFor((_, choices) => choices[0]!);
  options.overnight!.until = 15;
  assert.equal((await runCrew(options))[0]?.verdict, 'merged');
  assert.equal(calls.fixes, 1);
  assert.equal(calls.pulls, 1);
  assert.equal(calls.merges, 1);
});

test('tool failures are not mistaken for model outages', async (t) => {
  const { options, services, calls, sleeps } = scheduled(t);
  const publish = services.git.publish;
  services.git.publish = async (...args) => { await publish(...args); throw new Error('lost response'); };
  await assert.rejects(runCrew(options), /lost response/);
  assert.deepEqual(sleeps, []);
  assert.equal(events(options).at(-1)?.event, 'failed');
  services.git.publish = publish;
  assert.equal((await runCrew(options))[0]?.verdict, 'merged');
  assert.equal(calls.fixes, 1);
  assert.equal(calls.refs, 1);
  assert.equal(calls.pulls, 1);
});

test('deadline is checked again after discovery and before selecting a new item', async (t) => {
  const { options, services, calls, setTime } = scheduled(t, 5);
  services.sonar.scout = async () => { setTime(5); return [sonar]; };
  assert.deepEqual(await runCrew(options), []);
  assert.equal(calls.fixes + calls.refs + calls.pulls + calls.merges, 0);
  assert.equal(saved(options).active, undefined);
});

test('a model selection crossing the deadline cannot start its scout item', async (t) => {
  const { options, services, calls, setTime } = scheduled(t, 5);
  services.docker.audit = async () => [dependency, { ...dependency, id: 'later' }];
  options.model = modelFor((role, choices) => {
    if (role === 'scout') setTime(5);
    return choices[0]!;
  });
  await assert.rejects(runCrew(options), /deadline.*unfinished/);
  assert.equal(saved(options).active, undefined);
  assert.equal(calls.fixes, 0);
});

test('a single in-flight item can finish after expiry with a real final measurement', async (t) => {
  const { options, services, calls, setTime, now } = scheduled(t, 5);
  services.tirion.edit = async () => { calls.fixes++; setTime(6); return dependencyChanges()[0]!.after!; };
  services.measure = async sha => ({ sha, at: new Date(now()).toISOString(), sonar: 0, outdated: null });
  assert.equal((await runCrew(options))[0]?.verdict, 'merged');
  assert.equal(saved(options).finished, true);
  assert.deepEqual(history(options).map(s => s.at), [0, 6].map(ms => new Date(ms).toISOString()));
  assert.equal(history(options).at(-1)?.sha, 'c'.repeat(40));
});

test('post-merge safety checks and a real revert continue after the deadline', async (t) => {
  const { options, services, calls, setTime } = scheduled(t, 5);
  services.sonar.gate = async (target, head) => {
    if (target === 'main') setTime(6);
    return { head, status: target === 'main' ? 'ERROR' : 'OK', newIssues: 0 };
  };
  assert.equal((await runCrew(options))[0]?.verdict, 'reverted');
  assert.equal(calls.merges, 1);
  assert.equal(calls.reverts, 1);
  assert.equal(saved(options).finished, true);
});

test('a policy change during waiting fails closed instead of retrying', async (t) => {
  const { options, services, sleeps, now, setTime } = scheduled(t);
  let changed = false;
  options.lock = { ...options.lock, assertUnchanged() { if (changed) throw new Error('Policy changed'); } };
  services.sonar.scout = async () => [];
  services.docker.audit = async () => [];
  options.overnight!.sleep = async ms => { sleeps.push(ms); setTime(now() + ms); changed = true; };
  await assert.rejects(runCrew(options), /Policy changed/);
  assert.deepEqual(sleeps, [10]);
  assert.equal(saved(options).finished, undefined);
  assert.equal(events(options).at(-1)?.event, 'failed');
});

test('invalid clock configuration fails before starting a journal or invoking services', async (t) => {
  for (const [until, intervalMs] of [[NaN, 10], [10, 0], [10, -1], [Infinity, 1], [10, 0.5]]) {
    const { options } = scheduled(t);
    options.overnight = { until: until!, intervalMs: intervalMs!, now: () => 0, sleep: async () => {} };
    await assert.rejects(runCrew(options), /Invalid overnight/);
  }
  const { options } = scheduled(t);
  options.overnight!.now = () => NaN;
  await assert.rejects(runCrew(options), /Invalid overnight/);
});
