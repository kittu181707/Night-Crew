import { lockConflict } from '../policy/dependencies.js';
import { alignLockFloor } from '../policy/floors.js';
import { devFloorPreviews, floorAvailable, floorCapacity, floorConfig, floorDuplicate, isDevFloor, reserveFloor } from './dev-floors.js';
import { assessDependencyImpact } from './impact.js';
import { isDeepStrictEqual } from 'node:util';
import { branchFor, type Pull } from '../adapters/github.js';
import { WorkerFailure, strategies, verifierCritiques, type Attempt } from '../adapters/tirion.js';
import { authorizeAction, triage, verifyBase, verifyChange, verifyGate, verifyIdentity, verifyTestCounts,
  type Reason, type WorkItem } from '../policy/check.js';
import type { Context, FlakyRetry, Job, Receipt, TestRun } from './contracts.js';
import { TestsFailed } from '../adapters/results.js';
import type { DecisionReason } from './reasons.js';

export function stop(receipt: Receipt, reason: Reason, verdict: Receipt['verdict'] = 'failed') {
  receipt.reason = reason;
  receipt.verdict = verdict;
  const last = receipt.attempts.at(-1);
  if (last && !last.result) last.result = reason;
}

export async function discover(ctx: Context) {
  const { services: { git, docker, sonar }, state, lock: { policy } } = ctx;
  const items: WorkItem[] = [];
  if (policy.classes.dependency_bumps.enabled && (!git.has || await git.has(state.base, 'package-lock.json'))) {
    const manifest = await git.file(state.base, 'package.json');
    const packageLock = await git.file(state.base, 'package-lock.json');
    const results = await docker.audit(manifest, packageLock);
    for (const item of results) {
      if (item.class === 'dependency_bumps' && !isDevFloor(item)) items.push(item);
    }
    if (floorConfig(ctx)) {
      const floors = await devFloorPreviews({ lock: ctx.lock, git, head: state.base, manifest, packageLock,
        audit: results, capacity: floorCapacity(ctx) });
      ctx.devFloorPreview = { base: state.base, candidates: floors.candidates };
      items.push(...floors.items);
    }
  }
  if (policy.target.sonar_project_key && policy.classes.sonar_fixes.enabled) items.push(...await sonar.scout());
  const completed = new Set(state.receipts.filter((r) => r.reason !== 'BASE_MOVED').map((r) => r.item.id));
  return items.filter((item) => !completed.has(item.id));
}

export async function scout(ctx: Context, action: string) {
  const { state } = ctx;
  state.queue ??= await discover(ctx);
  if (state.active) return;
  state.queue = state.queue.filter(item => !isDevFloor(item) || floorAvailable(ctx));
  const index = state.queue.findIndex((candidate) => candidate.id === action);
  if (index < 0 && state.queue.length) throw new Error('Unknown candidate');
  const [item] = state.queue.splice(index, 1);
  if (!item) return;
  state.active = { receipt: { item, policyHash: ctx.lock.hash, base: state.base, started: new Date().toISOString(), attempts: [] } };
  state.lastItemStartedAt = ctx.overnight?.now() ?? Date.now();
  ctx.save();
}

export async function screen(ctx: Context, job: Job, action: string) {
  const { receipt: r } = job;
  const { policy } = ctx.lock;
  if (isDevFloor(r.item) && !floorAvailable(ctx, r)) return stop(r, 'REFUSED_BY_TRIAGE', 'refused');
  const eligible = triage(policy, r.item);
  if (!eligible.ok) return stop(r, eligible.reason, 'refused');
  if (action === 'defer') return stop(r, 'AGENT_DEFERRED', 'needs_human');
  if (!policy.trust_level) { r.verdict = 'read_only'; return; }
  const allowed = authorizeAction(policy, 'pr', ctx.state.usage);
  if (!allowed.ok) return stop(r, allowed.reason, 'refused');
  if (ctx.promotions !== undefined) {
    const pin = await promotionPin(ctx, r);
    if (!pin) return stop(r, 'DUPLICATE_WORK', 'refused');
    r.promotion = structuredClone(pin);
    ctx.save();
    return;
  }
  const git = ctx.services.git;
  if (await git.hasOpenItem?.(r.item.id)) return stop(r, 'DUPLICATE_WORK', 'refused');
  const name = branchFor(r.item.id, r.base);
  const existing = await git.head(name) ?? await git.find(name);
  const base = verifyBase(r.base, await git.base(), !!existing);
  if (!base.ok) stop(r, base.reason, 'refused');
}

