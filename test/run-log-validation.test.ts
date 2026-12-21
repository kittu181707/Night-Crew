import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AGENTS, EVENTS, REASONS, STAGES, parseRunLog } from '../src/state/run-log.js';

const valid = {
  timestamp: '2026-12-21T18:00:00.000Z',
  runId: 'night-001',
  agent: 'system',
  itemId: null,
  stage: 'run',
  event: 'started',
};
const line = (value: unknown): string => `${JSON.stringify(value)}\n`;

function rejects(value: unknown): void {
  assert.throws(() => parseRunLog(line(value)), {
    name: 'TypeError', message: 'Invalid run-log data',
  });
}

test('parser accepts empty logs, fixed enums and bounded optional fields', () => {
  assert.deepEqual(parseRunLog(''), []);
  assert.deepEqual(parseRunLog(line(valid)), [valid]);
  for (const agent of AGENTS) {
    for (const stage of STAGES) {
      for (const event of EVENTS) {
        const entry = { ...valid, agent, stage, event, itemId: 'item-1' };
        assert.deepEqual(parseRunLog(line(entry)), [entry]);
      }
    }
  }
  for (const reason of REASONS) {
    for (const attempt of [1, 2, 3]) {
      const entry = { ...valid, reason, attempt };
      assert.deepEqual(parseRunLog(line(entry)), [entry]);
    }
  }
});

test('runtime enum allowlists are immutable', () => {
  for (const choices of [AGENTS, STAGES, EVENTS, REASONS]) {
    assert.equal(Object.isFrozen(choices), true);
    assert.throws(() => Object.defineProperty(choices, '0', { value: 'unexpected' }), TypeError);
  }
  rejects({ ...valid, agent: 'unexpected' });
});

test('parser accepts versioned item IDs but never dotted or mixed run IDs', () => {
  for (const itemId of ['dep-lodash-4.17.20-to-4.17.21', 'item-1.2', 'a1.2.3']) {
    const entry = { ...valid, itemId };
    assert.deepEqual(parseRunLog(line(entry)), [entry]);
    rejects({ ...valid, runId: itemId });
  }
  assert.deepEqual(parseRunLog(line(valid) + line(valid)), [valid, valid]);
  assert.throws(() => parseRunLog(line(valid) + line({ ...valid, runId: 'night-002' })), TypeError);
});

test('parser rejects malformed lines and partial tails without repairing evidence', () => {
  for (const text of ['{}', '\n', '{\n', `${line(valid)}\n`, `${line(valid)}{`, `${JSON.stringify(valid)}\r\n`, `${' '.repeat(1025)}\n`]) {
    assert.throws(() => parseRunLog(text));
  }
  assert.throws(() => parseRunLog(null as unknown as string));
  for (const value of [null, [], true, 1, 'text', {}]) rejects(value);
});

test('required fields, enumerations, unknown fields and attempts fail closed', () => {
  for (const key of Object.keys(valid)) {
    const entry: Record<string, unknown> = { ...valid };
    delete entry[key];
    rejects(entry);
  }
  for (const key of ['agent', 'stage', 'event', 'reason']) {
    for (const value of ['unexpected', 'started\nforged', null, 1]) {
      rejects({ ...valid, [key]: value });
    }
  }
  for (const attempt of [0, 4, -1, 1.5, '1', null, true]) rejects({ ...valid, attempt });
  for (const key of ['message', 'token', 'authorization', 'stack', '__proto__']) {
    rejects({ ...valid, [key]: 'synthetic-sensitive-placeholder\nforged' });
  }
});

test('identifiers reject unsafe paths, device names and synthetic credential shapes', () => {
  const badIds = [
    '', '.', '..', '../escape', 'a/b', 'a\\b', 'C:drive', 'name.jsonl',
    'a b', 'a\nb', 'a\rb', 'a\0b', 'é', '-start', 'trailing.',
    'CON', 'nul', 'PRN', 'aux', 'COM1', 'lpt9', 'con-child', 'com1.2', 'a'.repeat(49),
    'item-.1', 'item-1.a', 'item-1..2', 'item-1.-2', 'a.1', 'a1.',
    `a${'1.'.repeat(24)}2`,
    'sk-synthetic-placeholder', 'ghp_synthetic_placeholder', 'ghp-placeholder',
    'github_pat_synthetic', 'github-pat-placeholder', 'glpat-placeholder', 'xoxb-placeholder',
    'AKIA0000000000000000', 'ASIA0000000000000000', 'bearer-placeholder',
    'a'.repeat(32), 'eyJsynthetic.payload.signature',
  ];
  for (const id of badIds) {
    rejects({ ...valid, runId: id });
    rejects({ ...valid, itemId: id });
  }
  for (const id of [null, 42, {}, []]) rejects({ ...valid, runId: id });
  for (const id of [42, {}, []]) rejects({ ...valid, itemId: id });
  for (const id of ['a', 'Night-001', 'constructor', 'night-'.repeat(8)]) {
    const entry = { ...valid, runId: id, itemId: id };
    assert.deepEqual(parseRunLog(line(entry)), [entry]);
  }
});

test('timestamps must be real canonical UTC instants', () => {
  for (const timestamp of [
    null, 123, 'invalid', '2026-12-21', '2026-12-21T18:00:00Z',
    '2026-12-21T18:00:00.000+00:00', '2026-02-30T18:00:00.000Z',
    '2026-13-21T18:00:00.000Z', '2026-12-21T25:00:00.000Z',
    '2026-12-21T18:00:00.000Z\n',
  ]) rejects({ ...valid, timestamp });
});
