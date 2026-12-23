import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter, once } from 'node:events';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';
import { setImmediate } from 'node:timers';
import { append, confirmBoundary, drive, instrumentDrill, journalRow, jsonLines, validateBoundary,
  validateCompletion, validatePins, validateWrites } from '../scripts/drill-support.js';

// No credentials, model calls or remote actions in this suite.
const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const merged = 'c'.repeat(40);
const branchFor = () => 'nightcrew/' + 'd'.repeat(32);
function fixture() {
  const policy = { target: { repo: 'owner/fork', base_branch: 'main' }, trust_level: 2,
    limits: { max_prs_per_night: 1, max_merges_per_night: 1 },
    classes: { dependency_bumps: { enabled: true }, sonar_fixes: { enabled: false } } };
  const lock = { policy, hash: 'f'.repeat(64), assertUnchanged() {} };
  const pins = { runId: 'trial-unit', policyHash: lock.hash, target: policy.target, base, mode: 'recover-dependencies' };
  const boundary = { event: 'published', branch: branchFor(), head, base, itemId: 'dep-unit', prAbsent: true };
  const receipt = { item: { id: boundary.itemId, class: 'dependency_bumps' }, base, head, policyHash: lock.hash };
  const row = { hash: lock.hash, state: { base, usage: { prs: 0, merges: 0 }, checkpoint: { phase: 'running' },
    selected: { verifier: 'verify' }, active: { receipt, proposal: [{ path: 'package.json' }] }, receipts: [] } };
  const events = ['prepare', 'publish'].flatMap(op => [
    { event: 'drill_write_requested', op, branch: boundary.branch, head },
    { event: 'drill_write_completed', op },
  ]);
  return { lock, pins, boundary, row, events };
}
function completed() {
  const f = fixture();
  const r = f.row.state.active.receipt;
  Object.assign(r, { attempts: [{ result: 'pass' }], verdict: 'merged', ended: '2026-12-21T00:00:00.000Z', pr: 1, merged,
    tests: {}, diff: {}, author: { id: 'fixer' }, verifier: { id: 'verifier' },
    gate: { head, status: 'OK' }, postMerge: { head: merged, status: 'OK' } });
  f.row.state = { ...f.row.state, finished: true, active: undefined, receipts: [r], usage: { prs: 1, merges: 1 } };
  f.events.push({ event: 'dependency_choices', base, available: [r.item.id] },
    { event: 'drill_write_requested', op: 'open' }, { event: 'drill_write_completed', op: 'open', pr: 1 },
    { event: 'drill_write_requested', op: 'merge', pr: 1, head }, { event: 'drill_write_completed', op: 'merge', sha: merged },
    { event: 'tree_and_parent', sha: merged, parent: base, treeSource: head, match: true },
    { event: 'trial_completed', success: true });
  return f;
}
const gate = (sha, value) => ({ ok: value?.head === sha && value.status === 'OK' });

test('remote boundary requires a matching live head, no PR and no cross-base open item', async () => {
  const f = fixture();
  const remote = () => ({ base: async () => base, head: async () => head,
    find: async () => undefined, hasOpenItem: async () => false });
  await confirmBoundary(remote(), f.pins, f.boundary);
  for (const [method, value] of [['base', merged], ['head', undefined], ['head', merged],
    ['find', { number: 1 }], ['hasOpenItem', true]]) {
    await assert.rejects(confirmBoundary({ ...remote(), [method]: async () => value }, f.pins, f.boundary));
  }
});

