import process from 'node:process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadPolicy } from '../dist/src/policy/loader.js';
import { triage, verifyGate } from '../dist/src/policy/check.js';
import { dispatchNight, windowFor } from '../dist/src/cli/schedule.js';
import { runMaintenance } from '../dist/src/crew/index.js';
import { GitHub } from '../dist/src/adapters/github.js';
import { forkTransport } from '../dist/src/adapters/gh.js';
import { Sonar } from '../dist/src/adapters/sonar.js';
import { TestsFailed } from '../dist/src/adapters/results.js';
import { Sandbox } from '../dist/src/adapters/sandbox.js';
import { run } from '../dist/src/adapters/process.js';

const [mode, start, extra] = process.argv.slice(2);
if (!['check','launch'].includes(mode) || !start || extra) throw new Error('Expected check or launch and ISO start time');
const policyPath = 'policies/overnight/nightcrew.yml';
const lock = loadPolicy(policyPath);
const expectedPolicyHash = readFileSync('policies/overnight/sha256.txt','utf8').trim();
const { target, trust_level: level, schedule } = lock.policy;
const window = windowFor(schedule, start);
const env = process.env;
const owner = env.FORK_OWNER;
if (level !== 2 || !owner || target.repo.split('/')[0] !== owner || !target.sonar_project_key ||
  !env.SONAR_TOKEN || lock.hash !== expectedPolicyHash) throw new Error('Check the frozen policy, owner and credentials');
const models = ['gemini','groq'].flatMap(provider => {
  const prefix = provider.toUpperCase();
  const model = env[prefix + '_MODEL'];
  const apiKey = env[prefix + '_API_KEY'];
  return model && apiKey ? [{provider, model, apiKey}] : [];
});
if (env.TIRION_GROQ_MODEL && !env.GROQ_API_KEY) throw new Error('Missing Groq worker credential');
if (!models.length) throw new Error('No model routes configured');
const local = env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'tirion', 'tirion.exe');
const worker = env.TIRION_PATH || (local && existsSync(local) ? local : 'tirion');
const token = env.GITHUB_TOKEN || '';
const transport = token ? globalThis.fetch : forkTransport(lock);
const git = new GitHub(lock, owner, token, transport);
const sonar = new Sonar(target.sonar_project_key, env.SONAR_TOKEN);
const docker = new Sandbox();

function failure(error) {
  return { result:'TESTS_FAILED', failure:error.failure, diagnostics:error.diagnostics, exitCode:error.exitCode };
}

async function preflight() {
  lock.assertUnchanged();
  const result = await run({ file:worker, args:['--version'], timeout:15000 });
  if (result.code || !result.stdout.includes('tirion')) throw new Error('Tirion unavailable');
  const repo = await transport(new globalThis.URL('https://api.github.com/repos/' + target.repo), {
    redirect:'error', headers: token ? { Authorization:'Bearer ' + token } : {},
  });
  if (!repo.ok) throw new Error('Fork metadata unavailable');
  const info = await repo.json();
  if (!info.fork || info.full_name !== target.repo || info.default_branch !== target.base_branch ||
    !info.permissions?.push || !info.allow_squash_merge) throw new Error('Check fork identity, access and squash permissions');
  const head = await git.base();
  const gate = await sonar.gate(target.base_branch, head, 60000);
  if (!verifyGate(head, gate).ok) throw new Error('Target baseline gate is not clean');
  const inventory = await docker.inventory(await git.file(head,'package.json'), await git.file(head,'package-lock.json'));
  const issues = await sonar.scout();
  const eligible = items => items.filter(item => triage(lock.policy, item).ok).length;
  const flaky_retry = [];
  let checks;
  try {
    checks = await docker.test(target.repo, head);
  } catch (error) {
    if (!(error instanceof TestsFailed)) throw error;
    const history = { scope:'baseline', sha:head, runs:[failure(error)] };
    flaky_retry.push(history);
    process.stderr.write(JSON.stringify({ flaky_retry }) + '\n');
    try {
      checks = await docker.test(target.repo, head);
      history.runs.push({ result:'pass', counts:checks });
    } catch (retry) {
      history.runs.push(retry instanceof TestsFailed ? failure(retry) : { result:'BUILD_FAILED' });
      process.stderr.write(JSON.stringify({ flaky_retry }) + '\n');
      throw retry;
    }
  }
  if (await git.base() !== head) throw new Error('Target changed during preflight');
  lock.assertUnchanged();
  process.stdout.write(JSON.stringify({ mode, at:new Date().toISOString(), window, expectedPolicyHash,
    repo:target.repo, head, gate, checks, ...(flaky_retry.length && { flaky_retry }), outdated:inventory.total, dependencies:eligible(inventory.workItems),
    sonar:eligible(issues), routes:models.map(({provider,model}) => ({provider,model})),
    worker:result.stdout.trim() }, null, 2) + '\n');
}
await preflight();
if (mode === 'launch') {
  while (Date.now() < Date.parse(window.start)) await sleep(Math.min(60000, Date.parse(window.start) - Date.now()));
  lock.assertUnchanged();
  await dispatchNight(schedule, start, async (runId,endAt) => {
    const head = await git.base();
    if (!verifyGate(head, await sonar.gate(target.base_branch, head, 60000)).ok) throw new Error('Target gate changed');
    await runMaintenance({
      policyPath, expectedPolicyHash, owner, runId, endAt, directory:'runs', models,
      ...(token ? { githubToken:token } : { useGitHubCLI:true }),
      sonarToken:env.SONAR_TOKEN, tirionPath:worker,
      ...(env.TIRION_GROQ_MODEL && { groqKey:env.GROQ_API_KEY, tirionModel:env.TIRION_GROQ_MODEL }),
    });
  });
}
