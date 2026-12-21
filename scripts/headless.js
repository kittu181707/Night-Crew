import process from 'node:process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { run } from '../dist/src/adapters/process.js';

const [id, extra] = process.argv.slice(2);
if (!/^trial-[a-z0-9-]{1,36}$/.test(id ?? '') || extra) throw new Error('Supply a fresh trial ID');
const directory = join('runs',id);
mkdirSync(directory);
const local = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA,'Programs','tirion','tirion.exe');
const file = process.env.TIRION_PATH || (local && existsSync(local) ? local : 'tirion');
const cwd = mkdtempSync(join(tmpdir(),'nc-probe-'));
const start = Date.now();
const proof = { runId:id, kind:'supervised trial, not qualifying unattended evidence', started:new Date(start).toISOString(),
  probe:'Tirion --prompt with isolated workspace, no tools and a random challenge', valid:false };
try {
  const nonce = randomUUID();
  const instructions = join(cwd,'instructions.txt');
  writeFileSync(instructions,'Respond to the challenge using only the requested text. No tools or formatting.');
  const args = ['--in-process','--prompt','-','--format','result-json','--access','workspace','--shell-sandbox','required',
    '--no-subagents','--no-memory-auto-save','--prompt-permission-mode','fail-on-ask','--timeout','150',
    '--allow-tool','no_tools','--instructions-file',instructions];
  const result = await run({file, cwd, args, input:'Return only this challenge string verbatim: ' + nonce, timeout:170000, diagnostics:true});
  proof.exitCode = result.code;
  let record;
  try { record = JSON.parse(result.stdout); } catch { proof.error = 'Missing or invalid JSON'; }
  proof.valid = result.code === 0 && record?.schema_version === 1 && record.outcome?.status === 'completed'
    && record.tools?.calls === 0 && record.final_text?.trim() === nonce;
  if (!proof.valid) {
    const message = [result.stderr,JSON.stringify(record?.error),JSON.stringify(record?.outcome)].join(' ');
    if (/rate.limit|quota|usage.limit|429/i.test(message)) proof.error = 'Rate or usage limit indicated';
    else if (/unauthorized|sign.in|unauthenticated|401/i.test(message)) proof.error = 'Authentication failure indicated';
    else if (/disconnect|timed.out|timeout|connection|stream closed/i.test(message)) proof.error = 'Connection or timeout indicated';
    else proof.error ??= 'No valid headless response';
  }
} catch { proof.error = 'Worker execution failed or timed out'; }
finally { rmSync(cwd,{recursive:true,force:true,maxRetries:4}); }
proof.ms = Date.now() - start;
proof.at = new Date().toISOString();
writeFileSync(join(directory,'result.json'),JSON.stringify(proof,null,2) + '\n',{flag:'wx',flush:true});
process.stdout.write(JSON.stringify(proof) + '\n');
if (!proof.valid) process.exitCode = 1;
