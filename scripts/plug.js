import { URL } from 'node:url';
import assert from 'node:assert/strict';
import { parsePolicy } from '../dist/src/policy/loader.js';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { parseEnv } from 'node:util';
import { parseRunLog } from '../dist/src/state/run-log.js';

const example = parseEnv(readFileSync(new URL('../.env.example', import.meta.url), 'utf8'));
const repo = process.argv[2] || example.DEMO_REPO;
const runId = 'plug-' + randomBytes(8).toString('hex');
parsePolicy(JSON.stringify({ target: { repo } }));
const directory = join('runs', runId);
const log = () => readFileSync(directory + '.jsonl', 'utf8');
const command = 'scripts/review.js';
function start(interrupt) {
  const job = fork(command, [], { windowsHide: true, timeout: 900000 });
  job.send({ repo, runId, interrupt });
  return job;
}
const child = start(true);
let interrupted;
child.once('message', ({ stage, itemId }) => {
  if (stage !== 'verify') return;
  interrupted = itemId;
  process.stdout.write('Stopping the verifier at ' + itemId + '\n');
  child.kill('SIGKILL');
});
const [code] = await once(child, 'exit');
assert.ok(interrupted && code !== 0, 'No interruption observed. Check Docker and choose a repository with outdated npm packages.');
const before = log();
assert.equal(parseRunLog(before).at(-1)?.stage, 'verify');
async function restart() {
  const [status] = await once(start(false), 'exit');
  assert.equal(status, 0, 'Review failed during restart');
}
await restart();
const after = log();
assert.ok(after.startsWith(before));
const events = parseRunLog(after);
const resume = events.findIndex(event => event.event === 'resumed');
assert.ok(resume > 0);
assert.equal(events[resume + 1]?.itemId, interrupted);
assert.equal(events[resume + 1]?.stage, 'verify');
assert.equal(events.filter(e => e.stage === 'scout' && e.event === 'completed').length, 1);
assert.equal(events.filter(e => e.itemId === interrupted && e.stage === 'triage' && e.event === 'started').length, 1);
assert.equal(events.at(-1)?.event, 'completed');
const receipts = () => readdirSync(directory).filter(path => path.endsWith('.json') && path !== 'measurements.json')
  .sort().map(file => readFileSync(join(directory, file), 'utf8'));
const saved = receipts();
assert.ok(saved.length > 0);
for (const receipt of saved) {
  const data = JSON.parse(receipt);
  assert.ok(!data.pr && !data.merged && !data.head && data.attempts.length === 0);
}
await restart();
assert.equal(log(), after);
assert.deepEqual(receipts(), saved);
process.stdout.write('Verified process termination, verifier resume and an unchanged second restart. Level 0 only.\n');
