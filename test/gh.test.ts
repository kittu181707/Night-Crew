import assert from 'node:assert/strict';
import test from 'node:test';
import { forkTransport } from '../src/adapters/gh.js';
import { GitHub, branchFor } from '../src/adapters/github.js';
import type { Command, Run } from '../src/adapters/process.js';
import { policy, shaA, shaB } from './policy-fixtures.js';

const root = 'https://api.github.com/repos/owner/fork';
const name = branchFor('item', shaA);
const applied = 'Applied a Night Crew maintenance change\n\nAssisted-by: Tirion';
const proposal = 'Proposed by Tirion. Policy checks passed. Review fresh tests and SonarQube before merging.\n\nAssisted-by: Tirion';
const tree = { base_tree: shaA, tree: [{ path: 'src/lib.js', mode: '100644', type: 'blob', content: 'hello' }] };
const commit = { tree: shaA, parents: [shaB], message: applied };
const ref = { ref: 'refs/heads/' + name, sha: shaA };
const pull = { head: name, base: 'main', title: 'Night Crew maintenance item', body: proposal };
const merge = { sha: shaB, merge_method: 'squash', commit_message: 'Assisted-by: Tirion' };
const patch = { sha: shaA, force: false };
const writes: [string, string, unknown][] = [
  ['/git/trees', 'POST', tree], ['/git/commits', 'POST', commit], ['/git/refs', 'POST', ref],
  ['/pulls', 'POST', pull], ['/pulls/7/merge', 'PUT', merge], ['/git/refs/heads/main', 'PATCH', patch],
];
function fixture(level = 2, handler?: Run, guard = () => {}, baseBranch = 'main') {
  const calls: Command[] = [];
  const lock = { policy: policy({ trust_level: level,
    target: { repo: 'owner/fork', base_branch: baseBranch, sonar_project_key: 'test' } }),
  hash: 'locked', assertUnchanged: guard };
  const execute: Run = async (command) => {
    calls.push(command);
    return handler ? handler(command) : { code: 0, stdout: 'HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n{}' };
  };
  return { calls, transport: forkTransport(lock, execute), lock };
}
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body),
  headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, redirect: 'error' });

test('fork transport permits exactly the GitHub read surface, even at level zero', async () => {
  let guards = 0;
  const { transport, calls } = fixture(0, undefined, () => { guards++; });
  const paths = ['', '/git/ref/heads/main', '/git/ref/heads/' + name, '/git/trees/' + shaA + '?recursive=1',
    '/git/blobs/' + shaA, '/git/commits/' + shaA, '/commits/' + shaB,
    '/pulls?' + new URLSearchParams({ state: 'all', head: 'owner:' + name })];
  for (const path of paths) {
    const result = await transport(new URL(root + path), { redirect: 'error' });
    assert.equal(await result.text(), '{}');
  }
  assert.equal(guards, paths.length * 2);
  assert.deepEqual(calls.map((call) => call.args), paths.map((path) =>
    ['api', '--hostname', 'github.com', '--method', 'GET', '/repos/owner/fork' + path, '--include']));
  for (const command of calls) {
    assert.deepEqual(Object.keys(command).sort(), ['args', 'file', 'timeout']);
    assert.equal(command.file, 'gh');
    assert.equal(command.timeout, 30000);
  }
});

test('open-item reads permit only the exact serialized query and cannot broaden writes', async () => {
  const query = new URLSearchParams({ state: 'open', base: 'main', per_page: '100' }).toString();
  const { transport, calls } = fixture(0);
  await transport(new URL(root + '/pulls?' + query));
  assert.equal(calls.length, 1);
  const invalid = [
    'state=open&base=other&per_page=100', 'state=all&base=main&per_page=100',
    'state=closed&base=main&per_page=100', 'state=open&base=main',
    'state=open&base=main&per_page=99', 'state=open&base=main&per_page=101',
    'base=main&state=open&per_page=100', 'state=open&base=%6dain&per_page=100',
    query + '&state=all', query + '&base=other', query + '&per_page=1', query + '&page=2',
    query + '&head=owner%3Amain', query + '&_method=DELETE', query + '&',
  ];
  for (const value of invalid) await assert.rejects(transport(new URL(root + '/pulls?' + value)));
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']) {
    await assert.rejects(transport(new URL(root + '/pulls?' + query), json(method, pull)));
  }
  await assert.rejects(transport(new URL(root + '/pulls?' + query), { body: '{}' }));
  assert.equal(calls.length, 1);

  const encoded = fixture(0, async () => ({ code: 0, stdout: 'HTTP/2.0 200 OK\n\n[]' }), undefined, 'release/next');
  assert.equal(await new GitHub(encoded.lock, 'owner', '', encoded.transport).hasOpenItem('item'), false);
  assert.equal(encoded.calls[0]?.args[5], '/repos/owner/fork/pulls?state=open&base=release%2Fnext&per_page=100');
});