export async function fix(ctx: Context, job: Job, action: string) {
  const { receipt: r } = job;
  if (r.verdict || job.proposal || job.retry) return;
  const { services: { git, tirion, docker }, lock: { policy } } = ctx;
  if (isDevFloor(r.item)) {
    if (!floorAvailable(ctx, r)) return stop(r, 'REFUSED_BY_TRIAGE', 'refused');
    if (await floorDuplicate(ctx, r)) return stop(r, 'DUPLICATE_WORK', 'refused');
  }
  const path = r.item.class === 'sonar_fixes' ? r.item.path : 'package.json';
  if (!Object.hasOwn(strategies, action)) return stop(r, 'AGENT_DEFERRED', 'needs_human');
  const strategy = strategies[action as keyof typeof strategies];
  const n = (r.attempts.length + 1) as Attempt;
  // A failed refresh on a later attempt must not retain the previous proposal's impact.
  delete r.impact;
  const attempt: Receipt['attempts'][number] = { n, strategy };
  r.attempts.push(attempt);
  try {
    const before = await git.file(r.base, path);
    const after = await tirion.edit(policy, r.item, before, n, strategy, call => {
      (attempt.worker ??= []).push(call);
    }, r.verifierFeedback);
    const changes = [{ path, before, after }];
    if (r.item.class === 'dependency_bumps') {
      const lock = await git.file(r.base, 'package-lock.json');
      changes.push({ path: 'package-lock.json', before: lock,
        after: isDevFloor(r.item) ? alignLockFloor(r.item, lock) : await docker.refresh(after, lock) });
      r.impact = assessDependencyImpact(r.item.name, changes, policy.limits.max_diff_lines);
    }
    job.proposal = changes;
  } catch (error) {
    if (error instanceof WorkerFailure) {
      attempt.failure = error.code;
      if (!['INVALID_CHANGE', 'NO_CHANGE'].includes(error.code)) {
        return stop(r, 'PROPOSAL_FAILED', 'needs_human');
      }
    }
    stop(r, 'PROPOSAL_FAILED');
    job.retry = true;
  }
}

function byPath(a: { path: string }, b: { path: string }) { return a.path.localeCompare(b.path); }

export async function promotionPin(ctx: Context, r: Receipt) {
  if (isDevFloor(r.item)) return;
  const pins = ctx.promotions?.filter(pin => pin.item.class === 'dependency_bumps' && !isDevFloor(pin.item)
    && isDeepStrictEqual(pin.item, r.item) && pin.base === r.base);
  if (pins?.length !== 1) return;
  const pin = pins[0]!;
  if (r.base !== ctx.state.base || (r.promotion && !isDeepStrictEqual(r.promotion, pin))
    || (r.head !== undefined && r.head !== pin.head) || (r.pr !== undefined && r.pr !== pin.pr)) return;
  const { git } = ctx.services;
  const { target } = ctx.lock.policy;
  const name = branchFor(r.item.id, r.base);
  if (await git.base() !== pin.base || await git.head(name) !== pin.head) return;
  const pr = await git.find(name);
  if (pr?.state !== 'open' || pr.number !== pin.pr || pr.head.sha !== pin.head || pr.base.sha !== pin.base
    || pr.head.ref !== name || pr.base.ref !== target.base_branch
    || pr.head.repo.full_name !== target.repo || pr.base.repo.full_name !== target.repo) return;
  return pin;
}

