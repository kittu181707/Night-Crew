import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Scripts stay outside tsc output. All report/notification calls below are mocked.
const { finishShift } = await import(new URL('../../scripts/finish-shift.js', import.meta.url).href);
const enabled = { NIGHTCREW_NOTIFY: '1', NIGHTCREW_WEBHOOK_URL: 'https://example.invalid/SECRET' };
function setup(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'finish-shift-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const counts = { seen: 3, merged: 1, refused: 1, failed: 1 };
  const calls: string[] = [];
  const options = {
    directory,
    async generate(root: string, id: string) {
      calls.push('report');
      assert.equal(root, directory);
      assert.equal(id, 'trial');
      mkdirSync(join(root, id), { recursive: true });
      // Receipt readers reject unrelated JSON. Marker must never enter this directory.
      assert.deepEqual(readdirSync(join(root, id)), []);
      return { path: join(root, id, 'index.html'), counts };
    },
    async send(value: object, settings: object) {
      calls.push('notify');
      assert.equal(value, counts);
      assert.deepEqual(settings, { enabled: true, url: enabled.NIGHTCREW_WEBHOOK_URL });
      assert.equal(readFileSync(join(directory, 'trial.notify-claimed'), 'utf8'), 'claimed\n');
      return { status: 'sent' };
    },
  };
  return { directory, counts, calls, options };
}

test('generates exactly once before notifying with counts only and a durable external claim', async t => {
  const { directory, calls, options } = setup(t);
  const result = await finishShift('trial', enabled, options);
  assert.deepEqual(result, { status: 'NOTIFICATION_ATTEMPTED' });
  assert.deepEqual(calls, ['report', 'notify']);
  assert.deepEqual(readdirSync(directory).sort(), ['trial', 'trial.notify-claimed']);
  assert.deepEqual(readdirSync(join(directory, 'trial')), []);
});

test('notification requires the exact opt-in AND a supplied nonblank URL', async t => {
  const { calls, directory, options } = setup(t);
  for (const env of [{}, { NIGHTCREW_NOTIFY: '1' }, { NIGHTCREW_NOTIFY: '1', NIGHTCREW_WEBHOOK_URL: '' },
    { NIGHTCREW_NOTIFY: '1', NIGHTCREW_WEBHOOK_URL: '  ' }, { NIGHTCREW_WEBHOOK_URL: enabled.NIGHTCREW_WEBHOOK_URL },
    ...['0', 'true', 'yes', ' 1', '1 '].map(NIGHTCREW_NOTIFY => ({ ...enabled, NIGHTCREW_NOTIFY }))]) {
    assert.deepEqual(await finishShift('trial', env, options), { status: 'REPORT_READY' });
  }
  assert.ok(calls.length > 0 && calls.every(call => call === 'report'));
  assert.ok(!existsSync(join(directory, 'trial.notify-claimed')));
  assert.deepEqual(await finishShift('trial', enabled, options), { status: 'NOTIFICATION_ATTEMPTED' });
  assert.equal(calls.filter((call: string) => call === 'notify').length, 1);
});

test('concurrent completions and later regeneration never deliver twice', async t => {
  const { calls, options } = setup(t);
  const results = await Promise.all(Array.from({ length: 8 }, () => finishShift('trial', enabled, options)));
  assert.equal(results.filter(result => result.status === 'NOTIFICATION_ATTEMPTED').length, 1);
  assert.equal(results.filter(result => result.status === 'NOTIFICATION_ALREADY_CLAIMED').length, 7);
  assert.deepEqual(await finishShift('trial', enabled, options), { status: 'NOTIFICATION_ALREADY_CLAIMED' });
  assert.equal(calls.filter(call => call === 'report').length, 9);
  assert.equal(calls.filter(call => call === 'notify').length, 1);
});

test('an on-disk claim from an earlier process suppresses delivery, not report generation', async t => {
  const { directory, calls, options } = setup(t);
  // Empty file models a process killed immediately after wx creation.
  writeFileSync(join(directory, 'trial.notify-claimed'), '', { flag: 'wx' });
  assert.deepEqual(await finishShift('trial', enabled, options), { status: 'NOTIFICATION_ALREADY_CLAIMED' });
  assert.deepEqual(calls, ['report']);
});

test('notification errors never escape, leak details or permit retry delivery', async t => {
  for (const error of [new Error('SECRET token and response body'), 'SECRET', null, { status: 'SECRET' }]) {
    const { options, calls } = setup(t);
    options.send = async () => { calls.push('notify'); throw error; };
    assert.deepEqual(await finishShift('trial', enabled, options), { status: 'NOTIFICATION_FAILED' });
    assert.deepEqual(await finishShift('trial', enabled, options), { status: 'NOTIFICATION_ALREADY_CLAIMED' });
    assert.deepEqual(calls, ['report', 'notify', 'report']);
  }
});

test('helper response fields are never echoed as trusted status or diagnostic text', async t => {
  const { options } = setup(t);
  options.send = async () => ({ status: 'SECRET webhook body' });
  assert.deepEqual(await finishShift('trial', enabled, options), { status: 'NOTIFICATION_ATTEMPTED' });
});

