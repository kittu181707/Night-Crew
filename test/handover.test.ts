import assert from 'node:assert/strict';
import test from 'node:test';
import type { Measurement, Receipt } from '../src/crew/contracts.js';
import type { RunEvent } from '../src/state/run-log.js';
import { handover, handoverSection } from '../src/report/handover.js';
import { render } from '../src/report/render.js';

const sha = 'a'.repeat(40);
const head = 'b'.repeat(40);
const at = '2026-12-21T00:00:00.000Z';
const end = '2026-12-21T06:00:00.000Z';
const gate = { head, status: 'OK', newIssues: 0 } as const;
function receipt(overrides: Partial<Receipt> = {}): Receipt {
  return { item: { id: 'example', class: 'docs_drift' }, base: sha, policyHash: 'f'.repeat(64),
    started: at, ended: end, verdict: 'read_only', attempts: [], ...overrides };
}
function event(overrides: Partial<RunEvent> = {}): RunEvent {
  return { runId: 'night', timestamp: at, agent: 'system', stage: 'run', event: 'started', itemId: null, ...overrides };
}
function sample(overrides: Partial<Measurement> = {}): Measurement {
  return { sha: head, at: end, sonar: 2, outdated: 3, gate, ...overrides };
}
const completed = [event(), event({ timestamp: end, event: 'completed' })];

