import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCrew } from '../src/crew/run.js';
import { parseRunLog } from '../src/state/run-log.js';
import { fixture } from './crew-fixture.js';
import { counts, dependency, dependencyChanges, shaA, shaB, sonar, source } from './policy-fixtures.js';

test('Level 1 verifies an actual remote diff, persists the verdict and stays idle on restart', async (t) => {
  const { options, calls } = fixture(t);
  const receipts = await runCrew(options);
  assert.equal(receipts[0]?.verdict, 'pr_open');
  const report = JSON.parse(readFileSync(join(options.directory, 'trial', sonar.id + '-' + shaA + '.json'), 'utf8'));
  assert.deepEqual(report, receipts[0]);
  assert.deepEqual(await runCrew(options), receipts);
  assert.deepEqual(calls, { fixes: 1, refs: 1, pulls: 1, merges: 0, reverts: 0, tests: 2 });
  const events = parseRunLog(readFileSync(join(options.directory, 'trial.jsonl'), 'utf8'));
  assert.equal(events.at(-1)?.event, 'completed');
});

test('Level 0 and empty queues have no write side effects', async (t) => {
  const { options, calls } = fixture(t, 0);
  assert.equal((await runCrew(options))[0]?.verdict, 'read_only');
  assert.equal(calls.fixes + calls.refs + calls.pulls + calls.merges + calls.tests, 0);
  const events = parseRunLog(readFileSync(join(options.directory, 'trial.jsonl'), 'utf8'));
  assert.deepEqual(events.filter(e => e.event === 'skipped').map(e => e.agent), ['fixer', 'verifier', 'merger']);
  const empty = fixture(t);
  empty.services.sonar.scout = async () => [];
  assert.deepEqual(await runCrew(empty.options), []);
});

test('bounded dependency selection verifies the lockfile regardless of remote file order', async (t) => {
  const { options, services, calls } = fixture(t);
  const changes = dependencyChanges();
  options.maxItems = 1;
  services.docker.audit = async () => [dependency, { ...dependency, name: 'excluded' }];
  services.git.file = async (_, path) => changes.find((entry) => entry.path === path)!.before!;
  services.tirion.edit = async () => changes[0]!.after!;
  services.docker.refresh = async () => changes[1]!.after!;
  services.git.diff = async () => changes.toReversed();
  assert.equal((await runCrew(options))[0]?.verdict, 'pr_open');
  assert.equal(calls.pulls, 1);
});

test('major update refusal, three attempts then needs_human, then the next item', async (t) => {
  const { options, services } = fixture(t);
  services.docker.audit = async () => [{ ...dependency, id: 'major', wanted: '2.0.0' }];
  services.sonar.scout = async () => [sonar, { ...sonar, id: 'next' }];
  const attempts: number[] = [];
  services.tirion.edit = async (_, item, text, n) => {
    if (item.id === 'next') return text + ' // NOSONAR';
    attempts.push(n);
    throw new Error('private');
  };
  const result = await runCrew(options);
  assert.deepEqual(result.map((r) => r.reason), ['REFUSED_BY_TRIAGE', 'ATTEMPTS_EXHAUSTED', 'SUPPRESSION_ADDED']);
  assert.equal(result[1]?.verdict, 'needs_human');
  assert.deepEqual(attempts, [1, 2, 3]);
  assert.ok(!JSON.stringify(result).includes('private'));
});

test('recovers after a lost branch or PR response, without repeating completed operations', async (t) => {
  const { options, services, calls } = fixture(t);
  const publish = services.git.publish;
  services.git.publish = async (...args) => { await publish(...args); throw new Error('interrupted ref'); };
  await assert.rejects(runCrew(options), /interrupted ref/);
  const open = services.git.open;
  services.git.open = async (...args) => { await open(...args); throw new Error('interrupted PR'); };
  await assert.rejects(runCrew(options), /interrupted PR/);
  assert.equal((await runCrew(options))[0]?.verdict, 'pr_open');
  assert.deepEqual(calls, { fixes: 1, refs: 1, pulls: 1, merges: 0, reverts: 0, tests: 2 });
});

