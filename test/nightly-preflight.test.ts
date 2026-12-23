import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import type { Command } from '../src/adapters/process.js';
import type { WorkerTrace } from '../src/adapters/tirion.js';
import { Sandbox } from '../src/adapters/sandbox.js';
import { branchFor } from '../src/adapters/github.js';
import { dependency, dependencyChanges, policy, shaA } from './policy-fixtures.js';

// Scripts are intentionally outside tsc's output; resolve the real script from dist/test.
const helperURL = new URL('../../scripts/nightly-preflight.js', import.meta.url);
const { previewManifest, dependencyPreviews, budgetRunner, probePrimary, requireFreshProbe } = await import(helperURL.href);

function setup() {
  const changes = dependencyChanges();
  const calls: string[] = [];
  const input = {
    lock: { policy: policy(), assertUnchanged() {} }, head: shaA,
    git: {
      async hasOpenItem(id: string) { calls.push('item:' + id); return false; },
      async head(branch: string): Promise<string | undefined> { calls.push('head:' + branch); return undefined; },
      async find(branch: string): Promise<object | undefined> { calls.push('pr:' + branch); return undefined; },
    },
    manifest: changes[0]!.before!, packageLock: changes[1]!.before!, items: [dependency],
    async refresh(manifest: string, lock: string, deadline: number) {
      calls.push('refresh');
      assert.equal(manifest, changes[0]!.after);
      assert.equal(lock, changes[1]!.before);
      assert.equal(deadline, 120000);
      return changes[1]!.after!;
    },
    deadline: 300000, now: () => 0,
  };
  return { input, calls, changes };
}

test('nightly previews preserve formatting and exact/caret/tilde prefixes for any direct section/name', () => {
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    for (const name of ['library', '@scope/library']) {
      for (const prefix of ['', '^', '~']) {
        const changes = dependencyChanges(3, section, name, prefix);
        const before = changes[0]!.before! + '\n';
        assert.equal(previewManifest(before, { ...dependency, name }), changes[0]!.after! + '\n');
      }
    }
  }
  const changes = dependencyChanges();
  assert.equal(previewManifest(changes[0]!.before!.replace('^1.2.3', '^1.0.0'), dependency), changes[0]!.after);
});

test('unsupported, ambiguous, duplicate-key and invalid manifests cannot start a preview', () => {
  const { input } = setup();
  for (const spec of ['*', 'latest', '>=1.2.3', 'npm:other@1.2.3', 'file:../x', 'git+https://host/x',
    'https://host/a.tgz', '1.2', '^01.2.3', '^1.2.3-beta', '^1.2.4']) {
    assert.equal(previewManifest(input.manifest.replace('^1.2.3', spec), dependency), null, spec);
  }
  for (const source of ['null', '[]', '{', '{}', '{"dependencies":{"library":"^1.2.3","library":"^1.2.3"}}',
    '{"dependencies":{"library":"^1.2.3"},"devDependencies":{"library":"^1.2.3"}}']) {
    assert.equal(previewManifest(source, dependency), null);
  }
});

test('inventory/triage are distinct from verified read-only previews with pinned duplicate queries', async () => {
  const { input, calls } = setup();
  const result = await dependencyPreviews(input);
  assert.deepEqual(result.counts, { inventory: 1, triaged: 1, viable: 1, refused: 0, duplicate: 0, unknown: 0, errors: 0 });
  assert.deepEqual(result.candidates, [{ id: dependency.id, status: 'viable', reason: 'PREVIEW_POLICY_OK' }]);
  const branch = branchFor(dependency.id, shaA);
  assert.deepEqual(calls, ['item:' + dependency.id, 'head:' + branch, 'pr:' + branch, 'refresh']);
});

test('cross-base open items, existing heads and closed PRs all exclude duplicate work before Docker', async () => {
  for (const kind of ['item', 'head', 'pr', 'repeated']) {
    const { input, calls } = setup();
    if (kind === 'item') input.git.hasOpenItem = async () => true;
    if (kind === 'head') input.git.head = async () => shaA;
    if (kind === 'pr') input.git.find = async () => ({ state: 'closed' });
    if (kind === 'repeated') input.items.push(dependency);
    const result = await dependencyPreviews(input);
    assert.equal(result.counts.duplicate, 1);
    assert.equal(calls.filter(call => call === 'refresh').length, kind === 'repeated' ? 1 : 0);
    assert.equal(result.candidates.at(-1).reason, 'DUPLICATE_WORK');
  }
});

