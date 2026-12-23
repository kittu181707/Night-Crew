import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Receipt, State } from '../src/crew/contracts.js';
import { Journal } from '../src/state/journal.js';
import { parseRunLog } from '../src/state/run-log.js';
import type { KillState } from './kill-worker.js';
import { dependency, dependencyChanges, shaA, shaB } from './policy-fixtures.js';

const runId = 'plug';
const hash = 'f'.repeat(64);

function demo(message: string): void {
  if (process.env.NIGHT_CREW_DEMO === '1') console.log('[plug demo] ' + message);
}

function writeCounts(state: KillState): string {
  const { fixes, refs, pulls, merges } = state.calls;
  return `Fixer=${fixes} branch=${refs} PR=${pulls} merge=${merges}`;
}

async function within<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Kill-test child timed out')), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function worker(directory: string, mode: 'kill' | 'resume') {
  // Do not inherit the test runner's execArgv or invoke a TypeScript loader.
  const child = spawn(process.execPath, [fileURLToPath(new URL('./kill-worker.js', import.meta.url)), directory, mode], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  demo(`Spawned child PID=${child.pid ?? 'unavailable'} mode=${mode} item=${dependency.id}`);
  let output = '';
  let killed = false;
  let messageError: unknown;
  assert.ok(child.stdout);
  assert.ok(child.stderr);
  child.stdout.on('data', (chunk: Buffer) => { output = (output + chunk.toString()).slice(-16000); });
  child.stderr.on('data', (chunk: Buffer) => { output = (output + chunk.toString()).slice(-16000); });
  child.on('message', (message: unknown) => {
    try {
      assert.deepEqual(message, { event: 'published' });
      assert.equal(mode, 'kill');
      assert.equal(killed, false, 'Only one publication barrier is permitted');
      demo(`IPC publication barrier reached: PID=${child.pid} item=${dependency.id} stage=verifier; local branch ref persisted, response still pending`);
      killed = child.kill('SIGKILL');
      assert.ok(killed, 'The parent must successfully request an actual process kill');
      demo(`Real SIGKILL requested: PID=${child.pid} item=${dependency.id} stage=verifier`);
    } catch (error) {
      messageError = error;
      child.kill('SIGKILL');
    }
  });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  let result: Awaited<typeof closed>;
  try {
    result = await within(closed, 20000);
  } finally {
    // Wait for process termination before inspecting SQLite or deleting files (Windows).
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await within(closed, 5000);
    }
  }
  if (messageError) throw messageError;
  if (mode === 'kill') {
    assert.ok(killed, 'Child must reach the persisted-publication IPC barrier: ' + output);
    // Windows forcefully terminates the child but may report an exit code, not a signal.
    if (process.platform === 'win32') assert.notEqual(result.code, 0, output);
    else assert.equal(result.signal, 'SIGKILL', output);
  } else {
    assert.equal(killed, false);
    assert.equal(result.signal, null, output);
    assert.equal(result.code, 0, output);
  }
  demo(`Exit confirmed: PID=${child.pid} mode=${mode} item=${dependency.id} code=${result.code} signal=${result.signal}`);
}

function journalState(directory: string): State {
  const journal = new Journal(directory, runId, hash);
  try {
    const state = journal.load<State>();
    assert.ok(state);
    return state;
  } finally {
    journal.close();
  }
}

function remoteState(directory: string): KillState {
  return JSON.parse(readFileSync(join(directory, 'remote.json'), 'utf8')) as KillState;
}

function resultReceipts(directory: string): Receipt[] {
  return JSON.parse(readFileSync(join(directory, 'result.json'), 'utf8')) as Receipt[];
}

const eventsAt = (directory: string) => parseRunLog(readFileSync(join(directory, runId + '.jsonl'), 'utf8'));

