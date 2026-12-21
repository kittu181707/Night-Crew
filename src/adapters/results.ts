import { stripVTControlCharacters } from 'node:util';
import type { TestCounts } from '../policy/check.js';

export interface FailureDetail { testName?: string; name: string; message: string }
export interface TestDiagnostics {
  stdout: { summaries: string[]; failure?: FailureDetail };
  stderr: { summaries: string[]; failure?: FailureDetail };
}

function title(lines: string[]) {
  const index = lines.findIndex(line => /^1\) /.test(line));
  if (index < 0) return;
  const parts = lines.slice(index, index + 6);
  const end = parts.findIndex(line => line.endsWith(':'));
  if (end < 0) return;
  const testName = parts.slice(0, end + 1).join(' ').slice(3, -1);
  if (testName.length <= 180 && /^[\w .()-]+$/.test(testName) &&
    !/(token|secret|password|api.key|[a-z0-9_]{24})/i.test(testName)) return testName;
}

// Never copy arbitrary target output into durable evidence. Only recognized numeric
// summaries, bounded test names and error templates survive; string operands, paths, stacks and unknown
// messages (which may contain credentials) are deliberately omitted.
export function diagnostics(stdout: string, stderr = ''): TestDiagnostics {
  const stream = (text: string) => {
    const lines = stripVTControlCharacters(text.slice(-32768)).split(/\r?\n/).map(line => line.trim());
    const summaries = lines.filter(line => /^(?:\d+ (?:passing|pending|failing)(?: \([\d.ms ]+\))?|[#ℹ] (?:tests|pass|fail|cancelled|skipped|todo) \d+)$/.test(line)).slice(0, 8);
    const match = lines.map(line => /^(?:Uncaught )?(Error|TypeError|RangeError|ReferenceError|SyntaxError|AssertionError)(?: \[ERR_[A-Z_]+\])?:(.*)$/.exec(line)).find(Boolean);
    if (!match) return { summaries };
    const raw = match[2]!.trimStart();
    const timeout = /^Timeout of (\d{1,9})ms exceeded\./.exec(raw);
    const assertion = /^(?:expected|Expected) [-+\d.e]+ to (?:equal|be|be strictly equal to) [-+\d.e]+[.!]?$/.test(raw);
    const timing = /^highlighting \d{1,12} bytes took \d{1,9}ms \(budget \d{1,9}ms\)(?: - [a-z ]{1,80})?$/.test(raw);
    const testName = title(lines);
    const message = timeout ? `Timeout of ${timeout[1]}ms exceeded.` : (timing || assertion) && raw.length <= 160 ? raw : '[redacted unrecognized error message]';
    return { summaries, failure: { name: match[1]!, message, ...(testName && { testName }) } };
  };
  return { stdout: stream(stdout), stderr: stream(stderr) };
}

export class TestsFailed extends Error {
  readonly failure: FailureDetail;
  readonly diagnostics: TestDiagnostics;
  constructor(detail: TestDiagnostics = diagnostics(''), readonly exitCode?: number) {
    super('TESTS_FAILED');
    this.diagnostics = detail;
    this.failure = detail.stdout.failure ?? detail.stderr.failure ?? { name: 'Error', message: 'TESTS_FAILED' };
  }
}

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