test('completed observed run has a near-top, offline handover without changing unobserved reports', () => {
  const receipts = [receipt()];
  const observations = [sample()];
  const before = JSON.stringify({ receipts, completed, observations });
  const model = handover(receipts, completed, observations);
  assert.deepEqual(model.outcomes, { read_only: 1 });
  assert.equal(model.complete, true);
  assert.equal(model.elapsedMs, 6 * 60 * 60 * 1000);
  assert.deepEqual(model.lastSample, { at: end, revisions: [head], statuses: ['OK'], newIssues: [0],
    red: false, incomplete: false, predatesLog: false });
  const html = render('night', receipts, completed, undefined, observations);
  assert.ok(html.indexOf('Morning handover') < html.indexOf('What went wrong'));
  assert.match(html, /Elapsed window 6h 0m/);
  assert.match(html, /Revision bbbbbbbbbb\. Gate OK\./);
  assert.match(html, /0 new issues/);
  assert.match(html, /Last sample at <a href="observe.jsonl">2026-12-21T06:00:00.000Z<\/a> UTC/);
  assert.match(html, /Active work time is unknown/);
  assert.doesNotMatch(html, /<script| style=|https?:\/\//);
  assert.equal(render('night', receipts, completed), render('night', receipts, completed, undefined, []));
  assert.doesNotMatch(render('night', receipts, completed), /Morning handover/);
  assert.equal(JSON.stringify({ receipts, completed, observations }), before);
});

test('finding holds distinguish new and historical reasons from actual gate failures', () => {
  const r = receipt({ verdict: 'needs_human', reason: 'FINDING_UNVERIFIED', head, gate,
    finding: { status: 'unverified', reason: 'FINDING_NOT_RETURNED', itemId: 'example',
      rule: 'javascript:S1234', component: 'project:src/example.js', pr: 1, head } });
  for (const reason of ['FINDING_UNVERIFIED', 'GATE_FAILED'] as const) {
    r.reason = reason;
    const before = JSON.stringify(r);
    const model = handover([r], completed, [sample()]);
    assert.deepEqual(model.outcomes, { needs_human: 1 });
    assert.match(model.jobs[0]!.reason, /original SonarQube finding/);
    assert.doesNotMatch(model.jobs[0]!.reason, /quality gate did not pass/);
    if (reason === 'GATE_FAILED') assert.match(model.jobs[0]!.reason, /Historical generic GATE_FAILED: the gate was OK/);
    assert.equal(JSON.stringify(r), before);
  }
  for (const status of ['ERROR', 'NONE'] as const) {
    r.gate = { ...gate, status };
    assert.match(handover([r], completed, []).jobs[0]!.reason, /quality gate did not pass/);
  }
  delete r.gate;
  assert.match(handover([r], completed, []).jobs[0]!.reason, /quality gate did not pass/);
  r.gate = gate;
  delete r.finding;
  assert.match(handover([r], completed, []).jobs[0]!.reason, /quality gate did not pass/);
});

test('partial work and event-only items remain pending, with waiting distinguished from elapsed time', () => {
  const pending = receipt();
  delete pending.ended;
  const events = [event(), event({ event: 'waiting', reason: 'ITEM_PACING' }),
    event({ agent: 'verifier', stage: 'verify', itemId: 'no-receipt' })];
  const model = handover([pending], events, [sample({ sonar: null, gate: null })]);
  assert.equal(model.complete, false);
  assert.equal(model.elapsedMs, undefined);
  assert.equal(model.waitingEntries, 1);
  assert.deepEqual(model.outcomes, { incomplete: 2 });
  assert.equal(model.jobs.find(j => j.id === 'no-receipt')?.href, undefined);
  assert.equal(model.lastSample?.incomplete, true);
  assert.match(handoverSection(model), /Time spent waiting is unknown/);
  assert.match(handoverSection(model), /completion pending/);
  assert.match(handoverSection(model), /sample is partial or conflicting/);
  assert.match(handoverSection(model), /Gate unavailable/);
  assert.match(handoverSection(model), /New issue count unavailable/);
  assert.match(handoverSection(model), /1 wait event recorded/);
  assert.match(handoverSection(model), /Elapsed window unavailable/);
});

test('refusal-only run explains lockConflict with a specific local receipt and a safe action', () => {
  const r = receipt({ verdict: 'refused', reason: 'REFUSED_BY_TRIAGE', lockConflict: 'OTHER_PACKAGES_CHANGED' });
  const model = handover([r, { ...r }], completed, [sample()]);
  assert.deepEqual(model.outcomes, { refused: 1 });
  assert.equal(model.jobs[0]?.href, 'example-' + sha + '.html');
  const html = handoverSection(model);
  assert.match(html, /Other lockfile packages changed/);
  assert.match(html, /Triage refused/);
  assert.match(html, /Leave the policy unchanged/);
  assert.doesNotMatch(html, /1 merged/);
});

test('reverts, failures, incomplete work and stale gates come before successful receipt states', () => {
  const merged = receipt({ verdict: 'merged', head, merged: head, gate, postMerge: gate });
  const stale = receipt({ item: { id: 'stale', class: 'docs_drift' }, verdict: 'pr_open', head: sha, gate });
  const failed = receipt({ item: { id: 'failed', class: 'docs_drift' }, verdict: 'failed', reason: 'TESTS_FAILED' });
  const reverted = receipt({ item: { id: 'reverted', class: 'docs_drift' }, verdict: 'reverted' });
  const model = handover([merged, stale, failed, reverted], completed, [sample()]);
  assert.deepEqual(model.jobs.map(j => j.status), ['reverted', 'failed', 'pr_open', 'merged']);
  assert.equal(model.jobs.at(-1)?.priority, 6);
  assert.match(handoverSection(model), /Tests failed/);
  assert.match(handoverSection(model), /gate evidence is missing, stale or not clean/);
  assert.match(handoverSection(handover([receipt({ verdict: 'merged' })], completed, [sample()])), /Candidate gate evidence/);
  assert.match(handoverSection(handover([{ ...merged, postMerge: { ...gate, head: sha } }], completed, [sample()])), /Post-merge gate evidence/);
});

test('ambiguous snapshots count once and equal-time conflicting samples stay red and incomplete', () => {
  const r = receipt({ verdict: 'merged', head, merged: head, gate, postMerge: gate });
  const conflicting = { ...r, verdict: 'failed' as const, reason: 'GATE_FAILED' as const };
  for (const receipts of [[r, conflicting, r], [conflicting, r, conflicting]]) {
    const model = handover(receipts, completed, [sample(), sample({ gate: { ...gate, status: 'ERROR' } })]);
    assert.deepEqual(model.outcomes, { unknown: 1 });
    assert.match(model.jobs[0]!.reason, /Conflicting receipt snapshots/);
    assert.equal(model.lastSample?.red, true);
    assert.equal(model.lastSample?.incomplete, true);
  }
  const separateBases = handover([r, { ...r, base: head }, r], completed, [sample()]);
  assert.deepEqual(separateBases.outcomes, { merged: 2 });
  assert.deepEqual(separateBases.jobs.map(j => j.href).sort((a, b) => (a ?? '').localeCompare(b ?? '')), ['example-' + sha + '.html', 'example-' + head + '.html']);
  const reorderedGate = { newIssues: 0, status: 'OK', head } as const;
  assert.deepEqual(handover([r, { ...r, gate: reorderedGate }], completed, [sample()]).outcomes, { merged: 1 });
  assert.equal(handover([], completed, [sample(), sample({ gate: reorderedGate })]).lastSample?.incomplete, false);
  const stale = handover([], completed, [sample({ at }), sample({ at: end, gate: undefined })]);
  assert.equal(stale.lastSample?.at, end);
  assert.equal(stale.lastSample?.incomplete, true);
  assert.equal(handover([], completed, [sample({ at })]).lastSample?.predatesLog, false);
  assert.equal(handover([], completed, []).lastSample, undefined);
  assert.equal(handover([], completed, [sample({ gate: { ...gate, newIssues: 1 } })]).lastSample?.red, true);
  assert.equal(handover([], completed, [sample({ gate: { ...gate, status: 'NONE' } })]).lastSample?.incomplete, true);
  assert.equal(handover([], [...completed, event({ event: 'failed', reason: 'INTERRUPTED' })], []).complete, false);
});

test('only subsequent operational activity makes a sample stale, not normal run completion', () => {
  const shortlyAfter = '2026-12-21T06:00:00.012Z';
  const normal = [event(), event({ timestamp: shortlyAfter, event: 'completed' })];
  const fresh = handover([], normal, [sample()]);
  assert.equal(fresh.lastSample?.predatesLog, false);
  assert.doesNotMatch(handoverSection(fresh), /stale|Current branch health is unknown/);
  for (const later of [
    event({ timestamp: shortlyAfter, agent: 'merger', stage: 'merge', event: 'completed', itemId: 'changed' }),
    event({ timestamp: shortlyAfter, event: 'waiting' }),
    event({ timestamp: shortlyAfter, event: 'failed', reason: 'INTERRUPTED' }),
    event({ timestamp: shortlyAfter, event: 'resumed' }),
  ]) {
    const stale = handover([], [...normal, later], [sample()]);
    assert.equal(stale.lastSample?.predatesLog, true);
    assert.match(handoverSection(stale), /sample is stale after later operational activity/);
    assert.match(handoverSection(stale), /Current branch health is unknown/);
  }
  const simultaneous = event({ timestamp: end, agent: 'verifier', stage: 'verify', event: 'completed' });
  assert.equal(handover([], [...normal, simultaneous], [sample()]).lastSample?.predatesLog, false);
});

test('one urgent action leads and other attention items are counted inside closed details', () => {
  const urgent = receipt({ item: { id: 'dep-widget', class: 'dependency_bumps', name: '@team/widget',
    current: '1.0.0', wanted: '1.0.1' }, verdict: 'reverted' });
  const failed = receipt({ item: { id: 'failed', class: 'docs_drift' }, verdict: 'failed', reason: 'TESTS_FAILED' });
  const held = receipt({ item: { id: 'held', class: 'docs_drift' }, verdict: 'needs_human' });
  const html = handoverSection(handover([held, failed, urgent], completed, [sample()]));
  assert.match(html, /<h3>Next action<\/h3><p><strong>reverted<\/strong>/);
  assert.match(html, new RegExp('href="dep-widget-' + sha + '.html">@team/widget<'));
  assert.ok(html.indexOf('Inspect the revert') < html.indexOf('<details>'));
  assert.match(html, /<details><summary>2 other attention items<\/summary>\s*<ol>/);
  assert.ok(html.indexOf('Tests failed') > html.indexOf('<details>'));
  assert.doesNotMatch(html, /<details open|Next:|Elapsed window:|;/);
  const oneOther = handoverSection(handover([urgent, failed], completed, [sample()]));
  assert.match(oneOther, /1 other attention item<\/summary>/);
  assert.doesNotMatch(handoverSection(handover([urgent], completed, [sample()])), /<details>/);
});

test('red, partial and stale safety warnings precede expandable attention lists', () => {
  const receipts = [receipt({ verdict: 'failed' }), receipt({ item: { id: 'held', class: 'docs_drift' }, verdict: 'needs_human' })];
  for (const observation of [sample({ gate: { ...gate, status: 'ERROR', newIssues: 2 } }),
    sample({ gate: { ...gate, status: 'NONE', newIssues: null } }), sample({ sonar: null })]) {
    const html = handoverSection(handover(receipts, completed, [observation]));
    assert.ok(html.indexOf('before allowing further changes') < html.indexOf('<details>'));
    assert.ok(html.indexOf('before allowing further changes') >= 0);
    assert.match(html, /Revision bbbbbbbbbb/);
    assert.match(html, new RegExp('Gate ' + observation.gate!.status));
    assert.match(html, observation.gate?.newIssues === null ? /New issue count unavailable/ : /new issues/);
  }
  const html = handoverSection(handover(receipts, completed, [sample(), sample({ sha, gate: { head: sha, status: 'ERROR', newIssues: null } })]));
  assert.match(html, /Revision aaaaaaaaaa \/ bbbbbbbbbb/);
  assert.match(html, /Gate ERROR \/ OK/);
  assert.match(html, /partial or conflicting/);
  assert.match(html, /Red evidence was observed/);
});

test('elapsed hours and minutes are measured without inventing waiting or active time', () => {
  const events = [event(), event({ event: 'waiting' }),
    event({ event: 'completed', timestamp: '2026-12-21T07:23:59.000Z' })];
  const html = handoverSection(handover([], events, [sample()]));
  assert.match(html, /Elapsed window 7h 23m/);
  assert.match(html, /1 wait event recorded/);
  assert.match(html, /Time spent waiting is unknown\. Active work time is unknown/);
  assert.match(handoverSection(handover([], [event()], [])), /Elapsed window unavailable/);
  assert.match(handoverSection(handover([], [event()], [])), /No observation recorded/);
});

test('known gates and conflicts do not repeat a missing-reason placeholder', () => {
  for (const r of [receipt({ verdict: 'merged' }),
    receipt({ verdict: 'refused', lockConflict: 'INVALID_LOCK_ENTRY' })]) {
    assert.doesNotMatch(handoverSection(handover([r], completed, [sample()])), /No reason recorded/);
  }
  const r = receipt({ verdict: 'refused' });
  const model = handover([r, { ...r, verdict: 'needs_human' }], completed, [sample()]);
  assert.match(model.jobs[0]!.reason, /Conflicting receipt snapshots/);
  assert.doesNotMatch(model.jobs[0]!.reason, /No reason recorded/);
});

test('adversarial labels are escaped and cannot become local links', () => {
  const r = receipt({ item: { id: '"><img src=x onerror=alert(1)>', class: 'docs_drift' }, verdict: 'failed' });
  const model = handover([r], completed, [sample()]);
  assert.equal(model.jobs[0]?.href, undefined);
  const html = handoverSection(model);
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<img|href="javascript:|href="\/\//);
  assert.equal(handover([receipt({ base: '../escape' })], completed, []).jobs[0]?.href, undefined);
  const packageItem = { id: 'safe-item', class: 'dependency_bumps' as const,
    name: '<script>bad</script>', current: '1.0.0', wanted: '1.0.1' };
  const packageHtml = handoverSection(handover([receipt({ item: packageItem, verdict: 'failed',
    url: 'https://outside.example/action' })], completed, [sample()]));
  assert.match(packageHtml, /&lt;script&gt;bad&lt;\/script&gt;/);
  assert.doesNotMatch(packageHtml, /<script|https?:\/\/|onerror=/);
  assert.match(packageHtml, new RegExp('href="safe-item-' + sha + '.html"'));
  for (const name of ['', '   ']) {
    const model = handover([receipt({ item: { ...packageItem, name }, verdict: 'failed' })], completed, [sample()]);
    assert.equal(model.jobs[0]?.label, 'safe-item');
  }
});
