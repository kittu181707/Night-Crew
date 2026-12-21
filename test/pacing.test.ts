import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCrew } from '../src/crew/run.js';
import type { Options, State } from '../src/crew/contracts.js';
import { Journal } from '../src/state/journal.js';
import { parseRunLog } from '../src/state/run-log.js';
import { fixture, modelFor } from './crew-fixture.js';
import { policy, shaA, shaB, sonar, source } from './policy-fixtures.js';

function paced(t: TestContext, until = 60001, level = 0) {
  const setup = fixture(t, level);
  setup.options.lock = { ...setup.options.lock, policy: policy({ trust_level: level, min_minutes_between_items: 1 }) };
  let time = 0;
  const sleeps: number[] = [];
  const starts: number[] = [];
  setup.options.overnight = {
    until, intervalMs: 10000, now: () => time,
    async sleep(ms) { sleeps.push(ms); time += ms; },
  };
  setup.options.model = modelFor((role, choices) => {
    if (role === 'triage') starts.push(time);
    return choices[0]!;
  });
  setup.services.sonar.scout = async () => [sonar, { ...sonar, id: 'next' }];
  setup.options.maxItems = 2;
  return { ...setup, sleeps, starts, now: () => time, setTime: (ms: number) => { time = ms; } };
}

function saved(options: Options) {
  const journal = new Journal(options.directory, options.runId, options.lock.hash);
  try { return journal.load<State>()!; } finally { journal.close(); }
}

function events(options: Options) {
  return parseRunLog(readFileSync(join(options.directory, options.runId + '.jsonl'), 'utf8'));
}

test('virtual pacing is start-to-start, never delays the first item, and counts time spent working', async (t) => {
  const { options, services, sleeps, starts, now, setTime } = paced(t, 150000);
  options.maxItems = 3;
  services.sonar.scout = async () => [sonar, { ...sonar, id: 'next' }, { ...sonar, id: 'last' }];
  const durations = [20000, 80000, 0];
  options.model = modelFor((role, choices) => {
    if (role === 'triage') starts.push(now());
    if (role === 'reporter') setTime(now() + durations.shift()!);
    return choices[0]!;
  });
  assert.equal((await runCrew(options)).length, 3);
  assert.deepEqual(starts, [0, 60000, 140000]);
  assert.equal(events(options).filter(e => e.reason === 'ITEM_PACING').length, 4);
  assert.deepEqual(sleeps, Array<number>(5).fill(10000));
  assert.equal(saved(options).lastItemStartedAt, 140000);
  assert.equal(events(options).filter(e => e.event === 'waiting').length, sleeps.length);
});

test('pacing stops exactly at the deadline without selecting queued work', async (t) => {
  const { options, starts, sleeps } = paced(t, 60000);
  assert.equal((await runCrew(options)).length, 1);
  assert.deepEqual(starts, [0]);
  assert.deepEqual(sleeps, Array<number>(6).fill(10000));
  assert.equal(saved(options).lastItemStartedAt, 0);
  assert.deepEqual(saved(options).queue?.map(item => item.id), ['next']);
  assert.equal(saved(options).finished, true);
});

test('a scout decision crossing the deadline after pacing cannot start another item', async (t) => {
  const { options, services, starts, now, setTime } = paced(t);
  services.sonar.scout = async () => [sonar, { ...sonar, id: 'next' }, { ...sonar, id: 'last' }];
  options.model = modelFor((role, choices) => {
    if (role === 'scout' && now() > 0) setTime(options.overnight!.until);
    if (role === 'triage') starts.push(now());
    return choices[0]!;
  });
  await assert.rejects(runCrew(options), /deadline.*unfinished/);
  assert.deepEqual(starts, [0]);
  assert.equal(saved(options).active, undefined);
  assert.equal(saved(options).lastItemStartedAt, 0);
});

test('zero pacing leaves back-to-back starts unchanged', async (t) => {
  const { options, starts, sleeps } = paced(t, 1);
  options.lock = { ...options.lock, policy: policy({ trust_level: 0 }) };
  assert.equal((await runCrew(options)).length, 2);
  assert.deepEqual(starts, [0, 0]);
  assert.deepEqual(sleeps, [1]);
});

