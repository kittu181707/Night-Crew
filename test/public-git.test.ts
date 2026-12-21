import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import { publicGit } from '../src/adapters/public-git.js';
import type { Command, Run } from '../src/adapters/process.js';

const shaA = 'a'.repeat(40);
const shaB = 'b'.repeat(40);
const oid = 'c'.repeat(40);
const url = 'https://github.com/owner/repo.git';
const flags = ['-c', 'credential.helper=', '-c', 'core.askPass=', '-c', 'http.followRedirects=false'];
const head = (branch = 'main', sha = shaA) => `ref: refs/heads/${branch}\tHEAD\n${sha}\tHEAD\n`;
const entry = (path = 'package.json', mode = '100644', type = 'blob', id = oid) => `${mode} ${type} ${id}\t${path}\0`;
const ok = (stdout = '') => ({ code: 0, stdout });
type Handler = (command: Command, args: string[]) => ReturnType<Run>;
function fixture(handler?: Handler) {
  const calls: Command[] = [];
  const execute: Run = async (command) => {
    calls.push(command);
    assert.equal(command.file, 'git');
    assert.deepEqual(command.args.slice(0, flags.length), flags);
    assert.equal(command.timeout, 60000);
    const args = command.args.slice(flags.length);
    if (handler) return handler(command, args);
    if (args[0] === 'ls-remote') return ok(head());
    if (args[0] === 'ls-tree') return ok(entry());
    if (args[0] === 'cat-file') return ok(args[1] === '-s' ? '2\n' : '{}');
    return ok();
  };
  return { calls, execute, directory: () => calls.find(({ cwd }) => cwd !== undefined)?.cwd };
}

test('public Git uses anonymous pinned bare reads, caches each SHA and cleans up', async () => {
  const mock = fixture();
  const reader = await publicGit('owner/repo', mock.execute);
  const directory = mock.directory()!;
  try {
    assert.equal(dirname(directory), tmpdir());
    assert.ok(existsSync(directory));
    if (process.platform !== 'win32') assert.equal((await stat(directory)).mode & 0o777, 0o700);
    assert.equal(reader.branch, 'main');
    assert.equal(await reader.base(), shaA);
    assert.deepEqual(await Promise.all([
      reader.has(shaA, 'package.json'), reader.has(shaA, 'package-lock.json'), reader.file(shaA, 'package.json'),
    ]), [true, false, '{}']);
    assert.equal(await reader.has(shaB, 'package.json'), true);
    assert.deepEqual(mock.calls.filter(({ args }) => args.includes('fetch')).map(({ args }) => args.slice(flags.length)), [
      ['fetch', '--depth=1', '--no-tags', url, shaA], ['fetch', '--depth=1', '--no-tags', url, shaB],
    ]);
    for (const command of mock.calls) {
      const args = command.args.slice(flags.length);
      if (args[0] === 'ls-remote') {
        assert.deepEqual(args, ['ls-remote', '--symref', url, 'HEAD']);
        assert.equal(command.cwd, undefined);
      } else {
        assert.equal(command.cwd, directory);
        if (args[0] === 'init') assert.deepEqual(args, ['init', '--bare']);
        if (args[0] === 'ls-tree') assert.deepEqual(args, ['ls-tree', '-z', args[2], '--', 'package.json', 'package-lock.json']);
        if (args[0] === 'cat-file') assert.equal(args[2], oid);
      }
    }
    await assert.rejects(reader.file(shaA, 'package-lock.json'));
  } finally { await reader.close(); }
  await reader.close();
  assert.ok(!existsSync(directory));
  const count = mock.calls.length;
  await assert.rejects(reader.base(), /closed/);
  await assert.rejects(reader.has(shaA, 'package.json'), /closed/);
  await assert.rejects(reader.file(shaA, 'package.json'), /closed/);
  assert.equal(mock.calls.length, count);
});

