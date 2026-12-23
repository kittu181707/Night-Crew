import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkEvidence, checkShift, loadEvidence } from '../scripts/check-shift.js';

// The committed run is the fixture, never rewritten or copied back to disk.
const id = 'night-1798018200000';
const fixture = loadEvidence(id);
const copy = () => ({ ...globalThis.structuredClone(fixture), policy: Buffer.from(fixture.policy) });
const merged = evidence => evidence.receipts.find(receipt => receipt.value.verdict === 'merged').value;
const refused = evidence => evidence.receipts.find(receipt => receipt.value.verdict === 'refused').value;
const event = (evidence, agent, stage, outcome) => evidence.log.find(row =>
  row.agent === agent && row.stage === stage && row.event === outcome);
function rejects(change, reason) {
  const evidence = copy();
  change(evidence);
  const result = checkEvidence(id, evidence);
  assert.equal(result.ok, false);
  if (reason) assert.equal(result.reason, reason);
  assert.match(result.scope, /Local consistency only/);
  assert.doesNotMatch(JSON.stringify(result), /SECRET/);
}

// Expected figures are derived independently from the on-disk evidence, not a checker constant.
test('real finished run: derived duration, decisions, monitoring, outcomes and PRs', () => {
  const original = copy();
  const result = checkShift(id);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.elapsedHours,
    (Date.parse(fixture.log.at(-1).timestamp) - Date.parse(fixture.log[0].timestamp)) / 3600000);
  assert.ok(result.elapsedHours >= 6);
  const decisions = fixture.receipts.flatMap(receipt => receipt.value.decisions.map(row => row.at)).sort();
  assert.equal(result.lastDecision, decisions.at(-1));
  assert.equal(result.monitoringAfterLastDecisionHours,
    (Date.parse(result.completed) - Date.parse(result.lastDecision)) / 3600000);
  assert.ok(result.monitoringAfterLastDecisionHours > 0);
  assert.equal(result.observations, fixture.observations.length);
  assert.equal(result.lastObservation, fixture.observations.at(-1).at);
  assert.equal(result.receipts, fixture.receipts.length);
  for (const [verdict, total] of Object.entries(result.counts)) {
    assert.equal(total, fixture.receipts.filter(receipt => receipt.value.verdict === verdict).length);
  }
  assert.deepEqual(result.prs, fixture.receipts.map(receipt => receipt.value.pr)
    .filter(pr => pr !== undefined).sort((a, b) => a - b));
  assert.match(result.scope, /no proof of human absence or remote state/);
  assert.deepEqual(fixture, original);
});

test('validation is not tied to the fixture run ID', () => {
  const evidence = copy();
  const otherId = 'night-123';
  evidence.log.forEach(row => { row.runId = otherId; });
  evidence.measurements.runId = otherId;
  assert.equal(checkEvidence(otherId, evidence).ok, true);
});

test('sanitizes IDs before filesystem access and never echoes them', () => {
  for (const invalid of ['', '../night-1', 'night-1/../../SECRET', 'night-1\\SECRET',
    'night-1\n', 'night-1?SECRET', 'night-one', 'night-１２', 'night-' + '1'.repeat(81), null, 1]) {
    const result = checkShift(invalid, 'SECRET/nonexistent');
    assert.equal(result.reason, 'INVALID_RUN_ID');
    assert.doesNotMatch(JSON.stringify(result), /SECRET/);
  }
  assert.equal(checkShift('night-1', 'SECRET/nonexistent').reason, 'EVIDENCE_UNREADABLE');
});

