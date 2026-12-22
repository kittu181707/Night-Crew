import test from 'node:test';
import assert from 'node:assert/strict';
import { dependency, dependencyChanges } from './policy-fixtures.js';
import { lockConflict, verifyDependencyFiles } from '../src/policy/dependencies.js';

test('a lock refusal describes unexpected changes without exposing package metadata', () => {
  const [manifest, lock] = dependencyChanges();
  const explain = (after: string) => lockConflict(dependency.name, lock!.before!, after);
  assert.equal(explain(lock!.after!), undefined);
  assert.equal(explain('{}'), 'INVALID_LOCK_ENTRY');
  const data = JSON.parse(lock!.after!);
  const target = data.packages['node_modules/' + dependency.name];
  target.dependencies = { helper: '^2.0.0' };
  assert.equal(explain(JSON.stringify(data)), 'DEPENDENCY_REQUIREMENTS_CHANGED');
  assert.equal(verifyDependencyFiles(dependency, manifest!.before!, manifest!.after!, lock!.before!, JSON.stringify(data)), false);
  delete target.dependencies;
  target.engines = {node: '>=24'};
  assert.equal(explain(JSON.stringify(data)), 'PACKAGE_METADATA_CHANGED');
  data.packages['node_modules/unrelated'].version = '3.0.0';
  assert.equal(explain(JSON.stringify(data)), 'OTHER_PACKAGES_CHANGED');
});
