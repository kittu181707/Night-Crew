import process from 'node:process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadPolicy } from '../dist/src/policy/loader.js';
import { createModel } from '../dist/src/crew/models.js';
import { turn } from '../dist/src/crew/decisions.js';
import { decide } from '../dist/src/crew/omega.js';

const [name, receiptPath, extra] = process.argv.slice(2);
if (!/^trial-[a-z0-9-]{1,30}$/.test(name ?? '') || extra || !receiptPath) throw new Error('Provide a trial prefix and an existing crew receipt');
const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
if (!receipt.item?.id || !receipt.verdict || !receipt.ended) throw new Error('Expected a completed receipt');
const lock = loadPolicy('policies/overnight/nightcrew.yml');
const review = await turn({ lock, state:{ active:{ receipt } } }, 'reporter');
const routes = ['gemini', 'groq'].map(provider => {
  const key = provider.toUpperCase();
  const model = process.env[key + '_MODEL'];
  const apiKey = process.env[key + '_API_KEY'];
  const runId = name + '-' + provider;
  if (!apiKey || !model || existsSync(join('runs',runId))) throw new Error('Missing route or reused ID');
  return { provider, model, apiKey, runId };
});
for (const {provider,model,apiKey,runId} of routes) {
  const directory = join('runs',runId);
  mkdirSync(directory);
  const result = { kind:'supervised trial, not qualifying unattended evidence', runId, provider, model,
    at:new Date().toISOString(), receiptPath, role:'reporter', allowed:review.choices, requests:0, valid:false };
  const client = createModel([{ provider, model, apiKey }], async (url, options) => {
    if (result.requests) throw new Error('Only one request allowed');
    result.requests++;
    const response = await globalThis.fetch(url,options);
    result.status = response.status;
    if (!response.ok) {
      const body = await response.clone().json().catch(() => null);
      const error = body?.error;
      result.quotaOrRateLimit = response.status === 429 || /quota|rate.limit|resource.exhausted/i.test(JSON.stringify(error));
      if (/^[a-z_]{1,60}$/i.test(error?.status ?? error?.code ?? '')) result.code = error.status ?? error.code;
    }
    return response;
  });
  const start = Date.now();
  try {
    result.action = await decide(client,{ agent:{ id:result.role } },review);
    result.valid = review.choices.includes(result.action);
  } catch (error) {
    result.error = ['Model unavailable','Model returned empty output','Invalid model action'].includes(error.message)
      ? error.message : 'Route failed';
    process.exitCode = 1;
  }
  result.ms = Date.now() - start;
  writeFileSync(join(directory,'result.json'), JSON.stringify(result,null,2) + '\n',{ flag:'wx', flush:true });
  process.stdout.write(JSON.stringify(result) + '\n');
}
