import assert from 'node:assert/strict';
import test from 'node:test';
import { GitHub, branchFor } from '../src/adapters/github.js';
import { Sonar } from '../src/adapters/sonar.js';
import { policy, shaA, shaB, source, sonar } from './policy-fixtures.js';

const repo = { full_name: 'owner/fork', default_branch: 'main', fork: true };
const name = branchFor('item', shaA);
const pr = { number: 7, state: 'open' as const, merged_at: null, merge_commit_sha: null,
  head: { ref: name, sha: shaB, repo }, base: { ref: 'main', sha: shaA, repo } };
const tree = { truncated: false, tree: [{ path: source.path, mode: '100644', sha: shaA }] };
const blob = (text: string) => ({ content: Buffer.from(text).toString('base64'), encoding: 'base64', size: text.length, sha: shaA });
const commit = { tree: { sha: shaA }, parents: [{ sha: shaA }] };
const ref = { object: { sha: shaB } };
const revision = { sha: shaB };
function mock(responses: unknown[], level = 2, owner = 'owner', guard = () => {}) {
  const calls: { path: string; method: string; body: Record<string, unknown> }[] = [];
  const transport: typeof fetch = async (url, options) => {
    assert.equal(options?.redirect, 'error');
    assert.ok(options.signal);
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer example');
    calls.push({ path: String(url), method: options.method!, body: JSON.parse(String(options.body ?? '{}')) });
    const next = responses.shift();
    if (next === undefined) throw new Error('private diagnostics');
    return next instanceof Response ? next : Response.json(next);
  };
  const lock = { policy: policy({ target: { repo: repo.full_name, base_branch: 'main', sonar_project_key: 'test' }, trust_level: level }),
    hash: 'check', assertUnchanged: guard };
  return { calls, github: new GitHub(lock, owner, 'example', transport), cloud: new Sonar('test', 'example', transport) };
}

test('GitHub reads the pinned diff and publishes one parented commit, ref and pull on the fork', async () => {
  let guards = 0;
  const { github, calls } = mock([new Response(null, { status: 404 }), [], { ...commit, ...revision, files: [{ filename: source.path, status: 'modified' }] },
    tree, blob(source.before!), tree, blob(source.after!), blob(source.before!), commit, repo, revision, repo, revision, repo, ref, repo, pr],
  1, 'owner', () => { guards++; });
  assert.equal(await github.head(name), undefined);
  assert.equal(await github.find(name), undefined);
  const changes = await github.diff(shaA, shaB);
  assert.deepEqual(changes, [source]);
  const head = await github.prepare(shaA, changes);
  await github.publish(name, head);
  assert.equal((await github.open(name, 'sonar-1')).number, 7);
  const posts = calls.filter((c) => c.method === 'POST');
  assert.equal(guards, 4);
  assert.equal(posts[0]?.body.base_tree, shaA);
  assert.deepEqual(posts[1]?.body.parents, [shaA]);
  assert.equal(posts[2]?.body.ref, 'refs/heads/' + name);
  assert.equal(posts[3]?.body.base, 'main');
  assert.ok(calls.every((c) => c.path.startsWith('https://api.github.com/repos/owner/fork')));
});

test('Level 2 squashes the exact verified SHA and reverts with a fast-forward only', async () => {
  const { github, calls } = mock([[pr], { object: { sha: shaA } }, repo, { ...revision, merged: true },
    ref, commit, commit, repo, revision, repo, ref]);
  assert.equal(await mock([commit, commit]).github.matches(shaB, shaA, shaA), true);
  assert.equal(await mock([commit]).github.matches(shaB, shaB, shaA), false);
  assert.equal(await github.merge(name, pr), shaB);
  assert.equal(calls[3]?.body.sha, shaB);
  assert.equal(calls[3]?.body.merge_method, 'squash');
  await github.revert(shaB, shaA);
  assert.deepEqual(calls.at(-3)?.body.parents, [shaB]);
  assert.equal(calls.at(-3)?.body.tree, shaA);
  assert.equal(calls.at(-1)?.body.force, false);
  assert.equal(calls.at(-1)?.method, 'PATCH');
});

test('GitHub refuses unexpected permissions, drift, truncated trees and ambiguous refs', async () => {
  for (const client of [mock([], 0), mock([repo], 1, 'other'), mock([{ ...repo, fork: false }]),
    mock([repo], 2, 'owner', () => { throw new Error('policy drift'); })]) {
    await assert.rejects(client.github.publish(name, shaB));
    assert.ok(client.calls.every((c) => c.method === 'GET'));
  }
  await assert.rejects(mock([repo]).github.publish('main', shaB));
  await assert.rejects(mock([[pr], { object: { sha: shaA } }], 1).github.merge(name, pr));
  await assert.rejects(mock([[pr]]).github.merge(name, { ...pr, number: 3 }));
  await assert.rejects(mock([ref]).github.revert(shaA, shaB));
  await assert.rejects(mock([[pr, pr]]).github.find(name));
  await assert.rejects(mock([[{ ...pr, head: pr.base }]]).github.find(name));
  await assert.rejects(mock([{ ...tree, truncated: true }]).github.file(shaA, source.path));
  await assert.rejects(mock([tree]).github.file(shaA, 'absent'));
  await assert.rejects(mock([tree, { ...blob('x'), size: 9 }]).github.file(shaA, source.path));
  await assert.rejects(mock([]).github.base(), { message: 'Service request failed' });
  assert.equal(await mock([ref]).github.head(name), shaB);
});

