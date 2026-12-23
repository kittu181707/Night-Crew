import assert from 'node:assert/strict';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { discoverDevFloors, alignLockFloor } from '../src/policy/floors.js';
import { verifyChange, type FileChange, type WorkItem } from '../src/policy/check.js';
import { branchFor, type Pull } from '../src/adapters/github.js';
import type { Context, Job, Receipt, State } from '../src/crew/contracts.js';
import { devFloorPreviews, floorAvailable, floorCapacity, floorConfig, floorDuplicate, previewFloor,
  previewFloorManifest, reserveFloor } from '../src/crew/dev-floors.js';
import { discover, scout, screen, fix, verify } from '../src/crew/steps.js';
import { merge } from '../src/crew/merge.js';
import { turn } from '../src/crew/decisions.js';
import { counts, dependency, dependencyChanges, policy, shaA, shaB, sonar } from './policy-fixtures.js';

type DeepMutable<T> = { -readonly [K in keyof T]: DeepMutable<T[K]> };

// All services, publication, records and restart snapshots stay in memory. No worker,
// npm, Docker, network, Journal, runCrew, or filesystem writer runs in these tests.
function setup(names = ['floor-one'], ceiling: 1 | 2 = 1, cap = 1) {
  const config = structuredClone(policy()) as DeepMutable<ReturnType<typeof policy>>;
  config.classes.dependency_bumps.dev_floor_alignment = { max_trust_level: ceiling, max_per_run: cap };
  config.classes.dependency_bumps.enabled = true;
  config.classes.sonar_fixes.enabled = false;
  config.limits.max_prs_per_night = 12;
  config.limits.max_merges_per_night = 8;
  const declarations = Object.fromEntries(names.map(name => [name, '^1.2.0']));
  const manifest = JSON.stringify({ name: 'sample', version: '1.0.0', scripts: { test: 'node --test' },
    devDependencies: declarations }, null, 2) + '\n';
  const packageLock = JSON.stringify({ name: 'sample', version: '1.0.0', lockfileVersion: 3, requires: true,
    packages: { '': { name: 'sample', version: '1.0.0', devDependencies: declarations },
      ...Object.fromEntries(names.map(name => ['node_modules/' + name, { version: '1.2.3',
        resolved: 'https://registry.npmjs.org/' + name + '/-/' + name + '-1.2.3.tgz',
        integrity: 'sha512-' + 'A'.repeat(86) + '==', dev: true }])) } }, null, 2) + '\n';
  const items = discoverDevFloors(manifest, packageLock);
  assert.equal(items.length, names.length, 'Fixture must exercise real policy discovery');
  const calls = { edits: 0, refresh: 0, prepares: 0, publishes: 0, opens: 0, tests: 0, gates: 0, merges: 0 };
  const repo = { full_name: config.target.repo };
  const remote: { head?: string; pr?: Pull; base: string; duplicate: boolean } = { base: shaA, duplicate: false };
  let audit: WorkItem[] = [];
  let changes: FileChange[] = [];
  let saved: State | undefined;
  const records: Receipt[] = [];
  const ctx: Context = {
    directory: 'unused', runId: 'align-memory',
    lock: { policy: config, hash: 'f'.repeat(64), assertUnchanged() {} },
    model: { id: 'unused', supports: ['text'], async generate() { throw new Error('Not dispatched'); } },
    state: { base: shaA, receipts: [], usage: { prs: 0, merges: 0 } },
    save() { saved = structuredClone(ctx.state); }, record(r) { records.push(structuredClone(r)); },
    services: {
      git: {
        has: async () => true, hasOpenItem: async () => remote.duplicate || remote.pr?.state === 'open',
        base: async () => remote.base, head: async () => remote.head, find: async () => remote.pr,
        file: async (_, path) => path === 'package.json' ? manifest : packageLock,
        prepare: async (_, proposal) => { calls.prepares++; changes = structuredClone(proposal); return shaB; },
        publish: async (_, head) => { calls.publishes++; remote.head = head; },
        diff: async () => structuredClone(changes),
        open: async name => {
          calls.opens++;
          remote.pr = { number: 1, state: 'open', merged_at: null, merge_commit_sha: null,
            head: { ref: name, sha: shaB, repo }, base: { ref: config.target.base_branch, sha: shaA, repo } };
          return remote.pr;
        },
        merge: async () => { calls.merges++; return 'c'.repeat(40); },
        matches: async () => true, revert: async () => { throw new Error('Unexpected revert'); },
      },
      docker: {
        audit: async () => audit,
        refresh: async () => { calls.refresh++; throw new Error('Floor must never install or refresh'); },
        test: async () => { calls.tests++; return counts; },
      },
      sonar: { scout: async () => [], gate: async (_, head) => { calls.gates++; return { head, status: 'OK', newIssues: 0 }; } },
      tirion: { edit: async (_, item, source) => { calls.edits++; return previewFloorManifest(source, item); } },
    },
  };
  const preview = () => devFloorPreviews({ lock: ctx.lock, git: ctx.services.git, head: ctx.state.base,
    manifest, packageLock, audit, capacity: floorCapacity(ctx),
    ...(ctx.recoverDependencies !== undefined && { recoverDependencies: ctx.recoverDependencies }),
    ...(ctx.promotions !== undefined && { promotions: ctx.promotions }) });
  const job = (item = items[0]!): Job => ({ receipt: { item, base: shaA, policyHash: ctx.lock.hash,
    started: '', attempts: [], author: { id: 'fixer', role: 'fixer' }, verifier: { id: 'verifier', role: 'verifier' } } });
  return { ctx, config, calls, remote, items, manifest, packageLock, preview, job, records,
    setAudit(value: WorkItem[]) { audit = value; },
    restart() { assert.ok(saved); ctx.state = structuredClone(saved); },
  };
}