function temporaryEvidence(t) {
  const root = mkdtempSync(join(tmpdir(), 'check-shift-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const runs = join(root, 'runs');
  const directory = join(runs, id);
  const policy = join(root, 'policies', 'overnight');
  mkdirSync(directory, { recursive: true });
  mkdirSync(policy, { recursive: true });
  const jsonl = rows => rows.map(row => JSON.stringify(row)).join('\n');
  writeFileSync(join(runs, `${id}.jsonl`), jsonl(fixture.log));
  for (const receipt of fixture.receipts) {
    writeFileSync(join(directory, receipt.name), JSON.stringify(receipt.value));
  }
  writeFileSync(join(directory, 'measurements.json'), JSON.stringify(fixture.measurements));
  writeFileSync(join(directory, 'observe.jsonl'), jsonl(fixture.observations));
  writeFileSync(join(policy, 'nightcrew.yml'), fixture.policy);
  writeFileSync(join(policy, 'sha256.txt'), fixture.frozenHash);
  return { root, runs, directory };
}

function unreadable(root, runId = id) {
  const result = checkShift(runId, root);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'EVIDENCE_UNREADABLE');
  assert.doesNotMatch(JSON.stringify(result), /SECRET|stack|TypeError/);
  assert.throws(() => loadEvidence(runId, root), /EVIDENCE_UNREADABLE/);
}

test('valid but absent ID cannot select a different run or a suffix lookalike', t => {
  const { root, runs } = temporaryEvidence(t);
  assert.equal(checkShift(id, root).ok, true);
  const absent = 'night-123';
  mkdirSync(join(runs, `${absent}4`));
  writeFileSync(join(runs, `${absent}.jsonl.bak`), 'SECRET');
  unreadable(root, absent);
  mkdirSync(join(runs, absent));
  unreadable(root, absent);
  rmSync(join(runs, absent), { recursive: true });
  writeFileSync(join(runs, absent), 'SECRET');
  writeFileSync(join(runs, `${absent}.jsonl`), 'SECRET');
  unreadable(root, absent);
  rmSync(join(runs, absent));
  mkdirSync(join(runs, absent));
  rmSync(join(runs, `${absent}.jsonl`));
  mkdirSync(join(runs, `${absent}.jsonl`));
  unreadable(root, absent);
});

test('receipt, measurement and observation entries must be regular files', async t => {
  for (const name of [fixture.receipts[0].name, 'measurements.json', 'observe.jsonl']) {
    await t.test(name, child => {
      const { root, directory } = temporaryEvidence(child);
      const path = join(directory, name);
      rmSync(path);
      mkdirSync(path);
      unreadable(root);
    });
  }
});

test('symlinks cannot supply run directories, logs or evidence files', async t => {
  for (const name of ['directory', 'log', fixture.receipts[0].name, 'measurements.json', 'observe.jsonl']) {
    await t.test(name, child => {
      const { root, runs, directory } = temporaryEvidence(child);
      const path = name === 'directory' ? directory : name === 'log' ? join(runs, `${id}.jsonl`) : join(directory, name);
      const target = join(root, 'SECRET-target');
      renameSync(path, target);
      try {
        symlinkSync(target, path, name === 'directory' ? 'dir' : 'file');
      } catch (error) {
        if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) throw error;
        child.skip('Filesystem does not permit creating this symlink');
        return;
      }
      unreadable(root);
    });
  }
});

test('missing or malformed evidence fails closed with bounded diagnostics', () => {
  for (const bad of [null, {}, { log: [] }, { log: [null] }, { log: 'SECRET' }]) {
    const result = checkEvidence(id, bad);
    assert.equal(result.ok, false);
    assert.doesNotMatch(JSON.stringify(result), /SECRET|TypeError|stack/);
  }
  rejects(e => { e.receipts = []; }, 'MISSING_RECEIPTS');
  rejects(e => { e.measurements = null; });
  rejects(e => { e.observations = []; }, 'MISSING_TIMELINE');
});

test('requires one start and completion, no resumes or events beyond completion', () => {
  rejects(e => { e.log.shift(); });
  rejects(e => { e.log.pop(); });
  rejects(e => { e.log.splice(1, 0, { ...e.log[0] }); }, 'NOT_UNINTERRUPTED_FINISHED_RUN');
  rejects(e => { e.log.push({ ...e.log.at(-1) }); }, 'NOT_UNINTERRUPTED_FINISHED_RUN');
  for (const outcome of ['resumed', 'restarted', 'recovered', 'aborted', 'interrupted']) {
    rejects(e => { e.log[1].event = outcome; }, 'NOT_UNINTERRUPTED_FINISHED_RUN');
  }
  rejects(e => { e.log.push({ ...e.log.at(-1), stage: 'report' }); }, 'NOT_UNINTERRUPTED_FINISHED_RUN');
});