async function publish(ctx: Context, job: Job) {
  const { receipt: r, proposal } = job;
  const { services: { git }, state, lock: { policy } } = ctx;
  const name = branchFor(r.item.id, r.base);
  if (!proposal || !r.author || !r.verifier || !verifyIdentity(r.author, r.verifier).ok) {
    throw new Error('Missing independent proposal');
  }
  const permission = { action: 'pr', usage: state.usage } as const;
  const approved = verifyChange(policy, r.item, proposal, permission);
  if (!approved.ok) {
    if (approved.reason === 'REFUSED_BY_TRIAGE' && r.item.class === 'dependency_bumps') {
      const lockfile = proposal.find(change => change.path === 'package-lock.json');
      if (lockfile?.before && lockfile.after) {
        r.lockConflict = lockConflict(r.item.name, lockfile.before, lockfile.after);
      }
    }
    return stop(r, approved.reason, 'refused');
  }
  if (ctx.promotions !== undefined) {
    const pin = await promotionPin(ctx, r);
    if (!pin || !r.promotion) return stop(r, 'DUPLICATE_WORK');
    const actual = await git.diff(pin.base, pin.head);
    const result = verifyChange(policy, r.item, actual, permission);
    if (!result.ok) return stop(r, result.reason, 'refused');
    if (!isDeepStrictEqual(actual.toSorted(byPath), proposal.toSorted(byPath))) return stop(r, 'DUPLICATE_WORK');
    r.head = pin.head;
    r.diff = { files: result.files, lines: result.lines };
    ctx.save();
    return;
  }
  if (isDevFloor(r.item)) {
    if (!floorAvailable(ctx, r)) return stop(r, 'REFUSED_BY_TRIAGE', 'refused');
    if (await floorDuplicate(ctx, r)) return stop(r, 'DUPLICATE_WORK', 'refused');
    if (!reserveFloor(ctx, r)) return stop(r, 'REFUSED_BY_TRIAGE', 'refused');
  }
  if (await git.base() !== r.base) return stop(r, 'BASE_MOVED');
  if (!r.head) {
    r.head = await git.prepare(r.base, proposal);
    ctx.save();
  }
  const branch = await git.head(name);
  if (!branch) await git.publish(name, r.head);
  else if (branch !== r.head) return stop(r, 'DUPLICATE_WORK');
  const actual = await git.diff(r.base, r.head);
  const result = verifyChange(policy, r.item, actual, permission);
  if (!result.ok) return stop(r, result.reason, 'refused');
  if (!isDeepStrictEqual(actual.toSorted(byPath), proposal.toSorted(byPath))) return stop(r, 'DUPLICATE_WORK');
  r.diff = { files: result.files, lines: result.lines };
}

async function testRun(ctx: Context, sha: string): Promise<TestRun> {
  try {
    return { result: 'pass', counts: await ctx.services.docker.test(ctx.lock.policy.target.repo, sha) };
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'TESTS_FAILED') return { result: 'BUILD_FAILED' };
    const failed = error instanceof TestsFailed ? error : new TestsFailed();
    return { result: 'TESTS_FAILED', failure: failed.failure, diagnostics: failed.diagnostics,
      ...(failed.exitCode !== undefined && { exitCode: failed.exitCode }) };
  }
}

async function tested(ctx: Context, r: Receipt, scope: FlakyRetry['scope'], sha: string): Promise<TestRun> {
  let history = r.flaky_retry?.find(h => h.scope === scope && h.sha === sha);
  if (!history) {
    const first = await testRun(ctx, sha);
    if (first.result !== 'TESTS_FAILED') return first;
    history = { scope, sha, runs: [first] };
    (r.flaky_retry ??= []).push(history);
    // Persist the first failure before starting another fresh Docker suite.
    ctx.save();
  }
  if (history.runs.length > 1) return history.runs[1]!;
  // A crash after dispatch is ambiguous: never launch a third suite on resume.
  if (history.retryStarted) return history.runs[0]!;
  history.retryStarted = true;
  ctx.save();
  const retry = await testRun(ctx, sha);
  history.runs.push(retry);
  ctx.save();
  return retry;
}