test('floor options accept explicit undefined without disabling owner opt-in', async () => {
  const f = setup();
  const options = { lock: f.ctx.lock, recoverDependencies: undefined, promotions: undefined };
  assert.equal(floorConfig(options), f.ctx.lock.policy.classes.dependency_bumps.dev_floor_alignment);
  const result = await devFloorPreviews({ ...options, git: f.ctx.services.git, head: shaA,
    manifest: f.manifest, packageLock: f.packageLock, audit: [] });
  assert.equal(result.counts.viable, 1);
  assert.equal(result.counts.capacity, 1);
});

test('private previews use real discovery and exact policy-verified scalar edits without publishing', async () => {
  const f = setup(['floor-one', 'floor-two'], 1, 2);
  const before = JSON.stringify(f.ctx.state);
  const result = await f.preview();
  assert.deepEqual(result.counts, { discovered: 2, viable: 2, duplicate: 0, errors: 0, capacity: 2 });
  assert.deepEqual(result.items, f.items);
  assert.equal(JSON.stringify(f.ctx.state), before);
  assert.equal(Object.values(f.calls).every(value => value === 0), true);
  assert.doesNotMatch(JSON.stringify(result), /integrity|resolved|scripts|sha512/);
  const item = f.items[0]!;
  const proposal = previewFloor(f.ctx.lock, item, f.manifest, f.packageLock)!;
  assert.equal(proposal[0]!.after, f.manifest.replace('"floor-one": "^1.2.0"', '"floor-one": "^1.2.3"'));
  assert.equal(proposal[1]!.after, alignLockFloor(item, f.packageLock));
  const installed = (text: string) => Object.fromEntries(Object.entries(JSON.parse(text).packages)
    .filter(([path]) => path !== ''));
  assert.deepEqual(installed(proposal[1]!.after!), installed(f.packageLock));
  assert.equal(verifyChange(f.ctx.lock.policy, item, proposal, { action: 'pr', usage: f.ctx.state.usage }).ok, true);
});

test('standard audit names and cross-base open items are excluded, not just triaged findings', async () => {
  const f = setup(['floor-one', 'floor-two'], 1, 2);
  f.setAudit([{ ...dependency, name: 'floor-one', wanted: '9.0.0' }]);
  const seen: string[] = [];
  f.ctx.services.git.hasOpenItem = async id => { seen.push(id); return true; };
  const result = await f.preview();
  assert.deepEqual(result.counts, { discovered: 2, viable: 0, duplicate: 2, errors: 0, capacity: 0 });
  assert.deepEqual(result.items, []);
  assert.deepEqual(seen, [f.items[1]!.id]);
  f.setAudit([]);
  f.ctx.services.git.hasOpenItem = async () => false;
  f.remote.head = shaB;
  assert.equal((await f.preview()).counts.duplicate, 2, 'Existing branch also excludes candidates');
});

