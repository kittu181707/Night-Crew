import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePolicy } from '../src/policy/loader.js';
import { authorizeAction, triage, verifyBase, verifyChange, verifyGate, verifyIdentity, verifyTestCounts } from '../src/policy/check.js';
import type { FileChange, WorkItem } from '../src/policy/check.js';
import { context, counts, dependency, ownerText, policy, shaA, shaB, sonar, source } from './policy-fixtures.js';

const fail = (reason: string): object => ({ ok: false, reason });
const check = (changes: readonly FileChange[], item: WorkItem = sonar) => verifyChange(policy(), item, changes, context);

test('Chunk 5: triage of real policy is read-only and independent of mutation authorization', () => {
  const owner = parsePolicy(ownerText);
  assert.deepEqual(triage(owner, sonar), { ok: true });
  assert.deepEqual(triage(owner, dependency), { ok: true });
  assert.deepEqual(verifyChange(owner, sonar, [source], context), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(check([source]), { ok: true, files: 1, lines: 2 });
  assert.deepEqual(check([{ ...source, after: 'export const value = 2;' }]), { ok: true, files: 1, lines: 2 });
  assert.deepEqual(triage(parsePolicy('target: {repo: anyone/repository}'), sonar), fail('REFUSED_BY_TRIAGE'));
  for (const item of [
    { ...sonar, id: '' }, { ...sonar, id: '../id' }, { ...sonar, rule: 'javascript:S1' },
    { ...sonar, severity: 'BLOCKER' }, { ...sonar, type: 'BUG' }, { ...sonar, line: 0 },
    { ...sonar, extra: true }, { id: 'reserved', class: 'flaky_tests' }, { id: 'reserved', class: 'docs_drift' },
  ]) assert.deepEqual(triage(owner, item as WorkItem), fail('REFUSED_BY_TRIAGE'));
});

test('Chunk 5: only allowlisted production JavaScript inside the item source is eligible', () => {
  for (const path of ['test/a.js', 'src/a.ts', 'src/a.test.js', 'src/a.spec.js', 'src/tests/a.js', 'src/fixtures/a.js',
    'src/vendor/a.js', 'src/generated/a.js', 'src/a.generated.js', 'src/a.min.js', 'src/a.d.js', 'src/node_modules/a.js',
    'src/__mocks__/a.js', 'src/examples/a.js', 'src/coverage/a.js', 'src/config.js', 'lib/a.js', 'srcish/a.js']) {
    assert.deepEqual(triage(policy(), { ...sonar, path }), fail('REFUSED_BY_TRIAGE'), path);
  }
  assert.deepEqual(check([{ ...source, path: 'src/other.js' }]), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(check([source, { ...source, path: 'src/other.js' }]), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(check([source], { ...sonar, line: 999 }), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(check([{ path: 'package-lock.json', before: '{}', after: '{"a":1}' }]), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(check([{ path: source.path, before: null, after: source.after }]), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(check([{ ...source, after: null }]), fail('REFUSED_BY_TRIAGE'));
});

test('Chunk 5: blocked globs include dotfiles and built-in guards even if owner passes an empty list', () => {
  const paths = ['.github/workflows/a.js', 'infra/a.js', 'src/migrations/a.js', '.env', '.env.production',
    'src/.env.local', '.git/config', 'nightcrew.yml', 'nightcrew.yaml', 'src/../lib.js', './src/a.js', '/src/a.js',
    'C:/src/a.js', 'C:src.js', '\\\\server\\share\\a.js', 'src\\a.js', 'src//a.js', 'src/%2e%2e/a.js', 'src/a.js:stream',
    'src/con.js', 'src/LPT1.js', 'src/a.js.', 'src/a.js ', 'src/a\0.js', 'src/*.js', 'src/é.js'];
  for (const path of paths) {
    assert.deepEqual(triage(policy({ blocked_paths: [] }), { ...sonar, path }), fail('BLOCKED_PATH'), path);
    assert.deepEqual(check([{ ...source, path }]), fail('BLOCKED_PATH'), path);
  }
  const custom = policy({ blocked_paths: ['src/lib.js'] });
  assert.deepEqual(triage(custom, sonar), fail('BLOCKED_PATH'));
  assert.deepEqual(verifyChange(policy({ blocked_paths: ['src/.private/**'] }), sonar,
    [{ ...source, path: 'src/.private/a.js' }], context), fail('BLOCKED_PATH'));
});

test('Chunk 5: empty, duplicate, binary, excessive-byte and excessive-diff changes fail closed', () => {
  assert.deepEqual(check([]), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(check([source, source]), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(check([source, { ...source, path: 'SRC/LIB.JS' }]), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(check([{ ...source, after: source.before }]), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(check([{ ...source, before: null, after: null }]), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(check(Array.from({ length: 5 }, () => source)), fail('DIFF_TOO_LARGE'));
  for (const after of ['\0', '\u0001', '\u007f', '\ufffd', '\ud800', 'a'.repeat(1024 * 1024 + 1)]) {
    assert.deepEqual(check([{ ...source, after }]), fail('DIFF_TOO_LARGE'));
  }
  assert.deepEqual(check([{ ...source, after: 'x\n'.repeat(80) }]), fail('DIFF_TOO_LARGE'));
  const boundary = [{ ...source, before: 'old\n'.repeat(40), after: 'new\n'.repeat(40) }];
  assert.deepEqual(check(boundary), { ok: true, files: 1, lines: 80 });
  assert.deepEqual(check([{ ...boundary[0] as FileChange, after: 'new\n'.repeat(41) }]), fail('DIFF_TOO_LARGE'));
  assert.deepEqual(check([{ ...source, after: 'export const emoji = "😀";\n' }]), { ok: true, files: 1, lines: 2 });
  assert.deepEqual(check(null as unknown as FileChange[]), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(verifyChange(policy(), sonar, [source], undefined as unknown as typeof context), fail('REFUSED_BY_TRIAGE'));
});

test('Chunk 5: same-line suppression additions cannot hide behind removed text or unchanged token counts', () => {
  for (const token of ['NOSONAR', '@ts-ignore', '@ts-expect-error', '@ts-nocheck', 'eslint-disable',
    'EsLiNt-DiSaBlE-next-line', 'istanbul ignore next', 'c8 ignore next', 'v8 ignore start', 'biome-ignore lint']) {
    assert.deepEqual(check([{ ...source, after: `export const value = 2; // ${token}\n` }]), fail('SUPPRESSION_ADDED'), token);
    assert.deepEqual(check([{ ...source, before: `// ${token}\n${source.before}`, after: `export const value = 2; // ${token}\n` }]), fail('SUPPRESSION_ADDED'));
  }
  assert.deepEqual(verifyChange(policy({ verifier: { ...policy().verifier, forbid_suppressions: ['custom-ignore'] } }), sonar,
    [{ ...source, after: '// custom-ignore\n' }], context), fail('SUPPRESSION_ADDED'));
  assert.deepEqual(check([{ ...source, before: '// NOSONAR\nexport const value = 1;\n', after: source.before }]), { ok: true, files: 1, lines: 1 });
});

test('Chunk 5: deleted, disabled, embedded tests and decreased assertion counts are refused', () => {
  for (const path of ['test/a.js', 'src/a.test.js', 'src/__tests__/a.js']) {
    assert.deepEqual(check([{ ...source, path, after: null }]), fail('TESTS_REMOVED'));
    assert.deepEqual(check([{ ...source, path, after: 'test.skip("a", () => {});' }]), fail('TESTS_REMOVED'));
  }
  for (const before of ['assert(value);', 'assert.equal(value, 1);', 'expect(value).toBe(1);', 'value.should.equal(1);']) {
    assert.deepEqual(check([{ ...source, before }]), fail('TESTS_REMOVED'));
  }
  for (const before of ['test("x", () => {});', 'it.skip("x", () => {});', 'describe("x", () => {});', 'import test from "node:test";']) {
    assert.deepEqual(check([{ ...source, before }]), fail('TESTS_REMOVED'));
  }
  assert.deepEqual(check([{ ...source, after: 'test.skip("x", () => {});' }]), fail('TESTS_REMOVED'));
});

test('Chunk 5: PR/merge trust and prior-action limits cannot be bypassed', () => {
  const zero = { prs: 0, merges: 0 };
  assert.deepEqual(authorizeAction(policy({ trust_level: 0 }), 'pr', zero), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(authorizeAction(policy({ trust_level: 1 }), 'pr', zero), { ok: true });
  assert.deepEqual(authorizeAction(policy({ trust_level: 1 }), 'merge', zero), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(authorizeAction(policy(), 'merge', { prs: 12, merges: 7 }), { ok: true });
  assert.deepEqual(authorizeAction(policy(), 'pr', { prs: 12, merges: 0 }), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(authorizeAction(policy(), 'merge', { prs: 12, merges: 8 }), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(authorizeAction(policy(), 'unknown' as 'pr', zero), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(authorizeAction(policy(), 'merge', zero), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(authorizeAction(policy(), 'pr', undefined as unknown as typeof zero), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(authorizeAction(policy(), 'merge', { prs: 13, merges: 1 }), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(authorizeAction(policy(), 'pr', { prs: 10, merges: 9 }), fail('REFUSED_BY_TRIAGE'));
  for (const usage of [{ prs: -1, merges: 0 }, { prs: 1.5, merges: 0 }, { prs: Infinity, merges: 0 },
    { prs: NaN, merges: 0 }, { prs: 0, merges: 1 }, { prs: 1, merges: -1 }]) {
    assert.deepEqual(authorizeAction(policy(), 'pr', usage), fail('REFUSED_BY_TRIAGE'));
  }
  assert.deepEqual(verifyChange(policy(), sonar, [source], { action: 'merge', usage: { prs: 1, merges: 0 } }), { ok: true, files: 1, lines: 2 });
});

test('Chunk 5: verifier identity is independent, role-bound and never the writer', () => {
  const writer = { id: 'writer-1', role: 'fixer' } as const;
  const verifier = { id: 'verifier-1', role: 'verifier' } as const;
  assert.deepEqual(verifyIdentity(writer, verifier), { ok: true });
  for (const invalid of [{ ...verifier, id: writer.id }, { ...verifier, id: 'WRITER-1' },
    { ...verifier, id: '' }, { ...verifier, id: 'a/b' }, { ...verifier, role: 'fixer' as const }]) {
    assert.deepEqual(verifyIdentity(writer, invalid), fail('REFUSED_BY_TRIAGE'));
  }
  assert.deepEqual(verifyIdentity({ ...writer, role: 'verifier' }, verifier), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(verifyIdentity({ ...writer, id: '' }, verifier), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(verifyIdentity(undefined as unknown as typeof writer, verifier), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(verifyIdentity(writer, null as unknown as typeof verifier), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(verifyIdentity({ ...writer, id: undefined as unknown as string }, verifier), fail('REFUSED_BY_TRIAGE'));
  assert.deepEqual(verifyIdentity(writer, { ...verifier, id: undefined as unknown as string }), fail('REFUSED_BY_TRIAGE'));
});

test('Chunk 5: compare original vs new tests, failures, skipped tests and assertions', () => {
  assert.deepEqual(verifyTestCounts(counts, counts), { ok: true });
  assert.deepEqual(verifyTestCounts({ ...counts, failed: 1, skipped: 1 }, counts), { ok: true });
  assert.deepEqual(verifyTestCounts(counts, { ...counts, total: 21, assertions: 31 }), { ok: true });
  for (const invalid of [{ ...counts, total: 19 }, { ...counts, failed: 1 }, { ...counts, skipped: 1 },
    { ...counts, assertions: 29 }, { ...counts, total: NaN }, { ...counts, failed: -1 },
    { ...counts, skipped: 21 }, { ...counts, assertions: Infinity }, { ...counts, total: 20.5 }]) {
    assert.deepEqual(verifyTestCounts(counts, invalid), fail('TESTS_FAILED'));
  }
  assert.deepEqual(verifyTestCounts({ ...counts, total: 0 }, counts), fail('TESTS_FAILED'));
  assert.deepEqual(verifyTestCounts({ ...counts, total: -1 }, counts), fail('TESTS_FAILED'));
  assert.deepEqual(verifyTestCounts(null as unknown as typeof counts, counts), fail('TESTS_FAILED'));
  assert.deepEqual(verifyTestCounts(counts, undefined as unknown as typeof counts), fail('TESTS_FAILED'));
});

test('Chunk 5: gate must pass on the exact full head with zero new issues; base must remain fresh', () => {
  const gate = { head: shaA, status: 'OK', newIssues: 0 } as const;
  assert.deepEqual(verifyGate(shaA, gate), { ok: true });
  for (const invalid of [{ ...gate, head: shaB }, { ...gate, status: 'ERROR' as const },
    { ...gate, status: 'NONE' as const }, { ...gate, newIssues: 1 }, { ...gate, newIssues: -1 }, { ...gate, newIssues: NaN }]) {
    assert.deepEqual(verifyGate(shaA, invalid), fail('GATE_FAILED'));
  }
  assert.deepEqual(verifyGate('short', { ...gate, head: 'short' }), fail('GATE_FAILED'));
  assert.deepEqual(verifyGate(shaA, null as unknown as typeof gate), fail('GATE_FAILED'));
  assert.deepEqual(verifyGate('a'.repeat(64), { ...gate, head: 'a'.repeat(64) }), { ok: true });
  assert.deepEqual(verifyBase(shaA, shaA, false), { ok: true });
  assert.deepEqual(verifyBase(shaA, shaA, true), fail('DUPLICATE_WORK'));
  assert.deepEqual(verifyBase(shaA, shaB, false), fail('BASE_MOVED'));
  assert.deepEqual(verifyBase('', shaA, false), fail('BASE_MOVED'));
  assert.deepEqual(verifyBase(shaA, '', false), fail('BASE_MOVED'));
});
