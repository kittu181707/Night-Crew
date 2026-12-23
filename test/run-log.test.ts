import assert from 'node:assert/strict';
import { linkSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openRunLog, parseRunLog } from '../src/state/run-log.js';
import type { RunEventInput } from '../src/state/run-log.js';

const input: RunEventInput = { agent: 'system', itemId: null, stage: 'run', event: 'started' };

function temporary(): { directory: string; cleanup: () => void } {
  const directory = mkdtempSync(join(tmpdir(), 'night-crew-test-'));
  return { directory, cleanup: () => rmSync(directory, { recursive: true, force: true }) };
}

test('writer assigns timestamps and run IDs, appends on reopen and isolates runs', (t) => {
  const { directory, cleanup } = temporary();
  t.after(cleanup);
  const runs = join(directory, 'logs');
  const path = join(runs, 'night-001.jsonl');
  const writer = openRunLog(runs, 'night-001');
  t.after(() => writer.close());
  const before = Date.now();
  const first = writer.append(input);
  assert.ok(Date.parse(first.timestamp) >= before);
  assert.ok(Date.parse(first.timestamp) <= Date.now());
  assert.equal(first.runId, 'night-001');
  assert.equal(first.timestamp, new Date(first.timestamp).toISOString());
  const original = readFileSync(path, 'utf8');
  assert.equal(original, `${JSON.stringify(first)}\n`);
  // Mutating a returned value cannot rewrite persisted evidence.
  first.event = 'failed';
  assert.equal(readFileSync(path, 'utf8'), original);
  writer.close();
  writer.close();
  assert.throws(() => writer.append(input), /not writable/);

  const reopened = openRunLog(runs, 'night-001');
  t.after(() => reopened.close());
  const secondInput: RunEventInput = {
    agent: 'fixer', itemId: 'dep-lodash-4.17.20-to-4.17.21', stage: 'fix', event: 'failed',
    attempt: 2, reason: 'TESTS_FAILED',
  };
  const second = reopened.append(secondInput);
  reopened.close();
  assert.equal(readFileSync(path, 'utf8'), original + `${JSON.stringify(second)}\n`);
  assert.deepEqual(parseRunLog(readFileSync(path, 'utf8')).map((entry) => entry.event), ['started', 'failed']);
  assert.equal(second.itemId, secondInput.itemId);
  const withItem = openRunLog(runs, 'night-001');
  t.after(() => withItem.close());
  withItem.close();
  assert.equal(parseRunLog(readFileSync(path, 'utf8'))[1]?.itemId, secondInput.itemId);

  const other = openRunLog(runs, 'night-002');
  t.after(() => other.close());
  other.append(input);
  other.close();
  assert.equal(parseRunLog(readFileSync(join(runs, 'night-002.jsonl'), 'utf8')).length, 1);
  assert.equal(parseRunLog(readFileSync(path, 'utf8')).length, 2);
});

test('finding reason is bounded and historical generic reasons remain unchanged', () => {
  for (const reason of ['FINDING_UNVERIFIED', 'GATE_FAILED'] as const) {
    const entry = { ...input, agent: 'verifier', stage: 'verify', event: 'needs_human',
      reason, timestamp: '2026-12-21T00:00:00.000Z', runId: 'trial' };
    const text = JSON.stringify(entry) + '\n';
    assert.equal(JSON.stringify(parseRunLog(text)[0]) + '\n', text);
  }
  const entry = { ...input, reason: 'FINDING_UNVERIFIED_EXTRA',
    timestamp: '2026-12-21T00:00:00.000Z', runId: 'trial' };
  assert.throws(() => parseRunLog(JSON.stringify(entry) + '\n'), /Invalid run-log data/);
});

