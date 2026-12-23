import assert from 'node:assert/strict';
import test from 'node:test';
import { Sonar, sonarItemId, type FindingReason } from '../src/adapters/sonar.js';
import { shaA, shaB, sonar } from './policy-fixtures.js';

const item = { ...sonar, id: sonarItemId('original-key') };
const revision = { pullRequests: [{ key: '7', commit: { sha: shaB } }] };
const row = { key: 'original-key', rule: item.rule, component: 'project:' + item.path,
  status: 'RESOLVED', resolution: 'FIXED' };
const result = (issues: unknown[], total = issues.length) => ({ issues, paging: { total } });

function client(responses: unknown[]) {
  const urls: URL[] = [];
  const transport: typeof fetch = async url => {
    urls.push(new URL(String(url)));
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return Response.json(response);
  };
  return { sonar: new Sonar('project', '', transport), urls };
}

test('resolved finding requires the original-key hash, exact identity, FIXED and a stable PR revision', async () => {
  const { sonar: cloud, urls } = client([revision, result([row]), revision]);
  const evidence = await cloud.finding(item, 7, shaB);
  assert.deepEqual(evidence, { status: 'fixed', itemId: item.id, rule: item.rule,
    component: row.component, pr: 7, head: shaB, revisionBefore: shaB, revisionAfter: shaB, resolution: 'FIXED' });
  assert.deepEqual(Object.fromEntries(urls[1]!.searchParams), {
    componentKeys: row.component, resolved: 'true', rules: item.rule, pullRequest: '7', ps: '100',
  });
  assert.equal(urls[1]!.pathname, '/api/issues/search');
  assert.equal(JSON.stringify(evidence).includes(row.key), false);
});

test('empty, incomplete, ambiguous and unrelated resolved searches are not proof of a fix', async () => {
  const cases: [unknown, FindingReason][] = [
    [result([]), 'FINDING_NOT_RETURNED'],
    [result([{ ...row, key: 'other-key' }]), 'FINDING_NOT_RETURNED'],
    [result([row], 2), 'INCOMPLETE_RESULTS'],
    [result([row, row]), 'AMBIGUOUS_FINDING'],
    [result([{ ...row, rule: 'other-rule' }]), 'IDENTITY_MISMATCH'],
    [result([{ ...row, component: 'other:' + item.path }]), 'IDENTITY_MISMATCH'],
    [result([{ ...row, pullRequest: '8' }]), 'IDENTITY_MISMATCH'],
    ...['FALSE-POSITIVE', 'WONTFIX', 'REMOVED', 'ACCEPTED', ''].map(resolution =>
      [result([{ ...row, resolution }]), 'NOT_FIXED'] as [unknown, FindingReason]),
    [result([{ ...row, resolution: undefined }]), 'NOT_FIXED'],
    [result([{ ...row, status: 'OPEN' }]), 'NOT_FIXED'],
  ];
  for (const [response, reason] of cases) {
    const { sonar: cloud } = client([revision, response, revision]);
    const evidence = await cloud.finding(item, 7, shaB);
    assert.equal(evidence.status, 'unverified');
    assert.equal(evidence.reason, reason);
    assert.equal(evidence.resolution, undefined);
  }
});

test('revision absence, duplicate PRs and either-end drift fail closed without claiming FIXED', async () => {
  const other = { pullRequests: [{ key: '7', commit: { sha: shaA } }] };
  for (const changed of [other, { pullRequests: [] }, { pullRequests: [{ key: '7' }] },
    { pullRequests: [...revision.pullRequests, ...revision.pullRequests] }]) {
    for (const responses of [[changed], [revision, result([row]), changed]]) {
      const { sonar: cloud } = client(responses);
      const evidence = await cloud.finding(item, 7, shaB);
      assert.equal(evidence.status, 'unverified');
      assert.equal(evidence.reason, 'REVISION_MISMATCH');
      assert.equal(evidence.resolution, undefined);
    }
  }
});

test('malformed responses, errors and invalid inputs produce bounded unavailable evidence', async () => {
  for (const responses of [[new Error('private token')], [revision, {}],
    [revision, result([{ ...row, resolution: 1 }])], [revision, result([row]), new Error('private')]]) {
    const { sonar: cloud } = client(responses);
    const evidence = await cloud.finding(item, 7, shaB);
    assert.equal(evidence.reason, 'UNAVAILABLE');
    assert.doesNotMatch(JSON.stringify(evidence), /private|token/);
  }
  const { sonar: cloud, urls } = client([]);
  assert.equal((await cloud.finding(item, 0, shaB)).status, 'unverified');
  assert.equal((await cloud.finding(item, 7, 'invalid')).status, 'unverified');
  assert.equal(urls.length, 0);
});

test('zero new issues is gate evidence only, never resolved-finding evidence', async () => {
  const { sonar: cloud } = client([revision, { projectStatus: { status: 'OK' } },
    { paging: { total: 0 } }, revision, revision, result([]), revision]);
  assert.deepEqual(await cloud.gate(7, shaB, 1000), { head: shaB, status: 'OK', newIssues: 0 });
  assert.equal((await cloud.finding(item, 7, shaB)).reason, 'FINDING_NOT_RETURNED');
});
