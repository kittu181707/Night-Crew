import { diffLines } from 'diff';
import { minimatch } from 'minimatch';
import { z } from 'zod';
import type { REASONS } from '../state/run-log.js';
import type { Policy } from './loader.js';
import { bumpKind, verifyDependencyFiles } from './dependencies.js';
import { productionJavaScript, safePath } from './paths.js';
import { validFloorItem, verifyFloorFiles } from './floors.js';

const id = z.string().regex(/^[a-z][a-z0-9-]*(?:\d\.\d[a-z0-9.-]*)?$/i).max(128);
const workSchema = z.discriminatedUnion('class', [
  z.strictObject({ id, class: z.literal('sonar_fixes'), rule: z.string(),
    severity: z.enum(['INFO', 'MINOR', 'MAJOR', 'CRITICAL', 'BLOCKER']),
    type: z.enum(['CODE_SMELL', 'BUG', 'VULNERABILITY']), path: z.string(), line: z.number().int().positive().max(10000000) }),
  z.strictObject({ id, class: z.literal('dependency_bumps'), name: z.string(), current: z.string(), wanted: z.string(), kind: z.literal('dev_floor').optional() }),
  z.strictObject({ id, class: z.literal('flaky_tests') }),
  z.strictObject({ id, class: z.literal('docs_drift') }),
]);
export type WorkItem = z.infer<typeof workSchema>;
export interface FileChange { path: string; before: string | null; after: string | null }
export type Reason = typeof REASONS[number];
export type Result<T extends object = Record<never, never>> = ({ readonly ok: true } & T) | { readonly ok: false; readonly reason: Reason };
export const refuse = (reason: Reason): Result<never> => ({ ok: false, reason });
const pass = Object.freeze({ ok: true } as const);

function blocked(policy: Policy, path: string): boolean {
  if (!safePath(path)) return true;
  const builtIn = ['**/.git/**', '**/.github/**', '**/.env*', '**/infra/**', '**/migrations/**', '**/nightcrew.y*ml'];
  return [...builtIn, ...policy.blocked_paths].some((pattern) => minimatch(path, pattern, { dot: true, nocase: true, nonegate: true, nocomment: true }));
}

/** Read-only eligibility; eligibility is not permission to open a PR. */
export function triage(policy: Policy, item: WorkItem): Result {
  if (!workSchema.safeParse(item).success) return refuse('REFUSED_BY_TRIAGE');
  if (item.class === 'sonar_fixes') {
    const config = policy.classes.sonar_fixes;
    if (blocked(policy, item.path)) return refuse('BLOCKED_PATH');
    return config.enabled && config.allowed_rules.includes(item.rule) && config.severities.includes(item.severity)
      && config.types.includes(item.type) && productionJavaScript(item.path)
      && config.include_directories.some((directory) => item.path.startsWith(directory))
      && config.extensions.includes('.js') ? pass : refuse('REFUSED_BY_TRIAGE');
  }
  if (item.class === 'dependency_bumps') {
    const kind = bumpKind(item);
    return policy.classes.dependency_bumps.enabled && kind !== null && policy.classes.dependency_bumps.allow.includes(kind)
      && (item.kind !== 'dev_floor' || (!!policy.classes.dependency_bumps.dev_floor_alignment && validFloorItem(item)))
      ? pass : refuse('REFUSED_BY_TRIAGE');
  }
  return refuse('REFUSED_BY_TRIAGE');
}

export interface Usage { readonly prs: number; readonly merges: number }
function count(value: number): boolean { return Number.isSafeInteger(value) && value >= 0; }
/** Counters are prior successful actions from durable state, not proposed totals. */
export function authorizeAction(policy: Policy, action: 'pr' | 'merge', usage: Usage): Result {
  if (!usage || !count(usage.prs) || !count(usage.merges) || usage.merges > usage.prs
    || usage.prs > policy.limits.max_prs_per_night || usage.merges > policy.limits.max_merges_per_night) return refuse('REFUSED_BY_TRIAGE');
  if (action === 'pr' && policy.trust_level >= 1 && usage.prs < policy.limits.max_prs_per_night) return pass;
  if (action === 'merge' && policy.trust_level === 2 && usage.merges < usage.prs
    && usage.merges < policy.limits.max_merges_per_night) return pass;
  return refuse('REFUSED_BY_TRIAGE');
}

