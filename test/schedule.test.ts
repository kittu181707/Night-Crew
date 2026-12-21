import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchNight, windowFor } from '../src/cli/schedule.js';

test('local window crosses midnight, respects the declared offset and requires six hours', () => {
  const schedule = { timezone: 'Asia/Kolkata', window: '22:15-04:45' };
  assert.deepEqual(windowFor(schedule, '2026-12-22T22:15:00+05:30'), {
    start:'2026-12-22T16:45:00.000Z', end:'2026-12-22T23:15:00.000Z',
  });
  for (const start of ['invalid', '2026-12-22T22:16:00+05:30', '2026-12-22T22:15:00+05:00']) {
    assert.throws(() => windowFor(schedule, start));
  }
  assert.throws(() => windowFor({ ...schedule, window:'22:15-02:15' }, '2026-12-22T22:15:00+05:30'));
});
test('Kolkata noon launch on Dec 22 and Dec 23 retains a real six-hour minimum', async () => {
  const schedule = { timezone: 'Asia/Kolkata', window: '12:00-18:30' };
  for (const day of ['22', '23']) {
    const start = `2026-12-${day}T12:00:00+05:30`;
    const end = `2026-12-${day}T13:00:00.000Z`;
    assert.deepEqual(windowFor(schedule, start), { start: `2026-12-${day}T06:30:00.000Z`, end });
    const launches: string[] = [];
    const launch = async (id: string, until: string) => {
      launches.push(id);
      assert.equal(until, end);
    };
    await dispatchNight(schedule, start, launch, new Date(start));
    await dispatchNight(schedule, start, launch, new Date(`2026-12-${day}T12:30:00+05:30`));
    assert.deepEqual(launches, Array<string>(2).fill('night-' + Date.parse(start)));
    await assert.rejects(dispatchNight(schedule, start, launch, new Date(Date.parse(start) - 1)), /Outside the launch window/);
    await assert.rejects(dispatchNight(schedule, start, launch, new Date(`2026-12-${day}T12:30:00.001+05:30`)), /Outside the launch window/);
    await assert.rejects(dispatchNight(schedule, start, launch, new Date(`2026-12-${day}T18:30:00+05:30`)), /Outside the launch window/);
    assert.equal(launches.length, 2);
  }
});

test('Omega binds one nightly run ID to every firing in the same window and rejects late or early launch', async () => {
  const schedule = { timezone:'UTC', window:'00:00-06:30' };
  const start = '2026-12-22T00:00:00+00:00';
  const calls: string[] = [];
  const run = (ms:number) => dispatchNight(schedule, start, async (id, end) => {
    calls.push(id);
    assert.equal(end, '2026-12-22T06:30:00.000Z');
  }, new Date(Date.parse(start) + ms));
  await assert.rejects(run(-1));
  await assert.rejects(run(1800001));
  await run(0);
  await run(120000);
  assert.deepEqual(calls, Array(2).fill('night-' + Date.parse(start)));
  await assert.rejects(dispatchNight(schedule, start, async () => { throw new Error('worker failed'); }, new Date(start)));
});
