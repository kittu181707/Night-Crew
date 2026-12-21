import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generate } from '../report/generate.js';
import { Journal } from '../state/journal.js';
import { openRunLog, type RunLog, type RunEventInput } from '../state/run-log.js';
import { merge } from './merge.js';
import { orchestrate, type Role } from './omega.js';
import { turn } from './decisions.js';
import { discover, scout, screen, fix, verify } from './steps.js';
import type { Context, Options, Job, Receipt, State } from './contracts.js';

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
  const bind = (agent: Role, work: (job: Job, action: string) => void | Promise<void>) => async (action: string, constrained: boolean) => {
    lock.assertUnchanged();
    const event: RunEventInput = { agent, itemId: state.active?.receipt.item.id ?? null, stage: stages[agent], event: 'started' };
    if (action === 'skip' || action === 'empty') {
      log.append({ ...event, event: 'skipped' });
      return;
    }
    log.append(event);
    try {
      if (agent === 'scout') await scout(ctx, action);
      const job = state.active;
      if (job) {
        event.itemId = job.receipt.item.id;
        if (agent === 'fixer' && !job.receipt.verdict) job.receipt.author = { id: agent, role: agent };
        if (agent === 'verifier' && !job.receipt.verdict) job.receipt.verifier = { id: agent, role: agent };
        const selected = state.selected ??= {};
        if (!selected[agent]) {
          selected[agent] = action;
          (job.receipt.decisions ??= []).push({ role: agent, action, source: constrained ? 'constraint' : 'model', at: new Date().toISOString() });
          ctx.save();
        }
        await work(job, action);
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
    verifier: bind('verifier', (job, action) => verify(ctx, job, action)),
    merger: bind('merger', (job, action) => merge(ctx, job, action)),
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

async function execute(options: Options, journal: Journal, log: RunLog) {
  const { lock, services: { git }, runId } = options;
  lock.assertUnchanged();
  const previous = journal.load<State>();
  if (previous?.finished) return previous.receipts;
  const run = { agent: 'system', itemId: null, stage: 'run' } as const;
  log.append({ ...run, policyHash: lock.hash, event: previous ? 'resumed' : 'started' });
  const state: State = previous ?? { base: await git.base(), receipts: [], usage: { prs: 0, merges: 0 } };
  const ctx: Context = { ...options, state, save: () => journal.save(state), record: (r) => record(options, r) };
  const measure = options.services.measure;
  if (measure) state.before ??= await measure(state.base);
  ctx.save();
  while (state.active || !state.queue || state.queue.length) {
    if (!state.active && options.maxItems && state.receipts.length >= options.maxItems) break;
    if (!state.active && state.queue && await git.base() !== state.base) {
      state.base = await git.base();
      delete state.baseline;
      delete state.queue;
    }
    if (!state.queue) {
      state.queue = await discover(ctx);
      ctx.save();
    }
    if (state.checkpoint?.phase !== 'finished') {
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
    }
    advance(ctx);
  }
  lock.assertUnchanged();
  if (measure) {
    state.after ??= await measure(await git.base());
    const dir = join(options.directory, runId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'measurements.json'), JSON.stringify({ runId, before: state.before, after: state.after }, null, 2) + '\n', { flush: true });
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
  const journal = new Journal(directory, runId, lock.hash);
  try {
    const log = openRunLog(directory, runId);
    try {
      const receipts = await execute(options, journal, log);
      generate(directory, runId);
      return receipts;
    }
    finally { log.close(); }
  } finally { journal.close(); }
}
