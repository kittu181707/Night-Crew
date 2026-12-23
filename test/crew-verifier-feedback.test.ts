import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { fixture, modelFor } from './crew-fixture.js';
import { runCrew } from '../src/crew/run.js';
import { verify } from '../src/crew/steps.js';
import { turn } from '../src/crew/decisions.js';
import { orchestrate, roles, type Role } from '../src/crew/omega.js';
import type { Context, Job, Options } from '../src/crew/contracts.js';
import { holdReasons } from '../src/crew/reasons.js';
import { Tirion, verifierCritiques, type VerifierFeedback } from '../src/adapters/tirion.js';
import { sonarItemId } from '../src/adapters/sonar.js';
import { counts, dependency, dependencyChanges, policy, shaA, shaB, sonar, source } from './policy-fixtures.js';

function job(): Job {
  return { receipt: { item: sonar, base: shaA, policyHash: 'hash', started: '',
    attempts: [{ n: 1, strategy: 'minimal' }], author: { id: 'fixer', role: 'fixer' },
    verifier: { id: 'verifier', role: 'verifier' } }, proposal: [source] };
}

function context(options: Options, active: Job): Context {
  return { ...options, state: { base: shaA, receipts: [], baseline: counts,
    usage: { prs: 0, merges: 0 }, active }, save() {}, record() {} };
}

function guardedFixture(t: TestContext) {
  const f = fixture(t);
  const item = { ...sonar, id: sonarItemId('feedback-test') };
  f.services.sonar.scout = async () => [item];
  f.services.sonar.finding = async (_, pr, head) => ({ status: 'fixed', itemId: item.id,
    rule: item.rule, component: f.options.lock.policy.target.sonar_project_key + ':' + item.path,
    pr, head, revisionBefore: head, revisionAfter: head, resolution: 'FIXED' });
  return f;
}

test('only an explicit pre-publication critique reaches the next Fixer decision and worker', async t => {
  const { options, services, remote, calls } = guardedFixture(t);
  const workerFeedback: (VerifierFeedback | undefined)[] = [];
  const decisionFeedback: unknown[] = [];
  services.tirion.edit = async (_policy, _item, _source, _n, _strategy, _observe, feedback) => {
    calls.fixes++;
    workerFeedback.push(feedback);
    return source.after!;
  };
  services.docker.test = async (_, head) => {
    assert.equal(remote.head, shaB, 'the real SHA must be published before any Docker suite');
    assert.ok(head === shaA || head === remote.head);
    calls.tests++;
    return counts;
  };
  let reviews = 0;
  options.model = modelFor((role, choices, evidence) => {
    if (role === 'fixer') decisionFeedback.push((evidence as { previousVerifierFeedback?: unknown }).previousVerifierFeedback);
    if (role === 'revision_reason') {
      assert.deepEqual(choices, verifierCritiques);
      assert.equal(calls.refs + calls.tests, 0);
      return 'BEHAVIOR_RISK';
    }
    return role === 'verifier' && reviews++ === 0 ? 'revise' : choices[0]!;
  });
  const [r] = await runCrew(options);
  const previous = { attempt: 1, reason: 'BEHAVIOR_RISK' };
  assert.deepEqual(workerFeedback, [undefined, previous]);
  assert.deepEqual(decisionFeedback, [undefined, previous]);
  assert.equal(r?.attempts.length, 2);
  assert.notEqual(r.attempts[0]?.strategy, r.attempts[1]?.strategy);
  assert.equal(r.decisions?.find(d => d.action === 'revise')?.reason, 'BEHAVIOR_RISK');
  assert.equal(r.verdict, 'pr_open');
  assert.equal(calls.refs, 1);
  assert.equal(calls.pulls, 1);
  assert.equal(calls.tests, 2);
  assert.equal(calls.merges, 0);
});