test('GitHub finds open maintenance items across base revisions using a read-only base-filtered query', async () => {
  const old = { ...pr, title: 'Night Crew maintenance item' };
  assert.notEqual(old.head.ref, branchFor('item', shaB));
  const { github, calls } = mock([[old]], 0);
  assert.equal(await github.hasOpenItem('item'), true);
  assert.deepEqual(calls, [{
    path: 'https://api.github.com/repos/owner/fork/pulls?state=open&base=main&per_page=100', method: 'GET', body: {},
  }]);
  assert.equal(await mock([[]], 0).github.hasOpenItem('item'), false);
});

test('GitHub open-item matching rejects title, state, repository, base and branch lookalikes', async () => {
  const row = { ...pr, title: 'Night Crew maintenance item' };
  const other = { full_name: 'other/fork' };
  const mismatches = [
    ...['Night Crew maintenance Item', 'Night Crew maintenance item-extra', 'Night Crew maintenance item\n',
      'prefix Night Crew maintenance item'].map(title => ({ ...row, title })),
    { ...row, state: 'closed' },
    { ...row, head: { ...row.head, repo: other } },
    { ...row, base: { ...row.base, repo: other } },
    { ...row, head: { ...row.head, repo: null } },
    { ...row, base: { ...row.base, repo: null } },
    { ...row, base: { ...row.base, ref: 'other' } },
    ...['main', 'nightcrew/free-form', name + '\n', name + '-extra', name.toUpperCase(), 'prefix/' + name]
      .map(ref => ({ ...row, head: { ...row.head, ref } })),
  ];
  for (const mismatch of mismatches) assert.equal(await mock([[mismatch]]).github.hasOpenItem('item'), false);
  assert.equal(await mock([mismatches.concat(row)]).github.hasOpenItem('item'), true);
});

test('GitHub open-item lookup fails closed on incomplete, malformed or failed listings', async () => {
  const row = { ...pr, title: 'Night Crew maintenance other' };
  const full = Array.from({ length: 100 }, () => row);
  const { github, calls } = mock([full]);
  await assert.rejects(github.hasOpenItem('item'), /GitHub state mismatch/);
  assert.equal(calls.length, 1);
  assert.equal(await mock([[...full.slice(1), { ...row, title: 'Night Crew maintenance item' }]]).github.hasOpenItem('item'), true);
  for (const response of [Array(101).fill(row), [{ title: row.title }], {}, new Response(null, { status: 403 })]) {
    await assert.rejects(mock([response]).github.hasOpenItem('item'));
  }
});

const listing = { pullRequests: [{ key: '7', commit: { sha: shaA } }] };
const gate = { projectStatus: { status: 'OK' } };
const paging = { total: 2 };
test('Sonar pages by project and never forwards issue descriptions', async () => {
  const row = { ...sonar, key: 'abc', component: 'test:src/lib.js', message: 'untrusted' };
  const { cloud, calls } = mock([{ issues: [row], paging }, { issues: [{ ...row, key: 'def', component: 'test:README' }], paging }]);
  const items = await cloud.scout();
  assert.equal(items.length, 1);
  assert.deepEqual(items[0], { ...sonar, id: items[0]?.id });
  assert.match(calls[1]!.path, /p=2$/);
  await assert.rejects(mock([{ issues: [row, row], paging }]).cloud.scout());
  await assert.rejects(mock([{ issues: [], paging }]).cloud.scout());
});

test('Sonar pins both ends of PR reads, counts new issues and pins branch analysis ID', async () => {
  const { cloud, calls } = mock([listing, gate, { paging }, listing,
    { analyses: [{ revision: shaB, key: 'analysis' }] }, { projectStatus: { status: 'ERROR' } }, {}, { analyses: [{ revision: shaB, key: 'analysis' }] }]);
  assert.deepEqual(await cloud.gate(7, shaA, 1000), { head: shaA, status: 'OK', newIssues: 2 });
  assert.match(calls[2]!.path, /pullRequest=7/);
  assert.equal((await cloud.gate('main', shaB, 1000)).status, 'ERROR');
  assert.match(calls.at(-3)!.path, /analysisId=analysis/);
  for (const data of [[listing], [listing, gate, { paging }, { pullRequests: [] }], [{ analyses: [] }]]) {
    await assert.rejects(mock(data).cloud.gate(data.length === 1 && 'analyses' in data[0]! ? 'main' : 7,
      data.length === 1 ? shaB : shaA, 15));
  }
  await assert.rejects(mock([]).cloud.gate(7, shaA, 1000, AbortSignal.abort()));
});

test('main measurements must belong to one stable analysis and unknown is never zero', async () => {
  const snapshot = { analyses: [{ revision: shaA, key: 'analysis' }] };
  const measured = (value: string) => ({ component: { measures: [{ metric:'new_violations', periods:[{index:1,value}] }] } });
  for (const value of ['0','9','-1','invalid']) {
    const { cloud, calls } = mock([snapshot, gate, measured(value), snapshot]);
    const result = await cloud.gate('main', shaA, 1000);
    assert.equal(result.newIssues, /^\d+$/.test(value) ? Number(value) : null);
    assert.match(calls[2]!.path, /metricKeys=new_violations/);
  }
  const changed = { analyses: [{ revision: shaA, key:'later' }] };
  await assert.rejects(mock([snapshot, gate, measured('0'), changed]).cloud.gate('main', shaA, 30));
  const { github } = mock([tree]);
  assert.equal(await github.has(shaA,source.path), true);
  assert.equal(await github.has(shaA,'package-lock.json'), false);
});
