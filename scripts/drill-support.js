import assert from 'node:assert/strict';
import { existsSync, readFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { setTimeout, clearTimeout } from 'node:timers';

export function jsonLines(file) {
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  assert.ok(text.endsWith('\n'), 'Incomplete evidence');
  return text.slice(0, -1).split('\n').map(line => JSON.parse(line));
}

export function append(file, data) {
  appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...data }) + '\n', { flush: true });
}

// Read without constructing Journal: that would take the writer lock or create a run.
export async function journalRow(directory, runId) {
  const file = join(directory, '.nightcrew', 'journal.sqlite');
  if (!existsSync(file)) return undefined;
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='runs'").get();
    if (!table) return undefined;
    const row = db.prepare('SELECT hash, state FROM runs WHERE run = ?').get(runId);
    return row && { hash: row.hash, state: row.state === null ? null : JSON.parse(row.state) };
  } finally { db.close(); }
}

export function validatePins(pins, runId, lock) {
  lock.assertUnchanged();
  assert.deepEqual(pins, { runId, policyHash: lock.hash, target: lock.policy.target,
    base: pins?.base, mode: 'recover-dependencies' });
  assert.match(pins.base, /^[a-f0-9]{40}$/);
  const p = lock.policy;
  assert.ok(p.trust_level === 2 && p.limits.max_prs_per_night === 1 && p.limits.max_merges_per_night === 1
    && p.classes.dependency_bumps.enabled && !p.classes.sonar_fixes.enabled, 'Drill requires a one-merge dependency policy');
}

function refusals(receipts) {
  assert.ok(receipts.every(r => r.verdict === 'refused' && !r.head && !r.pr && !r.merged && !r.reverted
    && ['REFUSED_BY_TRIAGE', 'DIFF_TOO_LARGE'].includes(r.reason)), 'Non-recoverable prior work');
}

export function validateBoundary(row, pins, boundary, branchFor) {
  assert.equal(row?.hash, pins.policyHash);
  const s = row.state;
  const r = s?.active?.receipt;
  assert.ok(r && s.checkpoint && !s.finished && !s.promotions && !r.promotion);
  assert.equal(s.base, pins.base);
  assert.deepEqual(s.usage, { prs: 0, merges: 0 });
  assert.equal(s.selected?.verifier, 'verify');
  refusals(s.receipts);
  assert.equal(r.policyHash, pins.policyHash);
  assert.equal(r.base, pins.base);
  assert.equal(r.item.class, 'dependency_bumps');
  assert.match(r.head, /^[a-f0-9]{40}$/);
  assert.ok(!r.pr && !r.verdict && !r.merged && !r.reverted && !r.tests && s.active.proposal);
  assert.deepEqual(boundary, { event: 'published', branch: branchFor(r.item.id, r.base),
    head: r.head, base: r.base, itemId: r.item.id, prAbsent: true });
  return r;
}

export async function confirmBoundary(git, pins, boundary) {
  assert.equal(await git.base(), pins.base, 'Pinned base moved');
  assert.equal(await git.head(boundary.branch), boundary.head, 'Boundary branch must exist');
  assert.equal(await git.find(boundary.branch), undefined, 'Boundary PR must be absent');
  assert.equal(await git.hasOpenItem(boundary.itemId), false, 'Cross-base work appeared');
}

export function validateWrites(events, complete = false) {
  for (const op of ['prepare', 'publish', 'open', 'merge']) {
    const wanted = complete || op === 'prepare' || op === 'publish' ? 1 : 0;
    for (const event of ['drill_write_requested', 'drill_write_completed']) {
      assert.equal(events.filter(e => e.event === event && e.op === op).length, wanted, 'Ambiguous ' + op);
    }
  }
  assert.ok(!events.some(e => e.op === 'revert'), 'Reverted drill cannot succeed');
}