test('real Omega Level 2 resumes a SIGKILL during Verifier publication without duplicate work', { timeout: 90000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'crew-kill-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  demo('Real Omega workflow + persisted checkpoint; external services (GitHub, SonarQube, Tirion, sandbox and model) are local simulations. No live service writes.');
  await worker(directory, 'kill');
  const interrupted = journalState(directory);
  assert.ok(interrupted.checkpoint, 'A real Omega checkpoint must survive the process kill');
  assert.notEqual(interrupted.finished, true);
  assert.deepEqual(interrupted.active?.proposal, dependencyChanges());
  assert.equal(interrupted.active?.receipt.head, shaB);
  assert.equal(interrupted.active?.receipt.base, shaA);
  assert.equal(interrupted.active?.receipt.verdict, undefined);
  assert.equal(interrupted.active?.receipt.pr, undefined);
  assert.equal(interrupted.active?.receipt.tests, undefined);
  assert.equal(interrupted.selected?.verifier, 'verify');
  assert.equal(interrupted.receipts.length, 0);
  const before = remoteState(directory);
  assert.equal(before.remote.head, shaB);
  assert.equal(before.remote.pull, undefined);
  assert.deepEqual(before.calls, { fixes: 1, prepares: 1, refs: 1, pulls: 0, merges: 0, reverts: 0, tests: 0 });
  assert.deepEqual(before.decisions, { triage: 1, fixer: 1, verifier: 1 });
  const interruptedEvents = eventsAt(directory);
  assert.equal(interruptedEvents.at(-1)?.agent, 'verifier');
  assert.equal(interruptedEvents.at(-1)?.event, 'started');
  assert.equal(interruptedEvents.filter(e => e.agent === 'verifier' && e.event === 'completed').length, 0);
  assert.equal(interrupted.active?.receipt.item.id, dependency.id);
  const interruptedEvent = interruptedEvents.at(-1)!;
  demo(`Interruption checked: item=${interrupted.active?.receipt.item.id} agent=${interruptedEvent.agent} stage=${interruptedEvent.stage} event=${interruptedEvent.event}; Omega checkpoint present, unfinished`);
  demo(`Before restart, checked simulated writes: ${writeCounts(before)}`);
  demo(`Restarting from saved Omega checkpoint: same item=${interrupted.active?.receipt.item.id}; Verifier has not completed`);

  await worker(directory, 'resume');
  const receipts = resultReceipts(directory);
  assert.equal(receipts.length, 1);
  const receipt = receipts[0]!;
  assert.equal(receipt.verdict, 'merged');
  assert.equal(receipt.item.id, dependency.id);
  assert.equal(receipt.head, shaB);
  assert.equal(receipt.attempts.length, 1);
  assert.equal(receipt.attempts[0]?.result, 'pass');
  assert.notEqual(receipt.author?.id, receipt.verifier?.id);
  assert.equal(receipt.gate?.head, shaB);
  assert.equal(receipt.gate?.status, 'OK');
  assert.equal(receipt.tests?.after.failed, 0);
  assert.equal(receipt.postMerge?.head, receipt.merged);
  assert.equal(receipt.postMerge?.status, 'OK');
  assert.ok(receipt.ended);
  for (const role of ['scout', 'triage', 'fixer', 'verifier', 'merger', 'reporter']) {
    assert.equal(receipt.decisions?.filter(d => d.role === role).length, 1, role + ' decision must not repeat');
  }
  const completedRemote = remoteState(directory);
  assert.deepEqual(completedRemote.calls, { fixes: 1, prepares: 1, refs: 1, pulls: 1, merges: 1, reverts: 0, tests: 2 });
  // A single scout candidate is constrained, so it must not call the model at all.
  assert.deepEqual(completedRemote.decisions, { triage: 1, fixer: 1, verifier: 1, merger: 1, reporter: 1 });
  assert.equal(completedRemote.remote.pull?.state, 'closed');
  assert.equal(completedRemote.remote.pull?.merge_commit_sha, receipt.merged);
  assert.equal(completedRemote.remote.base, receipt.merged);
  const completed = journalState(directory);
  assert.equal(completed.finished, true);
  assert.deepEqual(completed.receipts, receipts);
  assert.deepEqual(completed.usage, { prs: 1, merges: 1 });
  const receiptNames = readdirSync(join(directory, runId)).filter(name => name.endsWith('.json'));
  assert.deepEqual(receiptNames, [dependency.id + '-' + shaA + '.json']);
  const receiptPath = join(directory, runId, receiptNames[0]!);
  const savedReceipt = readFileSync(receiptPath, 'utf8');
  assert.deepEqual(JSON.parse(savedReceipt), receipt);
  const logPath = join(directory, runId + '.jsonl');
  const savedLog = readFileSync(logPath, 'utf8');
  const events = eventsAt(directory);
  const runs = events.filter(e => e.agent === 'system' && e.stage === 'run');
  assert.deepEqual(runs.map(e => e.event), ['started', 'resumed', 'completed']);
  assert.equal(events.filter(e => e.agent === 'verifier' && e.event === 'completed').length, 1);
  demo(`Resume checked: item=${receipt.item.id} verdict=${receipt.verdict}; run events=${runs.map(e => e.event).join(' -> ')}; Verifier completions=${events.filter(e => e.agent === 'verifier' && e.event === 'completed').length}`);
  demo(`Checked simulated writes before -> after: ${writeCounts(before)} -> ${writeCounts(completedRemote)}`);

  // A second fresh process opens the same finished journal and must do no work.
  demo(`Second restart: item=${receipt.item.id} stage=finished; checking no-op against saved state, receipt and log`);
  await worker(directory, 'resume');
  assert.deepEqual(resultReceipts(directory), receipts);
  const secondRemote = remoteState(directory);
  assert.deepEqual(secondRemote, completedRemote);
  assert.deepEqual(journalState(directory), completed);
  assert.deepEqual(readdirSync(join(directory, runId)).filter(name => name.endsWith('.json')), receiptNames);
  assert.equal(readFileSync(receiptPath, 'utf8'), savedReceipt);
  assert.equal(readFileSync(logPath, 'utf8'), savedLog, 'No duplicate terminal run or resume event after completion');
  demo(`Second no-op confirmed: item=${receipt.item.id} stage=finished; checked simulated writes ${writeCounts(completedRemote)} -> ${writeCounts(secondRemote)}; full remote state, journal, receipts and log unchanged`);
});
