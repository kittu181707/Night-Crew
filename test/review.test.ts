import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { review, type ReviewOptions, type ReviewServices } from '../src/cli/review.js';
import { Journal } from '../src/state/journal.js';
import { parseRunLog } from '../src/state/run-log.js';
import type { WorkItem } from '../src/policy/check.js';

const base = 'a'.repeat(40);
const moved = 'b'.repeat(40);
const dependency: WorkItem = { id: 'dep-first', class: 'dependency_bumps', name: 'example', current: '1.0.0', wanted: '1.0.1' };
const issue: WorkItem = { id: 'sonar-first', class: 'sonar_fixes', path: 'src/a.js', line: 1,
  rule: 'javascript:S1481', severity: 'MINOR', type: 'CODE_SMELL' };
const read = (path: string) => readFileSync(path, 'utf8');

function fixture(t: TestContext, items: WorkItem[] = [dependency]) {
  const directory = mkdtempSync(join(tmpdir(), 'review-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const options: ReviewOptions = { repo: 'owner/public', runId: 'review-test', directory };
  const calls = { metadata: 0, base: 0, inventory: 0, scout: 0, total: 0 };
  const remote = { base, branch: 'develop', present: true };
  const services: ReviewServices = {
    transport: async (url, init) => {
      calls.metadata++;
      assert.equal(String(url), 'https://api.github.com/repos/owner/public');
      assert.equal(init?.method, 'GET');
      assert.equal(init?.redirect, 'error');
      assert.equal(new Headers(init?.headers).get('authorization'), null);
      return Response.json({ full_name: 'owner/public', private: false, default_branch: remote.branch });
    },
    git: {
      async base() { calls.base++; return remote.base; },
      async has(at, path) { assert.equal(at, remote.base); assert.ok(['package.json', 'package-lock.json'].includes(path)); return remote.present; },
      async file(at, path) { assert.equal(at, remote.base); return path === 'package.json' ? 'manifest' : 'lock'; },
    },
    docker: { async inventory(manifest, lock) {
      calls.inventory++;
      assert.equal(manifest, 'manifest'); assert.equal(lock, 'lock');
      return { total: items.length, workItems: items };
    } },
    sonar: {
      async scout() { calls.scout++; return [issue]; },
      async total() { calls.total++; return 12; },
    },
  };
  const root = join(directory, options.runId);
  const events = () => parseRunLog(read(root + '.jsonl'));
  return { options, services, calls, remote, root, events };
}

test('repo-only deterministic review completes every item and emits honest offline reports', async t => {
  const f = fixture(t, [dependency, { ...dependency, id: 'dep-next', wanted: '1.1.0' }, { ...dependency, id: 'dep-major', wanted: '2.0.0' }]);
  const receipts = await review(f.options, f.services);
  assert.deepEqual(receipts.map(r => r.verdict), ['read_only', 'read_only', 'refused']);
  assert.equal(receipts[2]?.reason, 'REFUSED_BY_TRIAGE');
  for (const receipt of receipts) {
    assert.deepEqual(receipt.attempts, []);
    assert.equal(receipt.base, base);
    assert.equal(receipt.verifier?.id, 'local-policy-verifier');
    assert.equal(receipt.author, undefined);
    assert.equal(receipt.tests, undefined);
    assert.equal(receipt.gate, undefined);
    assert.equal(receipt.pr, undefined);
    assert.deepEqual(JSON.parse(read(join(f.root, receipt.item.id + '-' + base + '.json'))), receipt);
  }
  assert.equal(f.calls.inventory, 2);
  assert.equal(f.calls.scout + f.calls.total, 0);
  assert.match(read(join(f.root, 'index.html')), /Morning Report/);
  assert.match(read(join(f.root, 'review.txt')), /No models or Omega agents/);
  assert.match(read(join(f.root, 'review.txt')), /Sonar is off/);
  const measurements = JSON.parse(read(join(f.root, 'measurements.json')));
  assert.equal(measurements.before.outdated, 3);
  assert.equal(measurements.after.outdated, 3);
  const savedCalls = { ...f.calls };
  const log = read(f.root + '.jsonl');
  assert.deepEqual(await review(f.options, f.services), receipts);
  assert.deepEqual(f.calls, { ...savedCalls, metadata: savedCalls.metadata + 1 });
  assert.equal(read(f.root + '.jsonl'), log);
});

test('plug pull resumes verifier without rediscovery, retriage or completed-item replay', async t => {
  const f = fixture(t, [dependency, { ...dependency, id: 'dep-next' }]);
  const hooks: string[] = [];
  f.options.onVerifier = async id => {
    hooks.push(id);
    const last = f.events().at(-1);
    assert.equal(last?.agent, 'verifier');
    assert.equal(last?.event, 'started');
    assert.equal(last?.itemId, id);
    if (id === 'dep-next') throw new Error('secret hook diagnostics');
  };
  await assert.rejects(review(f.options, f.services), /interrupted/);
  assert.equal(f.calls.inventory, 1);
  const hash = f.events()[0]!.policyHash!;
  const journal = new Journal(f.options.directory, f.options.runId, hash);
  const state = journal.load<{ jobs: { triaged: boolean; verified?: boolean }[]; policy: string }>()!;
  journal.close();
  assert.deepEqual(state.jobs.map(j => [j.triaged, !!j.verified]), [[true, true], [true, false]]);
  assert.match(state.policy, /develop/);
  f.options.onVerifier = async id => { hooks.push(id); };
  const result = await review(f.options, f.services);
  assert.equal(result.length, 2);
  assert.deepEqual(hooks, ['dep-first', 'dep-next', 'dep-next']);
  const events = f.events();
  assert.equal(events.filter(e => e.agent === 'scout' && e.event === 'started').length, 1);
  assert.equal(events.filter(e => e.agent === 'triage' && e.event === 'started').length, 2);
  assert.equal(events.filter(e => e.event === 'resumed').length, 1);
  assert.match(read(join(f.root, 'index.html')), /Resume point · verify/);
});

test('verifier independently detects a moved live base and still completes the whole queue', async t => {
  const f = fixture(t, [dependency, { ...dependency, id: 'dep-next' }]);
  f.options.onVerifier = async () => { f.remote.base = moved; };
  const result = await review(f.options, f.services);
  assert.deepEqual(result.map(r => [r.verdict, r.reason]), [['failed', 'BASE_MOVED'], ['failed', 'BASE_MOVED']]);
  assert.equal(JSON.parse(read(join(f.root, 'measurements.json'))).after.sha, moved);
});

test('invalid input, private or mismatched repos and unsafe default branches fail closed', async t => {
  const f = fixture(t);
  for (const repo of ['https://github.com/owner/public', '../escape', 'owner/repo?token=x', 'owner/a.git']) {
    await assert.rejects(review({ ...f.options, repo }, f.services), /Invalid policy/);
  }
  assert.equal(f.calls.metadata, 0);
  for (const metadata of [
    { full_name: 'owner/public', private: true, default_branch: 'main' },
    { full_name: 'owner/other', private: false, default_branch: 'main' },
    { full_name: 'owner/public', private: false, default_branch: 'main?query' },
    { full_name: 'owner/public', private: false, default_branch: '../main' },
  ]) {
    await assert.rejects(review(f.options, { ...f.services, transport: async () => Response.json(metadata) }));
  }
  await assert.rejects(review(f.options, { ...f.services, transport: async () => new Response(null, { status: 302 }) }), /Service request failed/);
  await assert.rejects(review({ ...f.options, sonar: { key: 'bad key', token: 'secret' } }, f.services), /Invalid policy/);
  assert.equal(f.calls.inventory, 0);
});

test('missing root npm manifests, Docker failure and Sonar failure are visible, not a clean bill', async t => {
  for (const cause of ['missing', 'lock', 'docker', 'sonar']) {
    const f = fixture(t);
    f.options.sonar = { key: 'public-project', token: 'private-token' };
    if (cause === 'missing') f.remote.present = false;
    if (cause === 'lock') f.services.git!.has = async (_, path) => path !== 'package-lock.json';
    if (cause === 'docker') f.services.docker!.inventory = async () => { throw new Error('private-token'); };
    if (cause === 'sonar') {
      f.services.sonar!.scout = async () => { throw new Error('private-token'); };
      f.services.sonar!.total = async () => { throw new Error('private-token'); };
    }
    const result = await review(f.options, f.services);
    assert.ok(result.every(r => r.item.class !== 'docs_drift'));
    assert.match(read(join(f.root, 'index.html')), /Warning ·/);
    assert.ok(result.every(r => r.ended));
    assert.match(read(join(f.root, 'review.txt')), /unsupported|failed/);
    assert.doesNotMatch(read(join(f.root, 'index.html')), /private-token/);
    const measurement = JSON.parse(read(join(f.root, 'measurements.json')));
    assert.equal(cause === 'sonar' ? measurement.before.sonar : measurement.before.outdated, null);
  }
});

test('empty supported repo is measured and reported without inventing an item', async t => {
  const f = fixture(t, []);
  assert.deepEqual(await review(f.options, f.services), []);
  assert.equal(f.events().filter(e => e.agent === 'verifier').length, 0);
  assert.equal(JSON.parse(read(join(f.root, 'measurements.json'))).before.outdated, 0);
});

test('mid-verifier policy change aborts; invalid discovery IDs and bases cannot become evidence', async t => {
  const f = fixture(t);
  f.options.onVerifier = async () => { f.options.repo = 'owner/changed'; };
  await assert.rejects(review(f.options, f.services), /interrupted/);
  f.options.repo = 'owner/public';
  delete f.options.onVerifier;
  assert.equal((await review(f.options, f.services))[0]?.verdict, 'read_only');
  for (const items of [[dependency, dependency], [{ ...dependency, id: '../escape' }]]) {
    const bad = fixture(t, items);
    await assert.rejects(review(bad.options, bad.services), /interrupted/);
  }
  const bad = fixture(t);
  bad.remote.base = 'invalid';
  await assert.rejects(review(bad.options, bad.services), /interrupted/);
});

test('default GitHub adapter reads real root manifests at a pinned SHA with GETs and no auth', async t => {
  const f = fixture(t, []);
  delete f.services.git;
  const paths: string[] = [];
  f.services.transport = async (url, init) => {
    const path = new URL(String(url)).pathname;
    paths.push(path);
    assert.equal(init?.method, 'GET');
    assert.equal(new Headers(init?.headers).has('authorization'), false);
    assert.equal(init?.redirect, 'error');
    if (path === '/repos/owner/public') return Response.json({ full_name: 'owner/public', private: false, default_branch: 'develop' });
    if (path.endsWith('/git/ref/heads/develop')) return Response.json({ object: { sha: base } });
    if (path.endsWith('/git/trees/' + base)) return Response.json({ truncated: false, tree: [
      { mode: '100644', path: 'package.json', sha: base },
      { mode: '100644', path: 'package-lock.json', sha: moved },
    ] });
    const text = path.endsWith('/git/blobs/' + base) ? 'manifest' : 'lock';
    assert.ok(path.endsWith('/git/blobs/' + base) || path.endsWith('/git/blobs/' + moved));
    return Response.json({ sha: path.split('/').at(-1), content: Buffer.from(text).toString('base64'), encoding: 'base64', size: text.length });
  };
  assert.deepEqual(await review(f.options, f.services), []);
  assert.ok(paths.includes('/repos/owner/public/git/ref/heads/develop'));
  assert.equal(f.calls.inventory, 2);
});

test('optional live Sonar adapter uses only its supplied token, never GitHub credentials', async t => {
  const f = fixture(t, []);
  delete f.services.sonar;
  f.options.sonar = { key: 'public-project', token: 'sonar-only-secret' };
  const github = f.services.transport!;
  let sonarRequests = 0;
  f.services.transport = async (url, init) => {
    if (new URL(String(url)).origin === 'https://api.github.com') return github(url, init);
    sonarRequests++;
    assert.equal(new URL(String(url)).origin, 'https://sonarcloud.io');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer sonar-only-secret');
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    return Response.json({ paging: { total: 1 }, issues: [{
      key: 'real-issue-key', component: 'public-project:src/a.js', line: 1,
      rule: 'javascript:S1481', severity: 'MINOR', type: 'CODE_SMELL',
    }] });
  };
  const result = await review(f.options, f.services);
  assert.equal(result.length, 1);
  assert.equal(result[0]?.item.class, 'sonar_fixes');
  assert.equal(result[0]?.verdict, 'refused');
  assert.equal(sonarRequests, 3);
  assert.equal(JSON.parse(read(join(f.root, 'measurements.json'))).before.sonar, 1);
  assert.doesNotMatch(read(join(f.root, 'index.html')), /sonar-only-secret/);
});

test('policy identity pins repo, default branch and Sonar key but never the token', async t => {
  const f = fixture(t);
  f.options.sonar = { key: 'public-project', token: 'super-secret-token' };
  f.options.onVerifier = async () => { throw new Error('stop'); };
  await assert.rejects(review(f.options, f.services), /interrupted/);
  f.remote.branch = 'main';
  await assert.rejects(review(f.options, f.services), /Policy changed/);
  f.remote.branch = 'develop';
  await assert.rejects(review({ ...f.options, sonar: { key: 'different', token: '' } }, f.services), /Policy changed/);
  await assert.rejects(review({ ...f.options, repo: 'owner/other' }, {
    ...f.services, transport: async () => Response.json({ full_name: 'owner/other', private: false, default_branch: 'develop' }),
  }), /Policy changed/);
  delete f.options.onVerifier;
  f.options.sonar.token = 'rotated-secret-token';
  const result = await review(f.options, f.services);
  assert.deepEqual(result.map(r => r.verdict), ['read_only', 'refused']);
  assert.equal(f.calls.scout, 1);
  const bytes = readFileSync(join(f.options.directory, '.nightcrew', 'journal.sqlite'));
  assert.ok(!bytes.includes(Buffer.from('super-secret-token')));
  assert.ok(!bytes.includes(Buffer.from('rotated-secret-token')));
  for (const file of readdirSync(f.root)) assert.doesNotMatch(read(join(f.root, file)), /super-secret-token|rotated-secret-token/);
  assert.doesNotMatch(read(f.root + '.jsonl'), /secret/);
});
