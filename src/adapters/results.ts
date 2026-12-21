import { stripVTControlCharacters } from 'node:util';
import type { TestCounts } from '../policy/check.js';

function invalid(): never { throw new Error('TESTS_FAILED'); }

function checked(total: number, passed: number, skipped: number, failed: number, assertions: number): TestCounts {
  if (![total, passed, skipped, failed, assertions].every(Number.isSafeInteger) || assertions <= 0
    || passed <= 0 || failed !== 0 || skipped < 0 || total !== passed + skipped) invalid();
  return { total, skipped, failed, assertions };
}

function parseNodeTAP(lines: string[], assertions: number) {
  const values = new Map<string, number>();
  for (const line of lines) {
    const match = /^[#ℹ] (tests|pass|fail|cancelled|skipped|todo) (\d+)$/.exec(line);
    if (!match) continue;
    if (values.has(match[1]!)) invalid();
    values.set(match[1]!, Number(match[2]));
  }
  if (values.get('cancelled') !== 0) invalid();
  return checked(values.get('tests')!, values.get('pass')!, values.get('skipped')! + values.get('todo')!,
    values.get('fail')!, assertions);
}

function parseMocha(lines: string[], assertions: number) {
  const values = new Map<string, number>();
  for (const line of lines) {
    const match = /^(\d+) (passing|pending|failing)(?: \([^)]*\))?$/.exec(line);
    if (!match) continue;
    if (values.has(match[2]!)) invalid();
    values.set(match[2]!, Number(match[1]));
  }
  const passed = values.get('passing')!;
  const skipped = values.get('pending') ?? 0;
  return checked(passed + skipped, passed, skipped, values.get('failing') ?? 0, assertions);
}

function parseSummary(line: string, assertions: number) {
  const jest = line.startsWith('Tests:');
  const text = line.slice(jest ? 6 : 5).trim();
  const tokens = text.replace(/ \((\d+)\)$/, '|$1 total').split(jest ? ',' : '|');
  const values = new Map<string, number>();
  for (const token of tokens) {
    const match = /^(\d+) (passed|skipped|todo|failed|total)$/.exec(token.trim());
    if (!match || values.has(match[2]!)) invalid();
    values.set(match[2]!, Number(match[1]));
  }
  return checked(values.get('total')!, values.get('passed')!, (values.get('skipped') ?? 0) + (values.get('todo') ?? 0),
    values.get('failed') ?? 0, assertions);
}

export function counts(output: string, assertions: number): TestCounts {
  const lines = stripVTControlCharacters(output).split('\n').map((line) => line.trim());
  const summaries = lines.filter((line) => /^(?:\d+ passing\b|[#ℹ] tests |Tests[: ])/u.test(line));
  if (summaries.length !== 1 || lines.some((line) => /^[1-9]\d* failing\b/.test(line))) invalid();
  const line = summaries[0]!;
  if (line.startsWith('Tests')) return parseSummary(line, assertions);
  return /^\d/.test(line) ? parseMocha(lines, assertions) : parseNodeTAP(lines, assertions);
}
