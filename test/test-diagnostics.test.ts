import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnostics, TestsFailed } from '../src/adapters/results.js';
import { Sandbox } from '../src/adapters/sandbox.js';
import { run } from '../src/adapters/process.js';
import { shaA } from './policy-fixtures.js';

const output = `\u001b[31m  12 passing (2s)\u001b[39m
  1 failing

  1) integration timing sensitive case:
     Error: Timeout of 2000ms exceeded. For async tests and hooks, ensure "done()" is called; if returning a Promise, ensure it resolves. (/private/secret.js)
      at listOnTimeout (node:internal/timers:588:17)
      at processTimers (node:internal/timers:523:7)
`;

test('actual Mocha failure preserves sanitized error name/message, and title without stacks', () => {
  const evidence = diagnostics(output, 'TOKEN=super-secret');
  assert.deepEqual(evidence, {
    stdout: { summaries: ['12 passing (2s)', '1 failing'], failure: { testName: 'integration timing sensitive case', name: 'Error', message: 'Timeout of 2000ms exceeded.' } },
    stderr: { summaries: [] },
  });
  assert.deepEqual(new TestsFailed(evidence, 1).failure, evidence.stdout.failure);
  assert.deepEqual(diagnostics('', 'AssertionError [ERR_ASSERTION]: expected 1 to equal 2\n at /secret').stderr.failure,
    { name: 'AssertionError', message: 'expected 1 to equal 2' });
  assert.deepEqual(diagnostics('Uncaught TypeError: TOKEN=super-secret').stdout.failure,
    { name: 'TypeError', message: '[redacted unrecognized error message]' });
  for (const text of ['Error: https://user:password@example.test', 'Error: expected secret to equal other',
    'Error: Timeout of 123456789012345ms exceeded.', 'Error: expected 1 to equal 2 TOKEN=secret']) {
    assert.equal(diagnostics(text).stdout.failure?.message, '[redacted unrecognized error message]');
  }
  assert.deepEqual(diagnostics('Error: secret\n' + 'x'.repeat(40000)), { stdout: { summaries: [] }, stderr: { summaries: [] } });
});

test('Docker nonzero test exit retains only safe stdout/stderr evidence; builds stay BUILD_FAILED', async () => {
  for (const mode of ['test', 'build', 'malformed'] as const) {
    let tests = 0;
    let cleaned = false;
    const sandbox = new Sandbox(async command => {
      const { args } = command;
      if (args[1] === 'rm') cleaned = true;
      if (args.includes('rev-parse')) return { code: 0, stdout: shaA };
      if (args.includes('ls-files')) return { code: 0, stdout: 'package-lock.json\0test/main.js' };
      if (args.at(-1) === 'package.json') return { code: 0, stdout: '{"scripts":{"build":"tsc","test":"mocha"}}' };
      if (args.at(-1) === 'build' && mode === 'build') {
        assert.equal(command.diagnostics, false);
        return { code: 1, stdout: 'secret build log' };
      }
      if (args.at(-1) === 'test') {
        tests++;
        assert.equal(command.diagnostics, true);
        return { code: mode === 'malformed' ? 0 : 1, stdout: mode === 'malformed' ? 'secret raw log' : output,
          stderr: 'RangeError: TOKEN=super-secret\n at private/path:42' };
      }
      return { code: 0, stdout: '70' };
    });
    await assert.rejects(sandbox.test('owner/repo', shaA), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, mode === 'build' ? 'BUILD_FAILED' : 'TESTS_FAILED');
      if (mode !== 'build') {
        assert.ok(error instanceof TestsFailed);
        assert.equal(error.diagnostics.stderr.failure?.name, 'RangeError');
        assert.ok(!JSON.stringify(error).includes('super-secret'));
        assert.ok(!JSON.stringify(error).includes('private/path'));
        assert.ok(!JSON.stringify(error).includes('listOnTimeout'));
      }
      return true;
    });
    assert.equal(tests, mode === 'build' ? 0 : 1);
    assert.ok(cleaned);
  }
});

test('process diagnostics capture both bounded pipes on a nonzero exit without changing other callers', async () => {
  const command = { file: process.execPath, args: ['-e', "process.stdout.write('x'.repeat(40000));process.stderr.write('y'.repeat(40000));process.exitCode=1"], timeout: 10000 };
  const result = await run({ ...command, diagnostics: true });
  assert.equal(result.code, 1);
  assert.equal(result.stdout.length, 40000);
  assert.equal(result.stderr?.length, 40000);
  const normal = await run(command);
  assert.equal(normal.stdout.length, 40000);
  assert.equal(normal.stderr, undefined);
});

test('a Mocha timing failure keeps the suite, test and measured budget', () => {
  const message = 'highlighting 775328 bytes took 1181ms (budget 1000ms) - the anchor lookback may be unbounded';
  const output = '1) hljs\n  yaml anchor lookback\n   should keep anchor checks bounded on a long flow mapping:\n    AssertionError: ' + message;
  assert.deepEqual(diagnostics(output).stdout.failure, {
    name: 'AssertionError', testName: 'hljs yaml anchor lookback should keep anchor checks bounded on a long flow mapping', message,
  });
  assert.equal(diagnostics('1) token=private:\nError: private').stdout.failure?.testName, undefined);
});

test('diagnostic prefixes tolerate whitespace without ambiguous matching', () => {
  const output = 'Error:' + ' '.repeat(25000) + 'Timeout of 123ms exceeded.';
  assert.equal(diagnostics(output).stdout.failure?.message, 'Timeout of 123ms exceeded.');
});