test('untrusted input cannot add fields, accessors, prototypes or evidence text', (t) => {
  const { directory, cleanup } = temporary();
  t.after(cleanup);
  const writer = openRunLog(directory, 'night-001');
  t.after(() => writer.close());
  let accessed = false;
  const accessor = Object.defineProperty({ ...input }, 'agent', {
    enumerable: true,
    get() { accessed = true; return 'system'; },
  });
  const invalid: unknown[] = [
    null, [], Object.create(input), accessor,
    { ...input, [Symbol('hidden')]: 'synthetic-placeholder' },
    Object.defineProperty({ ...input }, 'reason', { value: 'TESTS_FAILED' }),
    { ...input, message: 'synthetic-sensitive-placeholder\nforged' },
    { ...input, timestamp: '2026-12-21T00:00:00.000Z' },
    { ...input, runId: 'other-run' },
    { ...input, attempt: undefined }, { ...input, reason: undefined },
    { ...input, attempt: 4 }, { ...input, itemId: '../escape' },
    { ...input, agent: 'system\nforged' },
  ];
  for (const value of invalid) {
    assert.throws(() => writer.append(value as RunEventInput), {
      name: 'TypeError', message: 'Invalid run-log data',
    });
  }
  assert.equal(accessed, false);
  assert.equal(readFileSync(join(directory, 'night-001.jsonl'), 'utf8'), '');
  const plain = Object.assign(Object.create(null) as RunEventInput, input);
  writer.append(plain);
  writer.close();
  const text = readFileSync(join(directory, 'night-001.jsonl'), 'utf8');
  assert.equal(text.includes('synthetic'), false);
  assert.equal(text.split('\n').length, 2);
  assert.deepEqual(Object.keys(parseRunLog(text)[0] ?? {}).sort(), [
    'agent', 'event', 'itemId', 'runId', 'stage', 'timestamp',
  ]);
});

test('restart rejects partial, malformed, foreign and invalid UTF8 logs unchanged', (t) => {
  const { directory, cleanup } = temporary();
  t.after(cleanup);
  const path = join(directory, 'night-001.jsonl');
  const writer = openRunLog(directory, 'night-001');
  const entry = writer.append(input);
  writer.close();
  const complete = `${JSON.stringify(entry)}\n`;
  const cases = [
    Buffer.from(complete.trimEnd()), Buffer.from(`${complete}{`), Buffer.from('not-json\n'),
    Buffer.from(`${JSON.stringify({ ...entry, runId: 'night-002' })}\n`),
    Buffer.from([0xff, 0x0a]), Buffer.from(`\ufeff${complete}`),
  ];
  for (const contents of cases) {
    writeFileSync(path, contents);
    assert.throws(() => openRunLog(directory, 'night-001'));
    assert.deepEqual(readFileSync(path), contents);
  }
  writeFileSync(path, '');
  const empty = openRunLog(directory, 'night-001');
  empty.append(input);
  empty.close();
  assert.equal(parseRunLog(readFileSync(path, 'utf8')).length, 1);
});

test('unsafe run IDs and non-file destinations fail before writing', (t) => {
  const { directory, cleanup } = temporary();
  t.after(cleanup);
  const absent = join(directory, 'not-created');
  for (const runId of ['../escape', 'CON', 'sk-placeholder', 'night\nforged', 'night-1.2']) {
    assert.throws(() => openRunLog(absent, runId), TypeError);
  }
  assert.throws(() => readFileSync(absent), { code: 'ENOENT' });
  mkdirSync(join(directory, 'night-001.jsonl'));
  assert.throws(() => openRunLog(directory, 'night-001'), TypeError);
  const file = join(directory, 'not-a-directory');
  writeFileSync(file, 'unchanged');
  assert.throws(() => openRunLog(file, 'night-001'));
  assert.equal(readFileSync(file, 'utf8'), 'unchanged');
});

test('existing hard-linked log is refused without writing to its empty target', (t) => {
  const { directory, cleanup } = temporary();
  t.after(cleanup);
  const target = join(directory, 'target.txt');
  const path = join(directory, 'night-001.jsonl');
  writeFileSync(target, '');
  linkSync(target, path);
  assert.throws(() => openRunLog(directory, 'night-001'), TypeError);
  assert.equal(readFileSync(target, 'utf8'), '');
  assert.equal(readFileSync(path, 'utf8'), '');
});

test('existing symlink log cannot redirect writes, including a dangling link', (t) => {
  const { directory, cleanup } = temporary();
  t.after(cleanup);
  const target = join(directory, 'target.txt');
  writeFileSync(target, 'unchanged');
  try {
    symlinkSync(target, join(directory, 'night-001.jsonl'), 'file');
    symlinkSync(join(directory, 'absent.txt'), join(directory, 'night-002.jsonl'), 'file');
  } catch (error) {
    if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
      t.skip('Windows requires symlink privileges for this filesystem test');
      return;
    }
    throw error;
  }
  assert.throws(() => openRunLog(directory, 'night-001'), TypeError);
  assert.throws(() => openRunLog(directory, 'night-002'), TypeError);
  assert.equal(readFileSync(target, 'utf8'), 'unchanged');
  assert.throws(() => readFileSync(join(directory, 'absent.txt')), { code: 'ENOENT' });
});
