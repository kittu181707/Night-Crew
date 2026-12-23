import type { Context, Job, Receipt } from './contracts.js';
import { branchFor } from '../adapters/github.js';
import { stop, samePull } from './steps.js';
import { floorAvailable, floorConfig, isDevFloor } from './dev-floors.js';
import { verifyChange, verifyGate, verifyTestCounts, verifyIdentity } from '../policy/check.js';

function evidence(ctx: Context, r: Receipt) {
  return r.policyHash === ctx.lock.hash && r.author && r.verifier && r.tests && r.head && r.pr && r.gate && r.diff
    && verifyIdentity(r.author, r.verifier).ok && verifyTestCounts(r.tests.before, r.tests.after).ok
    && verifyGate(r.head, r.gate).ok && r.attempts.at(-1)?.result === 'pass';
}

async function squash(ctx: Context, job: Job) {
  const r = job.receipt;
  const { git, sonar } = ctx.services;
  const name = branchFor(r.item.id, r.base);
  const pr = await git.find(name);
  if (!pr || pr.head.sha !== r.head || pr.number !== r.pr) return stop(r, 'DUPLICATE_WORK');
  if (job.merging && pr.merged_at && pr.merge_commit_sha) {
    // A lost response must never trigger a second merge.
    return pr.merge_commit_sha;
  }
  if (!samePull(pr, r) || await git.base() !== r.base) return stop(r, 'BASE_MOVED');
  const check = verifyChange(ctx.lock.policy, r.item, await git.diff(r.base, pr.head.sha),
    { action: 'merge', usage: ctx.state.usage });
  if (!check.ok) return stop(r, check.reason, 'refused');
  try {
    r.gate = await sonar.gate(pr.number, pr.head.sha, ctx.gateTimeoutMs ?? 300000);
    if (!verifyGate(pr.head.sha, r.gate).ok) return stop(r, 'GATE_FAILED');
  } catch { return stop(r, 'GATE_FAILED'); }
  ctx.lock.assertUnchanged();
  job.merging = true;
  ctx.record(r);
  ctx.save();
  return git.merge(name, pr);
}

export async function watch(ctx: Context, r: Receipt, merged: string) {
  const { services: { git, sonar }, lock: { policy } } = ctx;
  try {
    r.postMerge ??= await sonar.gate(policy.target.base_branch, merged, policy.post_merge.poll_gate_minutes * 60000);
  } catch { return stop(r, 'GATE_FAILED', 'needs_human'); }
  if (verifyGate(merged, r.postMerge).ok) {
    r.verdict = 'merged';
    return;
  }
  if (r.postMerge.head !== merged || r.postMerge.status !== 'ERROR') return stop(r, 'GATE_FAILED', 'needs_human');
  ctx.save();
  ctx.lock.assertUnchanged();
  const main = await git.base();
  if (main === merged) r.reverted = await git.revert(merged, r.base);
  else if (await git.matches(main, merged, r.base)) r.reverted = main;
  else return stop(r, 'BASE_MOVED', 'needs_human');
  stop(r, 'GATE_FAILED', 'reverted');
}

export async function merge(ctx: Context, job: Job, action: string) {
  const r = job.receipt;
  // This hard class ceiling also covers old receipts and interrupted merge checkpoints.
  if (r.item.class === 'sonar_fixes' || (isDevFloor(r.item)
    && (floorConfig(ctx)?.max_trust_level !== 2 || !floorAvailable(ctx, r)))) return;
  if (ctx.lock.policy.trust_level !== 2 || r.verdict !== 'pr_open') return;
  if (!job.merging && action !== 'merge') return stop(r, 'AGENT_DEFERRED', 'needs_human');
  if (!evidence(ctx, r)) return stop(r, 'REFUSED_BY_TRIAGE', 'refused');
  if (!r.merged) {
    const merged = await squash(ctx, job);
    if (!merged) return;
    r.merged = merged;
    ctx.state.usage.merges++;
    ctx.save();
  }
  // The merged tree must equal the verified head, with exactly the pinned base as parent.
  if (!await ctx.services.git.matches(r.merged, r.base, r.head!)) return stop(r, 'BASE_MOVED', 'needs_human');
  await watch(ctx, r, r.merged);
}