test('strict timestamps, ordering, six-hour duration and matching run IDs', () => {
  for (const invalid of ['', null, 0, '2026-02-30T00:00:00.000Z', 'SECRET']) {
    rejects(e => { e.log[1].timestamp = invalid; }, 'INVALID_TIMESTAMP');
  }
  rejects(e => { e.log[1].timestamp = '2000-01-01T00:00:00.000Z'; }, 'TIMELINE_OUT_OF_ORDER');
  rejects(e => { e.log = [e.log[0], { ...e.log.at(-1), timestamp: e.log[1].timestamp }]; }, 'RUN_TOO_SHORT');
  rejects(e => { e.log[1].runId = 'night-1'; }, 'RUN_ID_MISMATCH');
  rejects(e => { e.measurements.runId = 'night-1'; }, 'RUN_ID_MISMATCH');
});

test('hashes exact frozen policy bytes and requires Level 2', () => {
  rejects(e => { e.policy = Buffer.concat([Buffer.from(e.policy), Buffer.from('\n')]); }, 'POLICY_HASH_MISMATCH');
  rejects(e => { e.frozenHash = '0'.repeat(64); }, 'POLICY_HASH_MISMATCH');
  rejects(e => { e.log[0].policyHash = '0'.repeat(64); }, 'POLICY_HASH_MISMATCH');
  rejects(e => { e.log[1].policyHash = '0'.repeat(64); }, 'POLICY_HASH_MISMATCH');
  rejects(e => { merged(e).policyHash = '0'.repeat(64); }, 'POLICY_HASH_MISMATCH');
  for (const replacement of ['trust_level: 1', 'trust_level: 2\ntrust_level: 0']) {
    rejects(e => {
      e.policy = Buffer.from(Buffer.from(e.policy).toString('utf8').replace('trust_level: 2', replacement));
      e.frozenHash = createHash('sha256').update(e.policy).digest('hex');
      e.log[0].policyHash = e.frozenHash;
    }, 'NOT_LEVEL_TWO');
  }
});

test('nonempty observations must be ordered, within the run, and match measurements', () => {
  rejects(e => { e.observations[1].at = e.log[0].timestamp; }, 'TIMELINE_OUT_OF_ORDER');
  rejects(e => { e.observations.at(-1).at = '2099-01-01T00:00:00.000Z'; }, 'TIMELINE_OUT_OF_ORDER');
  rejects(e => { e.observations[0].sonar++; }, 'MEASUREMENT_OBSERVATION_MISMATCH');
  rejects(e => { e.measurements.after.outdated++; }, 'MEASUREMENT_OBSERVATION_MISMATCH');
  rejects(e => { e.measurements.before.at = '2000-01-01T00:00:00.000Z'; }, 'TIMELINE_OUT_OF_ORDER');
  rejects(e => { e.observations[1].sha = e.measurements.before.sha;
    e.observations[1].gate.head = e.observations[1].sha; }, 'OBSERVATION_CHAIN_MISMATCH');
});

