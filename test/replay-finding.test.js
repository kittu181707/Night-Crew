import assert from 'node:assert/strict';
import test from 'node:test';
import { hash, itemId, request, json, scannerVersion, analyzerVersion, validateReceipt, correlateCloud,
  verifyScans } from '../scripts/replay-finding-support.js';

const pinnedRepo = 'example-owner/example-fork';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
function fixture() {
  const bytes = 'immutable policy bytes';
  const policy = { trust_level: 1, target: { repo: pinnedRepo, sonar_project_key: 'fork-project' },
    classes: { sonar_fixes: { enabled: true, allowed_rules: ['javascript:S6861'] } } };
  const item = { id: itemId('cloud-key'), class: 'sonar_fixes', path: 'src/languages/lib/java.js',
    line: 6, rule: 'javascript:S6861' };
  const component = 'fork-project:' + item.path;
  const receipt = { item, policyHash: hash(bytes), base, head, pr: 4,
    url: `https://github.com/${pinnedRepo}/pull/4`,
    finding: { component, rule: item.rule, itemId: item.id, head, pr: 4 } };
  return { bytes, policy, receipt, item: { ...item, component, project: 'fork-project' } };
}

test('trial policy hash, pinned fork, exact PR and safe single JS path are mandatory', () => {
  const f = fixture();
  assert.equal(validateReceipt(f.receipt, f.policy, f.bytes).component, f.item.component);
  for (const mutate of [
    f => { f.policy.target.repo = 'other/fork'; },
    f => { f.receipt.policyHash = hash('different'); },
    f => { f.receipt.url += '?redirect=elsewhere'; },
    f => { f.receipt.url += '#fragment'; },
    f => { f.receipt.url = `http://github.com/${pinnedRepo}/pull/4`; },
    f => { f.receipt.url = `https://github.com.evil.invalid/${pinnedRepo}/pull/4`; },
    f => { f.receipt.url = `https://github.com/${pinnedRepo}/pull/5`; },
    f => { f.receipt.head = f.receipt.base; },
    f => { f.receipt.finding.head = base; },
    f => { f.policy.classes.sonar_fixes.allowed_rules = []; },
    f => { f.receipt.item.line = 0; },
    f => { f.receipt.item.path = 'src/../secret.js'; },
    f => { f.receipt.item.path = 'src/a.js,other.js'; },
    f => { f.receipt.item.path = 'src/a.js\nsonar.host.url=elsewhere'; },
  ]) {
    const bad = fixture(); mutate(bad);
    assert.throws(() => validateReceipt(bad.receipt, bad.policy, bad.bytes));
  }
});

test('repository binding comes from policy and rejects unsafe owner/repo syntax', () => {
  const f = fixture();
  f.policy.target.repo = 'another-owner/another.repo';
  f.receipt.url = 'https://github.com/another-owner/another.repo/pull/4';
  assert.equal(validateReceipt(f.receipt, f.policy, f.bytes).component, f.item.component);
  for (const repo of ['', 'owner', '/repo', 'owner/', 'owner/repo/extra',
    '-owner/repo', 'owner-/repo', 'owner/..', 'owner/.', 'owner/repo?query',
    'owner/repo#fragment', 'owner/repo%2fextra', 'owner/repo\n', 'owner name/repo',
    'a'.repeat(40) + '/repo']) {
    const bad = fixture();
    bad.policy.target.repo = repo;
    bad.receipt.url = `https://github.com/${repo}/pull/4`;
    assert.throws(() => validateReceipt(bad.receipt, bad.policy, bad.bytes));
  }
});

