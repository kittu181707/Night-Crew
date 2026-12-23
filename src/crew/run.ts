import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { generate } from '../report/generate.js';
import { Journal } from '../state/journal.js';
import { openRunLog, type RunLog, type RunEventInput } from '../state/run-log.js';
import { merge } from './merge.js';
import { orchestrate, type Role } from './omega.js';
import { turn } from './decisions.js';
import { floorAvailable, isDevFloor } from './dev-floors.js';
import { isHold, type DecisionReason } from './reasons.js';
import { discover, scout, screen, fix, verify, promotionPin, stop } from './steps.js';
import type { Context, Options, Job, Receipt, State } from './contracts.js';

function recoverable(receipt: Receipt) {
  return receipt.verdict === 'refused' && receipt.head === undefined && receipt.pr === undefined
    && receipt.merged === undefined && receipt.reverted === undefined
    && (receipt.reason === 'REFUSED_BY_TRIAGE' || receipt.reason === 'DIFF_TOO_LARGE');
}

const stages = { scout: 'scout', triage: 'triage', fixer: 'fix', verifier: 'verify', merger: 'merge', reporter: 'report' } as const;

function record(options: Options, receipt: Receipt) {
  const dir = join(options.directory, options.runId);
  mkdirSync(dir, { recursive: true });
  if (!/^[a-z][a-z0-9.-]{0,47}$/i.test(receipt.item.id)) throw new Error('Invalid item ID');
  const file = join(dir, receipt.item.id + '-' + receipt.base + '.json');
  writeFileSync(file + '.tmp', JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600, flush: true });
  renameSync(file + '.tmp', file);
}

function report(ctx: Context, job: Job) {
  const r = job.receipt;
  if (job.retry && (r.head || r.pr || r.merged || job.publishing || job.merging || ctx.promotions !== undefined)) job.retry = false;
  if (job.retry && r.attempts.length < ctx.lock.policy.limits.max_attempts_per_item) return;
  if (job.retry) {
    job.retry = false;
    r.verdict = 'needs_human';
    r.reason = 'ATTEMPTS_EXHAUSTED';
  }
  if (!r.verdict) throw new Error('Missing verdict');
  r.ended = new Date().toISOString();
  ctx.record(r);
}

function describeStage(event: RunEventInput, job: Job) {
  const r = job.receipt;
  if (r.reason) event.reason = r.reason;
  const attempt = r.attempts.at(-1);
  if (attempt) event.attempt = attempt.n;
  switch (r.verdict) {
    case 'refused':
    case 'failed':
    case 'needs_human':
    case 'reverted':
      event.event = r.verdict;
      break;
    default:
      event.event = 'completed';
  }
}

function handlers(ctx: Context, log: RunLog) {
  const { state, lock } = ctx;
  const bind = (agent: Role, work: (job: Job, action: string, reason?: DecisionReason) => void | Promise<void>) => async (action: string, constrained: boolean, reason?: DecisionReason) => {
    lock.assertUnchanged();
    if (!isDeepStrictEqual(state.promotions, ctx.promotions)) throw new Error('Promotion pins changed');
    const event: RunEventInput = { agent, itemId: state.active?.receipt.item.id ?? null, stage: stages[agent], event: 'started' };
    if (action === 'skip' || action === 'empty') {
      log.append({ ...event, event: 'skipped' });
      return;
    }
    log.append(event);
    try {
      if (agent === 'scout') {
        if (!state.active && ctx.overnight && ctx.overnight.now() >= ctx.overnight.until) {
          throw new Error('Overnight deadline reached with unfinished work');
        }
        await scout(ctx, action);
      }
      const job = state.active;
      if (job) {
        event.itemId = job.receipt.item.id;
        if (agent === 'fixer' && !job.receipt.verdict) job.receipt.author = { id: agent, role: agent };
        if (agent === 'verifier' && !job.receipt.verdict) job.receipt.verifier = { id: agent, role: agent };
        const selected = state.selected ??= {};
        if (selected[agent]) reason = job.receipt.decisions?.filter(d => d.role === agent && d.action === action).at(-1)?.reason ?? reason;
        if (!selected[agent]) {
          selected[agent] = action;
          (job.receipt.decisions ??= []).push({ role: agent, action, source: constrained ? 'constraint' : 'model',
            at: new Date().toISOString(), ...(reason && { reason }) });
          if (isHold(action)) job.receipt.hold = { role: agent, source: constrained ? 'constraint' : 'model', ...(reason && { reason }) };
          ctx.save();
        }
        await work(job, action, reason);
        describeStage(event, job);
      } else event.event = 'completed';
      lock.assertUnchanged();
      log.append(event);
    } catch (error) {
      log.append({ ...event, event: 'failed', reason: 'INTERRUPTED' });
      throw error;
    }
  };
  return {
    scout: bind('scout', () => {}),
    triage: bind('triage', (job, action) => screen(ctx, job, action)),
    fixer: bind('fixer', (job, action) => fix(ctx, job, action)),
    verifier: bind('verifier', (job, action, reason) => verify(ctx, job, action, reason)),
    merger: bind('merger', async (job, action) => {
      if (ctx.promotions === undefined) return merge(ctx, job, action);
      const r = job.receipt;
      if (r.verdict !== 'pr_open') return;
      if (!job.merging && !await promotionPin(ctx, r)) return stop(r, 'DUPLICATE_WORK');
      return merge(ctx, job, action);
    }),
    reporter: bind('reporter', (job) => report(ctx, job)),
  };
}

