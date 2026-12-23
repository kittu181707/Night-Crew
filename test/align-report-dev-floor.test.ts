import assert from 'node:assert/strict';
import test from 'node:test';
import type { DependencyImpact, Receipt } from '../src/crew/contracts.js';
import { developmentEvidence, impactEvidence, name, receiptPage } from '../src/receipts/view.js';
import { render } from '../src/report/render.js';
import { receiptTrouble, shiftNotes } from '../src/report/shift-notes.js';
import { handover } from '../src/report/handover.js';

function receipt(kind: string | undefined = 'dev_floor'): Receipt {
  const item = { id: 'dep-tool', class: 'dependency_bumps' as const, name: 'tool', current: '1.0.0', wanted: '1.2.3' };
  if (kind) Object.assign(item, { kind });
  return {
    item, base: 'a'.repeat(40), policyHash: 'f'.repeat(64),
    started: '2026-12-21T00:00:00Z', ended: '2026-12-21T00:01:00Z',
    verdict: 'pr_open', pr: 1, attempts: [],
  };
}

function impact(): DependencyImpact {
  return {
    declared: {
      before: { status: 'observed', value: { section: 'devDependencies', requirement: '^1.0.0' } },
      after: { status: 'observed', value: { section: 'devDependencies', requirement: '^1.2.3' } },
    },
    locked: { before: { status: 'observed', value: '1.2.3' }, after: { status: 'observed', value: '1.2.3' } },
    inputs: { manifestBefore: 'observed', manifestAfter: 'observed', lockBefore: 'observed', lockAfter: 'observed' },
    lines: { status: 'observed', value: { added: 2, removed: 2, total: 4 } }, lineCap: 80,
    packages: { status: 'observed', value: { added: 0, removed: 0, changed: 0 } },
    requirements: { status: 'observed', value: { added: 0, removed: 0, changed: 0, sample: [] } },
  };
}

const confirmed = /Installed version unchanged · 1\.2\.3/;

test('development floors separate declared minima from observed unchanged installed versions', () => {
  const r = receipt();
  r.impact = impact();
  assert.equal(name(r), 'Development minimum · tool · declared old minimum 1.0.0 → proposed minimum 1.2.3');
  for (const html of [receiptPage(r, []), render('trial', [r], [])]) {
    assert.match(html, /Development minimum/);
    assert.match(html, confirmed);
    assert.match(html, /observed in the proposed lockfile comparison/);
    assert.match(html, /do not establish approval or application/);
    assert.match(html, /no upgrade or remediation is claimed/);
    assert.match(html, /devDependencies · \^1\.0\.0 → devDependencies · \^1\.2\.3/);
  }
  assert.match(handover([r], [], []).jobs[0]!.label, /Development minimum/);
});

test('missing, invalid, limited, changed and mismatched versions never establish unchanged installation', () => {
  const r = receipt();
  assert.match(developmentEvidence(r), /comparison unverified/);
  for (const side of ['before', 'after'] as const) {
    for (const status of ['missing', 'invalid', 'limit'] as const) {
      r.impact = impact();
      r.impact.locked[side] = { status };
      assert.doesNotMatch(receiptPage(r, []), confirmed);
      assert.match(developmentEvidence(r), /comparison unverified/);
    }
    r.impact = impact();
    r.impact.locked[side] = { status: 'observed', value: '1.2.2' };
    assert.doesNotMatch(developmentEvidence(r), confirmed);
  }
  for (const input of ['lockBefore', 'lockAfter'] as const) {
    for (const status of ['missing', 'invalid', 'limit'] as const) {
      r.impact = impact();
      r.impact.inputs[input] = status;
      assert.match(developmentEvidence(r), /comparison unverified/);
    }
  }
  r.impact = impact();
  r.impact.locked.before = r.impact.locked.after = { status: 'observed', value: '9.0.0' };
  assert.match(developmentEvidence(r), /comparison unverified/);
});

test('refused, failed, reverted and unfinished proposals retain outcomes without claiming application', () => {
  for (const verdict of ['refused', 'failed', 'needs_human', 'reverted'] as const) {
    const r = receipt();
    r.verdict = verdict;
    r.reason = 'REFUSED_BY_TRIAGE';
    r.impact = impact();
    for (const html of [receiptTrouble(r), receiptPage(r, []), render('trial', [r], [])]) {
      assert.match(html, /Development minimum/);
      assert.match(html, /REFUSED_BY_TRIAGE/);
      assert.match(html, /do not establish approval or application/);
    }
  }
  const r = receipt();
  delete r.ended;
  assert.match(receiptTrouble(r), /in progress/);
  assert.match(receiptTrouble(r), /comparison unverified/);
});

test('agent notes identify development proposals and escape labels without converting choices to facts', () => {
  const r = receipt();
  if (r.item.class === 'dependency_bumps') r.item.name = '<script>';
  r.decisions = [{ role: 'fixer', source: 'model', action: 'propose', at: r.started }];
  const html = shiftNotes([r], []);
  assert.match(html, /Model decision · propose/);
  assert.match(html, /Development minimum/);
  assert.match(html, /comparison unverified/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>|Installed version unchanged/);
});

test('other dependency kinds keep identical rendering across receipts, report, notes and handover', () => {
  const legacy = receipt('');
  legacy.impact = impact();
  legacy.decisions = [{ role: 'fixer', source: 'constraint', action: 'propose', at: legacy.started }];
  assert.equal(name(legacy), 'tool  1.0.0 → 1.2.3');
  assert.equal(developmentEvidence(legacy), '');
  const project = (r: Receipt) => [receiptPage(r, []), render('trial', [r], []), impactEvidence(r),
    shiftNotes([r], []), receiptTrouble(r), handover([r], [], [])];
  for (const kind of ['patch', 'minor', 'future_kind']) {
    const other = structuredClone(legacy);
    Object.assign(other.item, { kind });
    assert.deepEqual(project(other), project(legacy));
  }
  const nonDependency = { ...legacy, item: { id: 'docs', class: 'docs_drift' as const } };
  Object.assign(nonDependency.item, { kind: 'dev_floor' });
  assert.equal(developmentEvidence(nonDependency), '');
  assert.equal(name(nonDependency), 'docs');
});