test('Sonar empty responses and empty POST forms are accepted without parsing JSON', async () => {
  for (const path of ['users/change_password', 'qualityprofiles/activate_rule']) {
    let options;
    const fetchResponse = async (_url, init) => {
      options = init;
      return new globalThis.Response(null, { status: 204 });
    };
    assert.equal((await request(path, undefined, {}, fetchResponse)).length, 0);
    assert.equal(await json(path, undefined, {}, fetchResponse), null);
    assert.equal(options.method, 'POST');
    assert.equal(options.body.toString(), '');
  }
  for (const body of ['', '  \n']) {
    assert.equal(await json('local', undefined, {}, async () => new globalThis.Response(body)), null);
  }
  assert.deepEqual(await json('local', undefined, undefined,
    async (_url, options) => {
      assert.equal(options.method, undefined);
      return new globalThis.Response('{"status":"UP"}');
    }), { status: 'UP' });
});

test('HTTP errors, malformed JSON and oversized bodies still fail closed', async () => {
  for (const response of [new globalThis.Response(null, { status: 401 }),
    new globalThis.Response('{invalid'), new globalThis.Response('x'.repeat(2 * 1024 * 1024 + 1))]) {
    await assert.rejects(json('local', undefined, {}, async () => response));
  }
});

test('HTTP failure diagnostics expose status without credentials or server content', async () => {
  await assert.rejects(json('local', 'Basic secret', { password: 'secret' }, async () =>
    new globalThis.Response('private server detail', { status: 400 })), error => {
    assert.equal(error.code, 'HTTP_ERROR');
    assert.equal(error.httpStatus, 400);
    assert.equal(error.message, 'HTTP request failed');
    assert.ok(!JSON.stringify(error).includes('secret'));
    assert.ok(!JSON.stringify(error).includes('private server detail'));
    return true;
  });
});

test('scanner version is checked on stdout and stderr without exposing logs', () => {
  assert.equal(scannerVersion('12:34:56.789 INFO  SonarScanner CLI 8.5.0.16571', ''), '8.5.0.16571');
  assert.equal(scannerVersion('', 'INFO  SonarScanner CLI 8.5.0.16571'), '8.5.0.16571');
  assert.equal(scannerVersion('SonarScanner CLI 7.3.0', ''), '7.3.0');
  assert.equal(scannerVersion('', 'INFO SonarScanner CLI 7.3.0'), '7.3.0');
  assert.equal(scannerVersion('SonarScanner CLI 7.3.0', 'SonarScanner CLI 7.3.0'), '7.3.0');
  assert.throws(() => scannerVersion('', 'no version'));
  assert.throws(() => scannerVersion('SonarScanner CLI 7.3.0', 'SonarScanner CLI 8.0.0'));
});

test('analyzer metadata is optional, plain numeric versions only, without inventing evidence', () => {
  assert.equal(analyzerVersion({ plugins: [] }), null);
  assert.equal(analyzerVersion({ plugins: [{ key: 'java', version: '1.2.3' }] }), null);
  for (const version of ['11.7.0.36965', '1.2', '1.2.3']) {
    assert.equal(analyzerVersion({ plugins: [{ key: 'javascript', version }] }), version);
  }
  for (const version of [undefined, null, 123, '', '11', ' 1.2.3', '1.2.3 ',
    '1.2.3\n', '1.2.3 (build 42)', '1.2.3-SNAPSHOT', 'unknown', '1.2.3+build', '1.'.repeat(60)]) {
    assert.equal(analyzerVersion({ plugins: [{ key: 'javascript', version }] }), null);
  }
  for (const plugins of [null, {}, { plugins: {} },
    { plugins: [{ key: 'javascript' }, { key: 'javascript' }] }]) {
    assert.throws(() => analyzerVersion(plugins));
  }
});

test('Cloud correlation hashes the real key and requires unique rule, project, file and line', () => {
  const { item } = fixture();
  const issue = { key: 'cloud-key', project: item.project, component: item.component,
    rule: item.rule, line: item.line };
  assert.equal(correlateCloud([issue], item).key, 'cloud-key');
  for (const issues of [[], [issue, issue],
    [{ ...issue, key: item.id }], [{ ...issue, project: 'elsewhere' }],
    [{ ...issue, component: 'fork-project:other.js' }], [{ ...issue, rule: 'javascript:S1' }],
    [{ ...issue, line: 7 }], [{ ...issue, pullRequest: '4' }],
  ]) assert.throws(() => correlateCloud(issues, item));
});

