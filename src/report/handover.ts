import type { Measurement, Receipt } from '../crew/contracts.js';
import type { Reason } from '../policy/check.js';
import type { RunEvent } from '../state/run-log.js';
import { esc, section } from './page.js';
import { summarize } from './summary.js';
import { isDevFloor, name } from '../receipts/view.js';

export interface HandoverJob {
  id: string;
  label: string;
  href: string | undefined;
  status: string;
  reason: string;
  action: string;
  priority: number;
}
export interface Handover {
  jobs: HandoverJob[];
  outcomes: Record<string, number>;
  complete: boolean;
  elapsedMs: number | undefined;
  waitingEntries: number;
  lastSample: {
    at: string;
    revisions: string[];
    statuses: string[];
    newIssues: (number | null)[];
    red: boolean;
    incomplete: boolean;
    predatesLog: boolean;
  } | undefined;
}

const reasons: Record<Reason, string> = {
  BLOCKED_PATH: 'The proposal touched a blocked path.',
  DIFF_TOO_LARGE: 'The proposal exceeded policy limits.',
  SUPPRESSION_ADDED: 'The proposal added a forbidden suppression.',
  TESTS_REMOVED: 'Tests or assertions were removed.',
  BUILD_FAILED: 'The build failed.',
  TESTS_FAILED: 'Tests failed.',
  GATE_FAILED: 'The required quality gate did not pass.',
  FINDING_UNVERIFIED: 'The original SonarQube finding was not affirmatively verified; a green gate alone is not proof.',
  DUPLICATE_WORK: 'Existing work prevented another change.',
  BASE_MOVED: 'The base revision changed.',
  REFUSED_BY_TRIAGE: 'Triage refused the item under the current policy.',
  ATTEMPTS_EXHAUSTED: 'The attempt limit was reached.',
  INTERRUPTED: 'Execution was interrupted.',
  ITEM_PACING: 'The crew waited between items.',
  PROPOSAL_FAILED: 'The worker did not produce an acceptable proposal.',
  AGENT_DEFERRED: 'The agent held the change for review.',
};
const conflicts: Record<NonNullable<Receipt['lockConflict']>, string> = {
  DEPENDENCY_REQUIREMENTS_CHANGED: 'The target package’s dependency requirements changed.',
  OTHER_PACKAGES_CHANGED: 'Other lockfile packages changed.',
  PACKAGE_METADATA_CHANGED: 'Package metadata changed beyond the allowed artifact update.',
  INVALID_LOCK_ENTRY: 'The lockfile entry could not be validated.',
};

function localReceipt(r: Receipt): string | undefined {
  if (!/^[a-z][a-z0-9.-]{0,47}$/i.test(r.item.id) || !/^[a-f0-9]{40}$/.test(r.base)) return undefined;
  return r.item.id + '-' + r.base + '.html';
}

function gateProblem(r: Receipt): string | undefined {
  if (r.verdict !== 'merged' && r.verdict !== 'pr_open') return undefined;
  if (!r.gate || r.gate.head !== r.head || r.gate.status !== 'OK' || r.gate.newIssues !== 0) {
    return 'Candidate gate evidence is missing, stale or not clean.';
  }
  if (r.verdict === 'merged' && (!r.merged || !r.postMerge || r.postMerge.head !== r.merged ||
    r.postMerge.status !== 'OK' || r.postMerge.newIssues !== 0)) {
    return 'Post-merge gate evidence is missing, stale or not clean.';
  }
  return undefined;
}

