import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { linkSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Tirion, WorkerFailure } from '../src/adapters/tirion.js';
import type { Run } from '../src/adapters/process.js';
import { providerUsageWriter, usageRecord, type ProviderUsage } from '../src/crew/provider-usage.js';
import { createModel } from '../src/crew/models.js';
import { runCrew } from '../src/crew/run.js';
import { fixture } from './crew-fixture.js';
import { policy, sonar } from './policy-fixtures.js';

const status = { profile: 'chatgpt', provider: 'chatgpt', status: 'ok', effective_source: 'oauth' };
const auth = (statuses: unknown = [status]) => ({ code: 0,
  stdout: JSON.stringify({ data: { statuses, credentials: 'SECRET' } }) });
const reply = (text: string) => ({ code: 0, stdout: JSON.stringify({ schema_version: 1,
  tools: { calls: 0 }, outcome: { status: 'completed' }, final_text: text }) });
const failed = (reason: string, code = 1) => ({ code, stderr: reason,
  stdout: JSON.stringify({ schema_version: 1, tools: { calls: 0 }, outcome: { status: 'failed' } }) });
const edit = (worker: Tirion) => worker.edit(policy(), sonar, 'old', 1, 'Minimal');

function directory(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'usage-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('pinned OAuth probe checks auth before both primary attempts and records unknown actual usage', async () => {
  const calls: string[] = [];
  const usage: ProviderUsage[] = [];
  let attempts = 0;
  const worker = new Tirion('worker', async command => {
    if (command.args[0] === 'auth') {
      assert.deepEqual(command.args, ['auth', 'status', '--json']);
      assert.equal(command.input, undefined);
      assert.equal(command.groq, undefined);
      calls.push('auth');
      return auth();
    }
    calls.push('primary');
    assert.equal(command.args[command.args.indexOf('--build-provider-profile') + 1], 'chatgpt');
    assert.equal(command.groq, undefined);
    if (++attempts === 1) return failed('RATE_LIMIT SECRET');
    return reply(command.input!.split(': ').at(-1)!);
  }, 'SECRET', 'fallback', { expectedProfile: 'chatgpt', localPrimary: true, rateLimitCooldownMs: 0 });
  worker.observeUsage(value => usage.push(value));
  await worker.probe();
  assert.deepEqual(calls, ['auth', 'primary', 'auth', 'primary']);
  assert.deepEqual(usage.map(value => [value.provider, value.status]), [['chatgpt', 'RATE_LIMIT'], ['chatgpt', 'completed']]);
  assert.equal(usageRecord(usage[1]!).usage, 'unknown');
  assert.ok(!JSON.stringify(usage).includes('SECRET'));
});

test('profile auth mismatch, malformed, duplicate and CLI failures are terminal with no model call', async () => {
  const invalid = [auth([]), auth([null]), auth([status, status]), auth([{ ...status, profile: 'other' }]),
    auth([{ ...status, provider: 'groq' }]), auth([{ ...status, status: 'expired' }]),
    auth([{ ...status, effective_source: 'environment' }]), auth({}),
    { code: 0, stdout: '{}' }, { code: 0, stdout: 'SECRET' }, { ...auth(), code: 75 }];
  for (const result of [...invalid, null]) {
    let calls = 0;
    const worker = new Tirion('worker', async command => {
      calls++;
      assert.equal(command.args[0], 'auth');
      if (!result) throw new Error('SECRET');
      return result;
    }, 'SECRET', 'fallback', { expectedProfile: 'chatgpt', localPrimary: true, rateLimitCooldownMs: 0 });
    await assert.rejects(edit(worker), error => error instanceof WorkerFailure && error.code === 'AUTHENTICATION');
    assert.equal(calls, 1);
  }
});

test('pinned retry requires positive rate-limit evidence, is capped, and rechecks OAuth', async () => {
  for (const [reason, code, expected] of [['SECRET', 75, 1], ['authentication rate limit', 1, 1],
    ['permission rate limit', 1, 1], ['network timeout', 1, 1], ['rate limit', 1, 2]] as const) {
    let attempts = 0;
    let checks = 0;
    const worker = new Tirion('worker', async command => {
      if (command.args[0] === 'auth') { checks++; return auth(); }
      attempts++;
      return failed(reason, code);
    }, 'SECRET', 'fallback', { expectedProfile: 'chatgpt', localPrimary: true,
      rateLimitCooldownMs: -1, networkBackoffMs: 0 });
    await assert.rejects(edit(worker), WorkerFailure);
    assert.equal(attempts, expected);
    assert.equal(checks, expected);
  }
  let checks = 0;
  let attempts = 0;
  const execute: Run = async command => {
    if (command.args[0] === 'auth') return ++checks === 1 ? auth() : auth([]);
    attempts++;
    return failed('rate limit');
  };
  await assert.rejects(edit(new Tirion('worker', execute, 'SECRET', 'fallback', {
    expectedProfile: 'chatgpt', rateLimitCooldownMs: 0,
  })), error => error instanceof WorkerFailure && error.code === 'AUTHENTICATION');
  assert.equal(attempts, 1);
  assert.equal(checks, 2);
  attempts = 0;
  await assert.rejects(edit(new Tirion('worker', async command => {
    if (command.args[0] === 'auth') return auth();
    attempts++;
    return failed('rate limit');
  }, undefined, undefined, { expectedProfile: 'chatgpt' })), WorkerFailure);
  assert.equal(attempts, 1);
});

