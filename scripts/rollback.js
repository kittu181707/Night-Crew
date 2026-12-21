import { execFileSync } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import assert from 'node:assert/strict';
import { watch } from '../dist/src/crew/merge.js';
import { loadPolicy } from '../dist/src/policy/loader.js';

const { fetch, URLSearchParams, AbortSignal } = globalThis;
const repo = mkdtempSync(join(tmpdir(), 'crew-red-'));
const project = 'rollback-' + randomUUID();
const server = project;
const exec = (cmd, args, options = {}) => execFileSync(cmd, args, {
  encoding: 'utf8', windowsHide: true, timeout: 360000, ...options,
}).trim();
const docker = (...args) => exec('docker', args);
const git = (...args) => exec('git', ['-c','user.name=Night Crew Test','-c','user.email=integration@example.invalid',
  '-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null', ...args], { cwd:repo });
const revision = () => git('rev-parse','HEAD');
const tree = sha => git('rev-parse', sha + '^{tree}');
const lock = loadPolicy('nightcrew.yml');
const started = new Date().toISOString();
const scans = [];
const record = () => process.stdout.write('Local rollback test · ' + scans.length + ' scans\n');

async function exercise() {
  const port = docker('port', server, '9000').split(':').at(-1);
  const url = 'http://127.0.0.1:' + Number(port) + '/api/';
  const login = 'admin';
  let password = login;
  async function api(path, params) {
    const response = await fetch(url + path, {
      headers: { authorization: 'Basic ' + Buffer.from(login + ':' + password).toString('base64') },
      ...(params && { method: 'POST', body: new URLSearchParams(params) }),
      redirect:'error', signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(path.split('?')[0] + ' returned ' + response.status);
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }
  async function until(read) {
    const end = Date.now() + 300000;
    while (Date.now() < end) {
      const value = await read();
      if (value) return value;
      await wait(2000);
    }
    throw new Error('Local SonarQube timed out');
  }
  await until(async () => (await api('system/status').catch(() => null))?.status === 'UP');
  const next = 'Nc!' + randomBytes(22).toString('hex');
  await api('users/change_password', { login, previousPassword: password, password: next });
  password = next;
  const { token } = await api('user_tokens/generate', { name:project });
  await api('projects/create', { name:project, project, mainBranch:'main' });
  const gate = await api('qualitygates/create', { name:project });
  await api('qualitygates/create_condition', { gateName:gate.name, metric:'violations', op:'GT', error:'0' });
  await api('qualitygates/select', { gateName:gate.name, projectKey:project });

  async function scan() {
    const head = revision();
    exec('docker', ['run','--rm','--network','container:' + server, '-e','SONAR_TOKEN',
      '-e','SONAR_HOST_URL=http://127.0.0.1:9000', '-v', repo + ':/usr/src:ro',
      'sonarsource/sonar-scanner-cli:latest', '-Dsonar.projectKey=' + project, '-Dsonar.sources=src',
      '-Dsonar.working.directory=/tmp/analysis','-Dsonar.scm.revision=' + head, '-Dsonar.scm.disabled=true',
      '-Dsonar.scanner.skipJreProvisioning=true'], { env:{...process.env,SONAR_TOKEN:token} });
    const analysis = await until(async () => {
      const { analyses } = await api('project_analyses/search?project=' + project + '&ps=1');
      return analyses[0]?.revision === head ? analyses[0] : null;
    });
    const { projectStatus } = await api('qualitygates/project_status?analysisId=' + analysis.key);
    const { paging } = await api('issues/search?componentKeys=' + project + '&resolved=false&ps=1');
    const result = { head, status: projectStatus.status, newIssues:paging.total };
    scans.push({ ...result, analysis:analysis.key, at:analysis.date, conditions: projectStatus.conditions });
    process.stdout.write('Local SonarQube · ' + head + ' · ' + result.status + ' · issues ' + paging.total + '\n');
    return result;
  }
  git('init','-q','-b','main');
  mkdirSync(join(repo,'src'));
  const path = join(repo,'src','compare.js');
  writeFileSync(path, 'export function equal(left, right) { return left === right; }\n');
  git('add','src');
  git('commit','-qm','Added comparison for the isolated rollback test');
  const base = revision();
  assert.equal((await scan()).status,'OK');
  assert.equal(scans[0].newIssues,0);
  git('switch','-qc','red-test');
  writeFileSync(path, 'export function equal(left, right) { return left === left; }\n');
  git('commit','-qam','Introduced a comparison fault in the isolated test');
  const head = revision();
  git('switch','-q','main');
  git('merge','--squash','red-test');
  git('commit','-qm','Squashed the isolated test change');
  const merged = revision();
  assert.equal(tree(merged), tree(head));
  const receipt = { kind:'isolated-post-merge-test', started, project, base, head, merged, attempts:[], scans };
  await watch({
    lock, save: record,
    services: {
      sonar: { gate: async (_branch, sha) => {
        assert.equal(sha, revision());
        return scan();
      } },
      git: {
        base: async () => revision(),
        revert: async (sha, parent) => {
          assert.equal(revision(), sha);
          assert.equal(git('rev-parse','HEAD^'), parent);
          git('revert','--no-edit',sha);
          return revision();
        },
      },
    },
  }, receipt, merged);
  assert.equal(receipt.verdict,'reverted');
  assert.equal(receipt.reverted,revision());
  assert.equal(tree(receipt.reverted),tree(base));
  assert.equal((await scan()).status,'OK');
  const file = join('runs',project + '.json');
  writeFileSync(file, JSON.stringify({...receipt, originalTree:tree(base), restoredTree:tree(revision()),
    ended:new Date().toISOString()}, null, 2) + '\n', { flag:'wx' });
  process.stdout.write('Verified automatic revert · ' + file + '\n');
}
try {
  docker('run','--rm','-d','--name',server,'-p','127.0.0.1::9000','-e','SONAR_ES_BOOTSTRAP_CHECKS_DISABLE=true',
    '--memory=3900m','sonarqube:community');
  try { await exercise(); } finally { docker('stop',server); }
} finally { rmSync(repo, {recursive:true, force:true}); }
