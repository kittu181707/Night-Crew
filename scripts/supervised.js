import process from 'node:process';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from '../dist/src/adapters/process.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPatch } from 'diff';
import { loadPolicy } from '../dist/src/policy/loader.js';
import { triage } from '../dist/src/policy/check.js';
import { GitHub } from '../dist/src/adapters/github.js';
import { forkTransport } from '../dist/src/adapters/gh.js';
import { Sonar } from '../dist/src/adapters/sonar.js';
import { Sandbox } from '../dist/src/adapters/sandbox.js';
import { Tirion } from '../dist/src/adapters/tirion.js';
import { runCrew } from '../dist/src/crew/run.js';
import { createModel } from '../dist/src/crew/models.js';

const [runId, itemId, extra] = process.argv.slice(2);
if (!/^trial-[a-z0-9-]{1,36}$/.test(runId ?? '') || !/^(sonar|dep)-[a-f0-9]{16}$/.test(itemId ?? '') || extra) {
  throw new Error('Supply a trial ID and an exact live item ID');
}
const directory = 'runs';
const path = join(directory,runId);
const lock = loadPolicy(join('policies','trials',runId + '.yml'));
const { target, trust_level: level, limits, classes } = lock.policy;
const env = process.env;
const isSource = itemId.startsWith('sonar-');
if (level !== (isSource ? 1 : 2) || limits.max_prs_per_night !== 1 || limits.max_merges_per_night !== level - 1 ||
  classes.sonar_fixes.enabled !== isSource || classes.dependency_bumps.enabled === isSource ||
  env.FORK_OWNER !== target.repo.split('/')[0] || !target.sonar_project_key || !env.SONAR_TOKEN) {
  throw new Error('Trial policy or owner mismatch');
}
const git = new GitHub(lock, env.FORK_OWNER, '', forkTransport(lock));
const sonar = new Sonar(target.sonar_project_key, env.SONAR_TOKEN);
const docker = new Sandbox();
const local = env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs','tirion','tirion.exe');
const tirion = new Tirion(env.TIRION_PATH || (local && existsSync(local) ? local : 'tirion'));
const exact = items => {
  const matches = items.filter(item => item.id === itemId && triage(lock.policy,item).ok);
  if (matches.length !== 1) throw new Error('Expected one eligible live finding');
  return matches;
};
if (existsSync(path) || existsSync(path + '.jsonl')) throw new Error('Use a new trial ID');
mkdirSync(path, { recursive:true });
const record = data => appendFileSync(join(path,'trace.jsonl'),JSON.stringify({at:new Date().toISOString(),...data}) + '\n',{flush:true});
record({runId, itemId, level, policyHash:lock.hash, maxItems:1, kind:'supervised trial, not qualifying unattended evidence'});
const model = createModel([{ provider:'groq', model:env.GROQ_MODEL, apiKey:env.GROQ_API_KEY }], async (url, init) => {
  const start = Date.now();
  const response = await globalThis.fetch(url,init);
  record({event:'model', model:env.GROQ_MODEL, status:response.status, ms:Date.now()-start});
  return response;
});
const scout = sonar.scout.bind(sonar);
sonar.scout = async () => exact(await scout());
const audit = docker.audit.bind(docker);
docker.audit = async (...args) => exact(await audit(...args));
const edit = tirion.edit.bind(tirion);
tirion.edit = async (...args) => {
  const [,item,source,attempt] = args;
  const start = Date.now();
  record({event:'tirion_started', item, attempt});
  try {
    const text = await edit(...args);
    const file = item.path ?? 'package.json';
    writeFileSync(join(path,'tirion-' + attempt + '.patch'),createPatch(file,source,text),{flag:'wx'});
    record({event:'tirion_completed', attempt, ms:Date.now()-start});
    return text;
  } catch (error) {
    record({event:'tirion_failed',attempt, ms:Date.now()-start});
    throw error;
  }
};
const prepare = git.prepare.bind(git);
git.prepare = async (...args) => {
  const deadline = Date.now() + 900000;
  while (true) {
    const engine = await run({ file:'docker', args:['info','--format','{{.ServerVersion}}'],timeout:12000 }).catch(() => null);
    if (engine?.code === 0 && engine.stdout.trim()) break;
    record({event:'waiting_for_engine'});
    if (Date.now() >= deadline) throw new Error('Docker engine unavailable before publication');
    await sleep(15000);
  }
  return prepare(...args);
};
const test = docker.test.bind(docker);
docker.test = async (repo,sha) => {
  record({event:'suite_started',sha});
  try {
    const result = await test(repo,sha);
    record({event:'suite_completed',sha,result});
    return result;
  } catch (error) {
    record({event:'suite_failed',sha});
    throw error;
  }
};
const gate = sonar.gate.bind(sonar);
sonar.gate = async (...args) => {
  const result = await gate(...args);
  record({event:'gate', target:args[0],expected:args[1],result});
  return result;
};
const merge = git.merge.bind(git);
git.merge = async (name,pr) => {
  record({event:'squash_requested', pr:pr.number, expectedHead:pr.head.sha, base:pr.base.sha});
  const sha = await merge(name,pr);
  record({event:'squash_completed',sha});
  return sha;
};
const matches = git.matches.bind(git);
git.matches = async (sha,parent,treeSource) => {
  const match = await matches(sha,parent,treeSource);
  record({event:'tree_and_parent',sha,parent,treeSource,match});
  return match;
};
const results = await runCrew({directory,runId,lock,model,maxItems:1,services:{git,sonar,docker,tirion}});
process.stdout.write(JSON.stringify(results,null,2) + '\n');
if (results.length !== 1 || results[0].verdict !== (isSource ? 'pr_open' : 'merged')) process.exitCode = 1;
