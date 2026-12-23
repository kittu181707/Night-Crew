import { constants, closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TextDecoder } from 'node:util';

export const AGENTS = Object.freeze(['system', 'scout', 'triage', 'fixer', 'verifier', 'merger', 'reporter'] as const);
export const STAGES = Object.freeze(['run', 'scout', 'triage', 'fix', 'verify', 'merge', 'report'] as const);
export const EVENTS = Object.freeze(['started', 'completed', 'skipped', 'failed', 'refused', 'resumed', 'waiting', 'needs_human', 'reverted'] as const);
export const REASONS = Object.freeze([
  'BLOCKED_PATH', 'DIFF_TOO_LARGE', 'SUPPRESSION_ADDED', 'TESTS_REMOVED',
  'BUILD_FAILED', 'TESTS_FAILED', 'GATE_FAILED', 'FINDING_UNVERIFIED', 'DUPLICATE_WORK',
  'BASE_MOVED', 'REFUSED_BY_TRIAGE', 'ATTEMPTS_EXHAUSTED', 'INTERRUPTED', 'ITEM_PACING', 'PROPOSAL_FAILED', 'AGENT_DEFERRED',
] as const);

export interface RunEventInput {
  agent: typeof AGENTS[number];
  itemId: string | null;
  stage: typeof STAGES[number];
  event: typeof EVENTS[number];
  attempt?: 1 | 2 | 3;
  reason?: typeof REASONS[number];
  policyHash?: string;
}

export interface RunEvent extends RunEventInput {
  timestamp: string;
  runId: string;
}

const INPUT_FIELDS = ['agent', 'itemId', 'stage', 'event', 'attempt', 'reason', 'policyHash'];
const RECORD_FIELDS = [...INPUT_FIELDS, 'timestamp', 'runId'];

function invalid(): never {
  // Never echo untrusted values into errors that might themselves be logged.
  throw new TypeError('Invalid run-log data');
}

function fields(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object') invalid();
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) invalid();
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowed.includes(key)) invalid();
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) invalid();
  }
  return value as Record<string, unknown>;
}

function member<T extends string>(value: unknown, choices: readonly T[]): T {
  if (typeof value !== 'string' || !choices.includes(value as T)) invalid();
  return value as T;
}

function identifier(value: unknown, allowDots = false): string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9.-]{0,47}$/i.test(value)) invalid();
  if (allowDots ? /(?:^|[^0-9])\.|\.(?:[^0-9]|$)/.test(value) : value.includes('.')) invalid();
  if (/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:[-.]|$)/i.test(value)) invalid();
  if (/^(?:sk-|gh[pousr]-|github-pat-|glpat-|xox[baprs]-|akia|asia|bearer-)/i.test(value)) invalid();
  if (/[a-z0-9]{32}/i.test(value)) invalid();
  return value;
}

function eventInput(data: Record<string, unknown>): RunEventInput {
  const result: RunEventInput = {
    agent: member(data.agent, AGENTS),
    itemId: data.itemId === null ? null : identifier(data.itemId, true),
    stage: member(data.stage, STAGES),
    event: member(data.event, EVENTS),
  };
  if (Object.hasOwn(data, 'attempt')) {
    if (data.attempt !== 1 && data.attempt !== 2 && data.attempt !== 3) invalid();
    result.attempt = data.attempt;
  }
  if (Object.hasOwn(data, 'reason')) result.reason = member(data.reason, REASONS);
  if (Object.hasOwn(data, 'policyHash')) {
    if (result.agent !== 'system' || result.stage !== 'run' || result.itemId !== null
      || typeof data.policyHash !== 'string' || !/^[a-f0-9]{64}$/.test(data.policyHash)) invalid();
    result.policyHash = data.policyHash;
  }
  return result;
}

function record(value: unknown): RunEvent {
  const data = fields(value, RECORD_FIELDS);
  const input = eventInput(data);
  const timestamp = data.timestamp;
  if (typeof timestamp !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(timestamp)) invalid();
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== timestamp) invalid();
  return { ...input, timestamp, runId: identifier(data.runId) };
}

/** Validate complete JSONL, returning only allowlisted fields. Empty logs are valid. */
export function parseRunLog(text: string): RunEvent[] {
  if (typeof text !== 'string') invalid();
  if (text === '') return [];
  if (!text.endsWith('\n')) invalid();
  let runId: string | undefined;
  return text.slice(0, -1).split('\n').map((line) => {
    if (line.length > 1024 || line.includes('\r')) invalid();
    let value: unknown;
    try {
      value = JSON.parse(line) as unknown;
    } catch {
      invalid();
    }
    const entry = record(value);
    if (runId !== undefined && entry.runId !== runId) invalid();
    runId = entry.runId;
    return entry;
  });
}

export interface RunLog {
  append(input: RunEventInput): RunEvent;
  close(): void;
}

/** One writer per run. The directory and its ancestors must be caller-trusted. */
export function openRunLog(runsDirectory: string, runId: string): RunLog {
  const safeRunId = identifier(runId);
  mkdirSync(runsDirectory, { recursive: true });
  const path = join(runsDirectory, `${safeRunId}.jsonl`);
  // throwIfNoEntry avoids hiding permission or other filesystem failures.
  const before = lstatSync(path, { throwIfNoEntry: false });
  if (before && !before.isFile()) invalid();
  const fd = openSync(path, constants.O_CREAT | constants.O_APPEND | constants.O_RDWR, 0o600);
  try {
    const opened = fstatSync(fd);
    const after = lstatSync(path);
    if (!after.isFile() || opened.nlink !== 1 || opened.dev !== after.dev || opened.ino !== after.ino) invalid();
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(fd));
    const previous = parseRunLog(text);
    if (previous.some((entry) => entry.runId !== safeRunId)) invalid();
  } catch (error) {
    closeSync(fd);
    throw error;
  }

  let closed = false;
  let writable = true;
  return {
    append(input) {
      if (closed || !writable) throw new Error('Run log is not writable');
      const entry: RunEvent = {
        ...eventInput(fields(input, INPUT_FIELDS)),
        timestamp: new Date().toISOString(),
        runId: safeRunId,
      };
      // A failed write or sync poisons this writer. Reopening validates the tail.
      writable = false;
      writeFileSync(fd, `${JSON.stringify(entry)}\n`, 'utf8');
      fsyncSync(fd);
      writable = true;
      return entry;
    },
    close() {
      if (!closed) {
        closed = true;
        closeSync(fd);
      }
    },
  };
}