function advance(ctx: Context) {
  const { state } = ctx;
  delete state.checkpoint;
  delete state.selected;
  if (state.active?.retry) {
    delete state.active.receipt.reason;
    delete state.active.receipt.verdict;
    delete state.active.retry;
  } else {
    if (state.active) {
      const r = state.active.receipt;
      state.receipts.push(r);
      if (r.reason === 'BASE_MOVED' && !r.pr && state.receipts.filter((v) => v.item.id === r.item.id).length < 3) {
        state.queue?.push(r.item);
      }
    }
    delete state.active;
  }
  ctx.save();
}

// The journal is authoritative; rewriting this projection also repairs a crash
// between saving a sample and writing its separate, report-safe history file.
function observations(ctx: Context) {
  const dir = join(ctx.directory, ctx.runId);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'observe.jsonl');
  writeFileSync(file + '.tmp', (ctx.state.observations ?? []).map(sample => JSON.stringify(sample) + '\n').join(''), { mode: 0o600, flush: true });
  renameSync(file + '.tmp', file);
}

async function wait(ctx: Context, log: RunLog, observe: boolean, paceUntil?: number) {
  const until = paceUntil ?? ctx.overnight!.until;
  const clock = ctx.overnight ?? { now: Date.now, until, intervalMs: until - Date.now(),
    sleep: (ms: number) => new Promise<void>(resolve => globalThis.setTimeout(resolve, ms)) };
  ctx.lock.assertUnchanged();
  const remaining = Math.min(until, clock.until) - clock.now();
  if (remaining <= 0) return;
  log.append({ agent: 'system', itemId: null, stage: 'run', event: 'waiting',
    ...(paceUntil !== undefined && { reason: 'ITEM_PACING' }) });
  ctx.save();
  await clock.sleep(Math.min(clock.intervalMs, remaining));
  ctx.lock.assertUnchanged();
  // Observe the actual branch, never an item's old base or its proposed head.
  const head = await ctx.services.git.base();
  if (observe && ctx.services.measure) {
    const sample = await ctx.services.measure(head);
    (ctx.state.observations ??= []).push(sample);
    ctx.state.after = sample;
    ctx.save();
    observations(ctx);
  }
  if (!ctx.state.active && head !== ctx.state.base) {
    if (ctx.recoverDependencies) throw new Error('Target changed during refusal recovery');
    ctx.state.base = head;
    delete ctx.state.baseline;
    delete ctx.state.baselineFlakyRetry;
    if (!observe || paceUntil !== undefined) delete ctx.state.queue;
  }
  ctx.save();
}