test('immutable inputs and exact interrupted journal are required', () => {
  const f = fixture();
  validatePins(f.pins, f.pins.runId, f.lock);
  validateBoundary(f.row, f.pins, f.boundary, branchFor);
  validateWrites(f.events);
  for (const change of [
    f => { f.pins.policyHash = '0'.repeat(64); },
    f => { f.pins.mode = 'promote-dependencies'; },
    f => { f.pins.package = 'supplied'; },
    f => { f.lock.policy.limits.max_prs_per_night = 2; },
    f => { f.lock.assertUnchanged = () => { throw new Error('changed'); }; },
  ]) {
    const bad = fixture(); change(bad);
    assert.throws(() => validatePins(bad.pins, bad.pins.runId, bad.lock));
  }
  for (const change of [
    f => { f.row.hash = 'wrong'; },
    f => { f.row.state.base = merged; },
    f => { f.row.state.finished = true; },
    f => { f.row.state.promotions = []; },
    f => { f.row.state.active.receipt.pr = 1; },
    f => { f.row.state.active.receipt.tests = {}; },
    f => { f.row.state.active.proposal = undefined; },
    f => { f.row.state.receipts.push({ verdict: 'failed' }); },
    f => { f.boundary.prAbsent = false; },
    f => { f.boundary.head = merged; },
    f => { f.row.state.usage.prs = 1; },
  ]) {
    const bad = fixture(); change(bad);
    assert.throws(() => validateBoundary(bad.row, bad.pins, bad.boundary, branchFor));
  }
});

test('success requires unique writes, a finished journal and actual postmerge evidence', () => {
  const f = completed();
  assert.equal(validateCompletion(f.row, f.pins, f.boundary, f.events, gate).merged, merged);
  for (const change of [
    f => { f.events.push(f.events[0]); },
    f => { f.events.find(e => e.event === 'dependency_choices').available = []; },
    f => { f.row.state.receipts[0].attempts = []; },
    f => { f.events = f.events.filter(e => e.op !== 'publish'); },
    f => { f.events.push({ op: 'revert' }); },
    f => { f.events.find(e => e.event === 'tree_and_parent').match = false; },
    f => { f.row.state.receipts[0].postMerge.status = 'ERROR'; },
    f => { f.row.state.receipts[0].postMerge.head = head; },
    f => { f.row.state.receipts[0].promotion = {}; },
    f => { f.row.state.finished = false; },
    f => { f.events.find(e => e.op === 'merge' && e.sha).sha = head; },
    f => { f.events.find(e => e.event === 'trial_completed').success = false; },
  ]) {
    const bad = completed(); change(bad);
    assert.throws(() => validateCompletion(bad.row, bad.pins, bad.boundary, bad.events, gate));
  }
});

function fakeStart(f, options = {}) {
  const children = [];
  return { children, start(phase, boundary) {
    if (phase === 'resume') assert.deepEqual(boundary, f.boundary);
    const child = new EventEmitter();
    child.pid = children.length + 100;
    child.kills = [];
    child.kill = signal => {
      child.kills.push(signal);
      process.nextTick(() => child.emit('exit', options.windows ? 1 : null, options.windows ? null : signal));
      return true;
    };
    children.push(child);
    process.nextTick(() => {
      if (phase === 'fresh' && !options.early) child.emit('message', f.boundary);
      else if (phase === 'resume' && options.duplicate) child.emit('message', f.boundary);
      else child.emit('exit', options.badExit ? 1 : 0, null);
    });
    return child;
  } };
}

test('parent waits for actual SIGKILL exit before starting a new process with the same boundary', async () => {
  for (const windows of [false, true]) {
    const f = fixture();
    const fake = fakeStart(f, { windows });
    const events = [];
    let inspections = 0;
    const boundary = await drive({ ...fake, platform: windows ? 'win32' : 'linux',
      inspect: async b => { assert.deepEqual(b, f.boundary); inspections++; }, record: e => events.push(e) });
    assert.deepEqual(boundary, f.boundary);
    assert.equal(inspections, 2);
    assert.equal(fake.children.length, 2);
    assert.deepEqual(fake.children.map(c => c.kills), [['SIGKILL'], []]);
    assert.deepEqual(events.map(e => e.event), ['kill_requested', 'child_exit', 'child_exit']);
    assert.equal(events[1].phase, 'fresh');
    assert.equal(events[2].phase, 'resume');
    assert.notEqual(events[1].pid, events[2].pid);
  }
});

