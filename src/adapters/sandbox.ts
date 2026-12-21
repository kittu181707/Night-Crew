import { randomUUID } from 'node:crypto';
import type { TestCounts } from '../policy/check.js';
import { run, type Run } from './process.js';
import { inspectOutdated } from './audit.js';

import { project, type ProjectOptions } from './project.js';
import { counts, diagnostics, TestsFailed } from './results.js';
export { counts } from './results.js';
const npmFlags = ['--ignore-scripts', '--no-fund', '--no-audit', '--fetch-retries=1'];
const writeManifests = "const fs=require('node:fs');const [pkg,lock]=JSON.parse(fs.readFileSync(0));fs.writeFileSync('package.json',pkg);fs.writeFileSync('package-lock.json',lock)";
const assertionCount = `
const fs = require('node:fs');
let n = 0;
for (const path of JSON.parse(fs.readFileSync(0,'utf8'))) {
  if (!fs.lstatSync(path).isFile()) throw Error('Expected regular file');
  const source = fs.readFileSync(path,'utf8');
  n += (source.match(/\\b(?:assert\\b|expect\\s*\\(|should\\s*\\.)/g) || []).length;
}
console.log(n);`;

type Task = (args: string[], online?: boolean, input?: string, outdated?: boolean, diagnostics?: boolean) => ReturnType<Run>;
export class Sandbox {
  constructor(private readonly execute: Run = run, private readonly options: ProjectOptions = {}) {}

  private async isolated<T>(task: (invoke: Task) => Promise<T>) {
    const image = this.options.nodeImage ?? 'node:24-bookworm';
    if (!/^node:\d+(?:\.\d+){0,2}-(?:bookworm|trixie)(?:-slim)?$/.test(image)) throw new Error('Unsupported Node image');
    const volume = 'nightcrew-' + randomUUID();
    const docker = async (args: string[], input = '', outdated = false, diagnostics = false) => {
      const result = await this.execute({ file: 'docker', args, input, diagnostics, timeout: 630_000 });
      if (result.code !== 0 && !diagnostics && !(outdated && result.code === 1)) throw new Error('BUILD_FAILED');
      return result;
    };
    const mount = ['-v', volume + ':/repo'];
    await docker(['volume', 'create', volume]);
    try {
      await docker(['run', '--rm', '--network', 'none', ...mount, image, 'install', '-d', '-o', 'node', '-g', 'node', '/repo/src']);
      return await task((args, online, input, outdated, diagnostics) => docker(['run', '--rm', '-i', '-u', 'node',
        '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory=1900m', '--cpus=4',
        '--pids-limit=256', '-e', 'COREPACK_HOME=/repo/src/.corepack-cache', ...mount, '-w', '/repo/src', ...(online ? [] : ['--network', 'none']),
        image, 'timeout', '600', ...args], input, outdated, diagnostics));
    } finally {
      await docker(['volume', 'rm', volume]);
    }
  }

  async audit(manifest: string, lock: string) {
    return (await this.inventory(manifest, lock)).workItems;
  }

  async inventory(manifest: string, lock: string) {
    return this.isolated(async (call) => {
      await call(['node', '-e', writeManifests], false, JSON.stringify([manifest, lock]));
      await call(['npm', 'ci', ...npmFlags], true);
      const result = await call(['npm', 'outdated', '--json', '--depth=0', '--fetch-retries=1', '--ignore-scripts'], true, '', true);
      return inspectOutdated(result.code, result.stdout);
    });
  }

  async refresh(manifest: string, lock: string) {
    return this.isolated(async (call) => {
      await call(['node', '-e', writeManifests], false, JSON.stringify([manifest, lock]));
      await call(['npm', 'install', '--package-lock-only', ...npmFlags], true);
      return (await call(['cat', 'package-lock.json'])).stdout;
    });
  }

  async test(repo: string, sha: string): Promise<TestCounts> {
    if (!/^[\w-]+\/[\w.-]+$/.test(repo) || !/^[a-f0-9]{40}$/.test(sha)) throw new Error('BUILD_FAILED');
    return this.isolated(async (call) => {
      await call(['git', 'init', '-q']);
      await call(['git', 'fetch', '-q', '--depth=1', 'https://github.com/' + repo + '.git', sha], true);
      await call(['git', 'checkout', '-q', '--detach', 'FETCH_HEAD']);
      if ((await call(['git', 'rev-parse', 'HEAD'])).stdout.trim() !== sha) throw new Error('BUILD_FAILED');
      const files = (await call(['git', 'ls-files', '-z'])).stdout.split('\0');
      const plan = project((await call(['cat', 'package.json'])).stdout, files, this.options);
      const assertions = Number((await call(['node', '-e', assertionCount], false, plan.assertionInput)).stdout.trim());
      await call(plan.install, true);
      if (plan.build) await call(plan.build);
      const result = await call(plan.test, false, '', false, true);
      const evidence = diagnostics(result.stdout, result.stderr);
      if (result.code !== 0) throw new TestsFailed(evidence, result.code);
      try {
        return counts(result.stdout + '\n' + (result.stderr ?? ''), assertions);
      } catch { throw new TestsFailed(evidence, result.code); }
    });
  }
}