test('report failures produce safe status without claiming or sending; later generation may retry', async t => {
  const { directory, options, calls } = setup(t);
  const generate = options.generate;
  options.generate = async () => { throw new Error('SECRET report error'); };
  assert.deepEqual(await finishShift('trial', enabled, options), { status: 'REPORT_FAILED' });
  assert.deepEqual(calls, []);
  assert.ok(!existsSync(join(directory, 'trial.notify-claimed')));
  options.generate = generate;
  assert.deepEqual(await finishShift('trial', enabled, options), { status: 'NOTIFICATION_ATTEMPTED' });
});

test('marker filesystem failures fail closed without failing a completed run', async t => {
  const { directory, options, counts, calls } = setup(t);
  const file = join(directory, 'not-a-directory');
  writeFileSync(file, 'occupied');
  options.directory = file;
  options.generate = async () => ({ path: 'index.html', counts });
  assert.deepEqual(await finishShift('trial', enabled, options), { status: 'NOTIFICATION_MARKER_FAILED' });
  assert.deepEqual(calls, []);
});

test('invalid run IDs never reach the report helper or marker path', async t => {
  const { options, calls } = setup(t);
  for (const id of ['../escape', '', 'a/b', 'a\\b', 'x'.repeat(49), null, 42]) {
    assert.deepEqual(await finishShift(id, enabled, options), { status: 'INVALID_RUN_ID' });
  }
  assert.deepEqual(calls, []);
});

test('claims are scoped to a run, not a destination URL or a process', async t => {
  const { directory, counts, options, calls } = setup(t);
  options.generate = async () => ({ path: 'index.html', counts });
  options.send = async () => { calls.push('notify'); return { status: 'sent' }; };
  for (const id of ['first', 'second']) {
    assert.deepEqual(await finishShift(id, enabled, options), { status: 'NOTIFICATION_ATTEMPTED' });
    assert.ok(existsSync(join(directory, id + '.notify-claimed')));
    assert.deepEqual(await finishShift(id, { ...enabled, NIGHTCREW_WEBHOOK_URL: 'https://example.invalid/other' }, options),
      { status: 'NOTIFICATION_ALREADY_CLAIMED' });
  }
  assert.deepEqual(calls, ['notify', 'notify']);
});

test('nightly finishes only after successful maintenance and preserves pinned dispatch/probe checks', () => {
  const source = readFileSync(new URL('../../scripts/nightly.js', import.meta.url), 'utf8');
  const dispatch = source.slice(source.indexOf('await dispatchNight'));
  const maintenance = dispatch.indexOf('await runMaintenance');
  const finish = dispatch.indexOf('await finishShift(runId, env)');
  assert.ok(maintenance > 0 && finish > maintenance);
  assert.equal(source.match(/await finishShift\(/g)?.length, 1);
  assert.ok(dispatch.includes('head !== pinnedHead'));
  assert.ok(dispatch.includes('await git.base() !== pinnedHead'));
  assert.ok(dispatch.includes('verifyGate(head, await sonar.gate'));
  assert.ok(dispatch.lastIndexOf('requireFreshProbe') < maintenance);
  assert.ok(!dispatch.slice(maintenance, finish).includes('catch'));
  assert.ok(!dispatch.includes('finally'));
  assert.ok(source.includes("import { finishShift } from './finish-shift.js'"));
});

test('nightly runs baseline before capped previews within the shared Docker budget', () => {
  const source = readFileSync(new URL('../../scripts/nightly.js', import.meta.url), 'utf8');
  assert.ok(source.indexOf('await docker.test(') < source.indexOf('await dependencyPreviews('));
  assert.ok(source.includes('deadline:Math.min(deadline, Date.now() + 6 * 60 * 1000)'));
  assert.ok(source.includes('Date.now() + 30 * 60 * 1000'));
  assert.ok(source.includes('new Sandbox(budgetRunner(run, deadline))'));
  assert.ok(source.includes('new Sandbox(budgetRunner(run, until))'));
  assert.ok(source.includes("stage('budget', 'PREFLIGHT_TIMEOUT')"));
});

test('nightly failure diagnostics use bounded stage and reason codes, not caught error fields', () => {
  const source = readFileSync(new URL('../../scripts/nightly.js', import.meta.url), 'utf8');
  const catchBody = source.slice(source.indexOf('await main().catch'));
  assert.ok(catchBody.includes('...diagnostic'));
  assert.ok(!/error|stack|message|diagnostics/.test(catchBody));
  const stages = [...source.matchAll(/stage\('([a-z_]+)', '([A-Z_]+)'\)/g)];
  for (const name of ['host', 'baseline', 'baseline_retry', 'probe', 'gate', 'dispatch_base', 'dispatch_gate']) {
    assert.ok(stages.some(match => match[1] === name), name);
  }
  const helper = readFileSync(new URL('../../scripts/finish-shift.js', import.meta.url), 'utf8');
  assert.ok(helper.includes("import { generateReport } from '../dist/src/report/generate.js'"));
  assert.ok(helper.includes("import { notify } from './notify.js'"));
  assert.ok(helper.includes("directory = 'runs'"));
  assert.ok(!helper.includes('console.') && !helper.includes('process.stderr'));
});