test('pacing rechecks base and discards stale queued findings before rediscovery', async (t) => {
  const { options, services, remote, now, setTime, starts } = paced(t);
  services.sonar.scout = async () => remote.base === shaA ? [sonar, { ...sonar, id: 'stale' }] : [{ ...sonar, id: 'fresh' }];
  options.overnight!.sleep = async ms => { setTime(now() + ms); remote.base = shaB; };
  const receipts = await runCrew(options);
  assert.deepEqual(receipts.map(r => r.item.id), [sonar.id, 'fresh']);
  assert.deepEqual(receipts.map(r => r.base), [shaA, shaB]);
  assert.deepEqual(starts, [0, 60000]);
});

test('interrupted pacing persists the previous start and waits only the remainder after restart', async (t) => {
  const { options, starts, sleeps, now, setTime } = paced(t);
  const sleep = options.overnight!.sleep;
  options.overnight!.sleep = async ms => { setTime(now() + ms); throw new Error('interrupted wait'); };
  await assert.rejects(runCrew(options), /interrupted wait/);
  assert.equal(saved(options).lastItemStartedAt, 0);
  assert.equal(saved(options).active, undefined);
  options.overnight!.sleep = sleep;
  assert.equal((await runCrew(options)).length, 2);
  assert.deepEqual(starts, [0, 60000]);
  assert.deepEqual(sleeps, [...Array<number>(5).fill(10000), 1]);
});

test('item caps preserve queued work while overnight observation continues without more starts', async (t) => {
  const { options, starts, sleeps, services, now } = paced(t, 20000);
  options.maxItems = 1;
  const measured: number[] = [];
  services.measure = async sha => {
    measured.push(now());
    return { sha, at: new Date(now()).toISOString(), sonar: 0, outdated: 0 };
  };
  assert.equal((await runCrew(options)).length, 1);
  assert.deepEqual(starts, [0]);
  assert.deepEqual(sleeps, [10000, 10000]);
  assert.deepEqual(measured, [0, 10000, 20000]);
  assert.deepEqual(saved(options).queue?.map(item => item.id), ['next']);
});

test('empty discovery does not persist a fictitious item start', async (t) => {
  const { options, services, starts, sleeps } = paced(t, 1);
  services.sonar.scout = async () => [];
  assert.deepEqual(await runCrew(options), []);
  assert.equal(saved(options).lastItemStartedAt, undefined);
  assert.deepEqual(starts, []);
  assert.deepEqual(sleeps, [1]);
});

test('normal runs stop at the item cap without a pacing wait', async (t) => {
  const { options, starts } = paced(t);
  delete options.overnight;
  options.maxItems = 1;
  assert.equal((await runCrew(options)).length, 1);
  assert.deepEqual(starts, [0]);
  assert.equal(events(options).filter(e => e.event === 'waiting').length, 0);
  assert.deepEqual(saved(options).queue?.map(item => item.id), ['next']);
});

test('normal runs use the timer wait path when pacing is positive', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000000 });
  const { options, starts } = paced(t);
  delete options.overnight;
  options.model = modelFor((role, choices) => {
    if (role === 'triage') starts.push(Date.now());
    return choices[0]!;
  });
  const running = runCrew(options);
  // Drain the asynchronous roles without advancing the mocked wall clock.
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(starts, [1000000]);
  assert.equal(events(options).filter(e => e.event === 'waiting').length, 1);
  t.mock.timers.tick(59999);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(starts, [1000000]);
  t.mock.timers.tick(1);
  assert.equal((await running).length, 2);
  assert.deepEqual(starts, [1000000, 1060000]);
  assert.equal(saved(options).lastItemStartedAt, 1060000);
});

test('active retries and active checkpoint resumes are not paced or assigned a new start', async (t) => {
  const { options, services, now, setTime, sleeps } = paced(t, 60001, 1);
  options.maxItems = 1;
  const attempts: number[] = [];
  services.tirion.edit = async () => {
    attempts.push(now());
    if (attempts.length === 1) throw new Error('try another strategy');
    return source.after!;
  };
  const publish = services.git.publish;
  services.git.publish = async () => { throw new Error('interrupted publication'); };
  await assert.rejects(runCrew(options), /interrupted publication/);
  assert.deepEqual(attempts, [0, 0]);
  assert.deepEqual(sleeps, []);
  assert.equal(saved(options).lastItemStartedAt, 0);
  services.git.publish = publish;
  setTime(5000);
  options.overnight!.until = 5000;
  assert.equal((await runCrew(options))[0]?.verdict, 'pr_open');
  assert.deepEqual(attempts, [0, 0]);
  assert.deepEqual(sleeps, []);
  assert.equal(saved(options).lastItemStartedAt, 0);
});