test('live policy and action pr verification reject disabled classes, blocked manifests and excessive diffs', async () => {
  for (const kind of ['disabled', 'blocked', 'lines', 'files', 'trust', 'lock-churn']) {
    const { input, calls } = setup();
    const current = input.lock.policy;
    if (kind === 'disabled') input.lock.policy = policy({ classes: { ...current.classes,
      dependency_bumps: { enabled: false, allow: ['patch'] } } });
    if (kind === 'blocked') input.lock.policy = policy({ blocked_paths: [...current.blocked_paths, 'package-lock.json'] });
    if (kind === 'lines') input.lock.policy = policy({ limits: { ...current.limits, max_diff_lines: 1 } });
    if (kind === 'files') input.lock.policy = policy({ limits: { ...current.limits, max_files_per_change: 1 } });
    if (kind === 'trust') input.lock.policy = policy({ trust_level: 0 });
    if (kind === 'lock-churn') input.refresh = async () => input.packageLock;
    const result = await dependencyPreviews(input);
    assert.equal(result.counts.viable, 0, kind);
    assert.equal(result.counts.refused, 1, kind);
    if (kind === 'disabled') assert.equal(calls.length, 0);
  }
});

test('unknown budgets and safe per-candidate errors are separate, and policy changes are fatal', async () => {
  const { input } = setup();
  input.git.hasOpenItem = async () => { throw new Error('SECRET credential'); };
  let result = await dependencyPreviews(input);
  assert.equal(result.counts.errors, 1);
  assert.equal(result.counts.unknown, 0);
  assert.equal(result.candidates[0].reason, 'DUPLICATE_CHECK_FAILED');
  assert.ok(!JSON.stringify(result).includes('SECRET'));
  input.deadline = 0;
  result = await dependencyPreviews(input);
  assert.equal(result.counts.unknown, 1);
  assert.equal(result.counts.errors, 0);
  input.deadline = 300000;
  input.git.hasOpenItem = async () => false;
  input.refresh = async () => { throw new Error('SECRET registry error'); };
  result = await dependencyPreviews(input);
  assert.equal(result.candidates[0].reason, 'PREVIEW_REFRESH_FAILED');
  input.lock.assertUnchanged = () => { throw new Error('Policy changed'); };
  await assert.rejects(dependencyPreviews(input), /Policy changed/);
});

test('unsupported declarations have a safe refusal reason and never reach Docker', async () => {
  const { input, calls } = setup();
  input.manifest = input.manifest.replace('^1.2.3', 'npm:alias@1.2.3');
  const result = await dependencyPreviews(input);
  assert.equal(result.counts.triaged, 1);
  assert.equal(result.counts.refused, 1);
  assert.equal(result.counts.viable, 0);
  assert.equal(result.candidates[0].reason, 'UNSUPPORTED_DEPENDENCY_SPEC');
  assert.ok(!calls.includes('refresh'));
});

test('preview refresh uses the real Docker adapter with scripts disabled, never a publisher or worker', async () => {
  const { input, changes } = setup();
  const calls: Command[] = [];
  input.refresh = (manifest: string, lock: string, until: number) => new Sandbox(budgetRunner(async (command: Command) => {
    calls.push(command);
    if (command.args.includes('cat')) return { code: 0, stdout: changes[1]!.after! };
    return { code: 0, stdout: '' };
  }, until, () => 0)).refresh(manifest, lock);
  assert.equal((await dependencyPreviews(input)).counts.viable, 1);
  assert.ok(calls.every(call => call.file === 'docker'));
  const install = calls.find(call => call.args.includes('npm'))!;
  assert.ok(install.args.includes('--package-lock-only') && install.args.includes('--ignore-scripts'));
  assert.ok(!install.args.includes('none'));
  const write = calls.find(call => call.input)!;
  assert.deepEqual(JSON.parse(write.input!), [changes[0]!.after, changes[1]!.before]);
  assert.ok(write.args.includes('none'));
  assert.equal(calls.at(-1)!.args[0], 'volume');
  assert.equal(calls.at(-1)!.args[1], 'rm');
});

