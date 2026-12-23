import test from 'node:test';
import assert from 'node:assert/strict';
import { Tirion, WorkerFailure } from '../src/adapters/tirion.js';
import { dependency, dependencyChanges, policy, sonar } from './policy-fixtures.js';

const reply = (text: string) => ({ code: 0, stdout: JSON.stringify({ schema_version: 1,
  outcome: { status: 'completed' }, tools: { calls: 0 }, final_text: text }) });
const edit = (source: string, text: string) => new Tirion('worker', async () => reply(text))
  .edit(policy(), sonar, source, 1, 'Minimal');

test('Sonar accept restores only missing exact boundary line breaks', async () => {
  const cases = [
    ['\nold\n', 'new\n', '\nnew\n'],
    ['old\n\n', 'new', 'new\n\n'],
    ['\n\nold\n\n\n', '\nnew\n', '\n\nnew\n\n\n'],
    ['\r\n\r\nold\r\n\r\n', 'new', '\r\n\r\nnew\r\n\r\n'],
    ['\r\n\nold\n\r\n', '\nnew\n', '\r\n\nnew\n\r\n'],
    ['\rold\r', 'new', '\rnew\r'],
    ['\nold\n', '\nnew\n', '\nnew\n'],
    ['old', 'new', 'new'],
  ];
  for (const [source, text, expected] of cases) assert.equal(await edit(source!, text!), expected);
});

test('boundary preservation never removes or rewrites adversarial proposal content', async () => {
  const cases = [
    ['\nold\n', 'EXTRA\nnew\nEXTRA', '\nEXTRA\nnew\nEXTRA\n'],
    ['\nold\n', '\n\nnew\n\n', '\n\nnew\n\n'],
    ['old', '\nnew\n', '\nnew\n'],
    ['\nold\n', '```js\nnew\n```', '\n```js\nnew\n```\n'],
    ['\nold\n', '  new  ', '\n  new  \n'],
    ['\nold\n', 'new\n\nUNRELATED_EDIT', '\nnew\n\nUNRELATED_EDIT\n'],
    ['\r\n\r\nold\r\n\r\n', '\nnew\n', '\nnew\n'],
    ['\n\nold\n\n', '\r\nnew\r\n', '\r\nnew\r\n'],
    ['\nold\n', 'new\r\ninterior\n', '\nnew\r\ninterior\n'],
    [' \nold\n \n', 'new', 'new\n'],
    ['\n\n', 'new', 'new'],
  ];
  for (const [source, text, expected] of cases) assert.equal(await edit(source!, text!), expected);
});

test('restored boundary-only changes are NO_CHANGE, without retries', async () => {
  for (const [source, text] of [
    ['\nold\n', 'old'], ['\n\nold\n\n', '\nold\n'],
    ['\r\nold\r\n', 'old'], ['old', 'old'],
  ]) {
    let calls = 0;
    const worker = new Tirion('worker', async () => { calls++; return reply(text!); });
    await assert.rejects(worker.edit(policy(), sonar, source!, 1, 'Minimal'), (error: unknown) => {
      assert.ok(error instanceof WorkerFailure);
      assert.equal(error.code, 'NO_CHANGE');
      return true;
    });
    assert.equal(calls, 1);
  }
});

test('nonempty extra lines remain edits even when the original body is unchanged', async () => {
  assert.equal(await edit('\nold\n', 'EXTRA\nold\nEXTRA'), '\nEXTRA\nold\nEXTRA\n');
  assert.equal(await edit('\nold\n', 'old\nextra'), '\nold\nextra\n');
});

test('dependency acceptance remains independent of source boundary restoration', async () => {
  const change = dependencyChanges()[0]!;
  const worker = new Tirion('worker', async () => reply('\n{"library":"^1.2.4"}\r\n'));
  assert.equal(await worker.edit(policy(), dependency, change.before!, 1, 'Minimal'), change.after);
});
