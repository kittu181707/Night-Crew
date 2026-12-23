import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { setTimeout as wait } from 'node:timers/promises';
import { parse } from 'yaml';
import { hash, request, json, scannerVersion, analyzerVersion, validateReceipt, correlateCloud, verifyScans } from './replay-finding-support.js';

const { URL, URLSearchParams, TextDecoder } = globalThis;
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const serverImage = 'sonarqube:community';
const scannerImage = 'sonarsource/sonar-scanner-cli:latest';
const label = 'Independent local same-rule reproduction only; NOT Cloud resolution or merge permission.';
const id = 'replay-' + randomUUID();
const evidence = { kind: 'independent-local-same-rule-reproduction', label,
  timestamp: new Date().toISOString(), verdict: 'failed', transitions: { analyses: [] } };
const output = join(root, 'runs', id + '.json');
let stage = 'INPUT_INVALID';
let directory;
let containerAttempted = false;
// Deliberately do not inherit Cloud/GitHub tokens or scanner configuration.
const env = Object.fromEntries(['SystemRoot', 'SYSTEMROOT', 'HOME', 'USERPROFILE',
  'TEMP', 'TMP', 'DOCKER_CONFIG'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
const trustedDocker = {
  win32: {
    executable: 'C:/Program Files/Docker/Docker/resources/bin/docker.exe',
    path: 'C:/Program Files/Docker/Docker/resources/bin;C:/Windows/System32',
  },
  linux: { executable: '/usr/bin/docker', path: '/usr/bin:/bin' },
  darwin: {
    executable: '/Applications/Docker.app/Contents/Resources/bin/docker',
    path: '/Applications/Docker.app/Contents/Resources/bin:/usr/bin:/bin',
  },
}[process.platform];
const command = (args, extraEnv = {}, versionOnly = false) => {
  assert.ok(trustedDocker);
  const result = spawnSync(trustedDocker.executable, args, {
    encoding: 'utf8', windowsHide: true, timeout: 360000, maxBuffer: 4 * 1024 * 1024,
    env: { ...env, ...extraEnv, PATH: trustedDocker.path }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.ok(!result.error && result.status === 0);
  if (versionOnly) {
    stage = 'SCANNER_VERSION_FAILED';
    return scannerVersion(result.stdout, result.stderr);
  }
  return result.stdout.trim();
};
const docker = (...args) => command(args);

async function until(read) {
  const end = Date.now() + 300000;
  while (Date.now() < end) {
    const result = await read();
    if (result) return result;
    await wait(2000);
  }
  throw new Error('Timed out');
}
async function allIssues(api, params) {
  const issues = [];
  let total;
  for (let p = 1; p <= 10; p++) {
    const page = await api('issues/search?' + new URLSearchParams({ ...params, p: String(p), ps: '100' }));
    assert.ok(Array.isArray(page.issues) && Number.isSafeInteger(page.paging?.total));
    total ??= page.paging.total;
    assert.equal(page.paging.total, total);
    assert.ok(total >= 0 && total <= 1000);
    issues.push(...page.issues);
    if (issues.length === total) {
      assert.equal(new Set(issues.map(issue => issue.key)).size, total);
      return issues;
    }
    assert.ok(issues.length < total && page.issues.length === 100);
  }
  throw new Error('Incomplete issues');
}

async function run() {
  assert.equal(process.argv.length, 3);
  const trial = process.argv[2];
  assert.match(trial, /^trial-[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.ok(trial.length <= 100);
  const run = join(root, 'runs', trial);
  const names = readdirSync(run).filter(name => name.endsWith('.json'));
  assert.equal(names.length, 1);
  const receipt = JSON.parse(readFileSync(join(run, names[0]), 'utf8'));
  const policyBytes = readFileSync(join(root, 'policies', 'trials', trial + '.yml'));
  const policy = parse(policyBytes.toString('utf8'));
  const item = validateReceipt(receipt, policy, policyBytes);
  const pinnedRepo = policy.target.repo;
  Object.assign(evidence, { trial, prUrl: receipt.url, policyHash: hash(policyBytes),
    rule: item.rule, path: item.path, base: receipt.base, head: receipt.head });

  stage = 'PUBLIC_BINDING_FAILED';
  const github = path => json('https://api.github.com/repos/' + pinnedRepo + path);
  const repo = await github('');
  assert.equal(repo.full_name, pinnedRepo);
  assert.equal(repo.fork, true);
  assert.equal(repo.private, false);
  const pr = await github('/pulls/' + receipt.pr);
  assert.equal(pr.html_url, receipt.url);
  assert.equal(pr.number, receipt.pr);
  assert.equal(pr.base.repo.full_name, pinnedRepo);
  assert.equal(pr.head.repo.full_name, pinnedRepo);
  assert.equal(pr.base.ref, policy.target.base_branch);
  assert.equal(pr.base.sha, receipt.base);
  assert.equal(pr.head.sha, receipt.head);
  const cloud = path => json('https://sonarcloud.io/api/' + path);
  evidence.cloudSource = correlateCloud(await allIssues(cloud, {
    componentKeys: item.project, rules: item.rule,
  }), item);
  const sources = [];
  for (const sha of [receipt.base, receipt.head]) {
    const bytes = await request(`https://raw.githubusercontent.com/${pinnedRepo}/${sha}/${item.path}`);
    assert.ok(bytes.length > 0 && !bytes.includes(0));
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    sources.push(bytes);
  }
  assert.notEqual(hash(sources[0]), hash(sources[1]));
  evidence.files = sources.map((bytes, index) => ({ revision: [receipt.base, receipt.head][index],
    sha256: hash(bytes), bytes: bytes.length }));
  stage = 'LOCAL_REPRODUCTION_FAILED';
  await reproduce(item, receipt, sources);
  evidence.verdict = 'reproduced_locally';
}

async function reproduce(item, receipt, sources) {
  const image = tag => {
    const rows = JSON.parse(docker('image', 'inspect', tag));
    assert.equal(rows.length, 1);
    assert.match(rows[0].Id, /^sha256:[a-f0-9]{64}$/);
    return rows[0].Id;
  };
  stage = 'IMAGE_INSPECTION_FAILED';
  const serverId = image(serverImage);
  const scannerId = image(scannerImage);
  evidence.localProject = id;
  evidence.server = { image: serverImage, imageId: serverId };
  evidence.scanner = { image: scannerImage, imageId: scannerId };
  stage = 'LOCAL_WORKSPACE_FAILED';
  directory = mkdtempSync(join(tmpdir(), 'crew-replay-'));
  chmodSync(directory, 0o755);
  const source = join(directory, ...item.path.split('/'));
  mkdirSync(dirname(source), { recursive: true });
  stage = 'SERVER_START_FAILED';
  containerAttempted = true;
  docker('run', '--pull=never', '--rm', '-d', '--name', id, '-p', '127.0.0.1::9000',
    '-e', 'SONAR_ES_BOOTSTRAP_CHECKS_DISABLE=true', '--memory=3900m', serverId);
  const binding = docker('port', id, '9000');
  assert.match(binding, /^127\.0\.0\.1:\d{1,5}$/);
  const port = Number(binding.slice('127.0.0.1:'.length));
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
  const origin = new URL('http://127.0.0.1/api/');
  origin.port = String(port);
  assert.equal(origin.hostname, '127.0.0.1');
  let password = 'admin';
  const apiStages = {
    'system/status': 'SERVER_READINESS_FAILED',
    'users/change_password': 'PASSWORD_CHANGE_FAILED',
    'user_tokens/generate': 'TOKEN_GENERATION_FAILED',
    'projects/create': 'PROJECT_CREATION_FAILED',
    'qualityprofiles/create': 'PROFILE_CREATION_FAILED',
    'qualityprofiles/activate_rule': 'RULE_ACTIVATION_FAILED',
    'qualityprofiles/add_project': 'PROFILE_ASSIGNMENT_FAILED',
    'rules/search': 'RULE_VERIFICATION_FAILED',
    'qualityprofiles/search': 'PROFILE_VERIFICATION_FAILED',
    'plugins/installed': 'ANALYZER_VERSION_FAILED',
    'project_analyses/search': 'ANALYSIS_VERIFICATION_FAILED',
    'issues/search': 'ISSUE_TRANSITION_FAILED',
  };
  const api = (path, params) => {
    stage = apiStages[path.split('?')[0]] ?? 'LOCAL_API_FAILED';
    const url = new URL(path, origin);
    assert.equal(url.origin, origin.origin);
    assert.ok(url.pathname.startsWith('/api/'));
    return json(url, 'Basic ' + Buffer.from('admin:' + password).toString('base64'), params);
  };
  await until(async () => (await api('system/status').catch(() => null))?.status === 'UP');
  evidence.server.version = (await api('system/status')).version;
  assert.match(evidence.server.version, /^[a-zA-Z0-9.+_-]{1,100}$/);
  const next = 'Nc!' + randomBytes(22).toString('hex');
  await api('users/change_password', { login: 'admin', previousPassword: password, password: next });
  password = next;
  const { token } = await api('user_tokens/generate', { name: id });
  assert.ok(typeof token === 'string' && token.length > 0);
  await api('projects/create', { name: id, project: id, mainBranch: 'main' });
  const profile = await api('qualityprofiles/create', { name: id, language: 'js' });
  const profileKey = profile.profile?.key;
  assert.ok(typeof profileKey === 'string' && profileKey.length > 0);
  await api('qualityprofiles/activate_rule', { key: profileKey, rule: item.rule });
  await api('qualityprofiles/add_project', { language: 'js', qualityProfile: id, project: id });
  const active = await api('rules/search?' + new URLSearchParams({
    qprofile: profileKey, activation: 'true', rule_key: item.rule, ps: '100',
  }));
  assert.equal(active.total === undefined ? active.paging?.total : active.total, 1);
  assert.equal(active.rules?.[0]?.key, item.rule);
  const assigned = await api('qualityprofiles/search?' + new URLSearchParams({ project: id, language: 'js' }));
  assert.equal(assigned.profiles?.filter(row => row.key === profileKey).length, 1);
  evidence.profile = { key: profileKey, ruleActive: true };
  const plugins = await api('plugins/installed');
  evidence.scanner.analyzerVersion = analyzerVersion(plugins);
  let index = 0;
  async function scan(revision) {
    const bytes = sources[index++];
    writeFileSync(source, bytes, { mode: 0o644 });
    stage = 'SCANNER_EXECUTION_FAILED';
    const version = command(['run', '--pull=never', '--rm', '--network', 'container:' + id,
      '-e', 'SONAR_TOKEN', '-e', 'SONAR_HOST_URL=http://127.0.0.1:9000',
      '-v', directory + ':/usr/src:ro', scannerId, '-Dsonar.projectKey=' + id,
      '-Dsonar.sources=src', '-Dsonar.sourceEncoding=UTF-8',
      '-Dsonar.working.directory=/tmp/analysis', '-Dsonar.scm.revision=' + revision,
      '-Dsonar.scm.disabled=true', '-Dsonar.scanner.skipJreProvisioning=true'], { SONAR_TOKEN: token }, true);
    if (evidence.scanner.version) assert.equal(version, evidence.scanner.version);
    evidence.scanner.version = version;
    const analysis = await until(async () => {
      const page = await api('project_analyses/search?' + new URLSearchParams({ project: id, ps: '1' }));
      return page.analyses?.[0]?.revision === revision ? page.analyses[0] : null;
    });
    assert.match(analysis.key, /^[a-zA-Z0-9_-]{1,200}$/);
    assert.ok(typeof analysis.date === 'string' && analysis.date.length <= 40
      && Number.isFinite(Date.parse(analysis.date)));
    return { id: analysis.key, revision: analysis.revision, at: analysis.date };
  }
  await verifyScans(scan, unresolved => allIssues(api, {
    componentKeys: id, rules: item.rule, ...(unresolved && { resolved: 'false' }),
  }),
    item, receipt.base, receipt.head, id, evidence.transitions, nextStage => { stage = nextStage; });
}

try {
  await run();
} catch (error) {
  evidence.verdict = 'failed';
  evidence.reason = stage;
  // Never persist arbitrary messages, response bodies, URLs or scanner output.
  if (error?.code === 'HTTP_ERROR' && Number.isInteger(error.httpStatus)
    && error.httpStatus >= 100 && error.httpStatus <= 599) {
    evidence.diagnostic = { code: 'HTTP_ERROR', httpStatus: error.httpStatus };
  } else if (error?.code === 'ERR_ASSERTION') {
    evidence.diagnostic = { code: 'ASSERTION_FAILED' };
  }
} finally {
  try {
    if (containerAttempted) docker('stop', id);
  } catch { evidence.verdict = 'failed'; evidence.reason = 'CLEANUP_FAILED'; }
  try {
    if (directory) rmSync(directory, { recursive: true, force: true });
  } catch { evidence.verdict = 'failed'; evidence.reason = 'CLEANUP_FAILED'; }
  evidence.ended = new Date().toISOString();
  const bytes = JSON.stringify(evidence, null, 2) + '\n';
  assert.ok(Buffer.byteLength(bytes) < 32768);
  writeFileSync(output, bytes, { flag: 'wx', mode: 0o600 });
  process.stdout.write(label + '\n' + id + '.json · ' + evidence.verdict + '\n');
  if (evidence.verdict === 'failed') process.exitCode = 1;
}