test('repo and remote HEAD validation happens before local setup', async () => {
  for (const repo of ['../repo', '-owner/repo', 'https://github.com/o/r', 'owner/repo.git', 'owner/r..x', 'owner/repo\n']) {
    const mock = fixture();
    await assert.rejects(publicGit(repo, mock.execute));
    assert.equal(mock.calls.length, 0);
  }
  for (const output of ['', `${shaA}\tHEAD\n`, head('main', shaA.toUpperCase()), head('../main'),
    head('main.lock'), head('bad branch'), head('main') + head('main'), head('main', '--upload-pack=bad'),
    head().replace('refs/heads/', 'refs/tags/'), head().replace(/\tHEAD/g, '\tother')]) {
    const mock = fixture(async () => ok(output));
    await assert.rejects(publicGit('owner/repo', mock.execute));
    assert.equal(mock.calls.length, 1);
  }
});

test('base accepts new commits on the same branch but rejects a moved default branch', async () => {
  let output = head('release/stable');
  const mock = fixture(async (_command, args) => ok(args[0] === 'ls-remote' ? output : ''));
  const reader = await publicGit('owner/repo', mock.execute);
  try {
    assert.equal(reader.branch, 'release/stable');
    output = head('release/stable', shaB).replaceAll('\n', '\r\n');
    assert.equal(await reader.base(), shaB);
    output = head('different', shaB);
    await assert.rejects(reader.base());
    output = 'malformed';
    await assert.rejects(reader.base());
  } finally { await reader.close(); }
});

test('failed init always removes the disposable directory', async () => {
  for (const throws of [false, true]) {
    const mock = fixture(async (_command, args) => {
      if (args[0] === 'ls-remote') return ok(head());
      if (throws) throw new Error('spawn failed');
      return { code: 1, stdout: 'init failed' };
    });
    await assert.rejects(publicGit('owner/repo', mock.execute));
    assert.ok(mock.directory());
    assert.ok(!existsSync(mock.directory()!));
  }
  await assert.rejects(publicGit('owner/repo', async () => ({ code: 1, stdout: head() })));
});

test('only exact allowlisted paths and lowercase full SHAs reach git', async () => {
  const mock = fixture();
  const reader = await publicGit('owner/repo', mock.execute);
  try {
    const count = mock.calls.length;
    for (const sha of ['', 'main', shaA.toUpperCase(), shaA + '\n', '-'.repeat(40), 'a'.repeat(39)]) {
      await assert.rejects(reader.has(sha, 'package.json'));
      await assert.rejects(reader.file(sha, 'package.json'));
    }
    for (const path of ['../package.json', './package.json', 'src/package.json', '--help', 'package.json\0', '.git/config']) {
      await assert.rejects(reader.has(shaA, path));
      await assert.rejects(reader.file(shaA, path));
    }
    assert.equal(mock.calls.length, count);
  } finally { await reader.close(); }
});

test('unsafe, malformed or duplicate tree entries fail closed', async () => {
  for (const output of [entry('package.json', '120000'), entry('package.json', '100755'),
    entry('package.json', '040000', 'tree'), entry('package.json', '160000', 'commit'),
    entry('../package.json'), entry('other.json'), entry('package.json', '100644', 'blob', oid.toUpperCase()),
    entry() + entry(), entry('package.json\n'), entry().slice(0, -1), 'garbage\0']) {
    const mock = fixture(async (_command, args) => {
      if (args[0] === 'ls-remote') return ok(head());
      return ok(args[0] === 'ls-tree' ? output : '');
    });
    const reader = await publicGit('owner/repo', mock.execute);
    try {
      await assert.rejects(reader.has(shaA, 'package.json'));
      await assert.rejects(reader.file(shaA, 'package.json'));
      assert.equal(mock.calls.filter(({ args }) => args.includes('fetch')).length, 1);
      assert.ok(!mock.calls.some(({ args }) => args.includes('cat-file')));
    } finally { await reader.close(); }
  }
});

