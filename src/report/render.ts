import type { Measurement, Receipt } from '../crew/contracts.js';
import type { RunEvent } from '../state/run-log.js';
import { decision, developmentEvidence, impactEvidence, key, lines, name, retryEvidence, workerEvidence } from '../receipts/view.js';
import { esc, page, section } from './page.js';
import { summarize } from './summary.js';
import { handover, handoverSection } from './handover.js';
import { receiptTrouble, shiftNotes } from './shift-notes.js';

export interface Measurements { before: Measurement; after: Measurement; notes?: string[] | undefined }

function inventory(m?: Measurements) {
  const row = (label: string, field: 'sonar' | 'outdated') =>
    `<tr><th>${label}</th><td>${esc(m?.before[field])}</td><td>${esc(m?.after[field])}</td></tr>`;
  return `<table><tr><th>Repository</th><th>Before</th><th>After</th></tr>
    ${row('Open SonarQube issues','sonar')}${row('Outdated direct dependencies','outdated')}</table>` +
    (m ? `<small>${esc(m.before.at)} → ${esc(m.after.at)}</small><code>${esc(m.before.sha)} → ${esc(m.after.sha)}</code>`
      : '<p class="muted">This run did not capture repository totals.</p>');
}

function row(r: Receipt, warn = false) {
  const status = r.ended ? r.verdict?.replaceAll('_',' ') : 'in progress';
  const impact = r.impact ? '<details><summary>Proposed dependency impact</summary>' + impactEvidence(r) + '</details>' : '';
  return `<div class="row"><div><a href="${esc(key(r))}.html">${esc(name(r))} →</a><p>${esc(decision(r))}</p>${workerEvidence(r)}${developmentEvidence(r)}${impact}</div>
    <span class="tag ${warn ? 'warn' : ''}">${esc(status)}</span></div>`;
}

function timeline(events: readonly RunEvent[]) {
  const span = events.length ? Math.max(1, Date.parse(events.at(-1)!.timestamp) - Date.parse(events[0]!.timestamp)) : 1;
  const bars = events.map((e,i) => {
    const next = events[i + 1];
    const length = next ? Math.max(1, Date.parse(next.timestamp) - Date.parse(e.timestamp)) : 1;
    const label = esc(e.timestamp + ' · ' + e.stage + ' ' + e.event);
    const alert = ['failed','reverted','refused','resumed','needs_human'].includes(e.event);
    return `<a href="#L${i+1}" class="duration-${Math.min(100, Math.round(length * 100 / span))} ${alert ? 'alert' : ''}" title="${label}" aria-label="${label}"></a>`;
  }).join('');
  return `<div class="track">${bars}</div><small>${events.length} events · Amber marks exceptions and resumes. Minimum width keeps short stages visible.</small>
    <details><summary>Inspect the run log</summary><ol>${lines(events)}</ol></details>`;
}

function duration(ms?: number) {
  if (ms === undefined || ms < 0) return 'Duration unavailable';
  const seconds = Math.floor(ms / 1000);
  return Math.floor(seconds / 3600) + 'h ' + Math.floor(seconds / 60) % 60 + 'm ' + seconds % 60 + 's';
}

function observations(samples: Measurement[]) {
  if (!samples.length) return '';
  const revisions = new Set(samples.map(m => m.sha));
  const failures = samples.filter(m => m.gate?.status === 'ERROR').length;
  const partial = samples.filter(m => m.sonar === null || m.outdated === null ||
    m.gate?.newIssues == null || m.gate.status === 'NONE').length;
  const rows = samples.map(m => `<tr><th scope="row">${esc(m.at)}</th><td title="${esc(m.sha)}">${esc(m.sha.slice(0, 10))}</td>
    <td>${esc(m.gate?.status)}</td><td>${esc(m.gate?.newIssues)}</td><td>${esc(m.sonar)}</td><td>${esc(m.outdated)}</td></tr>`).join('');
  return `<article><b>Branch monitoring</b>
    <p>${samples.length} observations · ${revisions.size} revisions · ${failures} gate failures · ${partial} partial samples</p>
    <small>Gate and new issues match the sampled revision. Open issues are project totals. Waiting time includes read-only monitoring.</small>
    <details><summary>Inspect observations</summary><div class="samples" tabindex="0" role="region" aria-label="Branch observations">
    <table><thead><tr><th>UTC</th><th>Commit</th><th>Gate</th><th>New issues</th><th>Open issues</th><th>Outdated</th></tr></thead>
    <tbody>${rows}</tbody></table></div><a href="observe.jsonl">Raw observations ↗</a></details></article>`;
}

