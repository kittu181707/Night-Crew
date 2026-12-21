import { runDueOmegaDurableTaskSchedules } from '@future-agi/omega-core';
import type { Policy } from '../policy/loader.js';

const minimum = 6 * 3600000;
const day = 24 * 3600000;
function minutes(clock: string) {
  return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
}

export function windowFor(schedule: Policy['schedule'], start: string) {
  const date = new Date(start);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:00[+-]\d\d:\d\d$/.test(start) || !Number.isFinite(date.getTime())) {
    throw new Error('Supply an ISO start with seconds 00 and an explicit offset');
  }
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone: schedule.timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', timeZoneName: 'longOffset',
  });
  const local = (at: Date) => {
    const p = Object.fromEntries(format.formatToParts(at).map(part => [part.type, part.value]));
    const offset = p.timeZoneName!.slice(3) || '+00:00';
    return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute + ':00' + offset;
  };
  const from = schedule.window.slice(0, 5);
  const to = schedule.window.slice(6);
  const duration = ((minutes(to) - minutes(from) + 1440) % 1440) * 60000;
  const end = new Date(date.getTime() + duration);
  if (duration < minimum || start !== local(date) || start.slice(11, 16) !== from
    || local(end).slice(11, 16) !== to) throw new Error('Invalid or short policy window');
  return { start: date.toISOString(), end: end.toISOString() };
}

export async function dispatchNight(
  schedule: Policy['schedule'], start: string,
  launch: (runId: string, end: string) => Promise<void>, now = new Date()
) {
  const window = windowFor(schedule, start);
  const due = Date.parse(window.start);
  if (now.getTime() < due || Date.parse(window.end) - now.getTime() < minimum) {
    throw new Error('Outside the launch window');
  }
  // One epoch for this explicitly selected night. The SQLite journal deduplicates its run ID.
  let queued = false;
  await runDueOmegaDurableTaskSchedules({
    schedules: [{
      scheduleId: 'night-crew', taskId: 'maintenance', cadence: 'daily',
      lastRunAt: new Date(due - day).toISOString(),
    }],
    now: now.toISOString(),
    queue: {
      async queueDueTask() {
        await launch('night-' + due, window.end);
        queued = true;
        return true;
      },
    },
  });
  if (!queued) throw new Error('Omega did not dispatch the scheduled run');
}
