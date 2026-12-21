import { createModel, type ModelRoute } from './models.js';
import type { ProjectOptions } from '../adapters/project.js';
import { GitHub } from '../adapters/github.js';
import { Tirion } from '../adapters/tirion.js';
import { Sandbox } from '../adapters/sandbox.js';
import { Sonar } from '../adapters/sonar.js';
import { loadPolicy } from '../policy/loader.js';
import { runCrew } from './run.js';

export interface RunOptions {
  runId: string;
  directory: string;
  policyPath: string;
  owner: string;
  githubToken?: string;
  sonarToken?: string;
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
  const { target, trust_level: level } = lock.policy;
  if (level && (!target.sonar_project_key || !options.githubToken || options.owner !== target.repo.split('/')[0])) {
    throw new Error('Write runs require the fork owner, a scoped token and a Sonar project');
  }
  const git = new GitHub(lock, options.owner, options.githubToken);
  const sonar = new Sonar(target.sonar_project_key ?? '', options.sonarToken);
  const docker = new Sandbox(undefined, options.project);
  return runCrew({
    lock, directory: options.directory, runId: options.runId,
    model: createModel(options.models),
    ...(options.scoutWindow !== undefined && { scoutWindow: options.scoutWindow }),
    ...(options.maxItems !== undefined && { maxItems: options.maxItems }),
    ...(options.gateTimeoutMs !== undefined && { gateTimeoutMs: options.gateTimeoutMs }),
    services: {
      git, sonar, docker,
      async measure(sha) {
        const open = target.sonar_project_key ? await sonar.total().catch(() => null) : null;
        const inventory = async () => docker.inventory(await git.file(sha, 'package.json'), await git.file(sha, 'package-lock.json'));
        const result = await inventory().catch(() => null);
        return { sha, at: new Date().toISOString(), sonar: open, outdated: result?.total ?? null };
      },
      tirion: new Tirion(options.tirionPath, undefined, options.groqKey, options.tirionModel),
    },
  });
}
