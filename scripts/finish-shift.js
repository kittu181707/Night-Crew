import process from 'node:process';
import { closeSync, fsyncSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateReport } from '../dist/src/report/generate.js';
import { notify } from './notify.js';

/** Render once per completion. Notification claims never prevent report regeneration. */
export async function finishShift(runId, env = process.env, {
  directory = 'runs', generate = generateReport, send = notify,
} = {}) {
  if (typeof runId !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/i.test(runId)) {
    return { status: 'INVALID_RUN_ID' };
  }
  let result;
  try {
    result = await generate(directory, runId);
  } catch {
    return { status: 'REPORT_FAILED' };
  }
  if (env.NIGHTCREW_NOTIFY !== '1' || typeof env.NIGHTCREW_WEBHOOK_URL !== 'string' ||
    !env.NIGHTCREW_WEBHOOK_URL.trim()) return { status: 'REPORT_READY' };

  // Outside the receipt directory and not JSON: report scans must never parse it.
  // Claim BEFORE delivery, retaining the claim even after errors or process death.
  // This guarantees at most one attempt, not guaranteed delivery after a crash.
  let descriptor;
  try {
    descriptor = openSync(join(directory, runId + '.notify-claimed'), 'wx', 0o600);
    try {
      writeFileSync(descriptor, 'claimed\n');
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
  } catch (error) {
    return { status: error?.code === 'EEXIST' ? 'NOTIFICATION_ALREADY_CLAIMED' : 'NOTIFICATION_MARKER_FAILED' };
  }
  try {
    // Do not log or forward the helper's status/error: only our bounded codes escape.
    await send(result.counts, { enabled: true, url: env.NIGHTCREW_WEBHOOK_URL });
    return { status: 'NOTIFICATION_ATTEMPTED' };
  } catch {
    return { status: 'NOTIFICATION_FAILED' };
  }
}
