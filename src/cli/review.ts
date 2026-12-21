import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { GitHub } from '../adapters/github.js';
import { api, sha } from '../adapters/http.js';
import { Sandbox } from '../adapters/sandbox.js';
import { Sonar } from '../adapters/sonar.js';
import type { Measurement, Receipt } from '../crew/contracts.js';
import { triage, verifyBase, type WorkItem } from '../policy/check.js';
import { parsePolicy, type LockedPolicy } from '../policy/loader.js';
import { generate } from '../report/generate.js';
import { Journal } from '../state/journal.js';
import { openRunLog } from '../state/run-log.js';

export interface ReviewOptions {
  repo: string;
  runId: string;
  directory: string;
  sonar?: { key: string; token: string };
  onVerifier?: (itemId: string) => Promise<void>;
}

/** Overrides are for offline tests; production never needs GitHub or model credentials. */
export interface ReviewServices {
  transport?: typeof fetch;
  branch?: string;
  git?: Pick<GitHub, 'base' | 'has' | 'file'>;
  docker?: Pick<Sandbox, 'inventory'>;
  sonar?: Pick<Sonar, 'scout' | 'total'>;
}

interface Pending { receipt: Receipt; triaged?: boolean; verified?: boolean }
interface ReviewState {
  policy: string;
  base: string;
  jobs?: Pending[];
  before?: Measurement;
  after?: Measurement;
  notes: string[];
  finished?: boolean;
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const now = () => new Date().toISOString();

function saveFile(path: string, text: string) {
  writeFileSync(path + '.tmp', text, { mode: 0o600, flush: true });
  renameSync(path + '.tmp', path);
}

async function inventory(git: NonNullable<ReviewServices['git']>, docker: NonNullable<ReviewServices['docker']>, base: string) {
  if (!await git.has(base, 'package.json') || !await git.has(base, 'package-lock.json')) return null;
  return docker.inventory(await git.file(base, 'package.json'), await git.file(base, 'package-lock.json'));
}

/** Local deterministic policy review, NOT runMaintenance, an Omega/model run, or build approval. */
export async function review(options: ReviewOptions, services: ReviewServices = {}): Promise<Receipt[]> {
  // Validate before interpolating untrusted repo/branch/project values into any URL.
  const target = { repo: options.repo, ...(options.sonar && { sonar_project_key: options.sonar.key }) };
  parsePolicy(JSON.stringify({ target }));
  const request = api('https://api.github.com', '', services.transport);
  const metadata = services.branch && services.git ? { full_name: options.repo, default_branch: services.branch } : await request('/repos/' + options.repo, z.object({
    full_name: z.string(), private: z.literal(false), default_branch: z.string(),
  }));
  if (metadata.full_name.toLowerCase() !== options.repo.toLowerCase()) throw new Error('Repository mismatch');
  const policy = parsePolicy(JSON.stringify({
    target: { ...target, base_branch: metadata.default_branch },
    classes: { dependency_bumps: { enabled: true, allow: ['patch', 'minor'] } },
  }));
  const text = JSON.stringify(policy);
  const hash = digest(text);
  const lock: LockedPolicy = { policy, hash, assertUnchanged() {
    if (digest(JSON.stringify(policy)) !== hash || options.repo !== policy.target.repo
      || options.sonar?.key !== policy.target.sonar_project_key) throw new Error('Policy changed');
  } };
  const journal = new Journal(options.directory, options.runId, hash);
  try {
    const log = openRunLog(options.directory, options.runId);
    try {
      const git = services.git ?? new GitHub(lock, '', '', services.transport);
      const docker = services.docker ?? new Sandbox();
      const sonar = options.sonar ? services.sonar ?? new Sonar(options.sonar.key, options.sonar.token, services.transport) : undefined;
      const previous = journal.load<ReviewState>();
      if (previous && previous.policy !== text) throw new Error('Policy changed');
      const run = { agent: 'system', itemId: null, stage: 'run' } as const;
      const dir = join(options.directory, options.runId);
      mkdirSync(dir, { recursive: true });
      if (previous?.finished) {
        generate(options.directory, options.runId);
        return previous.jobs!.map(job => job.receipt);
      }
      log.append({ ...run, event: previous ? 'resumed' : 'started', policyHash: hash });
      const state: ReviewState = previous ?? { policy: text, base: sha.parse(await git.base()), notes: [
        'Level 0 local deterministic policy-only review of ' + options.repo + '. No models or Omega agents were run.',
        'No repository changes, proposals, builds, tests, PRs, merges or quality-gate approvals.',
        'Dependency inventory uses root npm manifests in Docker with lifecycle scripts disabled.',
        'This preview lists Sonar observations. It grants no authority to fix a rule.',
      ] };
      const save = () => { lock.assertUnchanged(); journal.save(state); };
      save();
      const make = (item: WorkItem): Pending => ({ receipt: {
        item, base: state.base, policyHash: hash, started: now(), attempts: [],
      } });
      if (!state.jobs) {
        log.append({ agent: 'scout', itemId: null, stage: 'scout', event: 'started' });
        const jobs: Pending[] = [];
        let outdated: number | null = null;
        let sonarCount: number | null = null;
        const problem = (note: string) => state.notes.push('Warning · ' + note);
        try {
          const result = await inventory(git, docker, state.base);
          if (result) { outdated = result.total; jobs.push(...result.workItems.map(make)); }
          else problem('The root npm manifest or lockfile is missing. This layout is unsupported.');
        } catch { problem('Root npm inventory failed. Dependency count unknown. No build was attempted.'); }
        if (sonar) {
          try { jobs.push(...(await sonar.scout()).map(make)); }
          catch { problem('Live Sonar issue discovery failed. No quality gate was requested.'); }
          sonarCount = await sonar.total().catch(() => null);
        } else state.notes.push('Sonar is off for this review.');
        const ids = jobs.map(job => job.receipt.item.id);
        if (new Set(ids).size !== ids.length || ids.some(id => !/^[a-z][a-z0-9-]{0,47}$/i.test(id))) {
          throw new Error('Invalid discovery items');
        }
        state.jobs = jobs;
        state.before = { sha: state.base, at: now(), outdated, sonar: sonarCount };
        save();
        log.append({ agent: 'scout', itemId: null, stage: 'scout', event: 'completed' });
      }
      // One live check per verification batch, refreshed after every restart.
      let observed: string | undefined;
      for (const job of state.jobs) {
        const r = job.receipt;
        const event = { itemId: r.item.id };
        if (!job.triaged) {
          log.append({ ...event, agent: 'triage', stage: 'triage', event: 'started' });
          const result = triage(policy, r.item);
          if (!r.verdict && !result.ok) { r.verdict = 'refused'; r.reason = result.reason; }
          job.triaged = true;
          save(); // Durable before the verifier hook: a plug pull must not repeat triage.
          log.append({ ...event, agent: 'triage', stage: 'triage', event: r.verdict === 'refused' ? 'refused' : 'completed',
            ...(r.reason && { reason: r.reason }) });
        }
        if (!job.verified) {
          log.append({ ...event, agent: 'verifier', stage: 'verify', event: 'started' });
          await options.onVerifier?.(r.item.id);
          // Independently recheck the live base and pinned policy, not triage's conclusion.
          lock.assertUnchanged();
          const base = verifyBase(r.base, observed ??= sha.parse(await git.base()), false);
          lock.assertUnchanged();
          const eligible = triage(policy, r.item);
          r.verifier = { id: 'local-policy-verifier', role: 'verifier' };
          if (!base.ok) { r.verdict = 'failed'; r.reason = base.reason; }
          else if (!r.verdict) {
            r.verdict = eligible.ok ? 'read_only' : 'refused';
            if (!eligible.ok) r.reason = eligible.reason;
          }
          r.ended = now();
          job.verified = true;
          save();
          log.append({ ...event, agent: 'verifier', stage: 'verify', event: r.verdict === 'read_only' ? 'completed' : r.verdict === 'refused' ? 'refused' : 'failed',
            ...(r.reason && { reason: r.reason }) });
        }
        saveFile(join(dir, r.item.id + '-' + r.base + '.json'), JSON.stringify(r, null, 2) + '\n');
      }
      if (!state.after) {
        const base = sha.parse(await git.base());
        const result = await inventory(git, docker, base).catch(() => null);
        state.after = { sha: base, at: now(), outdated: result?.total ?? null,
          sonar: sonar ? await sonar.total().catch(() => null) : null };
        save();
      }
      if (state.after.sha !== state.base) state.notes.push('Warning · The branch moved. Repeat the review against the current revision.');
      saveFile(join(dir, 'measurements.json'), JSON.stringify({ runId: options.runId, before: state.before, after: state.after, notes: state.notes }, null, 2) + '\n');
      saveFile(join(dir, 'review.txt'), state.notes.join('\n') + '\n');
      lock.assertUnchanged();
      log.append({ ...run, event: 'completed' });
      state.finished = true;
      save();
      generate(options.directory, options.runId);
      return state.jobs.map(job => job.receipt);
    } catch {
      // Never propagate service errors, injected hook messages, or credentials into evidence.
      throw new Error('Read-only review interrupted; resume with the same run ID and policy');
    } finally { log.close(); }
  } finally { journal.close(); }
}