test('fork transport accepts only exact write shapes and passes JSON exclusively through stdin', async () => {
  for (const level of [0, 1, 2]) {
    for (const [path, method, body] of writes) {
      const { calls, transport } = fixture(level);
      if (level === 0 || (level === 1 && method !== 'POST')) {
        await assert.rejects(transport(new URL(root + path), json(method, body)));
        assert.equal(calls.length, 0);
      } else {
        await transport(new URL(root + path), json(method, body));
        assert.equal(calls.length, 1);
        assert.deepEqual(calls[0], { file: 'gh', args: ['api', '--hostname', 'github.com', '--method', method,
          '/repos/owner/fork' + path, '--include', '--input', '-'], input: JSON.stringify(body), timeout: 30000 });
      }
    }
  }
  const reverted = { ...commit, message: `Reverted Night Crew squash ${shaA} after a red quality gate` };
  await fixture(2).transport(new URL(root + '/git/commits'), json('POST', reverted));
  await assert.rejects(fixture(1).transport(new URL(root + '/git/commits'), json('POST', reverted)));
});

test('rejects strings, Requests, foreign origins, credentials, fragments and encoded separators', async () => {
  const { transport, calls } = fixture();
  for (const input of [root, new Request(root), ...[
    'http://api.github.com/repos/owner/fork', 'https://github.com/repos/owner/fork',
    'https://api.github.com.evil/repos/owner/fork', 'https://api.github.com:444/repos/owner/fork',
    'https://user:secret@api.github.com/repos/owner/fork', root + '#fragment',
    'https://api.github.com/repos/upstream/fork', root + '-other', root + '/../../upstream/fork',
    root + '/git/ref/heads/nightcrew%2f' + 'a'.repeat(32), root + '/git/ref/heads/main%5cother',
    root + '/git/ref/heads/%252fmain', root + '/git/ref/heads/%2e%2e/main',
  ].map((value) => new URL(value))]) {
    await assert.rejects(transport(input), { message: 'GitHub transport failed' });
  }
  assert.equal(calls.length, 0);
});

test('denies unlisted methods, endpoints, queries, headers and request bodies before execution', async () => {
  const { transport, calls } = fixture();
  const query = new URLSearchParams({ state: 'all', head: 'owner:' + name }).toString();
  for (const path of ['/issues', '/', '/contents/package.json', '/git/ref/heads/other',
    '/git/refs/heads/main', '/git/ref/heads/nightcrew/arbitrary', '/commits/main',
    '/git/trees/' + shaA, '/git/blobs/' + shaA + '?recursive=1', '/pulls/7', '/pulls',
    '/pulls?' + query + '&state=open', '/pulls?' + query + '&_method=DELETE',
    '/pulls?' + new URLSearchParams({ state: 'all', head: 'upstream:' + name }),
    '/pulls?' + new URLSearchParams({ state: 'all', head: 'owner:main' })]) {
    await assert.rejects(transport(new URL(root + path)));
  }
  for (const options of [{ method: 'HEAD' }, { method: 'DELETE' }, { method: 'get' },
    { body: '{}' }, { redirect: 'follow' }, { redirect: 'manual' }, { credentials: 'include' },
    { headers: { Authorization: 'Bearer private' } }, { headers: { 'X-HTTP-Method-Override': 'DELETE' } },
    { headers: { Accept: 'text/html' } }, { method: 'POST', body: new URLSearchParams({ method: 'GET' }) },
  ] satisfies RequestInit[]) await assert.rejects(transport(new URL(root), options));
  assert.equal(calls.length, 0);
});

test('write validation rejects arbitrary fields, branches, SHAs and unsafe tree entries', async () => {
  const { transport, calls } = fixture();
  const invalid: [string, string, unknown][] = [
    ...writes.map(([path, method, body]): [string, string, unknown] => [path, method, { ...(body as object), _method: 'DELETE' }]),
    ['/git/refs', 'POST', { ...ref, ref: 'refs/heads/main' }],
    ['/git/refs', 'POST', { ...ref, ref: 'refs/heads/nightcrew/free-form' }],
    ['/git/refs', 'POST', { ...ref, sha: 'main' }],
    ['/git/refs', 'POST', { ...ref, sha: shaA + '\n' }],
    ['/git/refs', 'POST', { ...ref, ref: ref.ref + '\n' }],
    ['/pulls', 'POST', { ...pull, head: name + '\n' }],
    ['/pulls', 'POST', { ...pull, title: pull.title + '\n' }],
    ['/pulls', 'POST', { ...pull, head: 'upstream:' + name }],
    ['/pulls', 'POST', { ...pull, base: 'other' }], ['/pulls', 'POST', { ...pull, body: 'arbitrary' }],
    ['/pulls', 'POST', { ...pull, title: 'arbitrary' }],
    ['/git/refs/heads/main', 'PATCH', { ...patch, force: true }],
    ['/git/refs/heads/' + name, 'PATCH', patch], ['/git/refs/heads/main', 'POST', patch],
    ['/pulls/7/merge', 'PUT', { ...merge, merge_method: 'merge' }],
    ['/pulls/7/merge', 'PUT', { ...merge, sha: 'branch' }], ['/pulls/0/merge', 'PUT', merge],
    ['/pulls/9007199254740992/merge', 'PUT', merge],
    ['/git/commits', 'POST', { ...commit, parents: [shaA, shaB] }],
    ['/git/commits', 'POST', { ...commit, message: 'arbitrary' }],
    ['/git/trees', 'POST', { ...tree, tree: [] }],
    ['/git/trees', 'POST', { ...tree, tree: [tree.tree[0], tree.tree[0]] }],
    ...['../secret', '/absolute', 'a\\b', '.git/../config'].map((path): [string, string, unknown] =>
      ['/git/trees', 'POST', { ...tree, tree: [{ ...tree.tree[0], path }] }]),
    ['/git/trees', 'POST', { ...tree, tree: [{ ...tree.tree[0], mode: '120000' }] }],
  ];
  for (const [path, method, body] of invalid) await assert.rejects(transport(new URL(root + path), json(method, body)));
  for (const body of ['{', 'null', '[]', '"string"', 'a'.repeat(8 * 1024 ** 2 + 1)]) {
    await assert.rejects(transport(new URL(root + '/git/refs'), { method: 'POST', body }));
  }
  assert.equal(calls.length, 0);
});

