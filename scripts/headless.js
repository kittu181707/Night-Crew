import process from 'node:process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { workerConfig } from './worker.js';

const [id, extra] = process.argv.slice(2);
if (!/^trial-[a-z0-9-]{1,36}$/.test(id ?? '') || extra) throw new Error('Supply a fresh trial ID');
const directory = join('runs',id);
mkdirSync(directory);
const config = workerConfig(process.env);
const start = Date.now();
const proof = { runId:id, kind:'supervised trial, not qualifying unattended evidence', started:new Date(start).toISOString(),
  probe:'Tirion --prompt with isolated workspace, no tools and a random challenge', route:config.route, calls:[], valid:false };
try {
  await config.create(call => proof.calls.push(call)).probe();
  proof.valid = true;
} catch { proof.error = proof.calls.at(-1)?.outcome ?? 'Worker execution failed'; }
proof.ms = Date.now() - start;
proof.at = new Date().toISOString();
writeFileSync(join(directory,'result.json'),JSON.stringify(proof,null,2) + '\n',{flag:'wx',flush:true});
process.stdout.write(JSON.stringify(proof) + '\n');
if (!proof.valid) process.exitCode = 1;
