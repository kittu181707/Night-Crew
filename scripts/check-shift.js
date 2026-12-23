import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';

const HOUR = 60 * 60 * 1000;
const DISCLAIMER = 'Local consistency only; no proof of human absence or remote state.';
const OUTCOMES = new Map([
  ['merged', 'completed'], ['pr_open', 'completed'], ['refused', 'refused'],
  ['failed', 'failed'], ['needs_human', 'needs_human'], ['reverted', 'reverted'],
]);
class EvidenceError extends Error {}
function requireEvidence(condition, reason) {
  if (!condition) throw new EvidenceError(reason);
}
function validId(id) {
  return typeof id === 'string' && id.length <= 80 && id.trim() === id && /^night-[0-9]+$/.test(id);
}
function sha(value) {
  return typeof value === 'string' && value.length === 40 && /^[a-f0-9]+$/.test(value);
}
function time(value) {
  requireEvidence(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value), 'INVALID_TIMESTAMP');
  const result = Date.parse(value);
  requireEvidence(Number.isFinite(result) && new Date(result).toISOString() === value, 'INVALID_TIMESTAMP');
  return result;
}
function ordered(rows, field, start = -Infinity, end = Infinity) {
  requireEvidence(Array.isArray(rows) && rows.length > 0, 'MISSING_TIMELINE');
  let previous = start;
  for (const row of rows) {
    const at = time(row[field]);
    requireEvidence(at >= previous && at <= end, 'TIMELINE_OUT_OF_ORDER');
    previous = at;
  }
}
function gate(value, head) {
  requireEvidence(sha(head) && value?.head === head && value.status === 'OK' && value.newIssues === 0, 'INVALID_PINNED_GATE');
}
function count(value) {
  return Number.isSafeInteger(value) && value >= 0;
}
function duration(milliseconds) {
  const seconds = Math.floor(milliseconds / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':');
}
function measurement(value) {
  gate(value.gate, value.sha);
  requireEvidence(count(value.sonar) && count(value.outdated), 'INVALID_MEASUREMENT');
}
function sameMeasurement(a, b) {
  return ['sha', 'at', 'sonar', 'outdated'].every(key => a[key] === b[key]) &&
    ['head', 'status', 'newIssues'].every(key => a.gate[key] === b.gate[key]);
}
function jsonLines(text) {
  const lines = text.trimEnd().split('\n');
  return lines.map(line => JSON.parse(line));
}

/** Read evidence only. No runtime imports, generated code, writes or remote queries. */
export function loadEvidence(id, root = fileURLToPath(new URL('../', import.meta.url))) {
  requireEvidence(validId(id), 'INVALID_RUN_ID');
  const trustedRunsRoot = join(root, 'runs');
  const runs = readdirSync(trustedRunsRoot, { withFileTypes: true });
  const run = runs.find(entry => entry.name === id && entry.isDirectory());
  const log = runs.find(entry => entry.name === `${id}.jsonl` && entry.isFile());
  requireEvidence(run && log, 'EVIDENCE_UNREADABLE');
  const directory = join(trustedRunsRoot, run.name);
  const entries = readdirSync(directory, { withFileTypes: true });
  const read = path => readFileSync(path, 'utf8');
  const readEntry = name => {
    const entry = entries.find(entry => entry.name === name && entry.isFile());
    requireEvidence(entry, 'EVIDENCE_UNREADABLE');
    return read(join(directory, entry.name));
  };
  return {
    log: jsonLines(read(join(trustedRunsRoot, log.name))),
    receipts: entries.filter(entry => entry.name.endsWith('.json') && entry.name !== 'measurements.json')
      .map(entry => ({ name: entry.name, value: JSON.parse(readEntry(entry.name)) })),
    measurements: JSON.parse(readEntry('measurements.json')),
    observations: jsonLines(readEntry('observe.jsonl')),
    policy: readFileSync(join(root, 'policies', 'overnight', 'nightcrew.yml')),
    frozenHash: read(join(root, 'policies', 'overnight', 'sha256.txt')).trim(),
  };
}