async function build(ctx: Context, r: Receipt) {
  if (r.tests || !r.head) return;
  const { state } = ctx;
  if (!state.baseline) {
    const before = await tested(ctx, r, 'baseline', r.base);
    if (before.result !== 'pass') return stop(r, before.result);
    state.baseline = before.counts;
    const history = r.flaky_retry?.find(h => h.scope === 'baseline' && h.sha === r.base);
    if (history) state.baselineFlakyRetry = history;
    else delete state.baselineFlakyRetry;
    ctx.save();
  } else if (state.baselineFlakyRetry?.sha === r.base && !r.flaky_retry?.some(h => h.scope === 'baseline' && h.sha === r.base)) {
    (r.flaky_retry ??= []).push(structuredClone(state.baselineFlakyRetry));
    ctx.save();
  }
  const after = await tested(ctx, r, 'candidate', r.head);
  if (after.result !== 'pass') return stop(r, after.result);
  r.tests = { before: state.baseline, after: after.counts };
  if (!verifyTestCounts(state.baseline, after.counts).ok) stop(r, 'TESTS_FAILED');
  ctx.save();
}

export function samePull(pr: Pull | undefined, r: Receipt) {
  return pr?.state === 'open' && pr.head.sha === r.head && pr.base.sha === r.base && (!r.pr || r.pr === pr.number);
}

async function open(ctx: Context, job: Job) {
  const { receipt: r } = job;
  const { git } = ctx.services;
  const name = branchFor(r.item.id, r.base);
  if (ctx.promotions !== undefined) {
    const pin = await promotionPin(ctx, r);
    if (!pin || !r.promotion || r.head !== pin.head) return stop(r, 'DUPLICATE_WORK');
    r.pr = pin.pr;
    r.url = 'https://github.com/' + ctx.lock.policy.target.repo + '/pull/' + pin.pr;
    ctx.save();
    return;
  }
  if (isDevFloor(r.item)) {
    if (!floorAvailable(ctx, r) || !reserveFloor(ctx, r)) return stop(r, 'REFUSED_BY_TRIAGE', 'refused');
    if (await floorDuplicate(ctx, r)) return stop(r, 'DUPLICATE_WORK', 'refused');
  }
  if (await git.base() !== r.base) return stop(r, 'BASE_MOVED');
  let pr = await git.find(name);
  if (pr && !job.publishing) return stop(r, 'DUPLICATE_WORK');
  if (!pr) {
    if (r.pr || await git.head(name) !== r.head) return stop(r, 'DUPLICATE_WORK');
    job.publishing = true;
    ctx.save();
    pr = await git.open(name, r.item.id);
  }
  if (!samePull(pr, r)) return stop(r, 'DUPLICATE_WORK');
  if (!r.pr) {
    r.pr = pr.number;
    r.url = 'https://github.com/' + ctx.lock.policy.target.repo + '/pull/' + pr.number;
    ctx.state.usage.prs++;
    ctx.save();
  }
}