test('explicit revisions share the attempt budget and never publish or run tests', async t => {
  const { options, calls } = fixture(t);
  options.model = modelFor((role, choices) => role === 'verifier'
    ? choices.includes('revise') ? 'revise' : 'defer'
    : role === 'revision_reason' || role === 'hold_reason' ? 'SCOPE_UNCERTAIN' : choices[0]!);
  const [r] = await runCrew(options);
  assert.equal(r?.verdict, 'needs_human');
  assert.equal(r.attempts.length, options.lock.policy.limits.max_attempts_per_item);
  assert.equal(new Set(r.attempts.map(a => a.strategy)).size, r.attempts.length);
  assert.equal(calls.refs + calls.pulls + calls.merges + calls.tests, 0);
});

test('published baseline and candidate failures retain the original build and flaky retry semantics', async t => {
  for (const scope of ['baseline', 'candidate']) {
    for (const reason of ['BUILD_FAILED', 'TESTS_FAILED'] as const) {
      const { options, services, remote, calls } = fixture(t);
      const tested: string[] = [];
      services.docker.test = async (_, head) => {
        assert.equal(remote.head, shaB);
        tested.push(head);
        if (head === (scope === 'baseline' ? shaA : shaB)) throw new Error(reason);
        return counts;
      };
      const [r] = await runCrew(options);
      const failures = reason === 'TESTS_FAILED' ? 2 : 1;
      assert.deepEqual(tested, [...(scope === 'candidate' ? [shaA] : []), ...Array<string>(failures).fill(scope === 'baseline' ? shaA : shaB)]);
      assert.equal(r?.reason, reason);
      assert.equal(r.verdict, 'failed');
      assert.equal(r.attempts.length, 1);
      assert.equal(r.verifierFeedback, undefined);
      assert.equal(calls.fixes, 1);
      assert.equal(calls.refs, 1);
      assert.equal(calls.pulls + calls.merges, 0);
    }
  }
});

test('the new ref-creation crash point precedes ALL suites and resumes without revision or duplicate publication', async t => {
  const { options, services, calls } = guardedFixture(t);
  const publish = services.git.publish;
  services.git.publish = async (...args) => { await publish(...args); throw new Error('ref-created kill'); };
  await assert.rejects(runCrew(options), /ref-created kill/);
  assert.equal(calls.refs, 1);
  assert.equal(calls.tests, 0);
  services.git.publish = publish;
  const [r] = await runCrew(options);
  assert.equal(r?.verdict, 'pr_open');
  assert.equal(calls.refs, 1);
  assert.equal(calls.fixes, 1);
  assert.equal(calls.tests, 2);
});

test('revision is unavailable after preparation, publication, PR creation or promotion and outside Sonar', async t => {
  for (const cause of ['head', 'branch', 'pull', 'publishing', 'merged', 'promotion', 'dependency', 'budget']) {
    const { options, services, remote, calls } = fixture(t);
    const active = job();
    if (cause === 'head') active.receipt.head = shaB;
    if (cause === 'branch') remote.head = shaB;
    if (cause === 'pull') active.receipt.pr = 1;
    if (cause === 'publishing') active.publishing = true;
    if (cause === 'merged') active.receipt.merged = shaB;
    if (cause === 'promotion') options.promotions = [];
    if (cause === 'dependency') active.receipt.item = dependency;
    if (cause === 'budget') options.lock = { ...options.lock,
      policy: policy({ limits: { ...options.lock.policy.limits, max_attempts_per_item: 1 } }) };
    const ctx = context(options, active);
    if (cause !== 'branch') assert.equal((await turn(ctx, 'verifier')).choices.includes('revise'), false, cause);
    await verify(ctx, active, 'revise', 'BEHAVIOR_RISK');
    assert.equal(active.retry, undefined, cause);
    assert.equal(active.receipt.verifierFeedback, undefined, cause);
    assert.ok(active.receipt.verdict, cause);
    assert.equal(calls.fixes + calls.refs + calls.tests + calls.pulls + calls.merges, 0);
    // A saved published head still uses the ordinary build path, never a revision loop.
    if (cause === 'head') {
      delete active.receipt.verdict;
      delete active.receipt.reason;
      remote.head = shaB;
      services.docker.test = async () => { throw new Error('BUILD_FAILED'); };
      await verify(ctx, active, 'verify');
      assert.equal(active.receipt.reason, 'BUILD_FAILED');
      assert.equal(active.retry, undefined);
    }
  }
});

