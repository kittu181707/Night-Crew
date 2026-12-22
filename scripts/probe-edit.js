import process from 'node:process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPatch } from 'diff';
import { loadPolicy } from '../dist/src/policy/loader.js';
import { triage } from '../dist/src/policy/check.js';
import { GitHub } from '../dist/src/adapters/github.js';
import { forkTransport } from '../dist/src/adapters/gh.js';
import { strategies } from '../dist/src/adapters/tirion.js';
import { workerConfig } from './worker.js';

const [runId, receipt, extra] = process.argv.slice(2);
if (!/^trial-[a-z0-9-]{1,36}$/.test(runId ?? '') || !receipt || extra) throw new Error('Expected trial ID and previous receipt');
const {item,base} = JSON.parse(readFileSync(receipt,'utf8'));
const lock = loadPolicy('policies/overnight/nightcrew.yml');
if (item.class !== 'dependency_bumps' || !triage(lock.policy,item).ok) throw new Error('Ineligible dependency');
const git = new GitHub(lock,process.env.FORK_OWNER,'',forkTransport(lock));
if (await git.base() !== base) throw new Error('Stale receipt');
const before = await git.file(base,'package.json');
const worker = workerConfig(process.env);
const dir = join('runs',runId);
mkdirSync(dir);
const start = Date.now();
const proof = {kind:'supervised trial, not qualifying unattended evidence', runId, base, item, route:worker.route,
  scope:'Isolated manifest proposal only', calls:[], started:new Date(start).toISOString(), valid:false};
try {
  const after = await worker.create(call => proof.calls.push(call)).edit(lock.policy,item,before,1,strategies.minimal);
  lock.assertUnchanged();
  if (await git.base() !== base) throw new Error('Base changed');
  writeFileSync(join(dir,'proposal.patch'),createPatch('package.json',before,after),{flag:'wx'});
  proof.valid = true;
} finally {
  proof.ms = Date.now() - start;
  writeFileSync(join(dir,'result.json'),JSON.stringify(proof,null,2) + '\n',{flag:'wx', flush:true});
  process.stdout.write(JSON.stringify(proof) + '\n');
}
