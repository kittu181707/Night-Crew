import type { Receipt } from '../crew/contracts.js';
import type { RunEvent } from '../state/run-log.js';
import { AGENTS } from '../state/run-log.js';
import { developmentEvidence, isDevFloor, key, name } from '../receipts/view.js';
import { esc } from './page.js';

/** Optional advisory codes, not free-form model explanations or approval evidence. */
export function decisionCodes(value: unknown): string[] {
  if (typeof value === 'string') value = [value];
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((code): code is string =>
    typeof code === 'string' && code === code.trim() && /^[A-Z][A-Z0-9_]{0,47}$/.test(code)))].slice(0, 4);
}

export function shiftNotes(receipts: readonly Receipt[], events: readonly RunEvent[]) {
  return AGENTS.filter(agent => agent !== 'system').map(agent => {
    const recorded = receipts.flatMap(r => (r.decisions ?? [])
      .filter(d => d.role === agent && (d.source === 'model' || d.source === 'constraint'))
      .map(d => {
        const advisory = d as { reason?: unknown; reasonCodes?: unknown };
        const codes = decisionCodes([
          ...decisionCodes(advisory.reason), ...decisionCodes(advisory.reasonCodes),
        ]);
        return `<li>${d.source === 'model' ? 'Model decision' : 'Constraint (not a model choice)'} · ` +
          `${esc(d.action.slice(0, 80))}${d.action.length > 80 ? '…' : ''}${codes.length ? ' · ' + codes.map(esc).join(', ') : ''} · ` +
          `<a href="${esc(key(r))}.html">Receipt</a>${isDevFloor(r) ? ' · ' + esc(name(r)) + developmentEvidence(r) : ''}</li>`;
      }));
    const index = events.findLastIndex(e => e.agent === agent);
    const last = events[index];
    const log = last ? `<p>Last logged event · <a href="#L${index + 1}">${esc(last.stage)} / ${esc(last.event)}</a>` +
      `${last.reason ? ' · ' + esc(last.reason) : ''}</p>` : '<p>No agent log event recorded.</p>';
    return `<article><b>${agent}</b>${log}` +
      (recorded.length ? `<small>Latest recorded decisions (up to four; full history in receipts)</small><ul>${recorded.slice(-4).join('')}</ul>`
        : '<p>Model decisions and constraints not recorded in receipts.</p>') + '</article>';
  }).join('');
}

/** One short entry per affected receipt; verbose diagnostics stay in its evidence view. */
export function receiptTrouble(r: Receipt) {
  const finding = (r as { finding?: { status?: unknown; resolution?: unknown; reason?: unknown } | null }).finding;
  const unverified = r.item.class === 'sonar_fixes' && finding?.status === 'unverified';
  const findingReasons = decisionCodes(typeof finding?.reason === 'string' ? finding.reason : undefined);
  const sonar = r.item.class !== 'sonar_fixes' ? '' : '<p>SonarQube original finding · ' +
    (unverified ? 'unverified' : finding?.status === 'fixed' && finding.resolution === 'FIXED'
      ? 'fixed (resolution FIXED)' : 'verification not recorded') +
    (findingReasons.length ? ' · ' + findingReasons.map(esc).join(', ') : '') +
    '. Quality gate · ' + (r.gate ? esc(r.gate.status) : 'not recorded') +
    '. A green gate alone does not verify the original finding.</p>';
  const historicalFinding = finding?.status === 'unverified' && r.gate?.status === 'OK';
  const reasonLabel = (reason: string) => historicalFinding && reason === 'GATE_FAILED'
    ? 'Historical generic GATE_FAILED (gate OK; original finding unverified)' : reason;
  const reasons = new Set<string>();
  if (r.reason) reasons.add(reasonLabel(r.reason));
  const recordedAttempts = r.attempts ?? [];
  for (const a of recordedAttempts) {
    if (a.result && a.result !== 'pass') reasons.add(reasonLabel(a.result));
    if (a.failure) reasons.add(reasonLabel(a.failure));
  }
  const attempts = recordedAttempts.map(a => `Attempt ${a.n}${a.n > 1 ? ' (retry)' : ''}: ${a.result ? reasonLabel(a.result) : 'result not recorded'}`);
  const retries = (r.flaky_retry ?? []).map(h => `${h.scope} flaky_retry: ` +
    (h.runs.map((run, i) => `run ${i + 1} ${run.result}`).join(' → ') || 'test results not recorded') +
    (h.runs.length < 2 ? (h.retryStarted ? '; retry started, result not recorded' : '; retry not recorded as started') : ''));
  const repeated = recordedAttempts.length > 1 || recordedAttempts.some(a => a.failure || (a.result && a.result !== 'pass'));
  if (r.ended && !['refused', 'failed', 'reverted', 'needs_human'].includes(r.verdict ?? '') && !repeated && !retries.length && !unverified) return '';
  const action = !r.ended ? 'Check the last recorded stage before continuing.'
    : unverified ? 'Verify the original SonarQube finding before accepting the fix; the gate is separate evidence.'
      : r.verdict === 'reverted' ? 'Inspect the revert and gate evidence before another change.'
      : r.verdict === 'refused' ? 'Review the refusal; do not bypass the policy.'
        : r.verdict === 'failed' || r.verdict === 'needs_human' ? 'Inspect the failure before deciding whether to retry.'
          : 'Review the retained failure evidence before accepting the outcome.';
  return `<article><a href="${esc(key(r))}.html">${esc(r.item.id)} → receipt</a>` +
    `<p>${esc(r.ended ? r.verdict : 'in progress')} · ${esc([...reasons].join(', ') || 'Reason not recorded')}</p>` +
    (attempts.length || retries.length ? `<p>${esc([...attempts, ...retries].join(' · '))}</p>` : '') +
    sonar + (isDevFloor(r) ? '<p>' + esc(name(r)) + '</p>' + developmentEvidence(r) : '') + `<p>Action: ${action}</p></article>`;
}
