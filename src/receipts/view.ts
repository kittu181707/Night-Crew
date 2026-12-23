import type { Receipt, ImpactEvidence, ImpactCounts } from '../crew/contracts.js';
import type { RunEvent } from '../state/run-log.js';
import { esc, page, section } from '../report/page.js';

export function isDevFloor(r: Receipt) {
  return r.item.class === 'dependency_bumps' && (r.item as { kind?: string }).kind === 'dev_floor';
}

/** Proposal observations are not evidence of approval, publication or application. */
export function developmentEvidence(r: Receipt) {
  if (!isDevFloor(r)) return '';
  const item = r.item;
  const impact = r.impact;
  const before = impact?.locked.before;
  const unchanged = item.class === 'dependency_bumps' && impact?.inputs.lockBefore === 'observed' &&
    impact.inputs.lockAfter === 'observed' && before?.status === 'observed' &&
    impact.locked.after.status === 'observed' && before.value === item.wanted &&
    impact.locked.after.value === item.wanted;
  return '<p>Development minimum · declaration proposal; no upgrade or remediation is claimed.</p><p>' +
    (unchanged ? 'Installed version unchanged · ' + esc(before.value) + ' (observed in the proposed lockfile comparison).'
      : 'Installed version comparison unverified; unchanged is not established by the recorded impact data.') +
    '</p><small>Proposal observations do not establish approval or application. Check the receipt outcome and verification evidence.</small>';
}

export function name(r: Receipt) {
  const item = r.item;
  if (item.class === 'dependency_bumps' && isDevFloor(r)) return 'Development minimum · ' + item.name +
    ' · declared old minimum ' + item.current + ' → proposed minimum ' + item.wanted;
  if (item.class === 'dependency_bumps') return item.name + '  ' + item.current + ' → ' + item.wanted;
  if (item.class === 'sonar_fixes') return item.rule + ' · ' + item.path + ' #' + item.line;
  return item.id;
}
export function key(r: Receipt) { return r.item.id + '-' + r.base; }

export function decision(r: Receipt) {
  if (!r.ended) return 'Check the last recorded stage before continuing.';
  if (r.lockConflict) return [r.reason, r.lockConflict.replaceAll('_', ' ').toLowerCase()].join(' · ');
  if (r.verdict === 'pr_open') return 'Review PR #' + r.pr + ' and decide whether to merge.';
  if (r.reason === 'AGENT_DEFERRED') return 'Review the held change and decide whether to proceed.';
  if (r.verdict === 'needs_human') return 'Inspect the last attempt and decide whether to retry.';
  return r.reason ?? r.verdict?.replaceAll('_', ' ') ?? 'Unfinished';
}

export function lines(events: readonly RunEvent[], id?: string) {
  return events.map((e, index) => !id || e.itemId === id
    ? `<li id="L${index + 1}" value="${index + 1}"><code>${esc(e.timestamp)} · ${esc(e.agent)} / ${esc(e.stage)} · ${esc(e.event)} ${esc(e.reason ?? '')} ${esc(e.itemId ?? '')}</code></li>`
    : '').join('');
}

export function workerEvidence(r: Receipt) {
  return r.attempts.map(a => {
    const calls = a.worker?.map(c => esc(c.provider) + ' · ' + esc(c.outcome)).join(' → ');
    const detail = calls || (a.failure && esc(a.failure));
    return detail ? '<p>Tirion ' + esc(a.n) + ' · ' + detail + '</p>' : '';
  }).join('');
}

export function retryEvidence(r: Receipt) {
  return (r.flaky_retry ?? []).map(h => `<article><b>flaky_retry · ${esc(h.scope)} · ${h.runs[1]?.result === 'pass' ? 'retry passed · first failure retained' : 'retry did not pass'}</b>
    <code>${esc(h.sha)}</code><ol>${h.runs.map((run, i) => `<li>Run ${i + 1} · ${esc(run.result)}${run.result === 'TESTS_FAILED'
      ? `<p>${esc(run.failure.testName ?? "")} ${esc(run.failure.name)} · ${esc(run.failure.message)}</p><pre>${esc(JSON.stringify(run.diagnostics))}</pre>`
      : run.result === 'pass' ? `<pre>${esc(JSON.stringify(run.counts))}</pre>` : ''}</li>`).join('')}</ol>
    ${h.runs.length < 2 ? '<p>Retry result not recorded. An interrupted retry is not repeated.</p>' : ''}</article>`).join('');
}