async function execute(options: Options, journal: Journal, log: RunLog) {
  const { lock, services: { git }, runId } = options;
  lock.assertUnchanged();
  const previous = journal.load<State>();
  if (previous && !isDeepStrictEqual(previous.promotions, options.promotions)) throw new Error('Promotion pins changed');
  if (previous?.finished) return previous.receipts;
  const run = { agent: 'system', itemId: null, stage: 'run' } as const;
  log.append({ ...run, policyHash: lock.hash, event: previous ? 'resumed' : 'started' });
  const state: State = previous ?? { base: await git.base(), receipts: [], usage: { prs: 0, merges: 0 },
    ...(options.promotions !== undefined && { promotions: structuredClone(options.promotions) }) };
  const ctx: Context = { ...options, state, save: () => journal.save(state), record: (r) => record(options, r) };
  const measure = options.services.measure;
  const clock = options.overnight;
  if (measure && !state.before) {
    state.before = await measure(clock ? await git.base() : state.base);
    if (clock) (state.observations ??= []).push(state.before);
  }
  ctx.save();
  if (clock) observations(ctx);
  const expired = () => !!clock && clock.now() >= clock.until;
  const deadline = (): never => {
    ctx.save();
    throw new Error('Overnight deadline reached with unfinished work');
  };
  while (clock || state.active || !state.queue || state.queue.length) {
    lock.assertUnchanged();
    if (options.recoverDependencies && !state.active) {
      // Check before any base refresh or discovery: only policy refusals may
      // consume another distinct item from the persisted queue.
      if (state.usage.prs !== 0 || state.usage.merges !== 0 || !state.receipts.every(recoverable)) break;
      if (await git.base() !== state.base) throw new Error('Target changed during refusal recovery');
      if (state.queue) {
        const completed = new Set(state.receipts.map(r => r.item.id));
        state.queue = state.queue.filter(item => !completed.has(item.id));
        ctx.save();
        if (!state.queue.length) break;
      }
    }
    if (!state.active && expired()) {
      if (state.checkpoint && state.checkpoint.phase !== 'finished') deadline();
      break;
    }
    const itemLimit = !!options.maxItems && state.receipts.length >= options.maxItems;
    const prLimit = lock.policy.trust_level > 0 && state.usage.prs >= lock.policy.limits.max_prs_per_night;
    if (!state.active && itemLimit && !clock) break;
    if (clock && !state.active && (itemLimit || prLimit)) {
      await wait(ctx, log, true);
      continue;
    }
    if (!state.active && state.queue) {
      const head = await git.base();
      if (head !== state.base) {
        if (options.promotions !== undefined) throw new Error('Promotion base changed');
        if (options.recoverDependencies) throw new Error('Target changed during refusal recovery');
        state.base = head;
        delete state.baseline;
        delete state.baselineFlakyRetry;
        delete state.queue;
      }
    }
    if (!state.queue) {
      state.queue = await discover(ctx);
      if (options.recoverDependencies && await git.base() !== state.base) throw new Error('Target changed during refusal recovery');
      if (clock) {
        // discover excludes completed IDs; retain the existing BASE_MOVED retry cap too.
        state.queue = state.queue.filter(item => state.receipts.filter(r => r.item.id === item.id && r.reason === 'BASE_MOVED').length < 3);
      }
      ctx.save();
    }
    // Also constrain persisted queues; discovery-only limits are not restart-safe.
    if (!state.active && state.queue.some(isDevFloor)) {
      state.queue = state.queue.filter(item => !isDevFloor(item) || floorAvailable(ctx));
      ctx.save();
    }
    if (clock && !state.active && !state.queue.length) {
      await wait(ctx, log, true);
      // Refresh both audit and Sonar even if the branch did not move.
      if (!expired()) delete state.queue;
      ctx.save();
      continue;
    }
    if (clock && !state.active && expired()) break;
    if (!state.active && state.queue.length && lock.policy.min_minutes_between_items > 0 && state.lastItemStartedAt !== undefined) {
      const readyAt = state.lastItemStartedAt + lock.policy.min_minutes_between_items * 60000;
      if ((clock?.now() ?? Date.now()) < readyAt) {
        await wait(ctx, log, !!clock, readyAt);
        continue;
      }
    }
    if (state.checkpoint?.phase !== 'finished') {
      try {
        await orchestrate({ id: runId }, handlers(ctx, log), (checkpoint) => {
          lock.assertUnchanged();
          const item = state.active?.receipt.item.id ?? 'discovery';
          journal.snapshot(item, state.base, checkpoint.nextNodeIds[0] ?? checkpoint.phase, checkpoint);
          state.checkpoint = checkpoint;
          ctx.save();
        }, {
          model: options.model,
          async turn(role) {
            lock.assertUnchanged();
            const action = state.selected?.[role];
            if (action) return { choices: [action], evidence: null, instructions: 'Resume saved decision' };
            return turn(ctx, role);
          },
        }, state.checkpoint);
      } catch (error) {
        // Only Omega's model-stage failure is retryable. Policy, tools, storage
        // and service failures must retain their existing fail-closed behavior.
        if (!clock || !(error instanceof Error) || error.message !== 'Omega stage failed') throw error;
        log.append({ ...run, event: 'failed', reason: 'INTERRUPTED' });
        ctx.save();
        if (expired()) deadline();
        await wait(ctx, log, false);
        if (expired()) deadline();
        log.append({ ...run, event: 'resumed' });
        continue;
      }
    }
    advance(ctx);
    // A previous idle sample is not the final measurement of new work.
    if (clock) {
      delete state.after;
      ctx.save();
    }
  }
  lock.assertUnchanged();
  if (measure) {
    if (!clock || !state.after) {
      state.after ??= await measure(await git.base());
      if (clock) {
        (state.observations ??= []).push(state.after);
        ctx.save();
        observations(ctx);
      }
    }
    const dir = join(options.directory, runId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'measurements.json'), JSON.stringify({ runId, before: state.before, after: state.after,
      ...(clock && { notes: [String(state.queue?.length ?? 0) + ' findings remained unstarted at the end of the window.'] }) }, null, 2) + '\n', { flush: true });
  }
  if (clock) {
    const dir = join(options.directory, runId);
    mkdirSync(dir, { recursive: true });
    const pending = { runId, base: state.base, unstarted: (state.queue ?? []).map(item => item.id) };
    writeFileSync(join(dir, 'unstarted.txt'), JSON.stringify(pending, null, 2) + '\n', { flush: true });
  }
  lock.assertUnchanged();
  log.append({ ...run, event: 'completed' });
  state.finished = true;
  ctx.save();
  return state.receipts;
}