export function validateCompletion(row, pins, boundary, events, verifyGate) {
  validateWrites(events, true);
  assert.equal(row?.hash, pins.policyHash);
  const s = row.state;
  assert.ok(s.finished && !s.active && !s.promotions);
  assert.deepEqual(s.usage, { prs: 1, merges: 1 });
  const r = s.receipts.at(-1);
  assert.ok(r && s.receipts.filter(r => r.verdict === 'merged').length === 1);
  refusals(s.receipts.slice(0, -1));
  assert.equal(r.item.id, boundary.itemId);
  assert.equal(r.policyHash, pins.policyHash);
  assert.equal(r.base, pins.base);
  assert.equal(r.head, boundary.head);
  assert.ok(r.verdict === 'merged' && r.ended && r.pr && r.merged && !r.reverted && !r.promotion);
  assert.ok(r.item.class === 'dependency_bumps' && r.attempts?.at(-1)?.result === 'pass');
  assert.ok(r.tests && r.diff && r.author && r.verifier && r.author.id !== r.verifier.id);
  const discoveries = events.filter(e => e.event === 'dependency_choices');
  assert.equal(discoveries.length, 1, 'Expected one fresh discovery');
  assert.equal(discoveries[0].base, pins.base);
  assert.ok(discoveries[0].available.includes(r.item.id), 'Merged item was not discovered');
  assert.ok(verifyGate(r.head, r.gate).ok && verifyGate(r.merged, r.postMerge).ok);
  const one = (op, event) => events.find(e => e.op === op && e.event === event);
  assert.equal(one('publish', 'drill_write_requested').branch, boundary.branch);
  assert.equal(one('publish', 'drill_write_requested').head, boundary.head);
  assert.equal(one('open', 'drill_write_completed').pr, r.pr);
  assert.equal(one('merge', 'drill_write_completed').sha, r.merged);
  assert.equal(one('merge', 'drill_write_requested').pr, r.pr);
  assert.equal(one('merge', 'drill_write_requested').head, r.head);
  assert.ok(events.some(e => e.event === 'tree_and_parent' && e.sha === r.merged && e.parent === r.base
    && e.treeSource === r.head && e.match === true));
  assert.ok(events.some(e => e.event === 'trial_completed' && e.success === true));
  return r;
}

// A single parent lifetime owns both launches. There is deliberately no CLI resume.
export async function drive({ start, inspect, record, platform = process.platform, drainTimeoutMs = 1000 }) {
  let boundary;
  for (const phase of ['fresh', 'resume']) {
    const child = start(phase, boundary);
    let killed = false;
    let failure;
    let handling = Promise.resolve();
    // Windows IPC disconnect can omit child 'close' even after a real exit.
    // Watch streams separately so exit does not discard trailing evidence.
    const streams = [child.stdout, child.stderr].filter(Boolean);
    const drained = Promise.all(streams.map(stream => new Promise(resolve => {
      if (stream.readableEnded || stream.closed) return resolve();
      const done = () => {
        stream.off('end', done);
        stream.off('close', done);
        resolve();
      };
      stream.once('end', done);
      stream.once('close', done);
      stream.resume();
    })));
    const exited = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => resolve({ code, signal }));
    });
    child.on('message', message => {
      handling = handling.then(async () => {
        assert.equal(phase, 'fresh', 'Unexpected resume IPC barrier');
        assert.equal(boundary, undefined, 'Duplicate publication barrier');
        assert.equal(message?.event, 'published');
        boundary = message;
        await inspect(boundary);
        record({ event: 'kill_requested', pid: child.pid, boundary });
        killed = child.kill('SIGKILL');
        assert.ok(killed, 'SIGKILL request failed');
      }).catch(error => { failure ??= error; child.kill('SIGKILL'); });
    });
    const exit = await exited;
    record({ event: 'child_exit', phase, pid: child.pid, ...exit });
    let timer;
    try {
      const complete = await Promise.race([
        drained.then(() => true),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), drainTimeoutMs); }),
      ]);
      if (!complete) {
        record({ event: 'stream_drain_timeout', phase, pid: child.pid });
        for (const stream of streams) if (!stream.readableEnded && !stream.closed) stream.destroy();
        throw new Error('Child streams did not drain; preserve incomplete evidence');
      }
    } finally { clearTimeout(timer); }
    await handling;
    if (failure) throw failure;
    if (phase === 'fresh') {
      assert.ok(killed && boundary, 'Child exited before the publication barrier');
      if (platform === 'win32') assert.ok(exit.code !== 0 || exit.signal === 'SIGKILL');
      else assert.equal(exit.signal, 'SIGKILL');
      await inspect(boundary);
    } else assert.deepEqual(exit, { code: 0, signal: null }, 'Resume failed');
  }
  return boundary;
}

