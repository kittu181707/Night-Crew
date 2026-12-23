import assert from 'node:assert/strict';
import test from 'node:test';
import { diffLines } from 'diff';
import { assessDependencyImpact } from '../src/crew/impact.js';
import type { ImpactEvidence, Receipt } from '../src/crew/contracts.js';
import type { FileChange } from '../src/policy/check.js';
import { verifyChange } from '../src/policy/check.js';
import { impactEvidence, receiptPage } from '../src/receipts/view.js';
import { context, dependency, dependencyChanges, editJson, policy } from './policy-fixtures.js';
import { fixture, modelFor } from './crew-fixture.js';
import { runCrew } from '../src/crew/run.js';

function value<T>(e: ImpactEvidence<T>): T {
  assert.equal(e.status, 'observed');
  if (e.status !== 'observed') throw new Error('Expected observation');
  return e.value;
}
const assess = (changes = dependencyChanges(), cap = 80, name = dependency.name) => assessDependencyImpact(name, changes, cap);
const baseReceipt = (): Receipt => ({ item: dependency, base: 'a'.repeat(40), policyHash: 'f'.repeat(64), started: 'now', attempts: [] });
type Data = Record<string, unknown>;
const packages = (data: Data) => data.packages as Data;
const target = (data: Data) => packages(data)['node_modules/' + dependency.name] as Data;
const lockEdit = (changes: FileChange[], side: 'before' | 'after', edit: (data: Data) => void) => editJson(changes, 'package-lock.json', side, edit);

test('impact observes real declarations, installed versions and policy-compatible added+removed lines', () => {
  for (const version of [2, 3]) for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const name = '@scope/fixture';
    const changes = dependencyChanges(version, section, name).map(c => ({ ...c, before: c.before!.replaceAll('^1.2.3', '^1.0.0') }));
    const impact = assess(changes, 80, name);
    assert.deepEqual(value(impact.declared.before), { section, requirement: '^1.0.0' });
    assert.deepEqual(value(impact.declared.after), { section, requirement: '^1.2.4' });
    assert.equal(value(impact.locked.before), '1.2.3');
    assert.equal(value(impact.locked.after), '1.2.4');
    assert.deepEqual(value(impact.packages), { added: 0, removed: 0, changed: 0 });
    assert.deepEqual(value(impact.requirements), { added: 0, removed: 0, changed: 0, sample: [] });
    const parts = changes.flatMap(c => diffLines(c.before!, c.after!));
    const added = parts.filter(p => p.added).reduce((n, p) => n + p.count, 0);
    const removed = parts.filter(p => p.removed).reduce((n, p) => n + p.count, 0);
    assert.deepEqual(value(impact.lines), { added, removed, total: added + removed });
    const checked = verifyChange(policy(), { ...dependency, name }, changes, context);
    assert.ok(checked.ok);
    assert.equal(value(impact.lines).total, checked.lines);
    assert.equal(impact.lineCap, 80);
    assert.doesNotMatch(JSON.stringify(impact), /resolved|integrity|https:/);
  }
});

test('lock churn excludes root and direct target, includes nested copies and full metadata changes', () => {
  let changes = lockEdit(dependencyChanges(), 'before', data => {
    packages(data)['node_modules/removed'] = { version: '1.0.0' };
  });
  changes = lockEdit(changes, 'after', data => {
    packages(data)['node_modules/extra'] = { version: '1.0.0' };
    packages(data)['node_modules/parent/node_modules/' + dependency.name] = { version: '1.0.0' };
    (packages(data)['node_modules/unrelated'] as Data).engines = { node: '>=24' };
    (packages(data)[''] as Data).private = true;
    target(data).description = 'Do not print this arbitrary value';
  });
  const impact = assess(changes);
  assert.deepEqual(value(impact.packages), { added: 2, removed: 1, changed: 1 });
  assert.equal(verifyChange(policy(), dependency, changes, context).ok, false);
  assert.doesNotMatch(JSON.stringify(impact), /arbitrary|engines|private/);
  const reordered = lockEdit(dependencyChanges(), 'after', data => {
    data.packages = Object.fromEntries(Object.entries(packages(data)).reverse());
  });
  assert.deepEqual(value(assess(reordered).packages), { added: 0, removed: 0, changed: 0 });
});