test('requesting revision cannot bypass deterministic policy or identity checks', async t => {
  for (const cause of ['suppression', 'blocked', 'identity', 'base']) {
    const { options, remote, calls } = fixture(t);
    const active = job();
    if (cause === 'suppression') active.proposal = [{ ...source, after: source.after + '// NOSONAR' }];
    if (cause === 'blocked') active.proposal = [{ ...source, path: '.github/ci.js' }];
    if (cause === 'identity') active.receipt.verifier = active.receipt.author!;
    if (cause === 'base') remote.base = shaB;
    const result = verify(context(options, active), active, 'revise', 'SCOPE_UNCERTAIN');
    if (cause === 'identity') await assert.rejects(result, /independent proposal/);
    else {
      await result;
      assert.equal(active.receipt.reason, cause === 'base' ? 'BASE_MOVED' : cause === 'blocked' ? 'BLOCKED_PATH' : 'SUPPRESSION_ADDED');
    }
    assert.equal(active.retry, undefined);
    assert.equal(calls.fixes + calls.refs + calls.tests + calls.pulls, 0);
  }
});

test('a saved explicit revision reuses its critique after an interrupted read', async t => {
  const { options, services, calls } = guardedFixture(t);
  const head = services.git.head;
  let killed = false;
  services.git.head = async (...args) => {
    if (calls.fixes && !killed) { killed = true; throw new Error('read interrupted'); }
    return head(...args);
  };
  let reviews = 0;
  let critiques = 0;
  options.model = modelFor((role, choices) => {
    if (role === 'revision_reason') { critiques++; return 'COMPATIBILITY_RISK'; }
    return role === 'verifier' && reviews++ === 0 ? 'revise' : choices[0]!;
  });
  await assert.rejects(runCrew(options), /read interrupted/);
  const [r] = await runCrew(options);
  assert.equal(r?.verdict, 'pr_open');
  assert.deepEqual(r.verifierFeedback, { attempt: 1, reason: 'COMPATIBILITY_RISK' });
  assert.equal(critiques, 1);
  assert.equal(calls.fixes, 2);
  assert.equal(calls.refs, 1);
});

test('every model hold/defer keeps a bounded reason and never retries', async t => {
  for (const heldRole of ['triage', 'fixer', 'verifier', 'merger']) {
    const { options, services, calls } = fixture(t, 2);
    if (heldRole === 'merger') {
      const changes = dependencyChanges();
      services.sonar.scout = async () => [];
      services.docker.audit = async () => [dependency];
      services.git.file = async (_, path) => changes.find(c => c.path === path)!.before!;
      services.tirion.edit = async () => { calls.fixes++; return changes[0]!.after!; };
      services.docker.refresh = async () => changes[1]!.after!;
      services.git.diff = async () => changes;
    }
    let reasons = 0;
    options.model = modelFor((role, choices) => {
      if (role === 'hold_reason') {
        reasons++;
        assert.deepEqual(choices, holdReasons);
        return 'BEHAVIOR_RISK';
      }
      return role === heldRole ? heldRole === 'merger' ? 'hold' : 'defer' : choices[0]!;
    });
    const [r] = await runCrew(options);
    assert.equal(r?.verdict, 'needs_human');
    assert.equal(r.reason, 'AGENT_DEFERRED');
    assert.deepEqual(r.hold, { role: heldRole, source: 'model', reason: 'BEHAVIOR_RISK' });
    assert.equal(r.decisions?.find(d => d.role === heldRole)?.reason, 'BEHAVIOR_RISK');
    assert.equal(reasons, 1);
    assert.equal(calls.merges, 0);
    assert.ok(r.attempts.length <= 1);
    if (heldRole !== 'merger') assert.equal(calls.refs + calls.pulls + calls.tests, 0);
  }
});

