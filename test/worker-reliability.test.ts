import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Tirion, WorkerFailure, type WorkerFailureCode, type WorkerTrace } from '../src/adapters/tirion.js';
import type { Command, Run } from '../src/adapters/process.js';
import { dependency, dependencyChanges, policy, sonar } from './policy-fixtures.js';

const reply = (text = 'new') => ({ code: 0, stdout: JSON.stringify({ schema_version: 1,
  outcome: { status: 'completed' }, tools: { calls: 0 }, final_text: text }) });
const failed = (reason: string, code = 1) => ({ code, stderr: reason,
  stdout: JSON.stringify({ schema_version: 1, outcome: { status: 'failed', reason }, tools: { calls: 0 } }) });
const edit = (worker: Tirion) => worker.edit(policy(), sonar, 'old', 1, 'Minimal');
const rejects = (promise: Promise<unknown>, code: WorkerFailureCode) => assert.rejects(promise, (error: unknown) => {
  assert.ok(error instanceof WorkerFailure);
  assert.equal(error.code, code);
  assert.equal(error.message, 'Tirion proposal failed');
  assert.ok(!JSON.stringify(error).includes('SECRET'));
  return true;
});

test('safe failures use diagnostics and failure metadata, never generated text', async () => {
  const cases: [Awaited<ReturnType<Run>>, WorkerFailureCode][] = [
    [failed('ECONNREFUSED'), 'NETWORK'], [failed('usage limit reached'), 'RATE_LIMIT'],
    [failed('rate limit SECRET'), 'RATE_LIMIT'], [failed('network timeout SECRET'), 'NETWORK'],
    [failed('SECRET', 75), 'RETRYABLE_EXIT'], [failed('authentication SECRET'), 'AUTHENTICATION'],
    [failed('permission denied; rate limit SECRET'), 'POLICY'],
    [{ code: 1, stdout: 'SECRET rate limit' }, 'UNEXPECTED_RESPONSE'],
    [reply('old'), 'NO_CHANGE'], [reply(''), 'UNSAFE_RESPONSE'],
    [{ code: 0, stdout: '{}' }, 'UNEXPECTED_RESPONSE'],
    [{ code:75, stdout:JSON.stringify({exit_classification:'connection_lost'}) }, 'UNEXPECTED_RESPONSE'],
    [{ ...reply(), stdout: reply().stdout.replace('"calls":0', '"calls":1') }, 'UNSAFE_RESPONSE'],
  ];
  for (const [result, code] of cases) await rejects(edit(new Tirion('worker', async () => result)), code);
  await rejects(edit(new Tirion('worker', async () => { throw new Error('SECRET'); })), 'UNEXPECTED_RESPONSE');
  assert.equal(await edit(new Tirion('worker', async () => reply('rate limit SECRET'))), 'rate limit SECRET');
});

test('local primary falls back once to a fresh isolated Groq profile with safe traces', async () => {
  const calls: Command[] = [];
  const traces: WorkerTrace[] = [];
  const worker = new Tirion('worker', async (command) => {
    calls.push(command);
    assert.equal(command.diagnostics, true);
    assert.ok(command.args.includes('--no-subagents'));
    assert.ok(command.args.includes('no_tools'));
    assert.ok(command.args.includes('required'));
    assert.ok(command.args.includes('fail-on-ask'));
    assert.ok(!JSON.stringify(command.args).includes('SECRET'));
    if (calls.length === 1) {
      assert.equal(command.groq, undefined);
      assert.equal(command.args.includes('--build-base-model'), false);
      return failed('rate limit SECRET');
    }
    assert.equal(command.groq?.key, 'SECRET');
    assert.equal(command.args.at(-1), 'groq-model');
    const settings = await readFile(join(command.groq!.home, 'config', 'user-settings.toml'), 'utf8');
    assert.ok(settings.includes('GROQ_API_KEY') && !settings.includes('SECRET'));
    return reply();
  }, 'SECRET', 'groq-model', { localPrimary: true, onTrace: (trace) => traces.push(trace) });
  assert.equal(await edit(worker), 'new');
  assert.notEqual(calls[0]!.cwd, calls[1]!.cwd);
  assert.ok(calls.every((call) => !existsSync(call.cwd!)));
  assert.deepEqual(traces, [{ call: 1, provider: 'local', outcome: 'RATE_LIMIT' },
    { call: 2, provider: 'groq', outcome: 'completed' }]);
});

test('only rate and network permit fallback; provider call budget is two', async () => {
  for (const reason of ['authentication', 'permission rate limit', 'unknown', 'rate limit', 'network timeout']) {
    let calls = 0;
    const worker = new Tirion('worker', async () => { calls++; return failed(reason); }, 'SECRET', 'model',
      { localPrimary: true, networkBackoffMs: 0 });
    await assert.rejects(edit(worker), WorkerFailure);
    assert.equal(calls, ['rate limit', 'network timeout'].includes(reason) ? 2 : 1);
  }
  let calls = 0;
  await rejects(edit(new Tirion('worker', async () => { calls++; return failed('temporary', 75); },
    'SECRET', 'model', { localPrimary: true })), 'RETRYABLE_EXIT');
  assert.equal(calls, 1);
});