test('failed duplicate checks and policy-invalid previews are private errors, never viable', async () => {
  const f = setup();
  delete f.ctx.services.git.hasOpenItem;
  assert.equal((await f.preview()).counts.errors, 1);
  f.ctx.services.git.hasOpenItem = async () => { throw new Error('private transport diagnostic'); };
  const failed = await f.preview();
  assert.equal(failed.counts.errors, 1);
  assert.deepEqual(failed.items, []);
  assert.doesNotMatch(JSON.stringify(failed), /private transport/);
  f.ctx.services.git.hasOpenItem = async () => false;
  f.config.limits.max_diff_lines = 1;
  assert.equal((await f.preview()).counts.errors, 1);
});

test('disabled, recovery and promotion modes retain ordinary discovery and never dispatch floors', async () => {
  for (const mode of ['absent', 'disabled', 'recovery', 'promotion']) {
    const f = setup();
    f.setAudit([dependency]);
    if (mode === 'absent') delete f.config.classes.dependency_bumps.dev_floor_alignment;
    if (mode === 'disabled') f.config.classes.dependency_bumps.enabled = false;
    if (mode === 'recovery') f.ctx.recoverDependencies = true;
    if (mode === 'promotion') f.ctx.promotions = [];
    const result = await f.preview();
    assert.deepEqual(result.counts, { discovered: 0, viable: 0, duplicate: 0, errors: 0, capacity: 0 }, mode);
    assert.deepEqual(await discover(f.ctx), mode === 'disabled' ? [] : [dependency], mode);
    const job = f.job();
    f.ctx.state.active = job;
    await screen(f.ctx, job, 'proceed');
    assert.equal(job.receipt.verdict, 'refused', mode);
    delete job.receipt.verdict;
    await fix(f.ctx, job, 'minimal');
    assert.equal(job.receipt.verdict, 'refused', mode);
    assert.equal(f.calls.edits, 0, mode);
  }
});

test('Scout sees floors alongside findings and previews, without a supplied or preselected choice', async () => {
  const f = setup(['floor-one', 'floor-two'], 1, 1);
  f.config.classes.sonar_fixes.enabled = true;
  f.ctx.services.sonar.scout = async () => [sonar];
  f.setAudit([dependency]);
  f.ctx.state.queue = await discover(f.ctx);
  const offered = await turn(f.ctx, 'scout');
  assert.deepEqual(offered.choices, [dependency.id, ...f.items.map(i => i.id), sonar.id]);
  assert.match(offered.instructions, /Selection remains your model choice/);
  assert.match(offered.instructions, /policy-viable read-only previews/);
  const evidence = offered.evidence as { item: WorkItem; preview?: string; maintenance?: string }[];
  for (const item of f.items) {
    const observed = evidence.find(e => e.item.id === item.id)!;
    assert.equal(observed.preview, 'viable');
    assert.match(observed.maintenance!, /numeric minimum/);
    assert.match(observed.maintenance!, /no installed package versions/);
  }
  await scout(f.ctx, dependency.id);
  assert.equal(f.ctx.state.active?.receipt.item.id, dependency.id, 'A safe floor does not force selection');
});