async function revise(ctx: Context, job: Job, reason?: DecisionReason) {
  const { receipt: r, proposal } = job;
  const attempt = r.attempts.at(-1);
  if (r.item.class !== 'sonar_fixes' || !proposal || !attempt || r.head || r.pr || r.merged
    || job.publishing || job.merging || ctx.promotions !== undefined
    || !reason || reason === 'REASON_UNAVAILABLE' || !verifierCritiques.includes(reason)) {
    return stop(r, 'AGENT_DEFERRED', 'needs_human');
  }
  if (r.attempts.length >= ctx.lock.policy.limits.max_attempts_per_item) return stop(r, 'ATTEMPTS_EXHAUSTED', 'needs_human');
  if (!r.author || !r.verifier || !verifyIdentity(r.author, r.verifier).ok) throw new Error('Missing independent proposal');
  const check = verifyChange(ctx.lock.policy, r.item, proposal, { action: 'pr', usage: ctx.state.usage });
  if (!check.ok) return stop(r, check.reason, 'refused');
  const name = branchFor(r.item.id, r.base);
  if (await ctx.services.git.head(name) || await ctx.services.git.find(name)) return stop(r, 'DUPLICATE_WORK');
  if (await ctx.services.git.base() !== r.base) return stop(r, 'BASE_MOVED');
  r.verifierFeedback = { attempt: attempt.n, reason };
  stop(r, 'AGENT_DEFERRED');
  job.retry = true;
  delete job.proposal;
  ctx.save();
}

export async function verify(ctx: Context, job: Job, action: string, reason?: DecisionReason) {
  const { receipt: r } = job;
  if (r.verdict) return;
  if (isDevFloor(r.item) && !floorAvailable(ctx, r)) return stop(r, 'REFUSED_BY_TRIAGE', 'refused');
  if (action === 'revise') return revise(ctx, job, reason);
  if (action !== 'verify') return stop(r, 'AGENT_DEFERRED', 'needs_human');
  if (ctx.promotions !== undefined || !r.pr) await publish(ctx, job);
  if (r.verdict) return;
  await build(ctx, r);
  if (r.verdict) return;
  await open(ctx, job);
  if (r.verdict || !r.pr || !r.head) return;
  try {
    r.gate = await ctx.services.sonar.gate(r.pr, r.head, ctx.gateTimeoutMs ?? 300000);
    if (!verifyGate(r.head, r.gate).ok) return stop(r, 'GATE_FAILED');
  } catch { return stop(r, 'GATE_FAILED'); }
  if (r.item.class === 'sonar_fixes') {
    const finding = ctx.services.sonar.finding;
    const observed = finding ? await finding.call(ctx.services.sonar, r.item, r.pr, r.head).catch(() => undefined) : undefined;
    r.finding = observed ?? { status: 'unverified', reason: 'UNAVAILABLE', itemId: r.item.id,
      rule: r.item.rule, component: ctx.lock.policy.target.sonar_project_key + ':' + r.item.path, pr: r.pr, head: r.head };
    const f = r.finding;
    if (f.status !== 'fixed' || f.resolution !== 'FIXED' || !/^sonar-[a-f0-9]{16}$/.test(r.item.id)
      || f.itemId !== r.item.id || f.rule !== r.item.rule
      || f.component !== ctx.lock.policy.target.sonar_project_key + ':' + r.item.path || f.pr !== r.pr || f.reason !== undefined
      || f.head !== r.head || f.revisionBefore !== r.head || f.revisionAfter !== r.head) {
      r.finding = { ...f, status: 'unverified', reason: f.reason ?? 'IDENTITY_MISMATCH' };
      delete r.finding.resolution;
      return stop(r, 'FINDING_UNVERIFIED', 'needs_human');
    }
  }
  if (await ctx.services.git.base() !== r.base) return stop(r, 'BASE_MOVED');
  if (ctx.promotions !== undefined && !await promotionPin(ctx, r)) return stop(r, 'DUPLICATE_WORK');
  if (!samePull(await ctx.services.git.find(branchFor(r.item.id, r.base)), r)) return stop(r, 'DUPLICATE_WORK');
  r.attempts.at(-1)!.result = 'pass';
  // A verified existing PR consumes the same policy slot as a newly opened PR.
  if (r.promotion) ctx.state.usage.prs++;
  r.verdict = 'pr_open';
  ctx.record(r);
}