function job(r: Receipt): HandoverJob {
  const status = r.ended ? r.verdict ?? 'unknown' : 'incomplete';
  const gate = gateProblem(r);
  let priority = 6;
  let action = 'Retain the evidence. No action is indicated.';
  if (status === 'reverted') {
    priority = 0;
    action = 'Inspect the revert and main’s gate before considering another change.';
  } else if (status === 'failed') {
    priority = 1;
    action = 'Inspect the failed check and last attempt before retrying.';
  } else if (status === 'incomplete' || status === 'unknown') {
    priority = 2;
    action = 'Check the last checkpoint and existing PR before resuming. Do not duplicate work.';
  } else if (gate) {
    priority = 3;
    action = 'Obtain fresh gate evidence for the exact revision. Do not merge or retry blindly.';
  } else if (status === 'needs_human' || status === 'pr_open') {
    priority = 4;
    action = 'Review the receipt and held change before deciding whether to proceed.';
  } else if (status === 'refused') {
    priority = 5;
    action = 'Inspect the refusal and any lockfile diff. Leave the policy unchanged.';
  }
  const historicalFinding = r.reason === 'GATE_FAILED' && r.finding?.status === 'unverified' && r.gate?.status === 'OK';
  const reason = [historicalFinding
    ? 'Historical generic GATE_FAILED: the gate was OK, but the original SonarQube finding was unverified.'
    : r.reason ? reasons[r.reason] : undefined,
    r.lockConflict ? conflicts[r.lockConflict] : undefined, gate].filter(Boolean).join(' ');
  const label = r.item.class === 'dependency_bumps' && typeof r.item.name === 'string' && r.item.name.trim()
    ? r.item.name : r.item.id;
  return { id: r.item.id, label: isDevFloor(r) ? name(r) : label, href: localReceipt(r), status,
    reason: reason || 'No reason recorded.', action, priority };
}

function gateStamp(gate: Receipt['gate']): unknown {
  return gate ? [gate.head, gate.status, gate.newIssues] : null;
}

function receiptJobs(receipts: readonly Receipt[]): Map<string, HandoverJob> {
  const groups = new Map<string, HandoverJob>();
  const signatures = new Map<string, Set<string>>();
  for (const receipt of receipts) {
    const next = job(receipt);
    const key = JSON.stringify([receipt.item.id, receipt.base]);
    const previous = groups.get(key);
    const signature = JSON.stringify([receipt.base, receipt.ended, receipt.verdict, receipt.reason, receipt.lockConflict,
      receipt.head, receipt.merged, gateStamp(receipt.gate), gateStamp(receipt.postMerge)]);
    const seen = signatures.get(key) ?? new Set<string>();
    seen.add(signature);
    signatures.set(key, seen);
    if (!previous || next.priority < previous.priority) groups.set(key, next);
  }
  for (const [key, entry] of groups) {
    if (signatures.get(key)!.size <= 1) continue;
    groups.set(key, { ...entry, status: 'unknown', priority: Math.min(2, entry.priority),
      reason: 'Conflicting receipt snapshots. The outcome is unknown. A receipt records ' + entry.status.replaceAll('_', ' ') + '. ' +
        (entry.reason === 'No reason recorded.' ? '' : entry.reason),
      action: 'Reconcile the receipt with the checkpoint and existing PR before taking action.' });
  }
  return groups;
}

function lastSample(events: readonly RunEvent[], samples: readonly Measurement[]): Handover['lastSample'] {
  const latest = [...samples].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1);
  if (!latest) return undefined;
  const peers = samples.filter(m => Date.parse(m.at) === Date.parse(latest.at));
  const conflicting = new Set(peers.map(m => JSON.stringify([m.sha, m.sonar, m.outdated, gateStamp(m.gate ?? undefined)]))).size > 1;
  return {
    at: latest.at,
    revisions: [...new Set(peers.map(m => m.sha))].sort((a, b) => a.localeCompare(b)),
    statuses: [...new Set(peers.map(m => m.gate?.status ?? 'unavailable'))].sort((a, b) => a.localeCompare(b)),
    newIssues: [...new Set(peers.map(m => m.gate?.newIssues ?? null))],
    red: peers.some(m => m.gate?.status === 'ERROR' || (m.gate?.newIssues ?? 0) > 0),
    incomplete: conflicting || peers.some(m => m.sonar === null || m.outdated === null || !m.gate ||
      m.gate.head !== m.sha || m.gate.status === 'NONE' || m.gate.newIssues === null),
    predatesLog: events.some(e => Date.parse(e.timestamp) > Date.parse(latest.at) &&
      !(e.agent === 'system' && e.stage === 'run' && e.event === 'completed' && e.itemId === null)),
  };
}

