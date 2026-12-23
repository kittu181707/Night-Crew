import { setTimeout as sleep } from 'node:timers/promises';
import { forkTransport } from '../adapters/gh.js';
import { createModel, type ModelRoute } from './models.js';
import type { ProjectOptions } from '../adapters/project.js';
import { GitHub } from '../adapters/github.js';
import { Tirion } from '../adapters/tirion.js';
import { Sandbox } from '../adapters/sandbox.js';
import { Sonar } from '../adapters/sonar.js';
import { loadPolicy } from '../policy/loader.js';
import { runCrew } from './run.js';
import { providerUsageWriter } from './provider-usage.js';

export interface RunOptions {
  runId: string;
  directory: string;
  policyPath: string;
  owner: string;
  githubToken?: string;
  useGitHubCLI?: boolean;
  expectedPolicyHash?: string;
  endAt?: string;
  sonarToken?: string;
  worker?: Tirion;
  tirionPath?: string;
  groqKey?: string;
  models: readonly ModelRoute[];
  project?: ProjectOptions;
  maxItems?: number;
  scoutWindow?: number;
  gateTimeoutMs?: number;
  tirionModel?: string;
}

export async function runMaintenance(options: RunOptions) {
  const lock = loadPolicy(options.policyPath);
  if (options.expectedPolicyHash && options.expectedPolicyHash !== lock.hash) throw new Error('Policy mismatch');
  const { target, trust_level: level } = lock.policy;
  if (level && (!target.sonar_project_key || (!options.githubToken && !options.useGitHubCLI) || options.owner !== target.repo.split('/')[0])) {
    throw new Error('Write runs require the fork owner, a scoped token and a Sonar project');
  }
  if (options.useGitHubCLI && options.githubToken) throw new Error('Select one GitHub credential source');
  const git = new GitHub(lock, options.owner, options.githubToken, options.useGitHubCLI ? forkTransport(lock) : fetch);
  const sonar = new Sonar(target.sonar_project_key ?? '', options.sonarToken);
  const docker = new Sandbox(undefined, options.project);
  const usage = providerUsageWriter(options.directory, options.runId);
  const worker = options.worker ?? new Tirion(options.tirionPath, undefined, options.groqKey, options.tirionModel);
  worker.observeUsage(usage);
  return runCrew({
    lock, directory: options.directory, runId: options.runId,
    model: createModel(options.models, fetch, usage),
    ...(options.endAt !== undefined && { overnight: {
      until: Date.parse(options.endAt), intervalMs: 5 * 60000, now: Date.now, sleep: (ms: number) => sleep(ms),
    } }),
    ...(options.scoutWindow !== undefined && { scoutWindow: options.scoutWindow }),
    ...(options.maxItems !== undefined && { maxItems: options.maxItems }),
    ...(options.gateTimeoutMs !== undefined && { gateTimeoutMs: options.gateTimeoutMs }),
    services: {
      git, sonar, docker,
      async measure(sha) {
        const open = target.sonar_project_key ? await sonar.total().catch(() => null) : null;
        const inventory = async () => docker.inventory(await git.file(sha, 'package.json'), await git.file(sha, 'package-lock.json'));
        const result = await inventory().catch(() => null);
        const gate = options.endAt && target.sonar_project_key
          ? await sonar.branchSnapshot(target.base_branch, sha).catch(() => null) : null;
        return { ...(options.endAt && { gate: gate ?? null }), sha, at: new Date().toISOString(), sonar: open, outdated: result?.total ?? null };
      },
      tirion: worker,
    },
  });
}
