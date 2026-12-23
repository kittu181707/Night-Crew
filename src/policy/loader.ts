import { createHash } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { resolve } from 'node:path';
import { TextDecoder } from 'node:util';
import { isAlias, parseAllDocuments, visit } from 'yaml';
import { z } from 'zod';
import { safeGlob, safePath } from './paths.js';

const MAX_POLICY_BYTES = 64 * 1024;
const mandatorySuppressions = ['NOSONAR', '@ts-ignore', '@ts-expect-error', 'eslint-disable'];
const names = z.string().min(1).max(160);
const directory = names.refine((value) => value.endsWith('/') && safePath(value.slice(0, -1)) && !value.includes('*'));
const unique = <T>(values: readonly T[]): boolean => new Set(values).size === values.length;
const strings = (schema: z.ZodString = names) => z.array(schema).max(100).refine(unique);
const enabledFalse = z.strictObject({ enabled: z.literal(false).default(false) });
const schema = z.strictObject({
  version: z.literal(1).default(1),
  trust_level: z.union([z.literal(0), z.literal(1), z.literal(2)]).default(0),
  min_minutes_between_items: z.number().int().min(0).max(1440).default(0),
  target: z.strictObject({
    repo: z.string().regex(/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/)
      .refine((value) => !value.endsWith('.git') && !value.endsWith('.') && !value.includes('..')),
    base_branch: names.refine((value) => safePath(value) && !/[*!]/.test(value) && !value.includes('..') && !value.endsWith('.lock')).default('main'),
    sonar_project_key: z.string().regex(/^[a-zA-Z0-9_.:-]{1,200}$/).optional(),
  }),
  schedule: z.strictObject({
    timezone: names.refine((value) => {
      try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; }
    }).default('UTC'),
    window: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d-(?:[01]\d|2[0-3]):[0-5]\d$/)
      .refine((value) => value.slice(0, 5) !== value.slice(6)).default('00:00-06:00'),
  }).default({ timezone: 'UTC', window: '00:00-06:00' }),
  limits: z.strictObject({
    max_prs_per_night: z.number().int().min(0).max(100).default(0),
    max_merges_per_night: z.number().int().min(0).max(100).default(0),
    max_diff_lines: z.number().int().min(1).max(10000).default(80),
    max_files_per_change: z.number().int().min(1).max(100).default(4),
    max_attempts_per_item: z.number().int().min(1).max(3).default(3),
  }).default({ max_prs_per_night: 0, max_merges_per_night: 0, max_diff_lines: 80, max_files_per_change: 4, max_attempts_per_item: 3 }),
  blocked_paths: strings(names.refine(safeGlob)).default(['.github/**', 'infra/**', '**/migrations/**', '.env*']),
  classes: z.strictObject({
    sonar_fixes: z.strictObject({
      enabled: z.boolean().default(false),
      max_trust_level: z.literal(1).optional(),
      allowed_rules: strings(z.string().regex(/^javascript:S[1-9]\d*$/)).default([]),
      severities: z.array(z.enum(['INFO', 'MINOR', 'MAJOR', 'CRITICAL', 'BLOCKER'])).max(5).refine(unique).default([]),
      types: z.array(z.enum(['CODE_SMELL', 'BUG', 'VULNERABILITY'])).max(3).refine(unique).default([]),
      include_directories: z.array(directory).max(30).refine(unique).default([]),
      extensions: z.array(z.literal('.js')).max(1).default(['.js']),
    }).default({ enabled: false, allowed_rules: [], severities: [], types: [], include_directories: [], extensions: ['.js'] }),
    dependency_bumps: z.strictObject({
      enabled: z.boolean().default(false),
      allow: z.array(z.enum(['patch', 'minor'])).max(2).refine(unique).default([]),
      max_lockfile_diff_lines: z.number().int().positive().max(160).optional(),
      // Absence is false without changing the serialized shape of old policies.
      allow_locked_requirement_changes: z.boolean().optional(),
      dev_floor_alignment: z.strictObject({
        max_trust_level: z.union([z.literal(1), z.literal(2)]),
        max_per_run: z.number().int().min(1).max(3),
      }).optional(),
    }).default({ enabled: false, allow: [] }),
    flaky_tests: enabledFalse.default({ enabled: false }),
    docs_drift: enabledFalse.default({ enabled: false }),
  }).default({
    sonar_fixes: { enabled: false, allowed_rules: [], severities: [], types: [], include_directories: [], extensions: ['.js'] },
    dependency_bumps: { enabled: false, allow: [] }, flaky_tests: { enabled: false }, docs_drift: { enabled: false },
  }),
  verifier: z.strictObject({
    fresh_clone_build: z.literal(true).default(true),
    require_sonar_gate: z.literal(true).default(true),
    forbid_suppressions: strings().transform((values) => [...new Set([...mandatorySuppressions, ...values])]).default(mandatorySuppressions),
    forbid_test_count_decrease: z.literal(true).default(true),
  }).default({ fresh_clone_build: true, require_sonar_gate: true, forbid_suppressions: mandatorySuppressions, forbid_test_count_decrease: true }),
  post_merge: z.strictObject({
    poll_gate_minutes: z.number().int().min(1).max(60).default(10),
    revert_on_red: z.literal(true).default(true),
  }).default({ poll_gate_minutes: 10, revert_on_red: true }),
});