test('exit without close still drains trailing stream evidence before resume', { timeout: 2000 }, async () => {
  const f = fixture();
  const fake = fakeStart(f, { windows: true });
  const output = [];
  const events = [];
  const boundary = await drive({ platform: 'win32', drainTimeoutMs: 500,
    start(phase, boundary) {
      if (phase === 'resume') assert.deepEqual(output, ['fresh stdout', 'fresh stderr']);
      const child = fake.start(phase, boundary);
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdout.on('data', chunk => output.push(chunk.toString()));
      child.stderr.on('data', chunk => output.push(chunk.toString()));
      child.once('exit', () => setImmediate(() => {
        child.stdout.end(phase + ' stdout');
        child.stderr.end(phase + ' stderr');
      }));
      return child;
    }, inspect: async () => {}, record: event => events.push(event) });
  assert.deepEqual(boundary, f.boundary);
  assert.deepEqual(output, ['fresh stdout', 'fresh stderr', 'resume stdout', 'resume stderr']);
  assert.deepEqual(events.map(e => e.event), ['kill_requested', 'child_exit', 'child_exit']);
});

test('stream drain deadline preserves exit evidence and refuses to resume', { timeout: 2000 }, async () => {
  const f = fixture();
  const fake = fakeStart(f, { windows: true });
  const events = [];
  await assert.rejects(drive({ platform: 'win32', drainTimeoutMs: 20,
    start(phase, boundary) {
      const child = fake.start(phase, boundary);
      child.stderr = new PassThrough();
      return child;
    }, inspect: async () => {}, record: event => events.push(event) }), /streams did not drain/);
  assert.equal(fake.children.length, 1, 'Never resume with incomplete stream evidence');
  assert.ok(fake.children[0].stderr.destroyed);
  assert.deepEqual(events.map(e => e.event), ['kill_requested', 'child_exit', 'stream_drain_timeout']);
  assert.equal(events[1].code, 1);
});

test('early exits, missing remote proof, resumed barriers and failed resumes cannot succeed', async () => {
  for (const options of [{ early: true }, { duplicate: true }, { badExit: true }, { noProof: true }]) {
    const f = fixture();
    const fake = fakeStart(f, options);
    await assert.rejects(drive({ ...fake, platform: 'linux', record() {}, inspect: async () => {
      if (options.noProof) throw new Error('PR exists or branch missing');
    } }));
    if (options.early || options.noProof) assert.equal(fake.children.length, 1, 'Never resume an unproved boundary');
  }
});

test('append-only write intent prevents repeated or ambiguous adapter writes', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'drill-unit-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'trace.jsonl');
  const f = fixture();
  let calls = 0;
  const git = { base: async () => base, prepare: async () => { calls++; return head; },
    publish: async () => {}, open: async () => ({ number: 1 }), merge: async () => merged, revert: async () => merged };
  instrumentDrill({ pins: f.pins, phase: 'fresh' }, git, f.lock, e => append(file, e), file);
  await assert.rejects(git.open(f.boundary.branch, f.boundary.itemId), /PR before recovery/);
  await git.prepare();
  const before = readFileSync(file);
  await assert.rejects(git.prepare(), /Repeated write/);
  assert.equal(calls, 1);
  assert.ok(readFileSync(file).subarray(0, before.length).equals(before));
  assert.equal(jsonLines(file).length, 2);
  const resumed = { ...git };
  instrumentDrill({ pins: f.pins, phase: 'resume', boundary: f.boundary }, resumed, f.lock, e => append(file, e), file);
  await assert.rejects(resumed.publish(), /Resume repeated publication/);
  assert.equal(await journalRow(directory, 'trial-unused'), undefined, 'Read-only lookup never creates a journal');
});