test('target requirement deltas retain counts but expose only five safe unique names, never values', () => {
  let changes = lockEdit(dependencyChanges(), 'before', data => {
    target(data).dependencies = { old: '^1.0.0', same: '^1.0.0', changed: '^1.0.0' };
  });
  changes = lockEdit(changes, 'after', data => {
    target(data).dependencies = {
      same: '^1.0.0', changed: 'https://private.invalid/secret',
      alpha: 'file:private', beta: 'arbitrary instructions', gamma: '*', delta: '^1.0.0', epsilon: '^1.0.0',
      '<script>': 'https://private.invalid/secret',
    };
    target(data).peerDependencies = { '@scope/peer': '^2.0.0' };
    target(data).optionalDependencies = { alpha: '^1.0.0' };
  });
  const impact = assess(changes);
  assert.deepEqual(value(impact.requirements), {
    added: 8, removed: 1, changed: 1,
    sample: ['@scope/peer', 'alpha', 'beta', 'changed', 'delta'],
  });
  assert.doesNotMatch(JSON.stringify(impact), /private|arbitrary|script|file:/);
  assert.equal(verifyChange(policy(), dependency, changes, context).ok, false);
});

test('missing, invalid and work-limited inputs never become zero observations or guessed versions', () => {
  const missing = assess([]);
  assert.equal(missing.inputs.manifestBefore, 'missing');
  assert.equal(missing.declared.before.status, 'missing');
  assert.equal(missing.locked.before.status, 'missing');
  assert.equal(missing.packages.status, 'missing');
  for (const text of ['null', '[]', '{', '{"packages":{},"packages":{}}', '{"a":1,"\\u0061":2}']) {
    const changes = dependencyChanges().map(c => ({ ...c, after: text }));
    const impact = assess(changes);
    assert.equal(impact.inputs.manifestAfter, 'invalid', text);
    assert.equal(impact.inputs.lockAfter, 'invalid', text);
    assert.equal(impact.packages.status, 'invalid');
  }
  for (const text of [' '.repeat(1024 * 1024 + 1), '['.repeat(33) + '0' + ']'.repeat(33)]) {
    const impact = assess(dependencyChanges().map(c => ({ ...c, after: text })));
    assert.equal(impact.inputs.lockAfter, 'limit');
    assert.equal(impact.packages.status, 'limit');
  }
  const noTarget = lockEdit(dependencyChanges(), 'after', data => { delete packages(data)['node_modules/' + dependency.name]; });
  assert.equal(assess(noTarget).locked.after.status, 'missing');
  assert.equal(assess(noTarget).requirements.status, 'missing');
  for (const edit of [
    (data: Data) => { data.lockfileVersion = 1; },
    (data: Data) => { data.packages = []; },
    (data: Data) => { packages(data)['node_modules/bad'] = null; },
  ]) assert.equal(assess(lockEdit(dependencyChanges(), 'after', edit)).packages.status, 'invalid');
  const many = lockEdit(dependencyChanges(), 'after', data => {
    data.packages = Object.fromEntries(Array.from({ length: 10001 }, (_, n) => ['node_modules/entry' + n, {}]));
  });
  assert.equal(assess(many).packages.status, 'limit');
  const deepLines = dependencyChanges().map(c => ({ ...c, after: '\n'.repeat(20001) }));
  assert.equal(assess(deepLines).lines.status, 'limit');
});