/** Escaped HTML fragment for individual receipts and Morning Report consumers. */
export function impactEvidence(r: Receipt) {
  const impact = r.impact;
  if (!impact) return '';
  const show = <T>(e: ImpactEvidence<T>, format: (value: T) => string): string => e.status === 'observed'
    ? format(e.value) : esc(e.status === 'limit' ? 'Assessment work limit reached' : e.status + ' input or field');
  const declared = (e: typeof impact.declared.before) => show(e, v => esc(v.section) + ' · ' + esc(v.requirement));
  const count = (v: ImpactCounts) => `${esc(v.added)} added · ${esc(v.removed)} removed · ${esc(v.changed)} changed`;
  return `<article><p>Declared before → after · ${declared(impact.declared.before)} → ${declared(impact.declared.after)}</p>
    <p>Locked before → after · ${show(impact.locked.before, esc)} → ${show(impact.locked.after, esc)}</p>
    <p>Diff observed · ${show(impact.lines, v => `${esc(v.added)} added + ${esc(v.removed)} removed = ${esc(v.total)} lines`)} / policy cap · ${esc(impact.lineCap)}</p>
    <p>Other lock package entries · ${show(impact.packages, count)}</p>
    <p>Target requirement entries · ${show(impact.requirements, v => count(v) + ' · Sample of up to five names · ' + (v.sample.length ? v.sample.map(esc).join(', ') : 'none'))}</p>
    <small>Inputs · ${Object.entries(impact.inputs).map(([key, status]) => esc(key) + ' · ' + esc(status)).join(' · ')}</small>
    <p>Counts compare the proposed lockfile with the base. Other entries exclude the root and the direct target. Nested copies count separately. Requirement changes count each name once per dependency section.</p>
    <small>Missing, invalid or unavailable inputs leave counts unknown. Policy, tests and gates determine approval.</small></article>`;
}

function checks(r: Receipt) {
  const tests = r.tests;
  const counts = tests ? (['total','failed','skipped','assertions'] as const).map((key) =>
    `<tr><th>${key}</th><td>${esc(tests.before[key])}</td><td>${esc(tests.after[key])}</td></tr>`).join('') : '';
  const gate = r.gate;
  const analysis = gate ? `${esc(gate.status)} · ${esc(gate.newIssues)} new issues · ${gate.head === r.head ? 'Head matched' : 'Head mismatch'}<code>${esc(gate.head)}</code>` : 'No analysis recorded.';
  return section('02', 'Clean build &amp; tests', (counts
    ? `<table><tr><th>Metric</th><th>Before</th><th>After</th></tr>${counts}</table><small>Totals include pending tests. Assertions are static matches.</small>`
    : '<p>No test result recorded.</p>') + retryEvidence(r)) +
    section('03', 'SonarQube', `<article>${analysis}</article><p>Post-merge gate · ${esc(r.postMerge?.status)}</p>${r.postMerge ? '<p>New issues on main · ' + esc(r.postMerge.newIssues) + '</p>' : ''}`);
}

export function receiptPage(r: Receipt, events: readonly RunEvent[]) {
  const file = key(r);
  const pr = r.url && /^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/pull\/\d+$/.test(r.url)
    ? `<p><a href="${esc(r.url)}/files">Review diff on GitHub ↗</a> · <a href="${esc(r.url)}/checks">Analysis checks ↗</a></p>` : '';
  const diff = r.diff ? `${esc(r.diff.files)} files · ${esc(r.diff.lines)} lines changed` : 'No verified diff recorded';
  const attempts = r.attempts.map((a) => `<li>${esc(a.strategy ?? 'Proposal')} · ${esc(a.result)}</li>`).join('');
  const evidence = `<article><b>${diff}</b>${pr}<p>${esc(r.lockConflict ? decision(r) : r.reason ?? decision(r))}</p>
    <code>Base · ${esc(r.base)}</code><code>Head · ${esc(r.head)}</code>
    <code>Policy · ${esc(r.policyHash)}</code><code>Author · ${esc(r.author?.id)} / Verifier · ${esc(r.verifier?.id)}</code>
    ${r.merged ? '<code>Merge · ' + esc(r.merged) + '</code>' : ''}${r.reverted ? '<code>Revert · ' + esc(r.reverted) + '</code>' : ''}</article>
    ${attempts ? '<ol>' + attempts + '</ol>' : 'No proposal attempted.'}${workerEvidence(r)}`;
  const decisions = r.decisions ?? [];
  const focus = decisions.findLast((d) => d.role === 'reporter')?.action;
  const review = decisions.length ? section('05', 'Omega decisions', '<ol>' + decisions.map((d) =>
    `<li>${esc(d.role)} · ${esc(d.action)} <small>${esc(d.source)} · ${esc(d.at)}</small></li>`).join('') + '</ol>') : '';
  const lead = focus === 'risk' ? r.reason ?? decision(r)
    : focus === 'validation' ? 'Test total · ' + (r.tests?.after.total ?? 'Not recorded') + ' / Gate · ' + (r.gate?.status ?? 'Not recorded')
    : diff;
  const highlight = focus ? `<article><small>Reporter focus · ${esc(focus)}</small><p>${esc(lead)}</p></article>` : '';
  return page(name(r), 'Change receipt', r.item.id + ' · ' + (r.ended ? r.verdict : 'in progress'),
    `<a href="index.html">← Morning Report</a> · <a href="${esc(file)}.json">Source JSON</a><p>${esc(r.started)} — ${esc(r.ended)}</p>` +
    (r.promotion ? '<article>Reverified existing PR #' + esc(r.promotion.pr) + ' from ' + esc(r.promotion.sourceRun) + ' against its original base and head.</article>' : '') +
    highlight + section('01', 'Change &amp; policy', developmentEvidence(r) + evidence) +
    (r.impact ? section('01a', 'Dependency impact', impactEvidence(r)) : '') + checks(r) +
    section('04', 'Omega log lines', '<ol>' + lines(events,r.item.id) + '</ol>') + review);
}