test('receipt identity, filename, base and reporter outcomes are one-to-one', () => {
  rejects(e => { e.receipts.pop(); });
  rejects(e => { e.receipts.push(globalThis.structuredClone(e.receipts[0])); }, 'RECEIPT_IDENTITY_MISMATCH');
  rejects(e => { e.receipts[0].name = 'SECRET.json'; }, 'RECEIPT_IDENTITY_MISMATCH');
  rejects(e => { e.receipts[0].value.item.id = 'SECRET'; }, 'RECEIPT_IDENTITY_MISMATCH');
  rejects(e => { e.receipts[0].value.runId = 'night-1'; }, 'RUN_ID_MISMATCH');
  rejects(e => { refused(e).verdict = 'SECRET'; }, 'INVALID_VERDICT');
  rejects(e => { event(e, 'reporter', 'report', 'refused').event = 'failed'; }, 'REPORTER_OUTCOME_MISMATCH');
  rejects(e => { event(e, 'reporter', 'report', 'refused').reason = 'SECRET'; }, 'REPORTER_OUTCOME_MISMATCH');
  rejects(e => {
    const index = e.log.findIndex(row => row.agent === 'reporter' && row.event === 'completed');
    e.log.splice(index, 0, { ...e.log[index] });
  }, 'REPORTER_OUTCOME_MISMATCH');
  rejects(e => { e.log = e.log.filter(row => !(row.agent === 'reporter' && row.itemId === merged(e).item.id)); },
    'REPORTER_OUTCOME_MISMATCH');
  rejects(e => { e.log[1].itemId = 'unrecorded'; }, 'MISSING_RECEIPT');
  rejects(e => { merged(e).decisions[0].at = e.log[0].timestamp; }, 'TIMELINE_OUT_OF_ORDER');
  rejects(e => { merged(e).ended = e.log.at(-1).timestamp; });
});

test('merged receipts require unique PRs, merges, a successful completed worker and merge stages', () => {
  rejects(e => { delete merged(e).pr; }, 'MISSING_PR');
  for (const invalid of [0, -1, '5', 1.5, null]) {
    rejects(e => { merged(e).pr = invalid; }, 'INVALID_OR_DUPLICATE_PR');
  }
  rejects(e => {
    const receipts = e.receipts.filter(receipt => receipt.value.verdict === 'merged');
    receipts[1].value.pr = receipts[0].value.pr;
  }, 'INVALID_OR_DUPLICATE_PR');
  rejects(e => { delete merged(e).merged; }, 'MISSING_MERGE_IDENTITY');
  rejects(e => { merged(e).attempts = []; }, 'MISSING_COMPLETED_WORKER');
  rejects(e => { merged(e).attempts[0].result = 'failed'; }, 'MISSING_COMPLETED_WORKER');
  rejects(e => { merged(e).attempts[0].worker = []; }, 'MISSING_COMPLETED_WORKER');
  rejects(e => { merged(e).attempts[0].worker[0].outcome = 'failed'; }, 'MISSING_COMPLETED_WORKER');
  for (const [agent, stage] of [['fixer', 'fix'], ['verifier', 'verify'], ['merger', 'merge']]) {
    rejects(e => { event(e, agent, stage, 'completed').event = 'skipped'; }, 'MISSING_OR_DUPLICATE_MERGE_STAGE');
  }
  rejects(e => {
    const index = e.log.findIndex(row => row.agent === 'merger' && row.event === 'completed');
    e.log.splice(index, 0, { ...e.log[index] });
  }, 'MISSING_OR_DUPLICATE_MERGE_STAGE');
  rejects(e => { refused(e).merged = 'a'.repeat(40); }, 'UNACCOUNTED_MERGE');
});

test('passing tests require equal totals and skips; malformed and equivalent invalid classes fail', () => {
  for (const side of ['before', 'after']) {
    for (const [field, values] of Object.entries({
      total: [0, -1, 1.5, '1844', null, Number.NaN],
      skipped: [-1, 1.5, '3', null, Number.POSITIVE_INFINITY], failed: [1, -1, '0', null],
    })) {
      for (const value of values) {
        rejects(e => { merged(e).tests[side][field] = value; }, 'INVALID_TEST_COUNTS');
      }
    }
  }
  rejects(e => { delete merged(e).tests; }, 'INVALID_TEST_COUNTS');
  rejects(e => { merged(e).tests.after.total++; }, 'INVALID_TEST_COUNTS');
  rejects(e => { merged(e).tests.after.skipped++; }, 'INVALID_TEST_COUNTS');
  rejects(e => { const r = merged(e); r.tests.before.skipped = r.tests.before.total; }, 'INVALID_TEST_COUNTS');
});

