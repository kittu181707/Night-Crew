import assert from 'node:assert/strict';
import test from 'node:test';
import { dependencyFixture, fixture, modelFor } from './crew-fixture.js';
import { runCrew } from '../src/crew/run.js';
import { dependency, sonar } from './policy-fixtures.js';
import { roles } from '../src/crew/omega.js';
import { createModel, type ModelRoute } from '../src/crew/models.js';
import { receiptPage } from '../src/receipts/view.js';

test('all six agents make independent choices including an enforceable merge hold', async (t) => {
  const { options, services, calls } = dependencyFixture(t);
  options.maxItems = 1;
  services.docker.audit = async () => [dependency, { ...dependency, id: 'another' }];
  const callbacks: string[] = [];
  const desired: Record<string, string> = { scout:'another', fixer:'context', merger:'hold', reporter:'risk' };
  options.model = modelFor((role, choices, evidence) => {
    if (role === 'hold_reason') {
      assert.equal((evidence as { role: string }).role, 'merger');
      return choices[0]!;
    }
    callbacks.push(role);
    assert.doesNotMatch(JSON.stringify(evidence), /"proposal"|"policyHash"|"apiKey"/);
    if (role === 'verifier') assert.match(JSON.stringify(evidence), /"edits"/);
    return desired[role] ?? choices[0]!;
  });
  const receipts = await runCrew(options);
  assert.deepEqual(callbacks, roles);
  assert.equal(receipts.length, 1);
  const r = receipts[0]!;
  assert.equal(r.item.id, 'another');
  assert.equal(r.verdict, 'needs_human');
  assert.equal(r.reason, 'AGENT_DEFERRED');
  assert.match(r.attempts[0]!.strategy, /context-aware/);
  assert.equal(calls.pulls, 1);
  assert.equal(calls.merges, 0);
  assert.equal(r.decisions?.filter((d) => d.source === 'model').length, 6);
  assert.equal(r.hold?.role, 'merger');
  assert.ok(r.hold?.reason);
  assert.match(receiptPage(r, []), /hold/);
});

test('triage, fixer and verifier can withhold publication, and unknown actions abort', async (t) => {
  for (const agent of ['triage', 'fixer', 'verifier', 'invalid']) {
    const { options, calls } = fixture(t);
    options.model = modelFor((role, choices) => {
      if (role === 'hold_reason') return choices[0]!;
      if (agent === 'invalid') return 'merge';
      return role === agent ? 'defer' : choices[0]!;
    });
    if (agent === 'invalid') await assert.rejects(runCrew(options));
    else assert.equal((await runCrew(options))[0]?.verdict, 'needs_human');
    assert.equal(calls.fixes, agent === 'verifier' ? 1 : 0);
    assert.equal(calls.refs + calls.pulls + calls.merges, 0);
  }
});

test('missing or nonzero post-merge measurement never counts as a clean main branch', async (t) => {
  for (const measured of [null, 4]) {
    const { services, options, calls } = dependencyFixture(t);
    services.sonar.gate = async (target, head) => ({ head, status:'OK', newIssues: target === 'main' ? measured : 0 });
    const [result] = await runCrew(options);
    assert.equal(result?.verdict, 'needs_human');
    assert.equal(result?.postMerge?.newIssues, measured);
    assert.equal(calls.reverts, 0);
  }
});

test('provider routes carry instructions, respect fallback order and never expose secrets to other endpoints', async (t) => {
  const { options, calls } = fixture(t);
  const primary: ModelRoute = { provider:'gemini', model:'example', apiKey:'primary' };
  const backup: ModelRoute = { provider:'groq', model:'gpt-oss-example', apiKey:'secondary' };
  assert.throws(() => createModel([]));
  assert.throws(() => createModel([{...primary, apiKey:''}]));
  assert.throws(() => createModel([{...primary, model:''}]));
  const urls: string[] = [];
  options.model = createModel([primary, backup], async (url, init) => {
    const host = new URL(String(url)).host;
    urls.push(host);
    assert.equal(init?.redirect,'error');
    const data = JSON.parse(String(init.body));
    assert.equal(data.messages[0].role, 'system');
    assert.match(data.messages[0].content, /Select exactly one/);
    assert.doesNotMatch(String(init.body), /primary|secondary/);
    if (host === 'generativelanguage.googleapis.com') {
      return Response.json({error:{message:'rate limit',code:429}}, {status:429});
    }
    const content = JSON.parse(data.messages.at(-1).content).allowedActions[0];
    return Response.json({ id:'test', model:backup.model, choices:[{index:0,message:{role:'assistant',content},finish_reason:'stop'}] });
  });
  await runCrew(options);
  assert.deepEqual(urls.slice(0,2), ['generativelanguage.googleapis.com','api.groq.com']);
  assert.equal(calls.pulls, 1);
});

test('unavailable model and invalid run bounds fail closed', async (t) => {
  const { options, calls } = fixture(t);
  await assert.rejects(runCrew({...options, maxItems:0}));
  options.model = modelFor(() => { throw new Error('private provider error'); });
  await assert.rejects(runCrew(options), /Omega stage failed/);
  assert.equal(calls.refs, 0);
});

test('a reporter outage resumes without replaying the completed merge', async (t) => {
  const { options, calls } = dependencyFixture(t);
  options.model = modelFor((role, choices) => {
    if (role === 'reporter') throw new Error('private');
    return choices[0]!;
  });
  options.maxItems = 1;
  await assert.rejects(runCrew(options), /Omega stage failed/);
  assert.equal(calls.merges, 1);
  const before = { ...calls };
  const requested: string[] = [];
  options.model = modelFor((role, choices) => {
    requested.push(role);
    return choices[0]!;
  });
  const [r] = await runCrew(options);
  assert.equal(r?.verdict, 'merged');
  assert.deepEqual(calls, before);
  assert.deepEqual(requested, ['reporter']);
  assert.deepEqual(r.decisions?.map(d => d.role), roles);
  assert.equal(r.decisions?.[0]?.source, 'constraint');
});

test('Scout can select a Sonar finding even when dependencies fill the window', async (t) => {
  const { options, services, calls } = fixture(t, 0);
  services.docker.audit = async () => Array.from({ length: 20 }, (_, n) => ({
    ...dependency, id: 'dep-' + n,
  }));
  options.scoutWindow = 2;
  options.maxItems = 1;
  options.model = modelFor((role, choices) => {
    if (role !== 'scout') return choices[0]!;
    assert.equal(choices.length, 2);
    assert.ok(choices.includes(sonar.id));
    return sonar.id;
  });
  const [result] = await runCrew(options);
  assert.equal(result?.item.id, sonar.id);
  assert.equal(result.verdict, 'read_only');
  assert.equal(calls.refs + calls.pulls + calls.merges, 0);
});