test('optional bounded network retry and observer exceptions do not change results', async () => {
  let calls = 0;
  const worker = new Tirion('worker', async () => ++calls === 1 ? failed('timeout') : reply(), undefined, undefined,
    { networkBackoffMs: -10, onTrace: () => { throw new Error('SECRET'); } });
  assert.equal(await edit(worker), 'new');
  assert.equal(calls, 2);
});

test('validation, policy, no change and filesystem violations never fall back', async () => {
  let calls = 0;
  const worker = new Tirion('worker', async () => { calls++; return reply('invalid JSON'); }, 'SECRET', 'model', { localPrimary: true });
  await rejects(worker.edit(policy(), dependency, dependencyChanges()[0]!.before!, 1, 'Minimal'), 'INVALID_CHANGE');
  await rejects(worker.edit(policy({ trust_level: 0 }), sonar, 'old', 1, 'Minimal'), 'POLICY');
  assert.equal(calls, 1);
  await rejects(edit(new Tirion('worker', async ({ cwd }) => {
    await writeFile(join(cwd!, 'extra'), 'SECRET');
    return failed('rate limit');
  }, 'SECRET', 'model', { localPrimary: true })), 'UNSAFE_RESPONSE');
});

test('probe uses the exact production runner and routing with fresh nonces and no tools', async () => {
  const nonces = new Set<string>();
  let calls = 0;
  const worker = new Tirion('worker', async (command) => {
    calls++;
    assert.ok(command.args.includes('--instructions-file'));
    assert.ok(command.args.includes('no_tools'));
    if (!command.groq) return failed('rate limit');
    const nonce = command.input!.split(': ').at(-1)!;
    assert.match(nonce, /^[0-9a-f-]{36}$/);
    nonces.add(nonce);
    return reply(nonce);
  }, 'SECRET', 'model', { localPrimary: true });
  await worker.probe();
  await worker.probe();
  assert.equal(nonces.size, 2);
  assert.equal(calls, 4);
  await rejects(new Tirion('worker', async () => reply('wrong')).probe(), 'UNEXPECTED_RESPONSE');
});

import { fixture } from './crew-fixture.js';
import { runCrew } from '../src/crew/run.js';

test('the crew records terminal authentication failure once without publishing', async t => {
  const { options, services, calls } = fixture(t);
  services.tirion = new Tirion('worker', async () => failed('401 SECRET'), 'key', 'model', { localPrimary:true });
  const [receipt] = await runCrew(options);
  assert.equal(receipt?.verdict, 'needs_human');
  assert.equal(receipt?.attempts.length, 1);
  assert.equal(receipt?.attempts[0]?.failure, 'AUTHENTICATION');
  assert.equal(calls.refs + calls.pulls + calls.merges, 0);
  const page = await readFile(join(options.directory, options.runId,'index.html'),'utf8');
  assert.match(page, /AUTHENTICATION/);
  assert.ok(!page.includes('SECRET'));
});

test('connection loss is recoverable but cancelled exit 75 stops', async () => {
  for (const classification of ['connection_lost', 'cancelled']) {
    let calls = 0;
    const worker = new Tirion('worker', async () => {
      calls++;
      return { code:75, stdout: JSON.stringify({ schema_version:1, tools:{ calls:0 }, exit_classification:classification }) };
    }, 'key', 'model', { localPrimary:true, networkBackoffMs:0 });
    await rejects(edit(worker), classification === 'cancelled' ? 'POLICY' : 'NETWORK');
    assert.equal(calls, classification === 'cancelled' ? 1 : 2);
  }
});

test('a recovered worker keeps both provider outcomes and must still clear verification', async t => {
  const { options, services, calls } = fixture(t);
  const { source } = await import('./policy-fixtures.js');
  services.tirion = new Tirion('worker', async command => command.groq ? reply(source.after!) : failed('quota'),
    'key', 'model', { localPrimary:true });
  const [receipt] = await runCrew(options);
  assert.equal(receipt?.verdict, 'pr_open');
  assert.equal(calls.tests, 2);
  assert.equal(calls.merges, 0);
  assert.deepEqual(receipt?.attempts[0]?.worker?.map(c => c.outcome), ['RATE_LIMIT','completed']);
  const page = await readFile(join(options.directory, options.runId,'index.html'),'utf8');
  assert.match(page, /local · RATE_LIMIT → groq · completed/);
});

test('only the direct version token changes even when a nested override has the same value', async () => {
  const worker = new Tirion('worker', async command => {
    assert.ok(!command.input?.includes('overrides'));
    return reply('{"library":"^1.2.4"}');
  });
  for (const nested of ['^1.2.3','^0.9.1']) {
    const prefix = '{"overrides":{"tool":{"library":"' + nested + '"}},\r\n  "devDependencies":{"library": ';
    assert.equal(await worker.edit(policy(), dependency, prefix + '"^1.2.3"}}\r\n', 1, 'Minimal'),
      prefix + '"^1.2.4"}}\r\n');
  }
  for (const text of ['{"overrides":{"library":"^1.2.3"}}',
    '{"dependencies":{"library":"^1.2.3","library":"^1.2.3"}}',
    '{"dependencies":{"library":"^1.2.3"},"devDependencies":{"library":"^1.2.3"}}']) {
    await rejects(worker.edit(policy(), dependency, text, 1, 'Minimal'), 'INVALID_CHANGE');
  }
});