test('normal floor work asks Tirion for the manifest, uses only alignLockFloor, and retains independent checks', async () => {
  const f = setup();
  const job = f.job();
  f.ctx.state.active = job;
  await screen(f.ctx, job, 'proceed');
  assert.equal(job.receipt.verdict, undefined);
  await fix(f.ctx, job, 'minimal');
  assert.equal(f.calls.edits, 1);
  assert.equal(f.calls.refresh, 0);
  assert.equal(job.proposal?.[1]?.after, alignLockFloor(job.receipt.item, f.packageLock));
  await verify(f.ctx, job, 'verify');
  assert.equal(job.receipt.verdict, 'pr_open');
  assert.equal(f.calls.tests, 2);
  assert.equal(f.calls.gates, 1);
  assert.equal(f.calls.opens, 1);
  assert.equal(job.receipt.attempts[0]?.result, 'pass');
  assert.ok(f.records.length);
  assert.equal(floorCapacity(f.ctx), 0);
  assert.deepEqual((await turn(f.ctx, 'merger')).choices, ['skip']);
  job.merging = true;
  await merge(f.ctx, job, 'merge');
  await merge(f.ctx, job, 'reconcile');
  assert.equal(f.calls.merges, 0, 'The Level 1 floor ceiling also binds interrupted recovery');
});

test('a Level 2 floor still needs merge evidence and policy verification', async () => {
  const f = setup(['floor-one'], 2);
  const job = f.job();
  f.ctx.state.active = job;
  await fix(f.ctx, job, 'minimal');
  await verify(f.ctx, job, 'verify');
  assert.deepEqual((await turn(f.ctx, 'merger')).choices, ['merge', 'hold']);
  await merge(f.ctx, job, 'merge');
  assert.equal(job.receipt.verdict, 'merged');
  assert.equal(f.calls.merges, 1);
  assert.equal(f.calls.gates, 3);
  assert.equal(f.calls.refresh, 0);
});

test('Level 2 respects owner floor caps up to three, including resumed merges', async () => {
  for (const cap of [1, 2, 3]) {
    const f = setup(['floor-one', 'floor-two', 'floor-three', 'floor-four'], 2, cap);
    const job = f.job();
    f.ctx.state.active = job;
    await fix(f.ctx, job, 'minimal');
    await verify(f.ctx, job, 'verify');
    f.ctx.state.receipts = f.items.slice(1, cap).map((item, index) => ({
      ...f.job(item).receipt, pr: index + 2, verdict: 'pr_open',
    }));
    assert.equal(floorCapacity(f.ctx), 0);
    assert.deepEqual((await turn(f.ctx, 'merger')).choices, ['merge', 'hold']);
    f.ctx.state.receipts.push({ ...f.job(f.items[cap]!).receipt, pr: cap + 1, verdict: 'pr_open' });
    for (const resuming of [false, true]) {
      if (resuming) job.merging = true;
      assert.deepEqual((await turn(f.ctx, 'merger')).choices, ['skip']);
      await merge(f.ctx, job, resuming ? 'reconcile' : 'merge');
      assert.equal(f.calls.merges, 0);
    }
    f.ctx.state.receipts.pop();
    delete job.merging;
    await merge(f.ctx, job, 'merge');
    assert.equal(job.receipt.verdict, 'merged');
    assert.equal(f.calls.merges, 1);
  }
});

test('a newly open item or a standard upgrade blocks publication even after a viable preview', async () => {
  for (const duplicate of ['open', 'audit']) {
    const f = setup();
    assert.equal((await f.preview()).counts.viable, 1);
    const job = f.job();
    f.ctx.state.active = job;
    await fix(f.ctx, job, 'minimal');
    if (duplicate === 'open') f.remote.duplicate = true;
    else f.setAudit([{ ...dependency, name: 'floor-one' }]);
    await verify(f.ctx, job, 'verify');
    assert.equal(job.receipt.reason, 'DUPLICATE_WORK');
    assert.equal(f.calls.prepares + f.calls.publishes + f.calls.opens, 0);
    assert.equal(f.calls.tests, 0);
  }
});