const MAX_FILE_BYTES = 1024 * 1024;
function isControl(char: string): boolean {
  const code = char.charCodeAt(0);
  return code === 127 || (code < 32 && ![9, 10, 13].includes(code));
}
function text(value: string | null): boolean {
  return value === null || (typeof value === 'string' && Buffer.byteLength(value) <= MAX_FILE_BYTES
    && !/[\ufffd\p{Cs}]/u.test(value) && !Array.from(value).some(isControl));
}
function assertions(value: string): number {
  return (value.match(/\b(?:assert(?:\s*\(|\s*\.\s*[a-zA-Z]+\s*\()|expect\s*\(|should\s*\.)/g) ?? []).length;
}
function embeddedTests(value: string): boolean {
  return /(?<![.\w])(?:it|test|describe|suite)\s*(?:\.|\(|`)|\b(?:jest|vitest|node:test)\b/.test(value);
}
function suppression(policy: Policy, value: string): boolean {
  return /nosonar|@ts-(?:ignore|expect-error|nocheck)|eslint-disable|(?:istanbul|c8|v8)\s+ignore|biome-ignore/i.test(value)
    || policy.verifier.forbid_suppressions.some((token) => value.toLowerCase().includes(token.toLowerCase()));
}
function testPath(path: string): boolean {
  return /(?:^|\/)(?:tests?|__tests__|__mocks__)(?:\/|$)|(?:^|[./_-])(?:test|spec)(?:[./_-]|$)/i.test(path);
}
export interface ChangeContext { readonly action: 'pr' | 'merge'; readonly usage: Usage }

/** Deterministic diff checks only; success is NOT a build, gate, or merge receipt. */
export function verifyChange(policy: Policy, item: WorkItem, changes: readonly FileChange[], context: ChangeContext): Result<{ files: number; lines: number }> {
  try {
    const eligible = triage(policy, item);
    if (!eligible.ok) return eligible;
    const authority = authorizeAction(policy, context.action, context.usage);
    if (!authority.ok) return authority;
    // Honor the owner's floor ceiling; the caller owns the separate per-run quota.
    if (context.action === 'merge' && item.class === 'dependency_bumps' && item.kind === 'dev_floor'
      && policy.classes.dependency_bumps.dev_floor_alignment?.max_trust_level === 1) return refuse('REFUSED_BY_TRIAGE');
    if (context.action === 'merge' && item.class === 'sonar_fixes'
      && policy.classes.sonar_fixes.max_trust_level === 1) return refuse('REFUSED_BY_TRIAGE');
    if (!Array.isArray(changes) || changes.length === 0) return refuse('REFUSED_BY_TRIAGE');
    if (changes.length > policy.limits.max_files_per_change) return refuse('DIFF_TOO_LARGE');
    let lines = 0;
    let sharedLines = 0;
    const paths = new Set<string>();
    for (const change of changes) {
      if (blocked(policy, change.path)) return refuse('BLOCKED_PATH');
      const key = change.path.toLowerCase();
      if (paths.has(key)) return refuse('REFUSED_BY_TRIAGE');
      paths.add(key);
      if (!text(change.before) || !text(change.after)) return refuse('DIFF_TOO_LARGE');
      if (change.before === change.after) return refuse('REFUSED_BY_TRIAGE');
      if (testPath(change.path)) return refuse('TESTS_REMOVED');
      const before = change.before ?? '';
      const after = change.after ?? '';
      if (assertions(after) < assertions(before)
        || (change.path.endsWith('.js') && (embeddedTests(before) || embeddedTests(after)))) return refuse('TESTS_REMOVED');
      const floor = item.class === 'dependency_bumps' && item.kind === 'dev_floor';
      const separateCap = item.class === 'dependency_bumps' && !floor && change.path === 'package-lock.json'
        ? policy.classes.dependency_bumps.max_lockfile_diff_lines : undefined;
      const cap = floor ? Math.min(2, policy.limits.max_diff_lines) : separateCap ?? policy.limits.max_diff_lines;
      let fileLines = 0;
      const parts = diffLines(before, after, { maxEditLength: cap });
      if (!parts) return refuse('DIFF_TOO_LARGE');
      for (const part of parts) {
        if (part.added && suppression(policy, part.value)) return refuse('SUPPRESSION_ADDED');
        if (part.added || part.removed) fileLines += part.count;
      }
      lines += fileLines;
      if (separateCap === undefined) sharedLines += fileLines;
      if (fileLines > cap || sharedLines > policy.limits.max_diff_lines) return refuse('DIFF_TOO_LARGE');
      if (change.before === null || change.after === null) return refuse('REFUSED_BY_TRIAGE');
    }
    if (lines === 0) return refuse('REFUSED_BY_TRIAGE');
    if (item.class === 'sonar_fixes') {
      if (changes.length !== 1 || changes[0]?.path !== item.path) return refuse('REFUSED_BY_TRIAGE');
      const original = changes[0].before as string;
      if (item.line > original.split(/\r?\n/).length) return refuse('REFUSED_BY_TRIAGE');
    } else if (item.class === 'dependency_bumps') {
      if (changes.length !== 2) return refuse('REFUSED_BY_TRIAGE');
      const manifest = changes.find((entry) => entry.path === 'package.json');
      const lock = changes.find((entry) => entry.path === 'package-lock.json');
      if (!manifest || !lock) return refuse('REFUSED_BY_TRIAGE');
      const valid = item.kind === 'dev_floor'
        ? verifyFloorFiles(item, manifest.before as string, manifest.after as string, lock.before as string, lock.after as string)
        : verifyDependencyFiles(item, manifest.before as string, manifest.after as string, lock.before as string, lock.after as string,
          policy.classes.dependency_bumps.allow_locked_requirement_changes === true);
      if (!valid) return refuse('REFUSED_BY_TRIAGE');
    } else { return refuse('REFUSED_BY_TRIAGE'); }
    return { ok: true, files: changes.length, lines };
  } catch { return refuse('REFUSED_BY_TRIAGE'); }
}

export interface AgentIdentity { readonly id: string; readonly role: 'fixer' | 'verifier' }
export function verifyIdentity(writer: AgentIdentity, verifier: AgentIdentity): Result {
  return !!writer && !!verifier && writer.role === 'fixer' && verifier.role === 'verifier'
    && typeof writer.id === 'string' && typeof verifier.id === 'string'
    && /^[a-z][a-z0-9-]{0,63}$/i.test(writer.id) && /^[a-z][a-z0-9-]{0,63}$/i.test(verifier.id)
    && writer.id.toLowerCase() !== verifier.id.toLowerCase() ? pass : refuse('REFUSED_BY_TRIAGE');
}
export interface TestCounts { readonly total: number; readonly failed: number; readonly skipped: number; readonly assertions: number }
function validCounts(value: TestCounts): boolean {
  return !!value && [value.total, value.failed, value.skipped, value.assertions].every(count)
    && value.failed + value.skipped <= value.total;
}
export function verifyTestCounts(original: TestCounts, current: TestCounts): Result {
  return validCounts(original) && validCounts(current) && original.total > 0
    && current.total >= original.total && current.assertions >= original.assertions
    && current.failed === 0 && current.skipped <= original.skipped ? pass : refuse('TESTS_FAILED');
}
const sha = (value: string): boolean => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
export interface GateEvidence { readonly head: string; readonly status: 'OK' | 'ERROR' | 'NONE'; readonly newIssues: number | null }
export function verifyGate(expectedHead: string, gate: GateEvidence): Result {
  return sha(expectedHead) && !!gate && gate.head === expectedHead && gate.status === 'OK' && gate.newIssues === 0 ? pass : refuse('GATE_FAILED');
}
export function verifyBase(originalBase: string, currentBase: string, existingWork: boolean): Result {
  if (!sha(originalBase) || !sha(currentBase) || originalBase !== currentBase) return refuse('BASE_MOVED');
  if (existingWork !== false) return refuse('DUPLICATE_WORK');
  return pass;
}
