import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, mkdtempSync, rmSync, cpSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseRunLog } from '../src/state/run-log.js';
import { summarize } from '../src/report/summary.js';
import { generate } from '../src/report/generate.js';
import { render } from '../src/report/render.js';
import { name, receiptPage } from '../src/receipts/view.js';
import { fixture } from './crew-fixture.js';
import { runCrew } from '../src/crew/run.js';
import type { Receipt } from '../src/crew/contracts.js';

const read = (path: string) => readFileSync(path, 'utf8');
test('rebuilds both historical runs and the measured run without touching raw evidence', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'reports-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const run of ['level-one','level-one-b','inventory-check']) {
    const root = join(dir, run);
    cpSync(join('runs',run), root, { recursive: true });
    const log = read(join('runs', run + '.jsonl'));
    writeFileSync(root + '.jsonl', log);
    const result = read(generate(dir, run));
    assert.equal(result, read(join('runs',run,'index.html')).replaceAll('\r\n','\n'));
    assert.equal(read(root + '.jsonl'), log);
    assert.ok(result.indexOf('What went wrong') < result.indexOf('Merged changes'));
    assert.ok(!result.includes('<script'));
    assert.ok(!result.includes('unsafe-inline') && !result.includes(' style='));
    assert.match(read(join(dir,'nightcrew.css')), /duration-100/);
    if (run === 'level-one') assert.match(result, /Resume point · fix/);
    if (run === 'inventory-check') assert.match(result, /202<\/td><td>202/);
    const file = join(root, readdirSync(root).find((f) => f.startsWith('dep-') && f.endsWith('.json'))!);
    const data = JSON.parse(read(file));
    data.item.id = 'wrong';
    writeFileSync(file, JSON.stringify(data));
    assert.throws(() => generate(dir, run), /Mismatched receipt/);
  }
  assert.throws(() => generate(dir, '../escape'));
  writeFileSync(join(dir, 'wrong.jsonl'), read(join(dir, 'level-one.jsonl')));
  assert.throws(() => generate(dir, 'wrong'), /Mismatched log/);
});

test('log gaps are visible and a resume never invents a stop time', () => {
  const events = parseRunLog(read('runs/level-one.jsonl'));
  const s = summarize([], events);
  assert.equal(s.resumes.length, 1);
  assert.equal(events[s.resumes[0]!.line - 1]?.event, 'resumed');
  assert.equal(s.end, undefined);
  assert.equal(s.durationMs, undefined);
  assert.equal(s.unfinished, 2);
  assert.match(render('aborted', [], events), /Run incomplete/);
});

test('escapes hostile data, rejects unsafe links and counts the last disposition per item', () => {
  const base = { item: { id: 'trial', class: 'docs_drift' }, base: 'a'.repeat(40), attempts: [], policyHash: 'f'.repeat(64),
    url: 'javascript:alert(1)', started: '<script>', ended: 'later', verdict: 'failed' } as Receipt;
  assert.equal(name(base),'trial');
  const html = receiptPage(base, []);
  assert.ok(!html.includes('javascript:') && !html.includes('<script>'));
  assert.match(html,/&lt;script&gt;/);
  const summary = summarize([base,{ ...base, verdict:'merged' }], []);
  assert.equal(summary.seen, 1);
  assert.equal(summary.failed, 0);
  assert.equal(summary.merged, 1);
});

test('automatic rendering includes actual measurements and safe partial results', async (t) => {
  const { options, services } = fixture(t);
  let samples = 0;
  services.measure = async (sha) => ({ sha, at: new Date().toISOString(), sonar: null, outdated: ++samples });
  const [r] = await runCrew(options);
  const page = read(join(options.directory,'trial','index.html'));
  assert.match(page, /Not recorded/);
  assert.match(page, /1<\/td><td>2/);
  assert.ok(r);
  delete r.ended;
  assert.match(render('partial', [r], []), /in progress/);
  await runCrew(options);
  assert.equal(samples, 2);
});