test('floor cap is independent of shared counters, completed receipts and stale restart queues', async () => {
  for (const cap of [1, 2, 3]) {
    const f = setup(['floor-one', 'floor-two', 'floor-three', 'floor-four'], 1, cap);
    f.ctx.state.receipts = f.items.slice(0, cap).map((item, index) => ({ ...f.job(item).receipt,
      pr: index + 1, verdict: 'pr_open' }));
    f.ctx.state.queue = f.items.slice(cap);
    assert.equal(f.ctx.state.usage.prs, 0, 'Do not rely on the general PR counter');
    f.ctx.save();
    f.restart();
    assert.equal(floorCapacity(f.ctx), 0);
    assert.deepEqual((await turn(f.ctx, 'scout')).choices, ['empty']);
    assert.deepEqual((await f.preview()).items, []);
    await scout(f.ctx, f.items[cap]!.id);
    assert.equal(f.ctx.state.active, undefined);
    const stale = f.job(f.items[cap]!);
    f.ctx.state.active = stale;
    await fix(f.ctx, stale, 'minimal');
    assert.equal(stale.receipt.verdict, 'refused');
    assert.equal(f.calls.edits, 0);
    delete stale.receipt.verdict;
    stale.proposal = previewFloor(f.ctx.lock, stale.receipt.item, f.manifest, f.packageLock)!;
    await verify(f.ctx, stale, 'verify');
    assert.equal(stale.receipt.verdict, 'refused');
    assert.equal(f.calls.prepares + f.calls.opens, 0);
  }
});

test('durable reservations count current work and different bases, without double-counting its receipt', () => {
  const f = setup(['floor-one', 'floor-two'], 1, 2);
  const first = f.job();
  f.ctx.state.active = first;
  assert.equal(reserveFloor(f.ctx, first.receipt), true);
  assert.equal(floorCapacity(f.ctx), 1);
  f.restart();
  const resumed = f.ctx.state.active!.receipt;
  assert.equal(reserveFloor(f.ctx, resumed), true);
  assert.equal(floorCapacity(f.ctx), 1);
  f.ctx.state.receipts.push({ ...resumed, pr: 1 });
  delete f.ctx.state.active;
  assert.equal(floorCapacity(f.ctx), 1, 'Reservation and completed receipt are the same slot');
  const otherBase = { ...f.job().receipt, base: shaB };
  assert.equal(reserveFloor(f.ctx, otherBase), true);
  assert.equal(floorCapacity(f.ctx), 0, 'Another base is a separate potential publication');
  assert.equal(reserveFloor(f.ctx, f.job(f.items[1]!).receipt), false);
});

test('a lost PR response resumes its reserved slot and reconciles without a second PR or suite', async () => {
  const f = setup();
  const job = f.job();
  f.ctx.state.active = job;
  await fix(f.ctx, job, 'minimal');
  const open = f.ctx.services.git.open;
  f.ctx.services.git.open = async (...args) => { await open(...args); throw new Error('lost response'); };
  await assert.rejects(verify(f.ctx, job, 'verify'), /lost response/);
  assert.equal(f.calls.opens, 1);
  assert.equal(f.calls.tests, 2);
  f.restart();
  const resumed = f.ctx.state.active!;
  assert.equal(resumed.publishing, true);
  assert.equal(floorAvailable(f.ctx, resumed.receipt), true);
  await verify(f.ctx, resumed, 'verify');
  assert.equal(resumed.receipt.verdict, 'pr_open');
  assert.equal(f.calls.opens, 1);
  assert.equal(f.calls.tests, 2);
  assert.equal(f.ctx.state.usage.prs, 1);
  assert.equal(floorCapacity(f.ctx), 0);
});

test('floor previews do not excuse artifact churn, unrelated edits or a non-independent verifier', async () => {
  for (const tamper of ['artifact', 'script', 'identity']) {
    const f = setup();
    const job = f.job();
    f.ctx.state.active = job;
    await fix(f.ctx, job, 'minimal');
    const original = structuredClone(job.proposal!);
    if (tamper === 'artifact') job.proposal![1]!.after = job.proposal![1]!.after!.replace('sha512-AAAA', 'sha512-BBBB');
    if (tamper === 'script') job.proposal![0]!.after = job.proposal![0]!.after!.replace('node --test', 'echo green');
    if (tamper === 'identity') job.receipt.verifier = job.receipt.author!;
    if (tamper !== 'identity') assert.equal(isDeepStrictEqual(original, job.proposal), false);
    if (tamper === 'identity') await assert.rejects(verify(f.ctx, job, 'verify'), /independent/);
    else {
      await verify(f.ctx, job, 'verify');
      assert.equal(job.receipt.verdict, 'refused');
    }
    assert.equal(f.calls.prepares + f.calls.opens + f.calls.tests, 0);
  }
});