test('unsafe declarations and versions are not echoed; ambiguous and malformed fields are explicit', () => {
  for (const unsafe of ['https://private.invalid/secret', 'npm:alias@1.2.4', 'file:../secret', '<script>', 'latest']) {
    let changes = editJson(dependencyChanges(), 'package.json', 'after', data => { (data.dependencies as Data)[dependency.name] = unsafe; });
    changes = lockEdit(changes, 'after', data => { target(data).version = unsafe; });
    const impact = assess(changes);
    assert.equal(impact.declared.after.status, 'invalid');
    assert.equal(impact.locked.after.status, 'invalid');
    assert.doesNotMatch(JSON.stringify(impact), /secret|script|alias|latest/);
  }
  const ambiguous = editJson(dependencyChanges(), 'package.json', 'after', data => { data.devDependencies = { [dependency.name]: '^1.2.4' }; });
  assert.equal(assess(ambiguous).declared.after.status, 'invalid');
  const absent = editJson(dependencyChanges(), 'package.json', 'after', data => { delete data.dependencies; });
  assert.equal(assess(absent).declared.after.status, 'missing');
  for (const deps of [null, [], 1, { helper: 1 }]) {
    const changes = lockEdit(dependencyChanges(), 'after', data => { target(data).dependencies = deps; });
    assert.equal(assess(changes).requirements.status, 'invalid');
  }
  const inherited = dependencyChanges().map(c => ({ ...c, after: '{"__proto__":{"packages":{}}}' }));
  assert.equal(assess(inherited).locked.after.status, 'invalid');
  assert.equal(assess(dependencyChanges(), 80, '../escape').declared.before.status, 'invalid');
  const duplicateFiles = [...dependencyChanges(), dependencyChanges()[0]!];
  assert.equal(assess(duplicateFiles).inputs.manifestBefore, 'invalid');
  assert.equal(assess(duplicateFiles).lines.status, 'invalid');
});

test('line observations remain actual above the policy cap, including CRLF and no final newline', () => {
  const changes = dependencyChanges().map(c => ({ ...c, before: c.before!.replaceAll('\n', '\r\n') }));
  const impact = assess(changes, 1);
  const parts = changes.flatMap(c => diffLines(c.before!, c.after!));
  assert.equal(value(impact.lines).total, parts.filter(p => p.added || p.removed).reduce((n, p) => n + p.count, 0));
  assert.ok(value(impact.lines).total > impact.lineCap);
  const checked = verifyChange(policy({ limits: { ...policy().limits, max_diff_lines: 1 } }), dependency, changes, context);
  assert.deepEqual(checked, { ok: false, reason: 'DIFF_TOO_LARGE' });
});

test('compact impact HTML escapes fields and keeps historical receipts unchanged', () => {
  const r = baseReceipt();
  assert.equal(impactEvidence(r), '');
  assert.doesNotMatch(receiptPage(r, []), /Dependency impact/);
  r.impact = assess();
  const html = receiptPage(r, []);
  assert.match(html, /Dependency impact/);
  assert.match(html, /Diff observed/);
  assert.match(html, /policy cap/);
  assert.match(html, /Policy, tests and gates determine approval/);
  r.impact.declared.after = { status: 'observed', value: { section: '<script>', requirement: '<img src=x>' } };
  r.impact.requirements = { status: 'observed', value: { added: 1, removed: 0, changed: 0, sample: ['<svg>'] } };
  const escaped = impactEvidence(r);
  assert.doesNotMatch(escaped, /<script>|<img|<svg>/);
  assert.match(escaped, /&lt;script&gt;/);
  r.impact.lines = { status: 'limit' };
  r.impact.packages = { status: 'missing' };
  assert.match(impactEvidence(r), /work limit reached/);
  assert.match(impactEvidence(r), /missing input or field/);
});

