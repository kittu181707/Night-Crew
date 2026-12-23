import { isDeepStrictEqual } from 'node:util';
import process from 'node:process';
import { readFileSync, appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from '../dist/src/adapters/process.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPatch } from 'diff';
import { loadPolicy } from '../dist/src/policy/loader.js';
import { triage, verifyGate } from '../dist/src/policy/check.js';
import { GitHub, branchFor } from '../dist/src/adapters/github.js';
import { forkTransport } from '../dist/src/adapters/gh.js';
import { Sonar } from '../dist/src/adapters/sonar.js';
import { Sandbox } from '../dist/src/adapters/sandbox.js';
import { workerConfig } from './worker.js';
import { budgetRunner, dependencyPreviews } from './nightly-preflight.js';
import { runCrew } from '../dist/src/crew/run.js';
import { createModel } from '../dist/src/crew/models.js';
import { receiveDrill, instrumentDrill, journalRow } from './drill-support.js';

const [runId, itemId, sourceRun, requested, extra] = process.argv.slice(2);
const promotion = itemId === 'promote-dependencies';
const approved = new Set(requested?.split(',').map(Number));
if (promotion ? !/^[a-z][a-z0-9-]{0,47}$/.test(sourceRun ?? '') ||
  !/^[1-9][0-9]{0,7}(,[1-9][0-9]{0,7}){1,9}$/.test(requested ?? '') || approved.size < 2
  : sourceRun !== undefined || requested !== undefined) throw new Error('Promotion requires a source run and explicit PR numbers');
const promotions = [];
const recovery = itemId === 'recover-dependencies';
const autoDependency = itemId === 'auto-dependency' || recovery || promotion;
if (!/^trial-[a-z0-9-]{1,36}$/.test(runId ?? '') ||
  (!autoDependency && !/^(sonar|dep)-[a-f0-9]{16}$/.test(itemId ?? '')) || extra) {
  throw new Error('Supply a trial ID and an exact live item ID, auto-dependency or recover-dependencies');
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
if (promotion) {
  const denied = async () => { throw new Error('Promotion cannot publish a new branch or PR'); };
  git.prepare = git.publish = git.open = denied;
}
const drill = await receiveDrill(runId, itemId, lock, directory);
const sonar = new Sonar(target.sonar_project_key, env.SONAR_TOKEN);
const docker = new Sandbox();
const worker = workerConfig(env);
const tirion = worker.create();
const exact = items => {
  const matches = items.filter(item => item.id === itemId && triage(lock.policy,item).ok);
  if (matches.length !== 1) throw new Error('Expected one eligible live finding');
  return matches;
};
if (!drill) {
  if (existsSync(path) || existsSync(path + '.jsonl')) throw new Error('Use a new trial ID');
  mkdirSync(path, { recursive:true });
}
const record = data => appendFileSync(join(path,'trace.jsonl'),JSON.stringify({at:new Date().toISOString(),...data}) + '\n',{flush:true});
record({runId, itemId, level, workerRoute:worker.route, policyHash:lock.hash, ...(recovery ? {recoverDependencies:true} : {maxItems:1}), kind:'supervised trial, not qualifying unattended evidence'});
const routes = autoDependency ? ['gemini','groq'].flatMap(provider => {
  const prefix = provider.toUpperCase();
  const model = env[prefix + '_MODEL'];
  const apiKey = env[prefix + '_API_KEY'];
  return model && apiKey ? [{provider, model, apiKey}] : [];
}) : [{ provider:'groq', model:env.GROQ_MODEL, apiKey:env.GROQ_API_KEY }];
let baseline;
let drillPreviews;
let phase = 'model_setup';
const model = (() => {
  try {
    return createModel(routes, async (url, init) => {
      const start = Date.now();
      // Read only the requested model, never log headers, prompts or provider errors.
      const requested = JSON.parse(String(init?.body)).model;
      const host = new globalThis.URL(String(url)).hostname;
      const route = routes.find(route => route.model === requested && host ===
        (route.provider === 'gemini' ? 'generativelanguage.googleapis.com' : 'api.groq.com'));
      if (!route) throw new Error('Unexpected model route');
      const call = {event:'model', provider:route.provider, model:route.model};
      try {
        const response = await globalThis.fetch(url,init);
        record({...call, status:response.status, ms:Date.now()-start});
        return response;
      } catch (error) {
        record({...call, failed:true, ms:Date.now()-start});
        throw error;
      }
    });
  } catch {
    record({event:'trial_failed', phase});
    throw new Error('Supervised model configuration unavailable');
  }
})();
const scout = sonar.scout.bind(sonar);
sonar.scout = async () => exact(await scout());
const audit = docker.audit.bind(docker);
docker.audit = async (...args) => {
  if (drill) drillPreviews = undefined;
  const items = await audit(...args);
  if (!autoDependency) return exact(items);
  lock.assertUnchanged();
  const base = await git.base();
  if (base !== baseline) throw new Error('Target changed since baseline gate');
  const available = [];
  const excluded = [];
  for (const item of items) {
    const eligible = triage(lock.policy,item);
    if (item.class !== 'dependency_bumps' || !eligible.ok) {
      excluded.push({id:item.id, reason:eligible.ok ? 'NOT_DEPENDENCY' : eligible.reason});
      continue;
    }
    const branch = branchFor(item.id,base);
    const head = await git.head(branch);
    const pr = await git.find(branch);
    if (promotion) {
      if (pr && approved.has(pr.number)) {
        const receipt = JSON.parse(readFileSync(join(directory,sourceRun,item.id + '-' + base + '.json'),'utf8'));
        if (pr.state !== 'open' || pr.base.sha !== base || !head || pr.head.sha !== head ||
          receipt.base !== base || receipt.head !== head || receipt.pr !== pr.number ||
          receipt.url !== 'https://github.com/' + target.repo + '/pull/' + pr.number ||
          !isDeepStrictEqual(receipt.item,item) || !receipt.ended || receipt.verdict !== 'pr_open' ||
          !receipt.gate || !verifyGate(head,receipt.gate).ok) throw new Error('Source PR mismatch');
        promotions.push({item, base, head, pr:pr.number, sourceRun});
        available.push(item);
      }
      continue;
    }
    const openItem = await git.hasOpenItem(item.id);
    if (head || pr || openItem) excluded.push({id:item.id, reason:'DUPLICATE_WORK', branch, head, pr:pr?.number, openItem});
    else available.push(item);
  }
  if (promotion) {
    if (promotions.length !== approved.size || new Set(promotions.map(pin => pin.pr)).size !== approved.size)
      throw new Error('Missing authorized PR');
    record({event:'promotion_candidates',promotions});
  }
  record({event:'dependency_choices', base, available:available.map(item => item.id), excluded});
  if (drill) {
    if (base !== drill.pins.base) throw new Error('Drill pinned base changed');
    const { counts, candidates } = await dependencyPreviews({
      lock, git, head:base, manifest:args[0], packageLock:args[1], items:available,
      deadline:Date.now() + 6 * 60 * 1000,
      refresh:(after, before, until) => new Sandbox(budgetRunner(run, until)).refresh(after, before),
    });
    drillPreviews = {base, statuses:new Map(candidates.map(({id, status}) => [id, status]))};
    record({event:'dependency_previews', counts, candidates, base});
  }
  if (await git.base() !== base) throw new Error('Target changed during discovery');
  lock.assertUnchanged();
  if (!recovery && available.length < 2) throw new Error('Expected at least two eligible unclaimed live dependency findings');
  // No ranking, slicing or selection here: Omega Scout receives every choice.
  return available;
};
const edit = tirion.edit.bind(tirion);
tirion.edit = async (...args) => {
  const [,item,source,attempt] = args;
  const start = Date.now();
  record({event:'tirion_started', itemId:item.id, item, attempt});
  try {
    const text = await edit(...args);
    const file = item.path ?? 'package.json';
    writeFileSync(join(path,'tirion-' + (recovery ? item.id + '-' : '') + attempt + '.patch'),createPatch(file,source,text),{flag:'wx'});
    record({event:'tirion_completed', itemId:item.id, attempt, ms:Date.now()-start});
    return text;
  } catch (error) {
    record({event:'tirion_failed',itemId:item.id, attempt, ms:Date.now()-start});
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
if (drill) {
  drill.readState = () => journalRow(directory, runId);
  instrumentDrill(drill, git, lock, record, join(path, 'trace.jsonl'));
}
try {
  if (autoDependency) {
    phase = 'baseline_gate';
    lock.assertUnchanged();
    baseline = await git.base();
    if (drill && baseline !== drill.pins.base) throw new Error('Drill pinned base changed');
    const result = await sonar.gate(target.base_branch,baseline,60000);
    const verified = verifyGate(baseline,result);
    record({event:'baseline_gate', base:baseline, result, verified});
    if (!verified.ok) throw new Error('Target baseline gate is not clean');
    if (await git.base() !== baseline) throw new Error('Target changed during baseline gate');
    lock.assertUnchanged();
  }
  if (promotion) {
    phase = 'promotion_discovery';
    const manifest = await git.file(baseline,'package.json');
    const lockfile = await git.file(baseline,'package-lock.json');
    const candidates = await docker.audit(manifest,lockfile);
    docker.audit = async (pkg,lockText) => {
      if (pkg !== manifest || lockText !== lockfile || await git.base() !== baseline)
        throw new Error('Promotion base changed');
      return candidates;
    };
  }
  phase = 'crew';
  const results = await runCrew({directory,runId,lock,model,
    ...(recovery ? {recoverDependencies:true} : {maxItems:1}),
    ...(autoDependency ? {scoutWindow:Number.MAX_SAFE_INTEGER} : {}),
    ...(promotion ? {promotions} : {}),
    ...(drill ? {scoutPreview:(base, id) => base === drill.pins.base && base === drillPreviews?.base
      ? drillPreviews.statuses.get(id) : undefined} : {}),
    services:{git,sonar,docker,tirion}});
  process.stdout.write(JSON.stringify(results,null,2) + '\n');
  const refusals = results.slice(0,-1);
  const success = recovery
    ? results.at(-1)?.verdict === 'merged' && !!results.at(-1)?.merged &&
      results.filter(result => result.verdict === 'merged').length === 1 &&
      refusals.every(result => result.verdict === 'refused' && result.head === undefined && result.pr === undefined &&
        ['REFUSED_BY_TRIAGE','DIFF_TOO_LARGE'].includes(result.reason))
    : results.length === 1 && results[0].verdict === (isSource ? 'pr_open' : 'merged');
  record({event:'trial_completed', success, items:results.map(result => ({itemId:result.item.id, verdict:result.verdict, reason:result.reason, merged:result.merged}))});
  if (!success) process.exitCode = 1;
} catch {
  record({event:'trial_failed', phase});
  process.stderr.write('Supervised trial failed; inspect the trace and crew journal.\n');
  process.exitCode = 1;
} finally {
  if (drill && process.connected) {
    process.removeAllListeners('disconnect');
    process.disconnect();
  }
}
