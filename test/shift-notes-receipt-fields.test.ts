import assert from 'node:assert/strict';
import test from 'node:test';
import type { Receipt } from '../src/crew/contracts.js';
import type { RunEvent } from '../src/state/run-log.js';
import { render } from '../src/report/render.js';
import { decisionCodes, receiptTrouble, shiftNotes } from '../src/report/shift-notes.js';

function receipt(): Receipt {
  return {
    item: { id: 'original-finding', class: 'sonar_fixes', rule: 'javascript:S1234',
      severity: 'MINOR', type: 'CODE_SMELL', path: 'src/example.js', line: 1 },
    base: 'a'.repeat(40), policyHash: 'f'.repeat(64),
    started: '2026-12-21T00:00:00.000Z', ended: '2026-12-21T00:01:00.000Z',
    verdict: 'pr_open', attempts: [{ n: 1, strategy: 'fix', result: 'pass' }],
  };
}

function withFinding(r: Receipt, finding: unknown): Receipt {
  return Object.assign(r, { finding });
}

test('crew reason and legacy reasonCodes are safe, deduplicated and jointly bounded', () => {
  const r = receipt();
  r.decisions = [{ role: 'triage', action: 'hold', source: 'model', at: r.started }];
  Object.assign(r.decisions[0]!, {
    reason: 'RISK_HIGH', reasonCodes: ['RISK_HIGH', 'NO_GATE', '<script>', 'THREE', 'FOUR', 'FIVE'],
  });
  const html = shiftNotes([r], []);
  assert.match(html, /Model decision · hold · RISK_HIGH, NO_GATE, THREE, FOUR ·/);
  assert.doesNotMatch(html, /FIVE|<script>/);
  assert.deepEqual(decisionCodes('RISK_HIGH'), ['RISK_HIGH']);
  for (const value of [undefined, null, {}, 1, '', 'arbitrary free text', '<script>',
    'A'.repeat(49), 'CODE\n', 'lowercase']) {
    assert.deepEqual(decisionCodes(value), []);
  }
  assert.deepEqual(decisionCodes('A'.repeat(48)), ['A'.repeat(48)]);
});

test('single model reasons render without legacy fields and free text is never substituted', () => {
  const r = receipt();
  r.decisions = [{ role: 'triage', action: 'hold', source: 'model', at: r.started }];
  Object.assign(r.decisions[0]!, { reason: 'AGENT_DEFERRED' });
  assert.match(shiftNotes([r], []), /Model decision · hold · AGENT_DEFERRED/);
  Object.assign(r.decisions[0]!, { reason: 'private model explanation <script>', reasonCodes: ['SAFE_CODE'] });
  const html = shiftNotes([r], []);
  assert.match(html, /hold · SAFE_CODE/);
  assert.doesNotMatch(html, /private model|script/);
});

test('shift notes contain six actual agents, not the system log identity', () => {
  const event: RunEvent = { runId: 'trial', timestamp: receipt().started, agent: 'system',
    itemId: null, stage: 'run', event: 'started' };
  const html = shiftNotes([], [event]);
  assert.equal(html.split('<article>').length - 1, 6);
  assert.doesNotMatch(html, /<b>system<\/b>/);
  for (const role of ['scout', 'triage', 'fixer', 'verifier', 'merger', 'reporter']) {
    assert.ok(html.includes(`<b>${role}</b>`));
  }
  assert.match(html, /No agent log event recorded/);
});

test('unverified original Sonar finding is distinct from an OK gate in the existing trouble section', () => {
  const r = withFinding(receipt(), { status: 'unverified', reason: 'FINDING_UNVERIFIED' });
  r.gate = { status: 'OK', head: 'b'.repeat(40), newIssues: 0 };
  const html = render('trial', [r], []);
  const trouble = html.slice(html.indexOf('What went wrong'), html.indexOf('Shift notes'));
  assert.match(trouble, /original finding · unverified · FINDING_UNVERIFIED/);
  assert.match(trouble, /Quality gate · OK/);
  assert.match(trouble, /Action: Verify the original SonarQube finding/);
  assert.doesNotMatch(trouble, /GATE_FAILED|gate failed|gate failure/);
  assert.equal(html.split('What went wrong').length - 1, 1);
  assert.equal(trouble.split('original-finding → receipt').length - 1, 1);
});

test('historical generic finding failures are explained without rewriting evidence', () => {
  const r = withFinding(receipt(), { status: 'unverified', reason: 'FINDING_NOT_RETURNED' });
  r.verdict = 'needs_human';
  r.reason = 'GATE_FAILED';
  r.attempts[0]!.result = 'GATE_FAILED';
  r.gate = { status: 'OK', head: 'b'.repeat(40), newIssues: 0 };
  const before = JSON.stringify(r);
  const html = receiptTrouble(r);
  assert.match(html, /Historical generic GATE_FAILED \(gate OK; original finding unverified\)/);
  assert.match(html, /Attempt 1: Historical generic GATE_FAILED/);
  assert.match(html, /FINDING_NOT_RETURNED/);
  assert.match(html, /Quality gate · OK/);
  assert.equal(JSON.stringify(r), before);
  r.gate = { ...r.gate, status: 'ERROR' };
  assert.doesNotMatch(receiptTrouble(r), /Historical generic/);
});

test('missing Sonar evidence stays unknown and finding reasons never expose free text', () => {
  const r = withFinding(receipt(), { status: 'unverified', reason: 'private diagnostic <script>' });
  const html = receiptTrouble(r);
  assert.match(html, /original finding · unverified/);
  assert.match(html, /Quality gate · not recorded/);
  assert.doesNotMatch(html, /private diagnostic|script|GATE_FAILED/);
  r.verdict = 'failed';
  for (const finding of [undefined, null, {}]) {
    const missing = receiptTrouble(withFinding(r, finding));
    assert.match(missing, /original finding · verification not recorded/);
    assert.match(missing, /Quality gate · not recorded/);
    assert.match(missing, /Reason not recorded/);
  }
});

test('fixed finding evidence does not create trouble or infer verification from the gate', () => {
  const r = withFinding(receipt(), { status: 'fixed', resolution: 'FIXED' });
  assert.equal(receiptTrouble(r), '');
  r.verdict = 'failed';
  assert.match(receiptTrouble(r), /original finding · fixed \(resolution FIXED\)/);
  assert.match(receiptTrouble(withFinding(r, { status: 'fixed' })), /verification not recorded/);
  r.item = { id: 'docs-item', class: 'docs_drift' };
  assert.doesNotMatch(receiptTrouble(withFinding(r, { status: 'unverified' })), /SonarQube|Quality gate/);
});