export function render(runId: string, receipts: Receipt[], events: RunEvent[], measurements?: Measurements, samples: Measurement[] = []) {
  const s = summarize(receipts, events);
  const stats = { Seen: s.seen, Merged: s.merged, Waiting: s.waiting, Refused: s.refused, Failed: s.failed, Reverted: s.reverted };
  const totals = Object.entries(stats).map(([label,n]) => `<div><b>${n}</b>${label}</div>`).join('');
  const group = (...states: string[]) => receipts.filter((r) => r.ended && states.includes(r.verdict ?? ''));
  const trouble = receipts.map(receiptTrouble).join('');
  const retries = receipts.map(r => {
    const evidence = retryEvidence(r);
    return evidence ? `<details><summary>${esc(name(r))} · Retry evidence</summary><a href="${esc(key(r))}.html">Receipt →</a>${evidence}</details>` : '';
  }).join('');
  const exceptions = events.map((e, i) => ({ e, line: i + 1 }))
    .filter(({ e }) => ['failed', 'refused', 'reverted', 'needs_human'].includes(e.event))
    .map(({ e, line }) => `<li><a href="#L${line}">${esc(e.agent)} / ${esc(e.stage)} · ${esc(e.event)}</a>` +
      `${e.reason ? ' · ' + esc(e.reason) : ''}${e.attempt ? ' · attempt ' + e.attempt : ''}</li>`).join('');
  const logged = exceptions ? `<p>Observed log exceptions · inspect before retrying:</p><ul>${exceptions}</ul>` : '';
  const resumes = s.resumes.map(({ previous, next, timestamp, line }) => {
    return `<article><b>Resumed · line ${line}</b> · ${esc(timestamp)}
      <p>Last event · ${esc(previous?.stage)} ${esc(previous?.event)} at ${esc(previous?.timestamp)}</p>
      <p>Resume point · ${esc(next?.stage)} · ${esc(next?.itemId)}</p><p>Action: check the saved stage and receipt before continuing.</p></article>`;
  }).join('');
  const interrupted = s.end ? '' : '<article>Run incomplete. No completion event was logged. The exact stop time is unknown. Action: inspect the last log event before resuming.</article>';
  const read = group('read_only').map((r) => row(r)).join('');
  const extra = read ? `<details><summary>${s.readOnly} read-only findings</summary>${read}</details>` : '';
  const meta = (s.start ?? 'Start unavailable') + ' — ' + (s.end ?? 'Incomplete') + ' · ' + duration(s.durationMs);
  const review = measurements?.notes?.map(note => `<p>${esc(note)}</p>`).join('');
  return page('Morning Report', runId, meta,
    (review ? `<article>${review}</article>` : '') +
    `<div class="stats">${totals}</div>${s.unfinished ? '<p>Unfinished items · ' + s.unfinished + '</p>' : ''}` +
    (samples.length ? handoverSection(handover(receipts, events, samples)) : '') +
    '<p class="warn">Public revert-on-red remains unproven. Recorded merges, gates or sandbox tests do not establish public automatic-revert evidence.</p>' +
    section('01','What went wrong',interrupted + trouble + resumes + logged || '<p>No exceptions recorded in the supplied receipts or log.</p>') +
    section('01a','Shift notes','<p>Selections are not proof of execution. Missing records mean unknown, not zero activity.</p>' + shiftNotes(receipts, events)) +
    (retries ? section('01b','Retry evidence',retries) : '') +
    section('02','Merged changes',group('merged').map((r) => row(r)).join('')) +
    section('03','Waiting for you',group('pr_open','needs_human').map((r) => row(r)).join('')) +
    section('04','Before and after',inventory(measurements) + observations(samples) + extra) +
    section('05','Timeline',timeline(events)) +
    `<footer><a href="../${esc(runId)}.jsonl">Original run log ↗</a> · All times UTC</footer>`);
}
