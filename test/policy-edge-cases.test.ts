import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stringify } from 'yaml';
import { parsePolicy } from '../src/policy/loader.js';
import { verifyChange } from '../src/policy/check.js';
import { context, dependency, dependencyChanges, editJson, policy, policyData } from './policy-fixtures.js';

const refused = { ok: false, reason: 'REFUSED_BY_TRIAGE' };
type Data = Record<string, unknown>;
const object = (value: unknown): Data => value as Data;

test('Chunk 5: npm caret/tilde lower bounds obey stable zero-major and minor boundaries', () => {
  const cases = [
    ['1.2.3', '1.2.4', '^1.0.0', true], ['1.2.3', '1.2.4', '^1.3.0', false],
    ['1.2.3', '1.2.4', '~1.2.0', true], ['1.2.3', '1.2.4', '~1.1.0', false],
    ['1.2.3', '1.2.4', '~1.2.5', false], ['1.2.3', '1.2.4', '^2.0.0', false],
    ['0.2.3', '0.2.4', '^0.2.0', true], ['0.2.3', '0.2.4', '^0.1.0', false],
    ['0.0.3', '0.0.4', '^0.0.3', true], ['0.0.3', '0.0.4', '^0.0.2', false],
  ] as const;
  for (const [current, wanted, range, accepted] of cases) {
    const prefix = range[0] as string;
    const changes = dependencyChanges(3, 'dependencies', 'library', prefix).map((entry) => ({
      ...entry,
      before: entry.before?.replaceAll('1.2.3', current).replaceAll(`${prefix}${current}`, range) ?? null,
      after: entry.after?.replaceAll('1.2.4', wanted) ?? null,
    }));
    const result = verifyChange(policy(), { ...dependency, current, wanted }, changes, context);
    assert.equal(result.ok, accepted, `${current}/${range}`);
  }
});

test('Chunk 5: a lockfile root cannot conceal mismatched unchanged metadata or other direct deps', () => {
  for (const field of ['name', 'version', 'devDependencies']) {
    let changes = dependencyChanges();
    for (const side of ['before', 'after'] as const) {
      changes = editJson(changes, 'package-lock.json', side, (data) => {
        const root = object(object(data.packages)['']);
        root[field] = field === 'devDependencies' ? { unrelated: '^1.0.0' } : 'other';
      });
    }
    assert.deepEqual(verifyChange(policy(), dependency, changes, context), refused);
  }
  const changes = editJson(dependencyChanges(2), 'package-lock.json', 'after', (data) => {
    object(object(data.dependencies).library).integrity = `sha512-${'C'.repeat(86)}==`;
  });
  assert.deepEqual(verifyChange(policy(), dependency, changes, context), refused);
});

test('Chunk 5: every explicit write-class field is required even where safe read-only defaults exist', () => {
  const base = policyData();
  base.trust_level = 2;
  for (const className of ['sonar_fixes', 'dependency_bumps', 'flaky_tests', 'docs_drift']) {
    const config = object(object(base.classes)[className]);
    for (const field of Object.keys(config)) {
      const changed = structuredClone(base);
      delete object(object(changed.classes)[className])[field];
      assert.throws(() => parsePolicy(stringify(changed)), { message: 'Invalid policy' });
    }
  }
});

test('Chunk 5: direct dependency changes cannot remove an unrelated empty manifest section', () => {
  const changes = editJson(dependencyChanges(), 'package.json', 'before', (data) => { data.devDependencies = {}; });
  assert.deepEqual(verifyChange(policy(), dependency, changes, context), refused);
});
