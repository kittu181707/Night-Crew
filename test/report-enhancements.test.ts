import assert from 'node:assert/strict';
import test from 'node:test';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Receipt } from '../src/crew/contracts.js';
import type { RunEvent } from '../src/state/run-log.js';
import { render } from '../src/report/render.js';
import { decisionCodes, receiptTrouble, shiftNotes } from '../src/report/shift-notes.js';
import { generateReport } from '../src/report/generate.js';

function receipt(): Receipt {
  return {
    item: { id: 'trial', class: 'docs_drift' }, base: 'a'.repeat(40), policyHash: 'f'.repeat(64),
    started: '2026-01-01T00:00:00.000Z', ended: '2026-01-01T00:01:00.000Z',
    verdict: 'pr_open', attempts: [{ n: 1, strategy: 'test', result: 'pass' }],
  } as Receipt;
}

const event: RunEvent = {
  runId: 'trial', timestamp: '2026-01-01T00:00:00.000Z', agent: 'verifier',
  itemId: 'trial', stage: 'verify', event: 'failed', reason: 'TESTS_FAILED', attempt: 1,
};

test('shift notes distinguish real model selections, constraints, and absent evidence for every agent', () => {
  const r = receipt();
  r.decisions = [
    { role: 'triage', action: 'hold<script>', source: 'model', at: r.started },
    { role: 'verifier', action: 'verify', source: 'constraint', at: r.started },
  ];
  Object.assign(r.decisions[0]!, { reasonCodes: ['RISK_HIGH', '<script>', 'A'.repeat(49), 'RISK_HIGH', 'NO_GATE'] });
  const html = shiftNotes([r], [event]);
  assert.match(html, /Model decision · hold&lt;script&gt; · RISK_HIGH, NO_GATE/);
  assert.match(html, /Constraint \(not a model choice\) · verify/);
  assert.match(html, /href="#L1">verify \/ failed/);
  assert.match(html, /Model decisions and constraints not recorded/);
  assert.match(html, /No agent log event recorded/);
  assert.doesNotMatch(html, /<script>|0 decisions|0 actions/);
  for (const role of ['scout', 'triage', 'fixer', 'verifier', 'merger', 'reporter']) {
    assert.ok(html.includes(`<b>${role}</b>`));
  }
  assert.doesNotMatch(html, /<b>system<\/b>/);
  assert.equal(html.split('<article>').length - 1, 6);
  assert.match(html, /trial-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.html/);
  assert.deepEqual(decisionCodes(null), []);
  assert.deepEqual(decisionCodes(['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 3, 'lower']), ['ONE', 'TWO', 'THREE', 'FOUR']);
});

test('bounded notes keep only the last four recorded selections and escape bounded action text', () => {
  const r = receipt();
  r.decisions = Array.from({ length: 6 }, (_, i) => ({
    role: 'fixer' as const, action: `choice-${i}-` + '<'.repeat(100), source: 'model' as const, at: r.started,
  }));
  const html = shiftNotes([r], []);
  assert.doesNotMatch(html, /choice-0|choice-1|<{2}/);
  assert.match(html, /choice-2/);
  assert.match(html, /choice-5/);
  assert.equal(html.split('Model decision ·').length - 1, 4);
});

test('failure summary retains failures and retries without repeating verbose retry diagnostics', () => {
  const r = receipt();
  r.attempts = [{ n: 1, strategy: 'first', result: 'TESTS_FAILED' }, { n: 2, strategy: 'next', result: 'pass' }];
  r.flaky_retry = [{ scope: 'candidate', sha: r.base, retryStarted: true, runs: [{ result: 'BUILD_FAILED' }, { result: 'pass', counts: { total: 1, failed: 0, skipped: 0, assertions: 1 } }] }];
  const html = render('trial', [r], [event]);
  const trouble = html.slice(html.indexOf('What went wrong'), html.indexOf('Shift notes'));
  assert.match(trouble, /Attempt 1: TESTS_FAILED · Attempt 2 \(retry\): pass/);
  assert.match(trouble, /candidate flaky_retry: run 1 BUILD_FAILED → run 2 pass/);
  assert.match(trouble, /Observed log exceptions/);
  assert.match(trouble, /verifier \/ verify · failed/);
  assert.match(trouble, /Action: Review the retained failure/);
  assert.equal(trouble.split('trial → receipt').length - 1, 1);
  assert.doesNotMatch(trouble, /<pre>|Proposed dependency impact/);
  assert.match(html, /Public revert-on-red remains unproven/);
  assert.ok(html.indexOf('What went wrong') < html.indexOf('Merged changes'));
});

test('unfinished, refused, failed, reverted and missing retry results have actionable honest summaries', () => {
  const r = receipt();
  assert.equal(receiptTrouble(r), '');
  for (const verdict of ['failed', 'refused', 'reverted', 'needs_human'] as const) {
    assert.match(receiptTrouble({ ...r, verdict }), /Action:/);
  }
  delete r.ended;
  assert.match(receiptTrouble(r), /in progress/);
  r.flaky_retry = [{ scope: 'baseline', sha: r.base, runs: [] }];
  assert.match(receiptTrouble(r), /test results not recorded; retry not recorded as started/);
  r.flaky_retry[0]!.retryStarted = true;
  assert.match(receiptTrouble(r), /retry started, result not recorded/);
  assert.match(render('trial', [], [event]), /Observed log exceptions/);
  assert.match(render('trial', [], []), /Run incomplete/);
});

test('generation exposes aggregate counts without changing any original JSON or log evidence', t => {
  const directory = mkdtempSync(join(tmpdir(), 'report-enhancements-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const run = 'inventory-check';
  cpSync(join('test', 'fixtures', 'runs', run), join(directory, run), { recursive: true });
  cpSync(join('test', 'fixtures', 'runs', run + '.jsonl'), join(directory, run + '.jsonl'));
  const originals = [run + '.jsonl', ...readdirSync(join(directory, run))
    .filter(f => f.endsWith('.json') || f.endsWith('.jsonl')).map(f => join(run, f))];
  const before = originals.map(f => readFileSync(join(directory, f)));
  const result = generateReport(directory, run);
  assert.equal(result.path, join(directory, run, 'index.html'));
  assert.deepEqual(Object.keys(result.counts).sort(), ['failed', 'merged', 'refused', 'reverted', 'seen', 'unfinished', 'waiting']);
  assert.ok(Object.values(result.counts).every(n => Number.isSafeInteger(n) && n >= 0));
  assert.match(readFileSync(result.path, 'utf8'), /Shift notes/);
  originals.forEach((f, i) => assert.deepEqual(readFileSync(join(directory, f)), before[i]));
});
