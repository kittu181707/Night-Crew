import process from 'node:process';
import { readFileSync } from 'node:fs';
import { workerConfig } from './worker.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadPolicy } from '../dist/src/policy/loader.js';
import { triage, verifyGate } from '../dist/src/policy/check.js';
import { dispatchNight, windowFor } from '../dist/src/cli/schedule.js';
import { runMaintenance } from '../dist/src/crew/index.js';
import { devFloorPreviews } from '../dist/src/crew/dev-floors.js';
import { GitHub } from '../dist/src/adapters/github.js';
import { forkTransport } from '../dist/src/adapters/gh.js';
import { Sonar } from '../dist/src/adapters/sonar.js';
import { TestsFailed } from '../dist/src/adapters/results.js';
import { Sandbox } from '../dist/src/adapters/sandbox.js';
import { run } from '../dist/src/adapters/process.js';
import { budgetRunner, dependencyPreviews, probePrimary, requireFreshProbe } from './nightly-preflight.js';
import { finishShift } from './finish-shift.js';

// Only literal, bounded stage/reason codes reach the failure log, never caught errors.
let diagnostic = { stage:'arguments', reason:'INVALID_ARGUMENTS' };
function stage(name, reason) { diagnostic = { stage:name, reason }; }

async function main() {

const [mode, start, extra] = process.argv.slice(2);
if (!['check','launch'].includes(mode) || !start || extra) throw new Error('Expected check or launch and ISO start time');
stage('policy', 'FROZEN_POLICY_INVALID');
const policyPath = 'policies/overnight/nightcrew.yml';
const lock = loadPolicy(policyPath);
const expectedPolicyHash = readFileSync('policies/overnight/sha256.txt','utf8').trim();
const { target, trust_level: level, schedule } = lock.policy;
stage('schedule', 'INVALID_WINDOW');
const window = windowFor(schedule, start);
stage('configuration', 'OWNER_OR_CREDENTIALS_INVALID');
const env = process.env;
const owner = env.FORK_OWNER;
if (level !== 2 || !owner || target.repo.split('/')[0] !== owner || !target.sonar_project_key ||
  !env.SONAR_TOKEN || lock.hash !== expectedPolicyHash) throw new Error('Check the frozen policy, owner and credentials');
stage('models', 'MODEL_ROUTES_UNAVAILABLE');
const models = ['gemini','groq'].flatMap(provider => {
  const prefix = provider.toUpperCase();
  const model = env[prefix + '_MODEL'];
  const apiKey = env[prefix + '_API_KEY'];
  return model && apiKey ? [{provider, model, apiKey}] : [];
});
if (!models.length) throw new Error('No model routes configured');
stage('worker', 'WORKER_CONFIGURATION_INVALID');
const worker = workerConfig(env);
const token = env.GITHUB_TOKEN || '';
const transport = token ? globalThis.fetch : forkTransport(lock);
const git = new GitHub(lock, owner, token, transport);
const sonar = new Sonar(target.sonar_project_key, env.SONAR_TOKEN);
const deadline = Date.now() + 30 * 60 * 1000;
const docker = new Sandbox(budgetRunner(run, deadline));
stage('probe', 'PRIMARY_PROBE_REQUIRED');
const probe = mode === 'launch' ? await probePrimary(worker) : { status:'NOT_PROBED_INFORMATIONAL' };
if (mode === 'launch') {
  process.stdout.write(JSON.stringify({ workerProbe:probe }) + '\n');
  requireFreshProbe(probe, worker.route);
}

function failure(error) {
  return { result:'TESTS_FAILED', ...(Number.isSafeInteger(error.exitCode) && { exitCode:error.exitCode }) };
}

async function preflight() {
  stage('policy', 'POLICY_CHANGED');
  lock.assertUnchanged();
  stage('host', 'FORK_METADATA_UNAVAILABLE');
  const repo = await transport(new globalThis.URL('https://api.github.com/repos/' + target.repo), {
    redirect:'error', signal:globalThis.AbortSignal.timeout(30000), headers: token ? { Authorization:'Bearer ' + token } : {},
  });
  if (!repo.ok) throw new Error('Fork metadata unavailable');
  const info = await repo.json();
  stage('host', 'FORK_IDENTITY_OR_ACCESS_INVALID');
  if (!info.fork || info.full_name !== target.repo || info.default_branch !== target.base_branch ||
    !info.permissions?.push || !info.allow_squash_merge) throw new Error('Check fork identity, access and squash permissions');
  stage('base', 'BASE_LOOKUP_FAILED');
  const head = await git.base();
  stage('gate', 'BASELINE_GATE_FAILED');
  const gate = await sonar.gate(target.base_branch, head, 60000);
  if (!verifyGate(head, gate).ok) throw new Error('Target baseline gate is not clean');
  stage('manifest', 'BASELINE_MANIFEST_UNAVAILABLE');
  const manifest = await git.file(head,'package.json');
  const packageLock = await git.file(head,'package-lock.json');
  stage('inventory', 'DEPENDENCY_INVENTORY_FAILED');
  const inventory = await docker.inventory(manifest, packageLock);
  stage('scout', 'SONAR_INVENTORY_FAILED');
  const issues = await sonar.scout();
  // Baseline goes first: repeated npm/Docker previews cannot consume its budget.
  stage('baseline', 'BASELINE_BUILD_OR_TEST_FAILED');
  const flaky_retry = [];
  let checks;
  try {
    checks = await docker.test(target.repo, head);
  } catch (error) {
    if (!(error instanceof TestsFailed)) throw error;
    const history = { scope:'baseline', sha:head, runs:[failure(error)] };
    flaky_retry.push(history);
    process.stderr.write(JSON.stringify({ flaky_retry }) + '\n');
    stage('baseline_retry', 'BASELINE_RETRY_FAILED');
    try {
      checks = await docker.test(target.repo, head);
      history.runs.push({ result:'pass', counts:checks });
    } catch (retry) {
      history.runs.push(retry instanceof TestsFailed ? failure(retry) : { result:'BUILD_FAILED' });
      process.stderr.write(JSON.stringify({ flaky_retry }) + '\n');
      throw retry;
    }
  }
  stage('preview', 'DEPENDENCY_PREVIEW_FAILED');
  const dependencies = await dependencyPreviews({ lock, git, head, manifest, packageLock,
    items:inventory.workItems, deadline:Math.min(deadline, Date.now() + 6 * 60 * 1000),
    refresh:(after, before, until) => new Sandbox(budgetRunner(run, until)).refresh(after, before),
  });
  stage('dev_floor_preview', 'DEV_FLOOR_PREVIEW_FAILED');
  const devFloor = await devFloorPreviews({ lock, git, head, manifest, packageLock, audit:inventory.workItems });
  stage('budget', 'PREFLIGHT_TIMEOUT');
  if (Date.now() >= deadline) throw new Error('Preflight budget exhausted');
  stage('base', 'BASE_MOVED_DURING_PREFLIGHT');
  if (await git.base() !== head) throw new Error('Target changed during preflight');
  stage('budget', 'PREFLIGHT_TIMEOUT');
  if (Date.now() >= deadline) throw new Error('Preflight budget exhausted');
  stage('policy', 'POLICY_CHANGED');
  lock.assertUnchanged();
  process.stdout.write(JSON.stringify({ mode, at:new Date().toISOString(), window, expectedPolicyHash,
    repo:target.repo, head, gate, checks, ...(flaky_retry.length && { flaky_retry }), outdated:inventory.total,
    dependencies, devFloor:devFloor.counts, sonar:{ inventory:issues.length, triaged:issues.filter(item => triage(lock.policy, item).ok).length,
      preview:'NOT_EVALUATED' },
    preview:'READ_ONLY_DETERMINISTIC_NOT_TIRION_OR_BUILD_EVIDENCE',
    routes:models.map(({provider}) => provider), workerProbe:probe, workerRoute:worker.route.mode }, null, 2) + '\n');
  return head;
}
const pinnedHead = await preflight();
if (mode === 'launch') {
  stage('probe', 'PRIMARY_PROBE_REQUIRED');
  requireFreshProbe(probe, worker.route);
  stage('schedule', 'DISPATCH_WAIT_FAILED');
  while (Date.now() < Date.parse(window.start)) await sleep(Math.min(60000, Date.parse(window.start) - Date.now()));
  stage('policy', 'POLICY_CHANGED');
  lock.assertUnchanged();
  stage('probe', 'PRIMARY_PROBE_REQUIRED');
  requireFreshProbe(probe, worker.route);
  stage('dispatch', 'DISPATCH_FAILED');
  await dispatchNight(schedule, start, async (runId,endAt) => {
    stage('dispatch_probe', 'PRIMARY_PROBE_REQUIRED');
    requireFreshProbe(probe, worker.route);
    stage('dispatch_base', 'BASE_MOVED_SINCE_PREFLIGHT');
    const head = await git.base();
    if (head !== pinnedHead) throw new Error('Target base moved since preflight');
    stage('dispatch_gate', 'DISPATCH_GATE_FAILED');
    if (!verifyGate(head, await sonar.gate(target.base_branch, head, 60000)).ok) throw new Error('Target gate changed');
    stage('dispatch_policy', 'POLICY_CHANGED');
    lock.assertUnchanged();
    stage('dispatch_base', 'BASE_MOVED_AT_DISPATCH');
    if (await git.base() !== pinnedHead) throw new Error('Target base moved at dispatch');
    stage('dispatch_probe', 'PRIMARY_PROBE_REQUIRED');
    requireFreshProbe(probe, worker.route);
    stage('maintenance', 'MAINTENANCE_FAILED');
    await runMaintenance({
      policyPath, expectedPolicyHash, owner, runId, endAt, directory:'runs', models,
      ...(token ? { githubToken:token } : { useGitHubCLI:true }),
      sonarToken:env.SONAR_TOKEN, worker:worker.create(),
    });
    stage('report', 'REPORT_FAILED');
    const finished = await finishShift(runId, env);
    process.stdout.write(JSON.stringify({ stage:'finish_shift', status:finished.status }) + '\n');
    if (finished.status === 'REPORT_FAILED' || finished.status === 'INVALID_RUN_ID') {
      throw new Error('Report unavailable');
    }
  });
}
}

await main().catch(() => {
  process.stderr.write(JSON.stringify({ status:'NIGHTLY_FAILED', ...diagnostic }) + '\n');
  process.exitCode = 1;
});