function runWindow(id, log, policy, frozenHash) {
  ordered(log, 'timestamp');
  requireEvidence(log.every(row => row.runId === id), 'RUN_ID_MISMATCH');
  const lifecycle = log.filter(row => row.stage === 'run');
  requireEvidence(lifecycle.filter(row => row.event === 'started').length === 1 &&
    lifecycle.filter(row => row.event === 'completed').length === 1 &&
    log[0] === lifecycle[0] && log[0].event === 'started' &&
    log.at(-1) === lifecycle.at(-1) && log.at(-1).event === 'completed' &&
    lifecycle.every(row => row.agent === 'system' && row.itemId === null &&
      ['started', 'waiting', 'completed'].includes(row.event)) &&
    !log.some(row => /resum|restart|recover|abort|interrupt/i.test(`${row.stage} ${row.event}`)), 'NOT_UNINTERRUPTED_FINISHED_RUN');
  const hash = createHash('sha256').update(policy).digest('hex');
  requireEvidence(hash === frozenHash && log[0].policyHash === hash &&
    log.every(row => row.policyHash === undefined || row.policyHash === hash), 'POLICY_HASH_MISMATCH');
  // Deliberately accept only the frozen policy's simple top-level scalar, not general YAML.
  const levels = Buffer.from(policy).toString('utf8').split(/\r?\n/).filter(line => /^trust_level\s*:/.test(line));
  requireEvidence(levels.length === 1 && /^trust_level: +2\s*(?:#.*)?$/.test(levels[0]), 'NOT_LEVEL_TWO');
  const start = time(log[0].timestamp);
  const end = time(log.at(-1).timestamp);
  requireEvidence(end - start >= 6 * HOUR, 'RUN_TOO_SHORT');
  return { start, end, hash };
}

function passingTests(tests) {
  const before = tests?.before;
  const after = tests?.after;
  requireEvidence(before && after && [before, after].every(value =>
    count(value.total) && value.total > 0 && count(value.skipped) && value.skipped < value.total && value.failed === 0) &&
    before.total === after.total && before.skipped === after.skipped, 'INVALID_TEST_COUNTS');
  requireEvidence(!('assertions' in before || 'assertions' in after) ||
    (count(before.assertions) && count(after.assertions) && before.assertions === after.assertions), 'INVALID_TEST_COUNTS');
}

function mergedEvidence(receipt, events) {
  requireEvidence(sha(receipt.head) && sha(receipt.merged), 'MISSING_MERGE_IDENTITY');
  const successful = receipt.attempts?.filter(attempt => attempt.result === 'pass');
  requireEvidence(successful?.length > 0 && successful.some(attempt =>
    Array.isArray(attempt.worker) && attempt.worker.length > 0 &&
    attempt.worker.every(worker => worker.outcome === 'completed')), 'MISSING_COMPLETED_WORKER');
  passingTests(receipt.tests);
  gate(receipt.gate, receipt.head);
  gate(receipt.postMerge, receipt.merged);
  for (const [agent, stage] of [['fixer', 'fix'], ['verifier', 'verify'], ['merger', 'merge']]) {
    requireEvidence(events.filter(row => row.agent === agent && row.stage === stage && row.event === 'completed').length === 1,
      'MISSING_OR_DUPLICATE_MERGE_STAGE');
  }
}

function receiptEvents(entry, log, window, items) {
  const { name, value: r } = entry;
  requireEvidence(typeof r.item?.id === 'string' && /^[a-z0-9-]+$/.test(r.item.id) &&
    sha(r.base) && name === `${r.item.id}-${r.base}.json` && !items.has(r.item.id), 'RECEIPT_IDENTITY_MISMATCH');
  items.add(r.item.id);
  requireEvidence(r.runId === undefined || r.runId === log[0].runId, 'RUN_ID_MISMATCH');
  requireEvidence(r.policyHash === window.hash, 'POLICY_HASH_MISMATCH');
  requireEvidence(OUTCOMES.has(r.verdict), 'INVALID_VERDICT');
  ordered([{ at: r.started }, { at: r.ended }], 'at', window.start, window.end);
  ordered(r.decisions, 'at', time(r.started), time(r.ended));
  const events = log.filter(row => row.itemId === r.item.id);
  const reports = events.filter(row => row.agent === 'reporter' && row.stage === 'report' && row.event !== 'started');
  requireEvidence(reports.length === 1 && reports[0].event === OUTCOMES.get(r.verdict) &&
    reports[0].reason === r.reason && time(reports[0].timestamp) >= time(r.ended), 'REPORTER_OUTCOME_MISMATCH');
  return events;
}

function auditReceipts(evidence, window) {
  const { log, receipts, measurements } = evidence;
  requireEvidence(Array.isArray(receipts) && receipts.length > 0, 'MISSING_RECEIPTS');
  const items = new Set();
  const prs = new Set();
  const merges = new Set();
  const counts = Object.fromEntries([...OUTCOMES.keys()].map(key => [key, 0]));
  const sorted = [...receipts].sort((a, b) => time(a.value.started) - time(b.value.started));
  let head = measurements.before.sha;
  let lastDecision = window.start;
  let lastMerge = window.start;
  for (const entry of sorted) {
    const r = entry.value;
    const events = receiptEvents(entry, log, window, items);
    lastDecision = Math.max(lastDecision, time(r.decisions.at(-1).at));
    requireEvidence(r.base === head && time(r.started) >= lastMerge, 'BROKEN_COMMIT_CHAIN');
    requireEvidence(r.verdict !== 'refused' || !('pr' in r), 'REFUSED_WITH_PR');
    if (r.pr !== undefined) {
      requireEvidence(Number.isSafeInteger(r.pr) && r.pr > 0 && !prs.has(r.pr), 'INVALID_OR_DUPLICATE_PR');
      prs.add(r.pr);
    }
    if (['merged', 'pr_open', 'reverted'].includes(r.verdict)) {
      requireEvidence(r.pr !== undefined, 'MISSING_PR');
    }
    if (r.verdict === 'merged') {
      mergedEvidence(r, events);
      requireEvidence(!merges.has(r.merged) && r.merged !== head, 'DUPLICATE_MERGE');
      merges.add(r.merged);
      head = r.merged;
      lastMerge = time(events.find(row => row.agent === 'merger' && row.stage === 'merge' && row.event === 'completed').timestamp);
    } else {
      requireEvidence(r.merged === undefined && r.postMerge === undefined &&
        !events.some(row => row.stage === 'merge' && row.event === 'completed'), 'UNACCOUNTED_MERGE');
    }
    counts[r.verdict]++;
  }
  requireEvidence(log.every(row => row.itemId === null || items.has(row.itemId)), 'MISSING_RECEIPT');
  requireEvidence(head === measurements.after.sha, 'BROKEN_COMMIT_CHAIN');
  return { counts, prs: [...prs].sort((a, b) => a - b), lastDecision };
}

function audit(id, evidence) {
  requireEvidence(validId(id), 'INVALID_RUN_ID');
  const window = runWindow(id, evidence.log, evidence.policy, evidence.frozenHash);
  const { measurements: m, observations } = evidence;
  requireEvidence(m.runId === id, 'RUN_ID_MISMATCH');
  ordered([m.before, m.after], 'at', window.start, window.end);
  measurement(m.before);
  measurement(m.after);
  ordered(observations, 'at', time(m.before.at), time(m.after.at));
  observations.forEach(value => {
    requireEvidence(value.runId === undefined || value.runId === id, 'RUN_ID_MISMATCH');
    measurement(value);
  });
  requireEvidence(sameMeasurement(m.before, observations[0]) && sameMeasurement(m.after, observations.at(-1)),
    'MEASUREMENT_OBSERVATION_MISMATCH');
  const receipts = auditReceipts(evidence, window);
  // An observation may only see a commit once its local merge event completed.
  for (const observation of observations) {
    let expected = m.before.sha;
    for (const row of evidence.log) {
      if (time(row.timestamp) > time(observation.at)) break;
      if (row.agent === 'merger' && row.stage === 'merge' && row.event === 'completed') {
        expected = evidence.receipts.find(receipt => receipt.value.item.id === row.itemId)?.value.merged;
      }
    }
    requireEvidence(observation.sha === expected, 'OBSERVATION_CHAIN_MISMATCH');
  }
  return {
    ok: true, runId: id, elapsedHours: (window.end - window.start) / HOUR,
    elapsedDuration: duration(window.end - window.start),
    started: evidence.log[0].timestamp, completed: evidence.log.at(-1).timestamp,
    lastDecision: new Date(receipts.lastDecision).toISOString(),
    monitoringAfterLastDecisionHours: (window.end - receipts.lastDecision) / HOUR,
    monitoringAfterLastDecisionDuration: duration(window.end - receipts.lastDecision),
    lastObservation: observations.at(-1).at, observations: observations.length,
    receipts: evidence.receipts.length, counts: receipts.counts, prs: receipts.prs,
    before: { sonar: m.before.sonar, outdated: m.before.outdated },
    after: { sonar: m.after.sonar, outdated: m.after.outdated },
    scope: DISCLAIMER,
  };
}

/** Fail closed; never reflect parser messages, paths, receipt text or stack traces. */
export function checkEvidence(id, evidence) {
  try {
    return audit(id, evidence);
  } catch (error) {
    return { ok: false, reason: error instanceof EvidenceError ? error.message : 'INVALID_EVIDENCE', scope: DISCLAIMER };
  }
}

export function checkShift(id, root) {
  try {
    return checkEvidence(id, loadEvidence(id, root));
  } catch (error) {
    return { ok: false, reason: error instanceof EvidenceError ? error.message : 'EVIDENCE_UNREADABLE', scope: DISCLAIMER };
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = process.argv.length === 3 ? checkShift(process.argv[2]) :
    { ok: false, reason: 'USAGE: node scripts/check-shift.js night-<digits>', scope: DISCLAIMER };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exitCode = result.ok ? 0 : 1;
}
