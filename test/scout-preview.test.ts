import assert from 'node:assert/strict';
import test from 'node:test';
import type { Context, Options } from '../src/crew/contracts.js';
import { turn } from '../src/crew/decisions.js';
import { roles } from '../src/crew/omega.js';
import { runCrew } from '../src/crew/run.js';
import { fixture, modelFor } from './crew-fixture.js';
import { dependency, shaA, shaB, sonar } from './policy-fixtures.js';

test('Scout preview statuses never change choice IDs, order, window or queue', async t => {
  const { options } = fixture(t);
  const queue = [dependency, { ...dependency, id: 'another-dependency' }, sonar];
  const ctx: Context = { ...options, scoutWindow: 2,
    state: { base: shaA, queue, receipts: [], usage: { prs: 0, merges: 0 } },
    save() {}, record() {} };
  const before = JSON.stringify(ctx.state);
  const plain = await turn(ctx, 'scout');
  const lookups: string[][] = [];
  const observed: Context = { ...ctx, scoutPreview: (base, id) => {
    lookups.push([base, id]);
    return base === shaA ? 'viable' : undefined;
  } };
  const preview = await turn(observed, 'scout');
  assert.deepEqual(preview.choices, plain.choices);
  assert.deepEqual(preview.choices, [dependency.id, sonar.id]);
  assert.deepEqual(preview.evidence, [
    { item: dependency, eligible: true, preview: 'viable' },
    { item: sonar, eligible: true },
  ]);
  assert.deepEqual(lookups, [[shaA, dependency.id]]);
  assert.match(preview.instructions, /real Tirion proposal and all policy/);
  assert.equal(JSON.stringify(ctx.state), before, 'Observations never enter checkpoint or receipt proof');

  ctx.state.base = shaB;
  assert.deepEqual((await turn(observed, 'scout')).evidence, plain.evidence);
  assert.deepEqual((await turn(observed, 'scout')).choices, plain.choices);
  ctx.state.queue = [];
  assert.deepEqual((await turn(observed, 'scout')).choices, ['empty']);
});

test('only Scout receives enum statuses, using the active receipt base', async t => {
  const { options } = fixture(t);
  const ctx: Context = { ...options,
    state: { base: shaB, receipts: [], usage: { prs: 0, merges: 0 }, active: {
      receipt: { item: dependency, base: shaA, policyHash: options.lock.hash,
        started: new Date().toISOString(), attempts: [] },
    } }, save() {}, record() {} };
  const plain = await turn(ctx, 'scout');
  for (const status of ['viable', 'refused', 'duplicate', 'unknown', 'errors'] as const) {
    const observed = await turn({ ...ctx, scoutPreview: (base, id) => {
      assert.equal(base, shaA);
      assert.equal(id, dependency.id);
      return status;
    } }, 'scout');
    assert.deepEqual(observed.choices, plain.choices);
    assert.deepEqual(observed.evidence, [{ item: dependency, eligible: true, preview: status }]);
  }
  const invalid = (() => 'SECRET diagnostic') as unknown as NonNullable<Options['scoutPreview']>;
  assert.deepEqual((await turn({ ...ctx, scoutPreview: invalid }, 'scout')).evidence, plain.evidence);
  for (const role of roles.filter(role => role !== 'scout')) {
    assert.deepEqual(await turn({ ...ctx, scoutPreview: () => {
      assert.fail('Preview lookup must be Scout-only');
    } }, role), await turn(ctx, role));
  }
});

test('a viable preview does not force the model selection or enter receipts', async t => {
  const selected: string[] = [];
  const choicesSeen: string[][] = [];
  for (const preview of [false, true]) {
    const { options, services } = fixture(t, 0);
    services.docker.audit = async () => [dependency];
    options.maxItems = 1;
    options.model = modelFor((role, choices) => {
      if (role !== 'scout') return choices[0]!;
      choicesSeen.push([...choices]);
      return sonar.id;
    });
    const observed: Options = { ...options, ...(preview ? {
      scoutPreview: (base: string, id: string) => base === shaA && id === dependency.id ? 'viable' as const : undefined,
    } : {}) };
    const [receipt] = await runCrew(observed);
    selected.push(receipt!.item.id);
    assert.equal(receipt!.verdict, 'read_only');
    assert.doesNotMatch(JSON.stringify(receipt), /scoutPreview|"preview"|viable/);
  }
  assert.deepEqual(choicesSeen[0], choicesSeen[1]);
  assert.deepEqual(selected, [sonar.id, sonar.id]);
});