test('unavailable or invalid reason selection safely retains a hold, never revises or leaks diagnostics', async t => {
  for (const action of ['defer', 'revise']) {
    for (const invalid of ['throws', 'private explanation; tests passed']) {
      const { options, calls } = fixture(t);
      options.model = modelFor((role, choices) => {
        if (role === 'hold_reason' || role === 'revision_reason') {
          if (invalid === 'throws') throw new Error('private diagnostic');
          return invalid;
        }
        return role === 'verifier' ? action : choices[0]!;
      });
      const [r] = await runCrew(options);
      assert.equal(r?.reason, 'AGENT_DEFERRED');
      assert.equal(r.verdict, 'needs_human');
      assert.equal(r.hold?.reason, 'REASON_UNAVAILABLE');
      assert.equal(r.verifierFeedback, undefined);
      assert.equal(r.attempts.length, 1);
      assert.doesNotMatch(JSON.stringify(r), /private|tests passed/);
      assert.equal(calls.refs + calls.pulls + calls.merges + calls.tests, 0);
    }
  }
});

test('constrained holds have a structured unavailable reason without asking the model', async () => {
  const received: unknown[] = [];
  const handlers = Object.fromEntries(roles.map(role => [role,
    async (action: string, constrained: boolean, reason?: string) => {
      received.push({ action, constrained, reason });
    }])) as Record<Role, (action: string, constrained: boolean, reason?: string) => Promise<void>>;
  await orchestrate({ id: 'constrained-hold' }, handlers, () => {}, {
    model: { id: 'unused', supports: ['text'], async generate() { throw new Error('must not call model'); } },
    async turn() { return { instructions: 'Saved decision', choices: ['hold'], evidence: null }; },
  });
  assert.deepEqual(received, roles.map(() => ({ action: 'hold', constrained: true, reason: 'REASON_UNAVAILABLE' })));
});

test('S6861 triage and verifier see actual full source, proposed content and the rule meaning', async t => {
  const { options, services } = fixture(t);
  const before = 'export var setting = {};\n' + '// surrounding source\n'.repeat(25) + 'setting = createSetting();\n';
  const after = before.replace('export var', 'export let');
  const active = job();
  active.receipt.item = { ...sonar, rule: 'javascript:S6861', path: 'src/settings.js' };
  active.proposal = [{ path: 'src/settings.js', before, after }];
  options.lock = { ...options.lock, policy: policy({ classes: { ...options.lock.policy.classes,
    sonar_fixes: { ...options.lock.policy.classes.sonar_fixes, allowed_rules: ['javascript:S6861'] } } }) };
  services.git.file = async (base, path) => {
    assert.equal(base, shaA);
    assert.equal(path, 'src/settings.js');
    return before;
  };
  const ctx = context(options, active);
  const triage = (await turn(ctx, 'triage')).evidence as { source: string; ruleContext: string };
  const verifier = (await turn(ctx, 'verifier')).evidence as {
    changes: { context: string; proposed: string }[]; ruleContext: string;
  };
  assert.equal(triage.source, before);
  assert.equal(verifier.changes[0]?.context, before);
  assert.equal(verifier.changes[0]?.proposed, after);
  for (const description of [triage.ruleContext, verifier.ruleContext]) {
    assert.match(description, /exporting a mutable var binding/);
    assert.match(description, /const if the binding is never reassigned and semantics are preserved/);
  }
});