test('assertion counts are optional only as a pair and otherwise valid and equal', () => {
  const evidence = copy();
  const tests = merged(evidence).tests;
  delete tests.before.assertions;
  delete tests.after.assertions;
  assert.equal(checkEvidence(id, evidence).ok, true);
  tests.before.assertions = 0;
  tests.after.assertions = 0;
  assert.equal(checkEvidence(id, evidence).ok, true);
  for (const side of ['before', 'after']) {
    rejects(e => { delete merged(e).tests[side].assertions; }, 'INVALID_TEST_COUNTS');
    rejects(e => { merged(e).tests[side].assertions++; }, 'INVALID_TEST_COUNTS');
  }
  for (const value of [-1, 1.5, '159', null, undefined, Number.NaN, Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1]) {
    rejects(e => {
      const counts = merged(e).tests;
      counts.before.assertions = value;
      counts.after.assertions = value;
    }, 'INVALID_TEST_COUNTS');
  }
});

test('refused receipts cannot contain a PR, even an invalid or empty one', () => {
  for (const pr of [123456, 0, -1, 'SECRET', null, undefined]) {
    rejects(e => { refused(e).pr = pr; }, 'REFUSED_WITH_PR');
  }
});

test('readable durations retain precise hours, truncate subseconds and do not wrap at 24 hours', () => {
  const evidence = copy();
  evidence.log.at(-1).timestamp = new Date(Date.parse(evidence.log[0].timestamp) +
    (49 * 3600 + 2 * 60 + 3) * 1000 + 999).toISOString();
  const result = checkEvidence(id, evidence);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.elapsedDuration, '49:02:03');
  for (const [readable, hours] of [
    [result.elapsedDuration, result.elapsedHours],
    [result.monitoringAfterLastDecisionDuration, result.monitoringAfterLastDecisionHours],
  ]) {
    assert.match(readable, /^\d{2,}:\d{2}:\d{2}$/);
    const [h, m, s] = readable.split(':').map(Number);
    assert.equal(h * 3600 + m * 60 + s, Math.floor(hours * 3600));
    assert.ok(m < 60 && s < 60);
  }
});

test('all gates must be OK, zero-new-issue and pinned to the relevant commit', () => {
  const targets = [e => merged(e).gate, e => merged(e).postMerge,
    e => e.measurements.before.gate, e => e.measurements.after.gate, e => e.observations[1].gate];
  for (const target of targets) {
    for (const [key, value] of [['status', 'ERROR'], ['status', 'NONE'], ['newIssues', 1],
      ['newIssues', '0'], ['newIssues', -1], ['head', 'a'.repeat(40)], ['head', null]]) {
      rejects(e => { target(e)[key] = value; }, 'INVALID_PINNED_GATE');
    }
  }
  rejects(e => { delete merged(e).gate; }, 'INVALID_PINNED_GATE');
  rejects(e => { delete merged(e).postMerge; }, 'INVALID_PINNED_GATE');
});

test('commit chain binds before, each merge, after and monitoring observations', () => {
  rejects(e => {
    const receipt = e.receipts.find(row => row.value.verdict === 'merged');
    receipt.value.base = 'a'.repeat(40);
    receipt.name = `${receipt.value.item.id}-${receipt.value.base}.json`;
  }, 'BROKEN_COMMIT_CHAIN');
  rejects(e => {
    e.measurements.after.sha = 'a'.repeat(40);
    e.measurements.after.gate.head = e.measurements.after.sha;
    e.observations.at(-1).sha = e.measurements.after.sha;
    e.observations.at(-1).gate.head = e.measurements.after.sha;
  }, 'BROKEN_COMMIT_CHAIN');
  rejects(e => {
    const r = merged(e);
    r.merged = r.base;
    r.postMerge.head = r.base;
  }, 'DUPLICATE_MERGE');
});

test('receipt enumeration order is irrelevant and checker results contain no receipt prose', () => {
  const evidence = copy();
  evidence.receipts.reverse();
  for (const receipt of evidence.receipts) receipt.value.item.name = 'SECRET';
  assert.deepEqual(checkEvidence(id, evidence), checkEvidence(id, fixture));
  assert.doesNotMatch(JSON.stringify(checkEvidence(id, evidence)), /SECRET/);
});