test('unexpected work or altered published contents stop before tests', async (t) => {
  for (const cause of ['branch', 'content', 'path', 'base']) {
    const { options, services, calls, remote } = fixture(t);
    if (cause === 'branch') remote.head = shaB;
    if (cause === 'content') services.git.diff = async () => [{ ...source, after: 'another edit' }];
    if (cause === 'path') services.git.diff = async () => [{ ...source, path: '.github/ci.js' }];
    if (cause === 'base') services.tirion.edit = async () => { remote.base = shaB; return source.after!; };
    const [result] = await runCrew(options);
    assert.ok(['DUPLICATE_WORK', 'BLOCKED_PATH', 'BASE_MOVED'].includes(result!.reason!));
    if (cause !== 'base') assert.equal(calls.tests + calls.pulls, 0);
  }
});

test('failed build, fewer tests or an unrelated Sonar result never grant approval', async (t) => {
  for (const cause of ['build', 'tests', 'count', 'stale', 'timeout', 'moved']) {
    const { options, services, calls, remote } = fixture(t);
    if (cause === 'build' || cause === 'tests') services.docker.test = async () => { throw new Error(cause === 'tests' ? 'TESTS_FAILED' : 'BUILD_FAILED'); };
    if (cause === 'count') services.docker.test = async (_, head) => ({ ...counts, total: head === shaA ? 20 : 10 });
    if (cause === 'stale') services.sonar.gate = async () => ({ head: shaA, status: 'OK', newIssues: 0 });
    if (cause === 'timeout') services.sonar.gate = async () => { throw new Error('timeout'); };
    if (cause === 'moved') services.sonar.gate = async () => { remote.base = shaB; return { head: shaB, status: 'OK', newIssues: 0 }; };
    const [result] = await runCrew(options);
    assert.equal(result?.verdict, 'failed');
    assert.equal(calls.merges, 0);
  }
});

test('policy change during a tool call aborts before publication and pins the hash on restart', async (t) => {
  const { options, services, calls } = fixture(t);
  let changed = false;
  options.lock = { ...options.lock, assertUnchanged() { if (changed) throw new Error('Policy changed'); } };
  services.tirion.edit = async () => { changed = true; return source.after!; };
  await assert.rejects(runCrew(options), /Policy changed/);
  options.lock = { ...options.lock, hash: 'e'.repeat(64) };
  await assert.rejects(runCrew(options), /Policy changed/);
  assert.equal(calls.refs, 0);
});

test('public API checks credentials and owner before any network or worker call', async (t) => {
  const { runMaintenance } = await import('../src/crew/index.js');
  const { ownerText } = await import('./policy-fixtures.js');
  const { writeFileSync } = await import('node:fs');
  const { options } = fixture(t);
  const policyPath = join(options.directory, 'policy.yml');
  writeFileSync(policyPath, ownerText.replace('trust_level: 0', 'trust_level: 1'));
  await assert.rejects(runMaintenance({ ...options, models: [], policyPath, owner: 'other' }), /Write runs require/);
});

test('role-specific IDs and strategy survive the receipt round trip', async (t) => {
  const { options } = fixture(t);
  const [result] = await runCrew(options);
  assert.equal(result?.author?.id, 'fixer');
  assert.equal(result?.verifier?.id, 'verifier');
  assert.ok(result?.attempts[0]?.strategy);
  const entries = parseRunLog(readFileSync(join(options.directory, 'trial.jsonl'), 'utf8'));
  assert.equal(entries[0]?.policyHash, options.lock.hash);
  assert.throws(() => parseRunLog(JSON.stringify({ ...entries[0], agent: 'fixer' }) + '\n'));
});