test('empty trees mean absent files; fetch and tree failures are not absence', async () => {
  for (const fail of ['none', 'fetch', 'ls-tree', 'throw']) {
    const mock = fixture(async (_command, args) => {
      if (args[0] === 'ls-remote') return ok(head());
      if (fail === 'throw' && args[0] === 'fetch') throw new Error('spawn failed');
      return { code: args[0] === fail ? 1 : 0, stdout: '' };
    });
    const reader = await publicGit('owner/repo', mock.execute);
    try {
      if (fail === 'none') assert.equal(await reader.has(shaA, 'package.json'), false);
      else await assert.rejects(reader.has(shaA, 'package.json'));
      await assert.rejects(reader.file(shaA, 'package.json'));
      assert.equal(mock.calls.filter(({ args }) => args.includes('fetch')).length, 1);
    } finally { await reader.close(); }
    assert.ok(!existsSync(mock.directory()!));
  }
});

test('blob reads check size before content, including UTF-8 bytes and the 1 MiB boundary', async () => {
  const cases = [
    { size: '0\n', text: '', valid: true },
    { size: '2\n', text: 'é', valid: true },
    { size: '1048576\n', text: 'a'.repeat(1024 ** 2), valid: true },
    { size: '1048577\n', text: '', valid: false },
    { size: '-1\n', text: '', valid: false },
    { size: '01\n', text: '', valid: false },
    { size: '1e3\n', text: '', valid: false },
    { size: '9007199254740993\n', text: '', valid: false },
    { size: 'nonsense', text: '', valid: false },
    { size: '2\n\n', text: '{}', valid: false },
    { size: '1\n', text: 'é', valid: false },
    { size: '1\n', text: 'a'.repeat(1024 ** 2 + 1), valid: false },
  ];
  for (const { size, text, valid } of cases) {
    const mock = fixture(async (_command, args) => {
      if (args[0] === 'ls-remote') return ok(head());
      if (args[0] === 'ls-tree') return ok(entry('package-lock.json'));
      if (args[0] === 'cat-file') return ok(args[1] === '-s' ? size : text);
      return ok();
    });
    const reader = await publicGit('owner/repo', mock.execute);
    try {
      if (valid) assert.equal(await reader.file(shaA, 'package-lock.json'), text);
      else await assert.rejects(reader.file(shaA, 'package-lock.json'));
      if (!Number.isSafeInteger(Number(size)) || Number(size) > 1024 ** 2 || !/^(0|[1-9][0-9]*)\n?$/.test(size)) {
        assert.ok(!mock.calls.some(({ args }) => args.includes('blob')));
      }
    } finally { await reader.close(); }
  }
});

test('cat-file and base command failures reject rather than returning partial output', async () => {
  for (const fail of ['-s', 'blob', 'base']) {
    let remotes = 0;
    const mock = fixture(async (_command, args) => {
      if (args[0] === 'ls-remote') return { code: fail === 'base' && remotes++ > 0 ? 1 : 0, stdout: head() };
      if (args[0] === 'ls-tree') return ok(entry());
      if (args[0] === 'cat-file') return { code: args[1] === fail ? 1 : 0, stdout: args[1] === '-s' ? '2\n' : '{}' };
      return ok();
    });
    const reader = await publicGit('owner/repo', mock.execute);
    try {
      if (fail === 'base') await assert.rejects(reader.base());
      else await assert.rejects(reader.file(shaA, 'package.json'));
    } finally { await reader.close(); }
  }
});

test('close waits for in-flight reads and blocks new operations immediately', async () => {
  let release!: () => void;
  let started!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const fetching = new Promise<void>((resolve) => { started = resolve; });
  const mock = fixture(async (_command, args) => {
    if (args[0] === 'ls-remote') return ok(head());
    if (args[0] === 'fetch') { started(); await blocked; }
    return ok(args[0] === 'ls-tree' ? entry() : '');
  });
  const reader = await publicGit('owner/repo', mock.execute);
  const reading = reader.has(shaA, 'package.json');
  await fetching;
  const closing = reader.close();
  assert.ok(existsSync(mock.directory()!));
  await assert.rejects(reader.base(), /closed/);
  release();
  assert.equal(await reading, true);
  await closing;
  assert.ok(!existsSync(mock.directory()!));
});