test('Verifier and Merger receive configured optional lockfile limits and requirement policy', async t => {
  for (const settings of [{}, { max_lockfile_diff_lines: 120, allow_locked_requirement_changes: true },
    { max_lockfile_diff_lines: 100, allow_locked_requirement_changes: false }]) {
    const { options } = fixture(t, 2);
    options.lock = { ...options.lock, policy: policy({ classes: { ...options.lock.policy.classes,
      dependency_bumps: { ...options.lock.policy.classes.dependency_bumps, ...settings } } }) };
    const active = job();
    active.receipt.item = dependency;
    active.proposal = dependencyChanges();
    const ctx = context(options, active);
    for (const role of ['verifier', 'merger'] as const) {
      if (role === 'merger') active.receipt.verdict = 'pr_open';
      const decision = await turn(ctx, role);
      if (role === 'verifier') assert.equal(decision.choices.includes('revise'), false);
      const evidence = decision.evidence as { policy: {
        limits: unknown; dependency_bumps: unknown; lockfileLimits: string; lockedRequirements: string;
      } };
      assert.deepEqual(evidence.policy.limits, options.lock.policy.limits);
      assert.deepEqual(evidence.policy.dependency_bumps, options.lock.policy.classes.dependency_bumps);
      assert.match(evidence.policy.lockfileLimits, /separately from the shared max_diff_lines/);
      assert.match(evidence.policy.lockedRequirements, /Absent or false/);
      assert.match(evidence.policy.lockedRequirements, /satisfying both old and new ranges/);
      assert.match(evidence.policy.lockedRequirements, /Transitive artifact churn.*remain forbidden/);
    }
  }
});

test('Tirion gets only a bounded critique and restores the original prompt exactly without feedback', async () => {
  const prompts: string[] = [];
  const worker = new Tirion('offline-mock', async command => {
    prompts.push(command.input!);
    return { code: 0, stdout: JSON.stringify({ schema_version: 1,
      outcome: { status: 'completed' }, tools: { calls: 0 }, final_text: source.after }) };
  });
  await worker.edit(policy(), sonar, source.before!, 2, 'Preserve behavior.', undefined,
    { attempt: 1, reason: 'BEHAVIOR_RISK' });
  assert.match(prompts[0]!, /Previous verifier critique: attempt 1 BEHAVIOR_RISK/);
  assert.match(prompts[0]!, /do not bypass validation/);
  await worker.edit(policy(), sonar, source.before!, 1, 'Preserve behavior.');
  const original = ['Return the complete edited lib.js as raw text.',
    'Fix javascript:S8786 at line 1 without changing behavior or adding suppressions. ' +
    'Keep all unrelated lines byte-identical, including comments and spacing. Preserve the final newline. ' +
    'Address super-linear regex backtracking at the flagged expression. Preserve match boundaries, captures and accepted inputs. Preserve older JavaScript runtime support. Avoid lookbehind, arbitrary caps, moving the match boundary or changing the consumed text. Consider the surrounding grammar and how its rules interact.',
    'Attempt 1', 'Preserve behavior.', 'Output only the file, with no code fences. Source follows:', source.before!].join('\n');
  assert.equal(prompts[1], original);
  await worker.edit(policy(), sonar, source.before!, 1, 'Preserve behavior.', undefined,
    { attempt: 1, reason: 'BEHAVIOR_RISK' });
  assert.equal(prompts[2], original, 'feedback from the same attempt is ignored without adding a blank line');
  await worker.edit(policy(), sonar, source.before!, 2, 'Preserve behavior.', undefined,
    { attempt: 1, reason: 'private diagnostic' } as unknown as VerifierFeedback);
  assert.doesNotMatch(prompts[3]!, /private|Previous verifier|Preserve behavior\.\n\n/);
});

test('the S6861 Tirion prompt explains the rule without prescribing a source patch', async () => {
  let prompt = '';
  const before = 'export var settings = {};\n';
  const worker = new Tirion('offline-mock', async command => {
    prompt = command.input!;
    return { code: 0, stdout: JSON.stringify({ schema_version: 1,
      outcome: { status: 'completed' }, tools: { calls: 0 }, final_text: 'export const settings = {};\n' }) };
  });
  const config = policy();
  const allowed = policy({ classes: { ...config.classes,
    sonar_fixes: { ...config.classes.sonar_fixes, allowed_rules: ['javascript:S6861'] } } });
  await worker.edit(allowed, { ...sonar, rule: 'javascript:S6861' }, before, 1, 'Preserve behavior.');
  assert.match(prompt, /exporting a mutable var binding/);
  assert.match(prompt, /Prefer const if the binding is never reassigned and semantics are preserved/);
  assert.match(prompt, /hoisting and initialization behavior/);
  assert.ok(prompt.endsWith(before));
  assert.doesNotMatch(prompt, /export const settings/);
});
