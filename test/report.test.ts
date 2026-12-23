import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, mkdtempSync, rmSync, cpSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseRunLog } from '../src/state/run-log.js';
import { summarize } from '../src/report/summary.js';
import { generate } from '../src/report/generate.js';
import { render } from '../src/report/render.js';
import { stylesheet } from '../src/report/page.js';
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
    cpSync(join('test', 'fixtures', 'runs',run), root, { recursive: true });
    const log = read(join('test', 'fixtures', 'runs', run + '.jsonl'));
    writeFileSync(root + '.jsonl', log);
    const result = read(generate(dir, run));
    assert.equal(result, read(join('test', 'fixtures', 'runs',run,'index.html')).replaceAll('\r\n','\n'));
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
  const events = parseRunLog(read('test/fixtures/runs/level-one.jsonl'));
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

test('overnight journal shows actual observations and rejects stale or damaged evidence', t => {
  const dir = mkdtempSync(join(tmpdir(), 'night-watch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = 'inventory-check';
  const root = join(dir, run);
  cpSync(join('test', 'fixtures', 'runs', run), root, { recursive: true });
  cpSync(join('test', 'fixtures', 'runs', run + '.jsonl'), root + '.jsonl');
  const journal = join(root, 'observe.jsonl');
  const sha = 'a'.repeat(40);
  const base = { sha, at: '2026-01-01T00:00:00Z', sonar: 0, outdated: 2 };
  const first = { ...base, gate: { head: sha, status: 'OK', newIssues: 0 } };
  const second = { ...base, at: '2026-01-01T00:05:00Z', gate: { head: sha, status: 'ERROR', newIssues: null } };
  const raw = [first, second, { ...base, sha: 'b'.repeat(40), sonar: null }].map(m => JSON.stringify(m)).join('\n');
  writeFileSync(journal, raw);
  const html = read(generate(dir, run));
  assert.match(html, /3 observations · 2 revisions · 1 gate failures · 2 partial samples/);
  assert.match(html, /<div class="samples" role="region" aria-label="Branch observations">/);
  assert.doesNotMatch(html, /<div class="samples"[^>]*tabindex/);
  for (const css of [stylesheet, read(join(dir, 'nightcrew.css')), read('runs/nightcrew.css')]) {
    assert.doesNotMatch(css, /\.samples\s*\{[^}]*(?:overflow|max-height)/);
    assert.doesNotMatch(css, /\.samples table\s*\{[^}]*min-width/);
  }
  const committed = read('runs/night-1798018200000/index.html');
  assert.match(committed, /<div class="samples" role="region" aria-label="Branch observations">/);
  assert.doesNotMatch(committed, /<div class="samples"[^>]*tabindex/);
  assert.match(html, /OK<\/td><td>0/);
  assert.match(html, /ERROR<\/td><td>Not recorded/);
  assert.equal(read(journal), raw);
  writeFileSync(journal, JSON.stringify({ ...first, sha: 'c'.repeat(40) }));
  assert.throws(() => generate(dir, run), /Observation revision mismatch/);
  writeFileSync(journal, raw + '\n{');
  assert.throws(() => generate(dir, run), SyntaxError);
});

test('observed reports accept unfinished receipts but reject unvalidated handover evidence', t => {
  const dir = mkdtempSync(join(tmpdir(), 'handover-validation-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = 'inventory-check';
  const root = join(dir, run);
  cpSync(join('test', 'fixtures', 'runs', run), root, { recursive: true });
  cpSync(join('test', 'fixtures', 'runs', run + '.jsonl'), root + '.jsonl');
  const sha = 'a'.repeat(40);
  writeFileSync(join(root, 'observe.jsonl'), JSON.stringify({ sha, at: '2026-01-01T00:00:00Z', sonar: null, outdated: null }));
  const file = join(root, readdirSync(root).find(f => f.startsWith('dep-') && f.endsWith('.json'))!);
  const data = JSON.parse(read(file)) as Record<string, unknown>;
  delete data.ended;
  delete data.verdict;
  writeFileSync(file, JSON.stringify(data));
  const html = read(generate(dir, run));
  assert.match(html, /Morning handover/);
  assert.match(html, /incomplete/);
  for (const invalid of [
    { reason: '<script>' }, { lockConflict: 'NOT_A_CONFLICT' },
    { gate: { head: sha, status: 'OK', newIssues: -1 } },
    { postMerge: { head: '../escape', status: 'OK', newIssues: 0 } },
  ]) {
    writeFileSync(file, JSON.stringify({ ...data, ...invalid }));
    assert.throws(() => generate(dir, run));
  }
});
