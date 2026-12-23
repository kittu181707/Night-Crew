import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';

export async function request(url, authorization, params, fetchResponse = globalThis.fetch) {
  const response = await fetchResponse(url, { redirect: 'error', signal: globalThis.AbortSignal.timeout(15000),
    headers: { ...(authorization && { authorization }), accept: 'application/json', 'user-agent': 'night-crew-local-replay' },
    ...(params !== undefined && { method: 'POST', body: new globalThis.URLSearchParams(params) }) });
  if (!response.ok) {
    const error = new Error('HTTP request failed');
    error.code = 'HTTP_ERROR';
    error.httpStatus = response.status;
    throw error;
  }
  if (!response.body) return Buffer.alloc(0);
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > 2 * 1024 * 1024) throw new Error('Response limit');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export async function json(url, auth, params, fetchResponse) {
  const text = (await request(url, auth, params, fetchResponse)).toString('utf8');
  return text.trim() ? JSON.parse(text) : null;
}

export function scannerVersion(stdout, stderr) {
  const versions = [...(stdout + '\n' + stderr).matchAll(/SonarScanner CLI ([\w.+-]+)/g)]
    .map(match => match[1]);
  assert.ok(versions.length > 0);
  assert.equal(new Set(versions).size, 1);
  return versions[0];
}
// Bundled analyzers need not appear in plugins/installed. Never normalize display text
// into a claimed version; the inspected server image remains the authoritative pin.
export function analyzerVersion(plugins) {
  assert.ok(Array.isArray(plugins?.plugins));
  const analyzers = plugins.plugins.filter(plugin => plugin?.key === 'javascript');
  assert.ok(analyzers.length <= 1);
  const version = analyzers[0]?.version;
  return typeof version === 'string' && version.length <= 100
    && /^\d+(?:\.\d+){1,3}$/.test(version) ? version : null;
}
export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export const itemId = key => 'sonar-' + hash(key).slice(0, 16);
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);

export function validateReceipt(receipt, policy, policyBytes) {
  const item = receipt.item;
  const pinnedRepo = policy.target?.repo;
  assert.equal(typeof pinnedRepo, 'string');
  assert.equal(pinnedRepo.trim(), pinnedRepo);
  assert.match(pinnedRepo, /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?\/[a-zA-Z0-9_.-]{1,100}$/);
  assert.ok(!['.', '..'].includes(pinnedRepo.split('/')[1]));
  assert.equal(receipt.policyHash, hash(policyBytes));
  assert.equal(policy.trust_level, 1);
  assert.equal(policy.classes?.sonar_fixes?.enabled, true);
  assert.ok(policy.classes.sonar_fixes.allowed_rules.includes(item?.rule));
  assert.match(policy.target.sonar_project_key, /^[\w.-]+$/);
  assert.equal(item?.class, 'sonar_fixes');
  assert.match(item.id, /^sonar-[a-f0-9]{16}$/);
  assert.match(item.rule, /^javascript:S\d+$/);
  assert.ok(Number.isSafeInteger(item.line) && item.line > 0);
  assert.equal(typeof item.path, 'string');
  assert.ok(item.path.split('/').every(part => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part)));
  assert.ok(item.path.startsWith('src/') && item.path.endsWith('.js'));
  assert.ok(sha(receipt.base) && sha(receipt.head) && receipt.base !== receipt.head);
  assert.ok(Number.isSafeInteger(receipt.pr) && receipt.pr > 0);
  assert.equal(receipt.url, `https://github.com/${pinnedRepo}/pull/${receipt.pr}`);
  const component = policy.target.sonar_project_key + ':' + item.path;
  assert.equal(receipt.finding?.component, component);
  assert.equal(receipt.finding.rule, item.rule);
  assert.equal(receipt.finding.itemId, item.id);
  assert.equal(receipt.finding.head, receipt.head);
  assert.equal(receipt.finding.pr, receipt.pr);
  return { ...item, component, project: policy.target.sonar_project_key };
}

export function correlateCloud(issues, item) {
  const matches = issues.filter(issue => typeof issue.key === 'string' && itemId(issue.key) === item.id);
  assert.equal(matches.length, 1);
  const issue = matches[0];
  assert.equal(issue.project, item.project);
  assert.equal(issue.component, item.component);
  assert.equal(issue.rule, item.rule);
  assert.equal(issue.line, item.line);
  assert.ok(!issue.pullRequest);
  assert.match(issue.key, /^[a-zA-Z0-9_-]{1,200}$/);
  return { key: issue.key, rule: issue.rule, component: issue.component, line: issue.line };
}

const live = issue => !['FIXED', 'CLOSED', 'RESOLVED'].includes(issue.status)
  && !issue.resolution && !['FIXED', 'FALSE_POSITIVE', 'ACCEPTED'].includes(issue.issueStatus);

// Both issue lists are complete, project-scoped results, not saved fixtures.
export async function verifyScans(scan, readIssues, item, base, head, project, transitions,
  setStage = () => {}) {
  const component = project + ':' + item.path;
  const before = await scan(base);
  setStage('ISSUE_TRANSITION_FAILED');
  transitions.analyses.push(before);
  const original = (await readIssues(true)).filter(issue => live(issue) && issue.rule === item.rule
    && issue.component === component && issue.line === item.line);
  assert.equal(original.length, 1);
  assert.match(original[0].key, /^[a-zA-Z0-9_-]{1,200}$/);
  assert.ok(['OPEN', 'CONFIRMED', 'REOPENED'].includes(original[0].status)
    || ['OPEN', 'CONFIRMED'].includes(original[0].issueStatus));
  transitions.original = { key: original[0].key, rule: item.rule, component,
    line: item.line, status: original[0].status, issueStatus: original[0].issueStatus };
  const after = await scan(head);
  setStage('ISSUE_TRANSITION_FAILED');
  transitions.analyses.push(after);
  assert.notEqual(before.id, after.id);
  assert.equal(before.revision, base);
  assert.equal(after.revision, head);
  const issues = await readIssues();
  const tracked = issues.filter(issue => issue.key === original[0].key);
  assert.equal(tracked.length, 1);
  assert.equal(tracked[0].rule, item.rule);
  assert.equal(tracked[0].component, component);
  assert.ok(tracked[0].resolution === 'FIXED' || tracked[0].issueStatus === 'FIXED');
  const unresolved = await readIssues(true);
  assert.ok(!unresolved.some(issue => issue.rule === item.rule && issue.component === component));
  transitions.unresolvedForRuleFile = 0;
  transitions.final = { key: tracked[0].key, status: tracked[0].status,
    issueStatus: tracked[0].issueStatus, resolution: tracked[0].resolution };
}
