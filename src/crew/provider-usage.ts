import { appendFileSync, closeSync, constants, lstatSync, mkdirSync, openSync } from 'node:fs';
import { join, resolve } from 'node:path';

export type UsageProvider = 'gemini' | 'groq' | 'chatgpt' | 'local';
export interface ProviderUsage {
  provider: UsageProvider;
  status: number | string;
  headers?: Headers;
}
export type UsageObserver = (usage: ProviderUsage) => void;

const headers = ['x-ratelimit-remaining-requests', 'x-ratelimit-remaining-tokens',
  'x-ratelimit-limit-requests', 'x-ratelimit-limit-tokens'] as const;
const outcomes = new Set(['network', 'completed', 'RATE_LIMIT', 'NETWORK', 'RETRYABLE_EXIT',
  'AUTHENTICATION', 'INVALID_CHANGE', 'NO_CHANGE', 'UNEXPECTED_RESPONSE', 'UNSAFE_RESPONSE', 'POLICY']);

function numeric(value: string | null): number | null {
  if (value === null || !/^\d{1,16}$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

/** Only allowlisted scalars cross this boundary; never serialize a response or error. */
export function usageRecord(usage: ProviderUsage) {
  if (!['gemini', 'groq', 'chatgpt', 'local'].includes(usage.provider)) throw new Error('Invalid usage provider');
  const status = typeof usage.status === 'number'
    ? (Number.isInteger(usage.status) && usage.status >= 100 && usage.status <= 599 ? usage.status : 'unknown')
    : (outcomes.has(usage.status) ? usage.status : 'unknown');
  const limits = Object.fromEntries(headers.map(name => [name, numeric(usage.headers?.get(name) ?? null)])) as
    Record<(typeof headers)[number], number | null>;
  return { provider: usage.provider, time: new Date().toISOString(), status, ...limits,
    // No audited Tirion result-json token/cost metadata schema is available locally.
    usage: 'unknown' as const };
}

export function providerUsageWriter(directory: string, runId: string): UsageObserver {
  if (!/^[a-z][a-z0-9-]{0,47}$/i.test(runId)) throw new Error('Invalid usage run ID');
  const root = resolve(directory);
  const folder = join(root, runId);
  const file = join(folder, 'provider-usage.jsonl');
  const regular = (path: string, directory: boolean) => {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isSymbolicLink() || !(directory ? stat.isDirectory() : stat.isFile()) || (!directory && stat.nlink !== 1)) {
      throw new Error('Unsafe usage path');
    }
  };
  // Reject symlink ancestors too, rather than trusting a lexical containment check.
  const ancestors: string[] = [];
  for (let path = root; ; path = resolve(path, '..')) {
    ancestors.push(path);
    if (resolve(path, '..') === path) break;
  }
  const check = () => {
    for (const path of ancestors) regular(path, true);
    regular(folder, true);
    regular(file, false);
  };
  check();
  return usage => {
    const line = JSON.stringify(usageRecord(usage)) + '\n';
    check();
    mkdirSync(folder, { recursive: true });
    const fd = openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
    try { appendFileSync(fd, line, { encoding: 'utf8', flush: true }); }
    finally { closeSync(fd); }
  };
}