test('status parsing preserves only successful bodies and handles nonzero missing-ref status', async () => {
  for (const version of ['1.0', '1.1', '2', '2.0']) {
    const { transport } = fixture(0, async () => ({ code: 0,
      stdout: `HTTP/${version} 201 Created\r\nX-Private: secret\r\n\r\n{"ok":true}` }));
    const result = await transport(new URL(root));
    assert.equal(result.status, 201);
    assert.equal(result.headers.get('x-private'), null);
    assert.deepEqual(await result.json(), { ok: true });
  }
  for (const status of [301, 302, 307, 308, 400, 401, 403, 404, 422, 500]) {
    const { calls, transport } = fixture(0, async () => ({ code: 1,
      stdout: `HTTP/2.0 ${status} Private error\nLocation: https://evil.invalid\n\nprivate details` }));
    const result = await transport(new URL(root));
    assert.equal(result.status, status < 400 ? 502 : status);
    assert.equal(result.headers.get('location'), null);
    assert.equal(await result.text(), '');
    assert.equal(calls.length, 1);
  }
  const { transport, lock } = fixture(0, async () => ({ code: 1,
    stdout: 'HTTP/2.0 404 Not Found\r\nContent-Type: application/json\r\n\r\n{"message":"private"}' }));
  assert.equal(await new GitHub(lock, 'owner', '', transport).head(name), undefined);
  for (const status of [204, 205]) {
    const result = await fixture(0, async () => ({ code: 0, stdout: `HTTP/2.0 ${status}\n\n` })).transport(new URL(root));
    assert.equal(result.status, status);
    assert.equal(await result.text(), '');
  }
});

test('malformed, oversized and failed CLI output never leaks diagnostics', async () => {
  for (const [code, stdout] of [
    [1, 'HTTP/2.0 200 OK\n\nprivate'], [0, 'private diagnostics'],
    [0, 'HTTP/2.0 200 OK\nInvalid header\n\nprivate'], [0, 'HTTP/2.0 099 Bad\n\nprivate'],
    [0, 'HTTP/2.0 204 Empty\n\nprivate'], [0, 'HTTP/2.0 101 Upgrade\n\nprivate'],
    [0, 'HTTP/2.0 200 OK\nX: ' + 'a'.repeat(65536) + '\n\nprivate'],
    [0, 'HTTP/2.0 200 OK\n\n' + 'a'.repeat(8 * 1024 ** 2)],
  ] as const) {
    await assert.rejects(fixture(0, async () => ({ code, stdout })).transport(new URL(root)),
      { message: 'GitHub transport failed' });
  }
  await assert.rejects(fixture(0, async () => { throw new Error('private token'); }).transport(new URL(root)),
    { message: 'GitHub transport failed' });
});

test('policy checks and cancellation fail closed, including drift during execution', async () => {
  let checked = 0;
  const before = fixture(2, undefined, () => { throw new Error('private policy diagnostics'); });
  await assert.rejects(before.transport(new URL(root + '/git/refs'), json('POST', ref)),
    { message: 'GitHub transport failed' });
  assert.equal(before.calls.length, 0);
  const during = fixture(2, undefined, () => { if (++checked === 2) throw new Error('drift'); });
  await assert.rejects(during.transport(new URL(root + '/git/refs'), json('POST', ref)));
  assert.equal(during.calls.length, 1);
  const aborted = fixture();
  await assert.rejects(aborted.transport(new URL(root), { signal: AbortSignal.abort() }));
  assert.equal(aborted.calls.length, 0);
  const controller = new AbortController();
  const pending = fixture(0, async () => {
    controller.abort();
    return { code: 0, stdout: 'HTTP/2.0 200 OK\n\n{}' };
  });
  await assert.rejects(pending.transport(new URL(root), { signal: controller.signal }));
});