test('deadlines bound both Docker container and child process, allow cleanup, and stop further work', async () => {
  let time = 0;
  const calls: Command[] = [];
  const execute = budgetRunner(async (command: Command) => { calls.push(command); return { code: 0, stdout: '' }; }, 2500, () => time);
  await execute({ file: 'docker', args: ['run', '--rm', 'node:24-bookworm', 'timeout', '600', 'npm', 'install'], timeout: 630000 });
  assert.equal(calls[0]!.timeout, 2500);
  assert.equal(calls[0]!.args[4], '2');
  time = 2500;
  await assert.rejects(execute({ file: 'docker', args: ['run'], timeout: 630000 }), /PREFLIGHT_TIMEOUT/);
  await execute({ file: 'docker', args: ['volume', 'rm', 'preview'], timeout: 630000 });
  assert.equal(calls.at(-1)!.timeout, 10000);
  assert.equal(calls.length, 2);
});

function fakeWorker(mode: string, traces: WorkerTrace[], fail = false) {
  return { route: { mode }, create: (observe: (trace: WorkerTrace) => void) => ({
    async probe() {
      traces.forEach(observe);
      if (fail) throw new Error('SECRET credentials');
    },
  }) };
}

test('only an actual successful primary-route challenge authorizes launch, never fallback or absent traces', async () => {
  const completed: WorkerTrace = { call: 1, provider: 'local', outcome: 'completed' };
  const failed: WorkerTrace = { call: 1, provider: 'local', outcome: 'NETWORK' };
  for (const mode of ['local', 'local-then-groq']) {
    const worker = fakeWorker(mode, [completed]);
    const result = await probePrimary(worker, () => 1000);
    assert.equal(result.status, 'PRIMARY_PROBE_OK');
    assert.equal(result.at, new Date(1000).toISOString());
    assert.doesNotThrow(() => requireFreshProbe(result, worker.route, 1000));
  }
  const groq = fakeWorker('groq', [{ ...completed, provider: 'groq' }]);
  assert.equal((await probePrimary(groq)).status, 'PRIMARY_PROBE_OK');
  const fallback = fakeWorker('local-then-groq', [failed, { call: 2, provider: 'groq', outcome: 'completed' }]);
  for (const worker of [fallback, fakeWorker('local', []), fakeWorker('local', [failed], true)]) {
    const result = await probePrimary(worker);
    assert.equal(result.status, 'PRIMARY_PROBE_FAILED');
    assert.ok(!JSON.stringify(result).includes('SECRET'));
    assert.throws(() => requireFreshProbe(result, worker.route), /PRIMARY_PROBE_REQUIRED/);
  }
});

test('dispatch rejects missing, future, wrong-primary and stale success even after an earlier freshness pass', async () => {
  const worker = fakeWorker('local', [{ call: 1, provider: 'local', outcome: 'completed' }]);
  const result = await probePrimary(worker, () => 1000);
  assert.doesNotThrow(() => requireFreshProbe(result, worker.route, 1000 + 3600000));
  for (const now of [999, 1000 + 3600001, NaN]) {
    assert.throws(() => requireFreshProbe(result, worker.route, now), /PRIMARY_PROBE_REQUIRED/);
  }
  assert.throws(() => requireFreshProbe(undefined, worker.route, 1000));
  assert.throws(() => requireFreshProbe({ status: 'NOT_PROBED_INFORMATIONAL' }, worker.route, 1000));
  assert.throws(() => requireFreshProbe(result, { mode: 'groq' }, 1000));
});

test('nightly wiring keeps check informational, pins base, rechecks probe at dispatch and never passes selections', () => {
  const source = readFileSync(new URL('../../scripts/nightly.js', import.meta.url), 'utf8');
  assert.ok(source.includes("mode === 'launch' ? await probePrimary(worker) : { status:'NOT_PROBED_INFORMATIONAL' }"));
  const dispatch = source.slice(source.indexOf('await dispatchNight'));
  assert.ok(dispatch.includes('head !== pinnedHead'));
  assert.ok(dispatch.indexOf('requireFreshProbe') < dispatch.indexOf('await git.base()'));
  assert.ok(dispatch.lastIndexOf('requireFreshProbe') < dispatch.indexOf('await runMaintenance'));
  const maintenance = dispatch.slice(dispatch.indexOf('await runMaintenance'));
  for (const field of ['items:', 'candidates:', 'dependencies:', 'selected:']) assert.ok(!maintenance.includes(field));
  assert.ok(!source.includes('--version'));
  assert.ok(!source.includes('diagnostics:error.diagnostics'));
});