test('usage JSONL appends only audited scalar fields and refuses path escapes and non-files', t => {
  const root = directory(t);
  const write = providerUsageWriter(root, 'night-1');
  const headers = new Headers({
    'x-ratelimit-remaining-requests': '12', 'x-ratelimit-remaining-tokens': '34',
    'x-ratelimit-limit-requests': '56', 'x-ratelimit-limit-tokens': '78',
    authorization: 'Bearer SECRET', 'set-cookie': 'SECRET', 'x-request-url': 'https://SECRET',
  });
  write({ provider: 'groq', status: 429, headers });
  write({ provider: 'chatgpt', status: 'AUTHENTICATION' });
  const raw = readFileSync(join(root, 'night-1', 'provider-usage.jsonl'), 'utf8');
  assert.doesNotMatch(raw, /SECRET|Bearer|https:|authorization|cookie/);
  const records = raw.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(records.length, 2);
  assert.deepEqual(records[0], { provider: 'groq', time: records[0].time, status: 429,
    'x-ratelimit-remaining-requests': 12, 'x-ratelimit-remaining-tokens': 34,
    'x-ratelimit-limit-requests': 56, 'x-ratelimit-limit-tokens': 78, usage: 'unknown' });
  assert.ok(Number.isFinite(Date.parse(records[0].time)));
  assert.equal(records[1]['x-ratelimit-remaining-requests'], null);
  for (const value of ['SECRET', '-1', '1.5', 'Infinity', '1e3', '9007199254740992', '']) {
    assert.equal(usageRecord({ provider: 'groq', status: 'network',
      headers: new Headers({ 'x-ratelimit-remaining-tokens': value }) })['x-ratelimit-remaining-tokens'], null);
  }
  assert.equal(usageRecord({ provider: 'groq', status: 'SECRET' }).status, 'unknown');
  assert.equal(usageRecord({ provider: 'groq', status: NaN }).status, 'unknown');
  for (const id of ['../outside', 'a/b', 'a\\b', '..', '', 'a'.repeat(49)]) {
    assert.throws(() => providerUsageWriter(root, id));
  }
  const blocker = join(root, 'blocker');
  writeFileSync(blocker, 'SECRET');
  assert.throws(() => providerUsageWriter(blocker, 'valid'));
  mkdirSync(join(root, 'bad'));
  mkdirSync(join(root, 'bad', 'provider-usage.jsonl'));
  assert.throws(() => providerUsageWriter(root, 'bad'));
  symlinkSync(join(root, 'night-1'), join(root, 'linked'), 'junction');
  assert.throws(() => providerUsageWriter(root, 'linked'));
  assert.throws(() => providerUsageWriter(join(root, 'linked', 'child'), 'valid'));
  mkdirSync(join(root, 'hardlinked'));
  linkSync(blocker, join(root, 'hardlinked', 'provider-usage.jsonl'));
  assert.throws(() => providerUsageWriter(root, 'hardlinked'));
});

test('each Omega transport request logs its real HTTP status or network failure without response content', async t => {
  const { options } = fixture(t);
  const writer = providerUsageWriter(options.directory, options.runId);
  const observed: ProviderUsage[] = [];
  let requests = 0;
  options.model = createModel([
    { provider: 'gemini', model: 'test', apiKey: 'SECRET-primary' },
    { provider: 'groq', model: 'test', apiKey: 'SECRET-secondary' },
  ], async (url, init) => {
    requests++;
    if (String(url).includes('googleapis')) throw new Error('https://SECRET Bearer SECRET');
    const request = JSON.parse(String(init?.body));
    const content = JSON.parse(request.messages.at(-1).content).allowedActions[0];
    return Response.json({ id: 'SECRET', choices: [{ index: 0,
      message: { role: 'assistant', content }, finish_reason: 'stop' }] },
    { headers: { 'x-ratelimit-remaining-requests': '9', 'set-cookie': 'SECRET' } });
  }, usage => { observed.push(usage); writer(usage); });
  await runCrew(options);
  const raw = readFileSync(join(options.directory, options.runId, 'provider-usage.jsonl'), 'utf8');
  const records = raw.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(records.length, requests);
  assert.equal(observed.length, requests);
  assert.ok(records.some(record => record.provider === 'gemini' && record.status === 'network'));
  assert.ok(records.some(record => record.provider === 'groq' && record.status === 200
    && record['x-ratelimit-remaining-requests'] === 9));
  assert.doesNotMatch(raw, /SECRET|https:|messages|allowedActions|cookie/);
});

test('workerConfig profile pin is explicit opt-in and rejects incompatible or unknown profiles', async () => {
  const location = new URL('../../scripts/worker.js', import.meta.url).href;
  const { workerConfig } = await import(location);
  assert.deepEqual(workerConfig({}).route, { mode: 'local' });
  assert.deepEqual(workerConfig({ TIRION_EXPECTED_PROFILE: 'chatgpt' }).route,
    { mode: 'local', expectedProfile: 'chatgpt' });
  assert.throws(() => workerConfig({ TIRION_EXPECTED_PROFILE: 'other' }));
  assert.throws(() => workerConfig({ TIRION_EXPECTED_PROFILE: 'chatgpt', TIRION_ROUTE: 'groq',
    TIRION_GROQ_MODEL: 'model', GROQ_API_KEY: 'SECRET' }));
});