type DeepReadonly<T> = T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;
export type Policy = DeepReadonly<z.output<typeof schema>>;
export interface LockedPolicy {
  readonly policy: Policy;
  readonly hash: string;
  assertUnchanged(): void;
}

function invalid(): never { throw new Error('Invalid policy'); }
function freeze<T>(value: T): DeepReadonly<T> {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value as DeepReadonly<T>;
}

const explicitWriteFields = {
  target: ['repo', 'base_branch', 'sonar_project_key'],
  schedule: ['timezone', 'window'],
  limits: ['max_prs_per_night', 'max_merges_per_night', 'max_diff_lines', 'max_files_per_change', 'max_attempts_per_item'],
  verifier: ['fresh_clone_build', 'require_sonar_gate', 'forbid_suppressions', 'forbid_test_count_decrease'],
  post_merge: ['poll_gate_minutes', 'revert_on_red'],
  classes: ['sonar_fixes', 'dependency_bumps', 'flaky_tests', 'docs_drift'],
};
function requireFields(value: unknown, keys: readonly string[]): void {
  if (value === null || typeof value !== 'object' || keys.some((key) => !Object.hasOwn(value, key))) invalid();
}
function validateWriteSettings(raw: Record<string, unknown>, policy: Policy): void {
  if (policy.trust_level === 0) return;
  requireFields(raw, ['version', 'trust_level', 'blocked_paths', ...Object.keys(explicitWriteFields)]);
  for (const [key, fields] of Object.entries(explicitWriteFields)) requireFields(raw[key], fields);
  const classes = raw.classes as Record<string, unknown>;
  requireFields(classes.sonar_fixes, ['enabled', 'allowed_rules', 'severities', 'types', 'include_directories', 'extensions']);
  requireFields(classes.dependency_bumps, ['enabled', 'allow']);
  requireFields(classes.flaky_tests, ['enabled']);
  requireFields(classes.docs_drift, ['enabled']);
  if (policy.limits.max_prs_per_night === 0) invalid();
  if (policy.trust_level === 2 && policy.limits.max_merges_per_night === 0) invalid();
}

/** Parse one bounded YAML mapping. Defaults grant no write authority. */
export function parsePolicy(text: string): Policy {
  try {
    if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_POLICY_BYTES || text.includes('\0')) invalid();
    const documents = parseAllDocuments(text, { schema: 'core', uniqueKeys: true, strict: true });
    if (documents.length !== 1) invalid();
    const doc = documents[0];
    if (!doc || doc.errors.length || doc.warnings.length || /^%/m.test(text)) invalid();
    visit(doc, (_key, node) => {
      if (!node || typeof node !== 'object' || isAlias(node) || ('tag' in node && node.tag !== undefined) || ('anchor' in node && node.anchor !== undefined)) invalid();
    });
    const raw: unknown = doc.toJS({ maxAliasCount: 0 });
    const policy = schema.parse(raw);
    if (policy.limits.max_merges_per_night > policy.limits.max_prs_per_night) invalid();
    validateWriteSettings(raw as Record<string, unknown>, policy);
    return freeze(policy);
  } catch { invalid(); }
}

function hash(bytes: Uint8Array): string { return createHash('sha256').update(bytes).digest('hex'); }
function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}
function snapshot(path: string): { bytes: Buffer; stat: BigIntStats } {
  const before = lstatSync(path, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(MAX_POLICY_BYTES)) invalid();
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!sameFile(before, stat)) invalid();
    // Read a bounded allocation, not an unbounded read if a concurrent writer grows it.
    const buffer = Buffer.alloc(MAX_POLICY_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (count === 0) break;
      length += count;
    }
    const bytes = buffer.subarray(0, length);
    const after = lstatSync(path, { bigint: true });
    if (bytes.length > MAX_POLICY_BYTES || !sameFile(stat, fstatSync(fd, { bigint: true })) || !sameFile(stat, after) || !after.isFile()) invalid();
    return { bytes, stat };
  } finally { closeSync(fd); }
}

/** Caller must trust the policy directory and its ancestors; invoke before each stage/write. */
export function loadPolicy(path: string): LockedPolicy {
  try {
    const absolute = resolve(path);
    const original = snapshot(absolute);
    const policy = parsePolicy(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(original.bytes));
    const digest = hash(original.bytes);
    return Object.freeze({ policy, hash: digest, assertUnchanged() {
      try {
        const current = snapshot(absolute);
        if (!sameFile(original.stat, current.stat) || hash(current.bytes) !== digest) invalid();
      } catch { throw new Error('Policy unavailable or changed'); }
    } });
  } catch { throw new Error('Policy unavailable or invalid'); }
}
