import assert from 'node:assert/strict';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadPolicy } from '../dist/src/policy/loader.js';
import { verifyGate, verifyIdentity, verifyTestCounts } from '../dist/src/policy/check.js';
import { GitHub, branchFor } from '../dist/src/adapters/github.js';
import { forkTransport } from '../dist/src/adapters/gh.js';
import { append, confirmBoundary, drive, journalRow, jsonLines, validateBoundary, validateCompletion, validatePins,
  validateWrites } from './drill-support.js';

// node --env-file=.env scripts/drill.js trial-<fresh-id>
// Uses the existing policies/trials/<id>.yml unchanged. Never accepts a package or resume flag.
const [runId, extra] = process.argv.slice(2);
assert.ok(/^trial-[a-z0-9-]{1,36}$/.test(runId ?? '') && extra === undefined, 'Supply one fresh trial ID');
const directory = 'runs';
const path = join(directory, runId);
const log = join(directory, runId + '.jsonl');
const lock = loadPolicy(join('policies', 'trials', runId + '.yml'));
assert.ok(!existsSync(path) && !existsSync(log) && !(await journalRow(directory, runId)), 'Use a fresh run ID');
// Boolean checks keep assertion diagnostics from including environment values.
assert.ok(Boolean(process.env.FORK_OWNER) && process.env.FORK_OWNER === lock.policy.target.repo.split('/')[0],
  'Fork owner configuration required');
assert.ok(Boolean(process.env.SONAR_TOKEN && lock.policy.target.sonar_project_key), 'Sonar configuration required');
const git = new GitHub(lock, process.env.FORK_OWNER, '', forkTransport(lock));
const pins = { runId, policyHash: lock.hash, target: lock.policy.target,
  base: await git.base(), mode: 'recover-dependencies' };
validatePins(pins, runId, lock);
mkdirSync(path, { recursive: false });
writeFileSync(join(path, 'drill-inputs.pin'), JSON.stringify(pins, null, 2) + '\n', { flag: 'wx', flush: true });
const record = data => append(join(path, 'drill.jsonl'), data);
const trace = () => jsonLines(join(path, 'trace.jsonl'));
let preserved;
function snapshot() {
  const files = new Map();
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    assert.ok(entry.isFile(), 'Unexpected evidence entry');
    files.set(join(path, entry.name), readFileSync(join(path, entry.name)));
  }
  files.set(log, readFileSync(log));
  return files;
}
function checkPreserved() {
  if (!preserved) return;
  for (const [file, before] of preserved) {
    assert.ok(readFileSync(file).subarray(0, before.length).equals(before), 'Evidence was truncated or replaced');
  }
}
async function inspect(boundary) {
  validatePins(pins, runId, lock);
  assert.deepEqual(JSON.parse(readFileSync(join(path, 'drill-inputs.pin'), 'utf8')), pins);
  validateBoundary(await journalRow(directory, runId), pins, boundary, branchFor);
  validateWrites(trace());
  await confirmBoundary(git, pins, boundary);
  record({ event: 'boundary_confirmed', boundary });
  checkPreserved();
  preserved = snapshot();
}
record({ event: 'drill_started', pins, kind: 'externally killed supervised drill, not unattended evidence' });
try {
  const boundary = await drive({ record, inspect, start(phase, boundary) {
    validatePins(pins, runId, lock);
    const child = spawn(process.execPath, ['scripts/supervised.js', runId, 'recover-dependencies'], {
      env: { ...process.env, NIGHTCREW_DRILL: '1' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    child.stdout.on('data', chunk => appendFileSync(join(path, phase + '-stdout.log'), chunk, { flush: true }));
    child.stderr.on('data', chunk => appendFileSync(join(path, phase + '-stderr.log'), chunk, { flush: true }));
    child.once('spawn', () => {
      record({ event: 'child_started', phase, pid: child.pid });
      child.send({ event: 'drill_start', phase, pins, ...(boundary ? { boundary } : {}) }, error => {
        if (error) { record({ event: 'ipc_failed', phase }); child.kill('SIGKILL'); }
      });
    });
    return child;
  } });
  checkPreserved();
  validatePins(pins, runId, lock);
  assert.deepEqual(JSON.parse(readFileSync(join(path, 'drill-inputs.pin'), 'utf8')), pins);
  const receipt = validateCompletion(await journalRow(directory, runId), pins, boundary, trace(), verifyGate);
  assert.ok(verifyIdentity(receipt.author, receipt.verifier).ok);
  assert.ok(verifyTestCounts(receipt.tests.before, receipt.tests.after).ok);
  assert.deepEqual(JSON.parse(readFileSync(join(path, receipt.item.id + '-' + pins.base + '.json'), 'utf8')), receipt);
  const pr = await git.find(boundary.branch);
  assert.ok(pr?.state === 'closed' && pr.merged_at && pr.number === receipt.pr
    && pr.head.sha === boundary.head && pr.base.sha === pins.base && pr.merge_commit_sha === receipt.merged);
  assert.equal(await git.head(boundary.branch), boundary.head);
  assert.equal(await git.base(), receipt.merged);
  assert.ok(await git.matches(receipt.merged, pins.base, boundary.head));
  lock.assertUnchanged();
  record({ event: 'drill_completed', success: true, pr: receipt.pr, merged: receipt.merged,
    postMerge: receipt.postMerge });
  process.stdout.write('Drill verified: one external kill, one branch publication, one PR, one squash; post-merge gate OK.\n');
} catch {
  record({ event: 'drill_failed', success: false });
  process.stderr.write('Drill failed closed; preserve and inspect all run evidence. This ID cannot be retried.\n');
  process.exitCode = 1;
}