test('floor changes still fail on test regression and wrong-head Sonar gates', async () => {
  for (const failure of ['tests', 'gate']) {
    const f = setup();
    const job = f.job();
    f.ctx.state.active = job;
    if (failure === 'tests') f.ctx.services.docker.test = async (_, head) => head === shaA ? counts : { ...counts, total: counts.total - 1 };
    else f.ctx.services.sonar.gate = async () => ({ head: shaA, status: 'OK', newIssues: 0 });
    await fix(f.ctx, job, 'minimal');
    await verify(f.ctx, job, 'verify');
    assert.equal(job.receipt.reason, failure === 'tests' ? 'TESTS_FAILED' : 'GATE_FAILED');
    assert.equal(job.receipt.verdict, 'failed');
    assert.equal(f.calls.merges, 0);
  }
});

test('exact manifest preview rejects stale, ambiguous and duplicate-key declarations', () => {
  const f = setup();
  for (const source of [
    f.manifest.replace('^1.2.0', '^1.1.0'),
    f.manifest.replace('"devDependencies": {', '"dependencies": {"floor-one":"^1.2.0"}, "devDependencies": {'),
    f.manifest.replace('"devDependencies": {', '"peerDependencies": {"floor-one":"^1.2.0"}, "devDependencies": {'),
    f.manifest.replace('"floor-one": "^1.2.0"', '"floor-one": "^1.2.0", "floor-one": "^1.2.0"'),
    f.manifest.replace('^1.2.0', '>=1.2.0'),
    f.manifest.replace('^1.2.0', '^1.2.0-beta.1'),
  ]) assert.throws(() => previewFloorManifest(source, f.items[0]!));
  const pretty = '\r\n' + f.manifest.replaceAll('\n', '\r\n');
  assert.equal(previewFloorManifest(pretty, f.items[0]!), pretty.replace('"^1.2.0"', '"^1.2.3"'));
});

test('live duplicate recheck catches open work across bases and missing cross-base APIs', async () => {
  const f = setup();
  const r = f.job().receipt;
  f.remote.duplicate = true;
  assert.equal(await floorDuplicate(f.ctx, r), true);
  f.remote.duplicate = false;
  delete f.ctx.services.git.hasOpenItem;
  assert.equal(await floorDuplicate(f.ctx, r), true);
  assert.equal(branchFor(r.item.id, shaA) === branchFor(r.item.id, shaB), false);
});

test('ordinary upgrades retain their model edit and refresh path even when floor capacity is exhausted', async () => {
  for (const enabled of [false, true]) {
    const f = setup();
    if (!enabled) delete f.config.classes.dependency_bumps.dev_floor_alignment;
    f.ctx.state.receipts.push({ ...f.job().receipt, pr: 3, verdict: 'pr_open' });
    assert.equal(floorCapacity(f.ctx), 0);
    const proposal = dependencyChanges();
    f.ctx.services.git.file = async (_, path) => proposal.find(change => change.path === path)!.before!;
    f.ctx.services.tirion.edit = async () => { f.calls.edits++; return proposal[0]!.after!; };
    f.ctx.services.docker.refresh = async () => { f.calls.refresh++; return proposal[1]!.after!; };
    const job = f.job(dependency);
    f.ctx.state.active = job;
    await screen(f.ctx, job, 'proceed');
    await fix(f.ctx, job, 'minimal');
    await verify(f.ctx, job, 'verify');
    assert.equal(job.receipt.verdict, 'pr_open');
    assert.equal(f.calls.edits, 1);
    assert.equal(f.calls.refresh, 1);
    assert.deepEqual(job.proposal, proposal);
    assert.equal(f.calls.tests, 2);
    assert.equal(f.calls.gates, 1);
  }
});

test('preview policy changes abort instead of becoming advisory candidate errors', async () => {
  const f = setup();
  let changed = false;
  f.ctx.lock.assertUnchanged = () => { if (changed) throw new Error('Policy changed'); };
  f.ctx.services.git.hasOpenItem = async () => { changed = true; throw new Error('Private failure'); };
  await assert.rejects(f.preview(), /Policy changed/);
  assert.equal(Object.values(f.calls).every(value => value === 0), true);
});
