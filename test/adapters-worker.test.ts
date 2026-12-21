import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseOutdated } from '../src/adapters/audit.js';
import { counts, Sandbox } from '../src/adapters/sandbox.js';
import { Tirion } from '../src/adapters/tirion.js';
import { run, type Command, type Run } from '../src/adapters/process.js';
import { dependency, dependencyChanges, policy, shaA, sonar } from './policy-fixtures.js';

const reply = (text: string) => ({ code: 0, stdout: JSON.stringify({ schema_version: 1, outcome: { status: 'completed' }, tools: { calls: 0 }, final_text: text }) });
const complete = reply('old');
const outdated = JSON.stringify({ library: { current: '1.0.0', wanted: '2.0.0', latest: '2.0.0', location: 'private' },
  other: { current: '1.2.0', wanted: '1.2.0', latest: '2.0.0' } });

test('outdated preserves major proposals for refusal and rejects non-results', () => {
  const items = parseOutdated(1, outdated);
  assert.equal(items.length, 1);
  assert.deepEqual(items, parseOutdated(0, outdated));
  assert.deepEqual(items[0], { ...dependency, id: items[0]!.id, current: '1.0.0', wanted: '2.0.0' });
  assert.deepEqual(parseOutdated(0, '{}'), []);
  for (const text of ['broken', '{"error":{}}', '[]']) assert.throws(() => parseOutdated(1, text));
  assert.throws(() => parseOutdated(2, '{}'));
});

test('Tirion sees a single declaration or source, never a Git workspace or scripts', async () => {
  const changes = dependencyChanges()[0]!;
  const dirs: string[] = [];
  const worker = new Tirion('example', async ({ cwd, args, input }) => {
    dirs.push(cwd!);
    assert.equal(args[args.indexOf('--build-base-model') + 1], 'example-model');
    assert.ok(args.includes('fail-on-ask') && args.includes('--no-subagents'));
    if (input!.includes('package.json')) {
      assert.ok(!input!.includes('scripts') && input!.includes('^1.2.3'));
      return reply('{"library":"^1.2.4"}');
    }
    return reply('ok');
  }, 'local', 'example-model');
  assert.equal(await worker.edit(policy(), dependency, changes.before!, 1, 'Preserve format.'), changes.after);
  assert.equal(await worker.edit(policy(), sonar, 'old', 2, 'Preserve format.'), 'ok');
  assert.ok(dirs.every((dir) => !existsSync(dir)));
});

test('Tirion failures, no-op edits, extras and incorrect changes never escape', async () => {
  assert.throws(() => new Tirion('example', undefined, 'local'), /Specify the Tirion model/);
  const worker = new Tirion();
  await assert.rejects(worker.edit(policy({ trust_level: 0 }), sonar, '', 1, 'Preserve format.'));
  await assert.rejects(worker.edit(policy(), dependency, '{}', 1, 'Preserve format.'));
  const cases: Run[] = [
    async () => complete,
    async () => ({ code: 1, stdout: 'private diagnostics' }),
    async () => ({ code: 0, stdout: '{}' }),
    async ({ cwd }) => { writeFileSync(join(cwd!, 'extra'), 'oops'); return complete; },
  ];
  for (const execute of cases) {
    await assert.rejects(new Tirion('example', execute).edit(policy(), sonar, 'old', 3, 'Preserve format.'), { message: 'Tirion proposal failed' });
  }
  await assert.rejects(new Tirion('example', cases[0]).edit(policy(), dependency, dependencyChanges()[0]!.before!, 1, 'Preserve format.'));
});

test('process wrapper uses pipes, excludes keys, returns nonzero exit and rejects spawn failure', async () => {
  const command = { file: process.execPath, args: ['-e', "process.stdin.pipe(process.stdout);process.exitCode=process.env.SONAR_TOKEN?4:1"],
    input: 'hello', timeout: 10000, groq: { home: 'example', key: 'example' } };
  assert.deepEqual(await run(command), { code: 1, stdout: 'hello' });
  await assert.rejects(run({ file: 'missing-nightcrew-executable', args: [], timeout: 1000 }));
});

test('Docker uses different disposable volumes and offline build and test, never host mounts', async () => {
  const calls: Command[] = [];
  const sandbox = new Sandbox(async (cmd) => {
    calls.push(cmd);
    const args = cmd.args;
    if (args.includes('outdated')) return { code: 1, stdout: outdated };
    if (args.includes('ls-files')) return { code: 0, stdout: 'package-lock.json\0test/main.js' };
    if (args.at(-1) === 'package.json') return { code: 0, stdout: '{"scripts":{"build":"tsc","test":"mocha"}}' };
    if (args.includes('rev-parse')) return { code: 0, stdout: shaA };
    if (args.at(-1) === 'test') return { code: 0, stdout: ' 42 passing (5s)\n 2 pending\n' };
    return { code: 0, stdout: '70' };
  });
  assert.deepEqual(await sandbox.audit('manifest', 'lock'), parseOutdated(1, outdated));
  assert.equal(await sandbox.refresh('manifest', 'lock'), '70');
  assert.deepEqual(await sandbox.test('owner/repo', shaA), { total: 44, skipped: 2, failed: 0, assertions: 70 });
  const volumes = calls.filter(({ args }) => args[1] === 'create').map(({ args }) => args[2]);
  assert.equal(new Set(volumes).size, 3);
  for (const { file, args } of calls) {
    assert.equal(file, 'docker');
    if (args.includes('-v')) assert.ok(volumes.includes(args[args.indexOf('-v') + 1]!.split(':')[0]));
    if (['test', 'build'].includes(args.at(-1)!)) assert.ok(args.includes('none'));
    if (args.includes('ci')) assert.ok(args.includes('--ignore-scripts'));
  }
});

test('Docker rejects bad refs, moved heads, failed commands and malformed tests, even on exit zero', async () => {
  for (const output of ['0 passing', '1 passing\n1 passing', '1 passing\n1 failing', '']) assert.throws(() => counts(output, 1));
  assert.equal(counts('1 passing', 1).total, 1);
  for (const fail of ['init', 'rev-parse', 'test']) {
    let cleaned = false;
    const sandbox = new Sandbox(async ({ args }) => {
      if (args[1] === 'rm') cleaned = true;
      if (args.includes('ls-files')) return { code: 0, stdout: 'package-lock.json\0test/main.js' };
      if (args.at(-1) === 'package.json') return { code: 0, stdout: '{"scripts":{"test":"mocha"}}' };
      if (args.includes(fail)) return { code: fail === 'rev-parse' ? 0 : 1, stdout: 'bad' };
      return { code: 0, stdout: shaA };
    });
    await assert.rejects(sandbox.test('owner/repo', 'main'));
    await assert.rejects(sandbox.test('owner/repo', shaA));
    assert.ok(cleaned);
  }
});