function localFixture() {
  const item = fixture().item;
  const original = { key: 'local-original', rule: item.rule, component: 'temporary:' + item.path,
    line: item.line, status: 'OPEN' };
  const f = { item, before: [original], after: [{ ...original, status: 'CLOSED', resolution: 'FIXED' }],
    unresolved: [], scans: [], queries: [], transitions: { analyses: [] } };
  f.scan = async revision => {
    f.scans.push(revision);
    return { id: 'analysis-' + f.scans.length, revision };
  };
  f.read = async unresolved => {
    f.queries.push(unresolved === true);
    return f.scans.length === 1 ? f.before : unresolved ? f.unresolved : f.after;
  };
  f.run = () => verifyScans(f.scan, f.read, item, base, head, 'temporary', f.transitions);
  return f;
}

test('two sequential exact revisions close the SAME key and query unresolved issues separately', async () => {
  const f = localFixture();
  await f.run();
  assert.deepEqual(f.scans, [base, head]);
  assert.deepEqual(f.queries, [true, false, true]);
  assert.equal(f.transitions.original.key, f.transitions.final.key);
  assert.equal(f.transitions.unresolvedForRuleFile, 0);
  assert.deepEqual(f.transitions.analyses.map(a => a.id), ['analysis-1', 'analysis-2']);
});

test('missing, ambiguous or wrongly located originals fail before the head scan', async () => {
  for (const mutate of [
    f => { f.before = []; },
    f => { f.before.push({ ...f.before[0], key: 'duplicate' }); },
    f => { f.before[0].line++; },
    f => { f.before[0].rule = 'javascript:S1'; },
    f => { f.before[0].component = 'temporary:other.js'; },
    f => { f.before[0].status = 'CLOSED'; },
    f => { delete f.before[0].status; },
  ]) {
    const f = localFixture(); mutate(f);
    await assert.rejects(f.run());
    assert.equal(f.scans.length, 1);
  }
});

test('a clean-looking head cannot substitute a new key, omit closure or leave a moved issue', async () => {
  for (const mutate of [
    f => { f.after = []; },
    f => { f.after[0].key = 'replacement'; },
    f => { f.after[0].status = 'OPEN'; delete f.after[0].resolution; },
    f => { delete f.after[0].resolution; },
    f => { f.after[0].resolution = 'FALSE-POSITIVE'; },
    f => { f.after[0].resolution = 'WONTFIX'; },
    f => { f.after[0].status = 'FIXED'; delete f.after[0].resolution; },
    f => { f.after[0].issueStatus = 'ACCEPTED'; delete f.after[0].resolution; },
    f => { f.after[0].component = 'temporary:other.js'; },
    f => { f.after[0].rule = 'javascript:S1'; },
    f => { f.after.push({ ...f.after[0] }); },
    f => { f.unresolved = [{ ...f.before[0], key: 'moved', line: 99 }]; },
    f => { f.scan = async revision => {
      f.scans.push(revision); return { id: 'same-analysis', revision };
    }; },
    f => { f.scan = async revision => {
      f.scans.push(revision); return { id: 'analysis-' + f.scans.length, revision: base };
    }; },
    f => { f.scan = async () => { throw new Error('Scanner failed'); }; },
    f => { f.read = async () => { throw new Error('API failed'); }; },
  ]) {
    const f = localFixture(); mutate(f);
    await assert.rejects(f.run());
  }
});

test('modern FIXED issue status is supported, but other rules/files are not this claim', async () => {
  const f = localFixture();
  f.after[0] = { ...f.after[0], status: undefined, issueStatus: 'FIXED' };
  f.unresolved = [{ ...f.before[0], component: 'temporary:another.js' },
    { ...f.before[0], rule: 'javascript:S1' }];
  await f.run();
  assert.equal(f.transitions.final.issueStatus, 'FIXED');
});
