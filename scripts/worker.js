import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Tirion } from '../dist/src/adapters/tirion.js';

export function workerConfig(env) {
  const local = env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'tirion', 'tirion.exe');
  const file = env.TIRION_PATH || (local && existsSync(local) ? local : 'tirion');
  const model = env.TIRION_GROQ_MODEL?.trim();
  const mode = env.TIRION_ROUTE || (model ? 'groq' : 'local');
  if (!['local','groq','local-then-groq'].includes(mode)) throw new Error('Invalid Tirion route');
  if (mode !== 'local' && (!model || !env.GROQ_API_KEY?.trim())) throw new Error('Missing Groq worker configuration');
  const route = { mode, ...(mode !== 'local' && { model }) };
  return { file, route, create: (onTrace) => new Tirion(file, undefined,
    mode === 'local' ? undefined : env.GROQ_API_KEY, mode === 'local' ? undefined : model,
    { onTrace, networkBackoffMs: 1000, localPrimary: mode === 'local-then-groq' }) };
}
