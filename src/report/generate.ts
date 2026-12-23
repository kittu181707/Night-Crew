import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Receipt } from '../crew/contracts.js';
import { parseRunLog, REASONS } from '../state/run-log.js';
import { key, receiptPage } from '../receipts/view.js';
import { stylesheet } from './page.js';
import { render } from './render.js';
import { summarize } from './summary.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const count = z.number().int().nonnegative();
const gate = z.object({ head: sha, status: z.enum(['OK','ERROR','NONE']), newIssues: count.nullable() });
const measurement = z.object({ sha, at: z.iso.datetime(), sonar: count.nullable(), outdated: count.nullable(),
  gate: gate.nullable().optional(),
}).refine(m => !m.gate || m.gate.head === m.sha, 'Observation revision mismatch');
const outcome = z.object({
  item: z.object({ id: z.string().regex(/^[a-z][a-z0-9.-]{0,47}$/i) }),
  base: sha, policyHash: z.string().regex(/^[a-f0-9]{64}$/),
  started: z.iso.datetime(), ended: z.iso.datetime().optional(), attempts: z.array(z.object({ n: count })),
  verdict: z.enum(['pr_open','needs_human','refused','failed','reverted','merged','read_only']).optional(),
  reason: z.enum(REASONS).optional(),
  lockConflict: z.enum(['DEPENDENCY_REQUIREMENTS_CHANGED','OTHER_PACKAGES_CHANGED','PACKAGE_METADATA_CHANGED','INVALID_LOCK_ENTRY']).optional(),
  head: sha.optional(), merged: sha.optional(), gate: gate.optional(), postMerge: gate.optional(),
});

function save(path: string, html: string) {
  writeFileSync(path + '.tmp', html, { flush: true });
  renameSync(path + '.tmp', path);
}

/** Read local evidence only. The same trusted runs directory is used by the crew. */
export function generateReport(directory: string, run: string) {
  if (!/^[a-z][a-z0-9-]{0,47}$/i.test(run)) throw new Error('Invalid run ID');
  const events = parseRunLog(readFileSync(join(directory, run + '.jsonl'), 'utf8'));
  if (!events.length || events.some((event) => event.runId !== run)) throw new Error('Mismatched log');
  const hash = events.find((e) => e.policyHash)?.policyHash;
  const dir = join(directory, run);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'measurements.json');
  const counts = existsSync(path) ? z.object({ runId: z.literal(run), before: measurement, after: measurement, notes: z.array(z.string()).optional() })
    .parse(JSON.parse(readFileSync(path, 'utf8'))) : undefined;
  const journal = join(dir, 'observe.jsonl');
  const rawJournal = existsSync(journal) ? readFileSync(journal, 'utf8').trimEnd() : '';
  const samples = rawJournal ? rawJournal.split(/\r?\n/)
    .map(line => measurement.parse(JSON.parse(line))) : [];
  const receipts: Receipt[] = [];
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.json') || file === 'measurements.json') continue;
    const raw: unknown = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    const data = outcome.parse(raw);
    const r = raw as Receipt;
    if (file !== key(r) + '.json' || (hash && data.policyHash !== hash) || !events.some((e) => e.itemId === data.item.id)) {
      throw new Error('Mismatched receipt');
    }
    receipts.push(r);
  }
  save(join(directory, 'nightcrew.css'), stylesheet);
  receipts.sort((a,b) => a.started.localeCompare(b.started));
  for (const r of receipts) save(join(dir, key(r) + '.html'), receiptPage(r, events));
  const index = join(dir, 'index.html');
  save(index, render(run, receipts, events, counts, samples));
  const { seen, merged, waiting, refused, failed, reverted, unfinished } = summarize(receipts, events);
  return { path: index, counts: { seen, merged, waiting, refused, failed, reverted, unfinished } };
}

/** Compatibility API for existing automatic report callers; never sends notifications. */
export function generate(directory: string, run: string) {
  return generateReport(directory, run).path;
}
