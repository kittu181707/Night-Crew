import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentWorkflowCheckpoint } from '@future-agi/omega-core';
import { orchestrate, roles, type Role } from '../src/crew/omega.js';
import { firstChoice } from './crew-fixture.js';
import { Journal } from '../src/state/journal.js';

test('Omega persists each stage and runs only remaining tool scopes after a resume', async () => {
  const calls: Role[] = [];
  const snapshots: AgentWorkflowCheckpoint[] = [];
  const handlers = Object.fromEntries(roles.map((role) => [role, async () => { calls.push(role); }])) as Record<Role, () => Promise<void>>;
  const session = { model: firstChoice, async turn() { return { instructions: 'Choose', choices: ['work','hold'], evidence: {} }; } };
  const input = { id: 'restart' };
  await orchestrate(input, handlers, (snapshot) => snapshots.push(snapshot), session);
  assert.deepEqual([...calls], roles);
  for (const [index, role] of roles.entries()) {
    const checkpoint = snapshots.find((cp) => cp.nextNodeIds[0] === role);
    assert.ok(checkpoint);
    calls.length = 0;
    await orchestrate(input, handlers, () => {}, session, JSON.parse(JSON.stringify(checkpoint)));
    assert.deepEqual(calls, roles.slice(index));
  }
  const failure = new Error('verification interrupted');
  handlers.verifier = async () => { throw failure; };
  calls.length = 0;
  snapshots.length = 0;
  await assert.rejects(orchestrate(input, handlers, (snapshot) => snapshots.push(snapshot), session), failure);
  assert.deepEqual(calls, ['scout', 'triage', 'fixer']);
  assert.deepEqual(snapshots.at(-1)?.nextNodeIds, ['verifier']);
});

test('journal excludes concurrent writers, survives reopen and pins policy hash', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nightcrew-journal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => new Journal(dir, '../test', 'a'));
  const first = new Journal(dir, 'trial', 'a');
  assert.equal(first.load(), undefined);
  assert.throws(() => new Journal(dir, 'other', 'a'));
  first.save({ progress: 1 });
  first.snapshot('item', 'base', 'verifier', {});
  first.close();
  first.close();
  assert.throws(() => new Journal(dir, 'trial', 'b'), /Policy changed/);
  const next = new Journal(dir, 'trial', 'a');
  assert.deepEqual(next.load(), { progress: 1 });
  next.close();
});