test('drill restrictions never block rollback or replace adapter safety checks', async () => {
  for (const phase of ['fresh', 'resume']) {
    const f = fixture();
    let calls = 0;
    let denied = false;
    const failure = new Error('Adapter refused unsafe rollback');
    const git = Object.fromEntries(['prepare', 'publish', 'open', 'merge'].map(op => [op, async () => {}]));
    git.revert = async (...args) => {
      calls++;
      assert.deepEqual(args, [merged, base, head]);
      if (denied) throw failure;
      return head;
    };
    const events = [];
    instrumentDrill({ pins: f.pins, phase }, git, f.lock, e => events.push(e), 'unused');
    f.lock.assertUnchanged = () => { throw new Error('Policy changed'); };
    f.lock.policy.limits.max_merges_per_night = 0;
    assert.equal(await git.revert(merged, base, head), head);
    denied = true;
    await assert.rejects(git.revert(merged, base, head), error => error === failure);
    assert.equal(calls, 2);
    assert.equal(events.filter(e => e.event === 'drill_write_completed').length, 1);
    assert.throws(() => validateWrites(events, true));
  }
});

test('IPC permits natural success, stops orphaned children and holds publication before tests', { timeout: 15000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'drill-ipc-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const f = fixture();
  mkdirSync(join(directory, f.pins.runId));
  writeFileSync(join(directory, f.pins.runId, 'drill-inputs.pin'), JSON.stringify(f.pins));
  for (const mode of ['success', 'disconnect-before-config', 'publication']) {
    const script = `
      import process from 'node:process';
      import { receiveDrill, instrumentDrill } from ${JSON.stringify(new URL('../scripts/drill-support.js', import.meta.url).href)};
      const lock = ${JSON.stringify(f.lock)};
      lock.assertUnchanged = () => {};
      process.send({ event: 'ready' });
      const config = await receiveDrill(${JSON.stringify(f.pins.runId)}, 'recover-dependencies', lock, ${JSON.stringify(directory)});
      if (${JSON.stringify(mode)} === 'publication') {
        config.readState = async () => (${JSON.stringify(f.row)});
        const git = { base: async () => ${JSON.stringify(base)}, head: async () => ${JSON.stringify(head)},
          find: async () => undefined, prepare: async () => {}, publish: async () => {},
          open: async () => {}, merge: async () => {}, revert: async () => {} };
        instrumentDrill(config, git, lock, () => {}, ${JSON.stringify(join(directory, 'trace.jsonl'))});
        await git.publish(${JSON.stringify(f.boundary.branch)}, ${JSON.stringify(head)});
        process.send({ event: 'tests_started' });
      }
    `;
    const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
      env: { NIGHTCREW_DRILL: '1' }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
    child.stderr.resume();
    const exited = once(child, 'exit');
    const nextMessage = async () => {
      const controller = new globalThis.AbortController();
      try {
        return await Promise.race([
          once(child, 'message', { signal: controller.signal }),
          exited.then(([code, signal]) => {
            throw new Error(`Child exited before IPC message: ${code}/${signal}`);
          }),
        ]);
      } finally { controller.abort(); }
    };
    const messages = [];
    child.on('message', message => messages.push(message));
    assert.deepEqual((await nextMessage())[0], { event: 'ready' });
    if (mode === 'disconnect-before-config') child.disconnect();
    else {
      const published = mode === 'publication' ? nextMessage() : undefined;
      child.send({ event: 'drill_start', phase: 'fresh', pins: f.pins });
      if (published) {
        assert.deepEqual((await published)[0], f.boundary);
        assert.equal(child.exitCode, null);
        child.disconnect();
      }
    }
    assert.deepEqual(await exited, [mode === 'success' ? 0 : 1, null]);
    assert.ok(!messages.some(message => message.event === 'tests_started'));
  }
});
