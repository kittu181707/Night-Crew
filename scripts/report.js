import { generateReport } from '../dist/src/report/generate.js';
import { notify } from './notify.js';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

/** Explicit CLI opt-in only. Generation succeeds independently of notification delivery. */
export async function report(args, env = process.env, generate = generateReport, send = notify, output = text => process.stdout.write(text)) {
  const [id, ...flags] = args;
  if (!id || id.startsWith('-') || flags.length > 1 || flags.some(flag => flag !== '--notify')) {
    throw new Error('Usage: npm run report -- <run-id> [--notify]');
  }
  const result = generate('runs', id);
  output(result.path + '\n');
  if (!flags.includes('--notify')) return { status: 'skipped' };
  const notification = await send(result.counts, { enabled: true, url: env.NIGHTCREW_WEBHOOK_URL });
  // The helper returns only fixed statuses, never URLs, repository data or remote text.
  output('Notification: ' + notification.status + '\n');
  return notification;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await report(process.argv.slice(2));
}