export async function runCrew(options: Options): Promise<Receipt[]> {
  const { directory, runId, lock } = options;
  for (const limit of [options.maxItems, options.gateTimeoutMs, options.scoutWindow]) {
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new Error('Invalid run limit');
  }
  if (options.recoverDependencies !== undefined && typeof options.recoverDependencies !== 'boolean') {
    throw new Error('Invalid refusal recovery option');
  }
  if (options.promotions !== undefined) {
    const { policy } = lock;
    if (!Array.isArray(options.promotions) || options.maxItems !== 1 || options.overnight || options.recoverDependencies
      || policy.trust_level !== 2 || policy.limits.max_prs_per_night !== 1 || policy.limits.max_merges_per_night !== 1) {
      throw new Error('Incompatible promotion options');
    }
    for (const pin of options.promotions) {
      if (!pin || pin.item?.class !== 'dependency_bumps' || isDevFloor(pin.item) || !/^[a-f0-9]{40}$/.test(pin.base)
        || !/^[a-f0-9]{40}$/.test(pin.head) || !Number.isSafeInteger(pin.pr) || pin.pr < 1
        || typeof pin.sourceRun !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/i.test(pin.sourceRun)
        || pin.sourceRun === runId) throw new Error('Invalid promotion pin');
    }
  }
  if (options.recoverDependencies) {
    const { policy } = lock;
    if (options.maxItems !== undefined || options.overnight || policy.trust_level !== 2
      || policy.limits.max_prs_per_night !== 1 || policy.limits.max_merges_per_night !== 1
      || !policy.classes.dependency_bumps.enabled || policy.classes.sonar_fixes.enabled) {
      throw new Error('Incompatible refusal recovery options');
    }
  }
  if (options.overnight) {
    const { until, intervalMs, now, sleep } = options.overnight;
    if (!Number.isSafeInteger(until) || until < 0 || !Number.isSafeInteger(intervalMs) || intervalMs < 1
      || typeof now !== 'function' || typeof sleep !== 'function' || !Number.isSafeInteger(now())) {
      throw new Error('Invalid overnight options');
    }
  }
  const journal = new Journal(directory, runId, lock.hash);
  try {
    const log = openRunLog(directory, runId);
    try {
      const receipts = await execute(options, journal, log);
      generate(directory, runId);
      return receipts;
    } catch (error) {
      if (options.overnight) log.append({ agent: 'system', itemId: null, stage: 'run', event: 'failed', reason: 'INTERRUPTED' });
      throw error;
    }
    finally { log.close(); }
  } finally { journal.close(); }
}
