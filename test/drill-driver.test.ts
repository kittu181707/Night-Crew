import assert from 'node:assert/strict';
import test from 'node:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generate } from '../src/report/generate.js';

// Include the JavaScript drill suite in the normal compiled test run.
// From dist/test/, resolve the source suite rather than a nonexistent dist/scripts/.
const suite = new URL('../../test/drill.test.js', import.meta.url);
await import(suite.href);

test('report generation ignores JSON drill pins without changing receipts', t => {
  const directory = mkdtempSync(join(tmpdir(), 'drill-report-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const run = 'level-one';
  cpSync(join('test', 'fixtures', 'runs', run), join(directory, run), { recursive: true });
  cpSync(join('test', 'fixtures', 'runs', run + '.jsonl'), join(directory, run + '.jsonl'));
  const before = readFileSync(generate(directory, run), 'utf8');
  const file = join(directory, run, 'drill-inputs.pin');
  const pins = { runId: run, policyHash: 'f'.repeat(64), base: 'a'.repeat(40) };
  writeFileSync(file, JSON.stringify(pins));
  assert.equal(readFileSync(generate(directory, run), 'utf8'), before);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), pins);
});
