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