export async function receiveDrill(runId, itemId, lock, directory, supervisor = process) {
  if (supervisor.env.NIGHTCREW_DRILL !== '1') return undefined;
  assert.ok(supervisor.send && supervisor.connected && itemId === 'recover-dependencies', 'Drill requires parent IPC');
  // Install before the first await: losing the parent during validation must also stop the writer.
  supervisor.once('disconnect', () => supervisor.exit(1));
  const config = await new Promise(resolve => supervisor.once('message', resolve));
  assert.ok(config?.event === 'drill_start' && ['fresh', 'resume'].includes(config.phase));
  validatePins(config.pins, runId, lock);
  assert.deepEqual(JSON.parse(readFileSync(join(directory, runId, 'drill-inputs.pin'), 'utf8')), config.pins);
  const row = await journalRow(directory, runId);
  if (config.phase === 'fresh') assert.equal(row, undefined, 'Drill must start fresh');
  else {
    const { branchFor } = await import('../dist/src/adapters/github.js');
    validateBoundary(row, config.pins, config.boundary, branchFor);
    validateWrites(jsonLines(join(directory, runId, 'trace.jsonl')));
  }
  assert.ok(supervisor.connected, 'Drill parent disconnected');
  // The disconnect listener must not keep a successful resume alive. Publication
  // explicitly refs the channel again while waiting for the external kill.
  supervisor.channel.unref();
  return config;
}

export function instrumentDrill(config, git, lock, record, traceFile) {
  if (!config) return;
  const { pins, phase } = config;
  for (const op of ['prepare', 'publish', 'open', 'merge', 'revert']) {
    const original = git[op].bind(git);
    git[op] = async (...args) => {
      // Rollback delegates unchanged to the adapter's safety checks. Drill-only
      // pins, write limits and phase restrictions must never prevent a revert.
      if (op !== 'revert') {
        validatePins(pins, pins.runId, lock);
        assert.ok(!jsonLines(traceFile).some(e => e.event === 'drill_write_requested' && e.op === op), 'Repeated write');
        assert.equal(await git.base(), pins.base, 'Pinned base moved');
      }
      if (phase === 'resume') assert.ok(!['prepare', 'publish'].includes(op), 'Resume repeated publication');
      if (op === 'open') assert.ok(phase === 'resume' && args[0] === config.boundary.branch
        && args[1] === config.boundary.itemId, 'PR before recovery');
      const detail = op === 'publish' ? { branch: args[0], head: args[1] }
        : op === 'open' ? { branch: args[0], itemId: args[1] }
          : op === 'merge' ? { branch: args[0], pr: args[1].number, head: args[1].head.sha } : {};
      record({ event: 'drill_write_requested', op, ...detail });
      const result = await original(...args);
      record({ event: 'drill_write_completed', op, ...(op === 'open' ? { pr: result.number }
        : ['prepare', 'merge', 'revert'].includes(op) ? { sha: result } : detail) });
      if (op === 'publish') {
        assert.equal(phase, 'fresh');
        assert.equal(await git.head(args[0]), args[1], 'Published head not confirmed');
        assert.equal(await git.find(args[0]), undefined, 'PR already exists at kill boundary');
        assert.equal(await git.base(), pins.base);
        lock.assertUnchanged();
        // The real publish has returned, but Verifier cannot proceed to tests/open.
        process.channel.ref();
        process.send({ event: 'published', branch: args[0], head: args[1], base: pins.base,
          itemId: (await config.readState()).state.active.receipt.item.id, prAbsent: true });
        await new Promise(() => {});
      }
      return result;
    };
  }
}