/** Pure projection of validated local evidence. Conflicting snapshots never establish success. */
export function handover(receipts: readonly Receipt[], events: readonly RunEvent[], samples: readonly Measurement[]): Handover {
  const groups = receiptJobs(receipts);
  const recorded = new Set(receipts.map(r => r.item.id));
  for (const event of events) {
    if (!event.itemId || recorded.has(event.itemId)) continue;
    recorded.add(event.itemId);
    groups.set(event.itemId, { id: event.itemId, label: event.itemId, href: undefined, status: 'incomplete', priority: 2,
      reason: 'An item was logged but no receipt was recorded.',
      action: 'Inspect the run log and checkpoint before resuming. Do not create duplicate work.' });
  }
  const jobs = [...groups.values()].sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  const outcomes: Record<string, number> = {};
  for (const entry of jobs) outcomes[entry.status] = (outcomes[entry.status] ?? 0) + 1;
  const summary = summarize([], [...events]);
  const lastRunEvent = events.filter(e => e.agent === 'system' && e.stage === 'run').at(-1);
  return {
    jobs, outcomes, complete: lastRunEvent?.event === 'completed', elapsedMs: summary.durationMs,
    waitingEntries: events.filter(e => e.agent === 'system' && e.stage === 'run' && e.event === 'waiting').length,
    lastSample: lastSample(events, samples),
  };
}

function sampleDetail(sample: Handover['lastSample']): string {
  if (!sample) return '<p>No observation recorded. Branch health is unknown.</p>';
  const warnings = [sample.red ? 'Red evidence was observed.' : '',
    sample.incomplete ? 'The sample is partial or conflicting.' : '',
    sample.predatesLog ? 'The sample is stale after later operational activity.' : ''].filter(Boolean);
  const warning = warnings.length
    ? `<p><strong>${esc(warnings.join(' '))} Inspect the observation and exact revision’s gate before allowing further changes. Current branch health is unknown.</strong></p>` : '';
  const revisions = sample.revisions.map(sha => sha.slice(0, 10)).join(' / ');
  const issues = sample.newIssues.map(n => n === null ? 'unavailable' : String(n)).join(' / ');
  return `${warning}<p>Last sample at <a href="observe.jsonl">${esc(sample.at)}</a> UTC.
    Revision ${esc(revisions)}. Gate ${esc(sample.statuses.join(' / '))}.
    ${issues === 'unavailable' ? 'New issue count unavailable' : esc(issues) + ' new issues'}.</p>`;
}

function jobDetail(entry: HandoverJob): string {
  const label = entry.href ? `<a href="${esc(entry.href)}">${esc(entry.label)}</a>` : esc(entry.label);
  return `<p><strong>${esc(entry.status.replaceAll('_', ' '))}</strong> · ${label}.</p>
    <p>${esc(entry.action)}</p><p>${esc(entry.reason)}</p>`;
}

function elapsedWindow(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return 'Elapsed window unavailable.';
  const minutes = Math.floor(ms / 60000);
  return `Elapsed window ${Math.floor(minutes / 60)}h ${minutes % 60}m.`;
}

export function handoverSection(model: Handover): string {
  const [first, ...others] = model.jobs.filter(j => j.priority < 6);
  const details = others.length ? `<details><summary>${others.length} other attention ${others.length === 1 ? 'item' : 'items'}</summary>
    <ol>${others.map(j => `<li>${jobDetail(j)}</li>`).join('')}</ol></details>` : '';
  const outcomes = Object.entries(model.outcomes).map(([status, count]) => `${count} ${status.replaceAll('_', ' ')}`).join(' · ');
  return section('00', 'Morning handover', `<article><h3>Next action</h3>${first ? jobDetail(first) : '<p>No item action recorded.</p>'}
    ${sampleDetail(model.lastSample)}
    ${model.complete ? '' : '<p><strong>Run incomplete. Inspect the run log and last checkpoint before resuming. The stop time is unknown.</strong></p>'}
    ${details}<p>${esc(outcomes || 'No item outcomes recorded')}. ${model.complete ? 'Run completion logged.' : 'Run completion pending.'}</p>
    <p>${esc(elapsedWindow(model.elapsedMs))} ${esc(model.waitingEntries)} wait ${model.waitingEntries === 1 ? 'event' : 'events'} recorded.
    Time spent waiting is unknown. Active work time is unknown.</p>
    <small>Receipt states are not independent verification. Each item and base revision pair is counted once. Wait events include read-only monitoring, not measured active time.</small></article>`);
}
