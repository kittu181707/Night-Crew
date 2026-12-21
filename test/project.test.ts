import test from 'node:test';
import assert from 'node:assert/strict';
import { project } from '../src/adapters/project.js';
import { counts } from '../src/adapters/results.js';

test('npm manager detection', async () => {
  const manifest = JSON.stringify({ name: 'pkg', version: '1.0.0', scripts: { test: 'echo test' } });
  const files = ['package-lock.json', 'test/main.ts'];
  const proj = project(manifest, files, {});
  assert.deepStrictEqual(proj.install, ['npm', 'ci', '--ignore-scripts', '--no-fund', '--no-audit']);
});

test('yarn classic manager detection', async () => {
  const manifest = JSON.stringify({ name: 'pkg', version: '1.0.0', packageManager: 'yarn@1.22.19', scripts: { test: 'echo test' } });
  const files = ['yarn.lock', 'test/main.ts'];
  const proj = project(manifest, files, {});
  assert.deepStrictEqual(proj.install, ['corepack', 'yarn', 'install', '--frozen-lockfile', '--ignore-scripts']);
});

test('pnpm manager detection', async () => {
  const manifest = JSON.stringify({ name: 'pkg', version: '1.0.0', packageManager: 'pnpm@6.32.3', scripts: { test: 'echo test' } });
  const files = ['pnpm-lock.yaml', 'test/main.ts'];
  const proj = project(manifest, files, {});
  assert.deepStrictEqual(proj.install, ['corepack', 'pnpm', 'install', '--frozen-lockfile', '--ignore-scripts']);
});

test('multiple lockfiles cause ambiguity', async () => {
  const manifest = JSON.stringify({ name: 'pkg', version: '1.0.0', scripts: { test: 'echo test' } });
  const files = ['package-lock.json', 'pnpm-lock.yaml'];
  assert.throws(() => project(manifest, files, {}), /Ambiguous package manager/);
});

test('optional build script detection', async () => {
  const manifest = JSON.stringify({ name: 'pkg', version: '1.0.0', scripts: { build: 'npm run build', test: 'echo test' } });
  const files = ['package-lock.json', 'test/main.ts'];
  const proj = project(manifest, files, {});
  assert.ok(proj.build);
  assert.deepStrictEqual(proj.build, ['npm', 'run', 'build']);
});

test('custom script names and invalid names', async () => {
  const manifest = JSON.stringify({ name: 'pkg', version: '1.0.0', scripts: { 'my-test': 'echo test' } });
  const files = ['package-lock.json', 'test/main.ts'];
  const proj = project(manifest, files, { testScript: 'my-test' });
  assert.deepStrictEqual(proj.test, ['npm', 'run', 'my-test']);

  const badManifest = JSON.stringify({ name: 'pkg', version: '1.0.0', scripts: { '1bad': 'echo bad' } });
  const badFiles = ['package-lock.json', 'test/main.ts'];
  assert.throws(() => project(badManifest, badFiles, { testScript: '1bad' }), /Missing or invalid project script/);
});

test('test directories handling', async () => {
  const manifest = JSON.stringify({ name: 'pkg', version: '1.0.0', scripts: { test: 'echo test' } });
  const files = ['package-lock.json', 'src/foo.test.ts'];
  const proj = project(manifest, files, { testDirectories: ['src'] });
  assert.ok(proj.test);
});

test('unknown manifest manager error', async () => {
  const manifest = JSON.stringify({ name: 'pkg', version: '1.0.0', packageManager: 'unknown@1.0.0', scripts: { test: 'echo test' } });
  const files = ['unknown.lock'];
  assert.throws(() => project(manifest, files, {}), /Ambiguous package manager/);
});

test('counts parsing Node TAP output', () => {
  const output = `# tests 10
# pass 8
# fail 0
# cancelled 0
# skipped 1
# todo 1`;
  const result = counts(output, 13);
  assert.deepStrictEqual(result, { total: 10, failed: 0, skipped: 2, assertions: 13 });
});

test('counts parsing Jest output', () => {
  const output = `Tests:       2 skipped, 8 passed, 10 total`;
  const result = counts(output, 13);
  assert.deepStrictEqual(result, { total: 10, failed: 0, skipped: 2, assertions: 13 });
});

test('counts parsing Vitest output', () => {
  const output = ` Tests  8 passed | 2 skipped (10)`;
  const result = counts(output, 13);
  assert.deepStrictEqual(result, { total: 10, failed: 0, skipped: 2, assertions: 13 });
});

test('counts parsing Mocha output with malformed totals', () => {
  const output = `  5 passing (30ms)
  1 pending
  0 failing`;
  const result = counts(output, 5);
  assert.deepStrictEqual(result, { total: 6, failed: 0, skipped: 1, assertions: 5 });
});


test('test summaries fail closed on ambiguous, failed or incomplete runs', () => {
  const node = '# tests 3\n# pass 3\n# fail 0\n# skipped 0\n# todo 0\n# cancelled 0';
  for (const text of [node.replace('cancelled 0', 'cancelled 1'), node + '\n# pass 3',
    'Tests: 2 passed, 3 total', 'Tests: 2 passed, 1 failed, 3 total', 'Tests: 1 passed, 1 passed, 2 total',
    '1 passing\n1 pending\n1 pending', '1 passing\nTests: 1 passed, 1 total', 'Tests: broken']) {
    assert.throws(() => counts(text, 1), /TESTS_FAILED/);
  }
  assert.throws(() => counts(node, 0));
  assert.equal(counts(node.replaceAll('#', 'ℹ'), 1).total, 3);
});

test('uses tracked test paths, rejects conflicting or unpinned installations', () => {
  const files = ['tests/check.js','lib/x.spec.ts','dist/lib.test.js','fixtures/__tests__/data.ts','qa/foo.js','package-lock.json'];
  const json = JSON.stringify({ scripts: { test:'node --test' } });
  const plan = project(json, files, {testDirectories:['qa']});
  assert.equal(plan.build, null);
  assert.deepEqual(JSON.parse(plan.assertionInput), ['tests/check.js','lib/x.spec.ts','qa/foo.js']);
  assert.throws(() => project(json, files, {testDirectories:['../']}));
  assert.throws(() => project(json, ['package-lock.json']));
  assert.throws(() => project(json, ['pnpm-lock.yaml']));
  assert.throws(() => project(JSON.stringify({packageManager:'yarn@1.22.21'}),files));
});