test('Verifier sees post-refresh evidence before choosing defer; refusal retains it without publication', async t => {
  const { options, services, calls } = fixture(t);
  options.maxItems = 1;
  let changes = dependencyChanges();
  changes = lockEdit(changes, 'after', data => { target(data).dependencies = { helper: '^2.0.0' }; });
  services.docker.audit = async () => [dependency];
  services.git.file = async (_, path) => changes.find(c => c.path === path)!.before!;
  services.tirion.edit = async () => changes[0]!.after!;
  let refreshed = false;
  services.docker.refresh = async () => { refreshed = true; return changes[1]!.after!; };
  let reviewed = false;
  options.model = modelFor((role, choices, evidence) => {
    if (role === 'verifier') {
      assert.ok(refreshed);
      const impact = (evidence as { impact: Receipt['impact'] }).impact!;
      assert.equal(value(impact.requirements).added, 1);
      assert.ok(choices.includes('defer'));
      reviewed = true;
      return 'defer';
    }
    return choices[0]!;
  });
  const [r] = await runCrew(options);
  assert.ok(reviewed);
  assert.equal(r?.reason, 'AGENT_DEFERRED');
  assert.ok(r?.impact);
  assert.equal(calls.pulls + calls.refs + calls.tests, 0);
});

test('policy-refused churn retains impact, while a Merger can still hold an otherwise verified bump', async t => {
  for (const churn of [true, false]) {
    const { options, services, calls } = fixture(t, 2);
    options.maxItems = 1;
    let changes = dependencyChanges();
    if (churn) changes = lockEdit(changes, 'after', data => { packages(data)['node_modules/extra'] = { version: '1.0.0' }; });
    services.docker.audit = async () => [dependency];
    services.git.file = async (_, path) => changes.find(c => c.path === path)!.before!;
    services.tirion.edit = async () => changes[0]!.after!;
    services.docker.refresh = async () => changes[1]!.after!;
    services.git.diff = async () => changes;
    let mergerReviewed = false;
    options.model = modelFor((role, choices, evidence) => {
      if (role === 'merger') {
        assert.ok(!churn);
        assert.deepEqual((evidence as { impact: unknown }).impact, assess(changes, options.lock.policy.limits.max_diff_lines));
        assert.ok(choices.includes('hold'));
        mergerReviewed = true;
        return 'hold';
      }
      return choices[0]!;
    });
    const [r] = await runCrew(options);
    assert.ok(r?.impact);
    assert.equal(r.reason, churn ? 'REFUSED_BY_TRIAGE' : 'AGENT_DEFERRED');
    assert.equal(r.verdict, churn ? 'refused' : 'needs_human');
    assert.equal(mergerReviewed, !churn);
    assert.equal(calls.pulls, churn ? 0 : 1);
    assert.equal(calls.merges, 0);
  }
});

test('a failed refresh produces no invented impact and dry-run/non-dependency receipts stay compatible', async t => {
  const dependencyRun = fixture(t);
  dependencyRun.options.maxItems = 1;
  const changes = dependencyChanges();
  dependencyRun.services.docker.audit = async () => [dependency];
  dependencyRun.services.git.file = async (_, path) => changes.find(c => c.path === path)!.before!;
  dependencyRun.services.tirion.edit = async () => changes[0]!.after!;
  dependencyRun.services.docker.refresh = async () => { throw new Error('refresh failed'); };
  const [failed] = await runCrew(dependencyRun.options);
  assert.equal(failed?.impact, undefined);
  assert.equal(dependencyRun.calls.pulls, 0);
  const dry = fixture(t, 0);
  dry.services.docker.audit = async () => [dependency];
  dry.options.maxItems = 1;
  assert.equal((await runCrew(dry.options))[0]?.impact, undefined);
  const sonar = fixture(t);
  assert.equal((await runCrew(sonar.options))[0]?.impact, undefined);
});

test('escaped quotes and backslashes preserve object boundaries and decoded duplicates fail closed', () => {
  const changes = dependencyChanges();
  const original = changes[0]!;
  const before = JSON.stringify({ ...JSON.parse(original.before!), description: 'quoted " } \\\\ "' });
  assert.equal(assess([{ ...original, before }, changes[1]!]).inputs.manifestBefore, 'observed');
  const duplicate = '{"key\\"":1,"key\\u0022":2}';
  assert.equal(assess([{ ...original, before: duplicate }, changes[1]!]).inputs.manifestBefore, 'invalid');
});
