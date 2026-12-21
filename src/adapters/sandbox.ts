import { randomUUID } from 'node:crypto';
import type { TestCounts } from '../policy/check.js';
import { run, type Run } from './process.js';
import { inspectOutdated } from './audit.js';

const image = 'node:24-bookworm';
const npmFlags = ['--ignore-scripts', '--no-fund', '--no-audit', '--fetch-retries=1'];
const writeManifests = "const fs=require('node:fs');const [pkg,lock]=JSON.parse(fs.readFileSync(0));fs.writeFileSync('package.json',pkg);fs.writeFileSync('package-lock.json',lock)";
const assertionCount = "const fs=require('node:fs');let n=0;for(const p of fs.readdirSync('test',{recursive:true}))if(p.endsWith('.js'))n+=(fs.readFileSync('test/'+p,'utf8').match(/\\b(?:assert\\b|expect\\s*\\(|should\\s*\\.)/g)||[]).length;console.log(n)";

export function counts(output: string, assertions: number): TestCounts {
  const lines = output.split('\n').map((line) => line.trimStart()).join('\n');
  const matches = [...lines.matchAll(/^(\d{1,12}) passing\b/gm)];
  const pending = [...lines.matchAll(/^(\d{1,12}) pending\b/gm)];
  const skipped = Number(pending[0]?.[1] ?? 0);
  const passed = Number(matches[0]?.[1]);
  if (matches.length !== 1 || pending.length > 1 || !passed || /^\d+ failing\b/m.test(lines)
    || !Number.isSafeInteger(passed + skipped) || !Number.isSafeInteger(assertions) || assertions < 1) {
    throw new Error('TESTS_FAILED');
  }
  return { total: passed + skipped, skipped, failed: 0, assertions };
}

type Task = (args: string[], online?: boolean, input?: string, outdated?: boolean) => Promise<{ code: number; stdout: string }>;
export class Sandbox {
  constructor(private readonly execute: Run = run) {}

  private async isolated<T>(task: (invoke: Task) => Promise<T>) {
    const volume = 'nightcrew-' + randomUUID();
    const docker = async (args: string[], input = '', outdated = false) => {
      const result = await this.execute({ file: 'docker', args, input, timeout: 630_000 });
      if (result.code !== 0 && !(outdated && result.code === 1)) throw new Error('BUILD_FAILED');
      return result;
    };
    const mount = ['-v', volume + ':/repo'];
    await docker(['volume', 'create', volume]);
    try {
      await docker(['run', '--rm', '--network', 'none', ...mount, image, 'install', '-d', '-o', 'node', '-g', 'node', '/repo/src']);
      return await task((args, online, input, outdated) => docker(['run', '--rm', '-i', '-u', 'node',
        '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory=1900m', '--cpus=4',
        '--pids-limit=256', ...mount, '-w', '/repo/src', ...(online ? [] : ['--network', 'none']),
        image, 'timeout', '600', ...args], input, outdated));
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
      const assertions = Number((await call(['node', '-e', assertionCount])).stdout.trim());
      await call(['npm', 'ci', ...npmFlags], true);
      await call(['npm', 'run', 'build']);
      try {
        return counts((await call(['npm', 'test'])).stdout, assertions);
      } catch { throw new Error('TESTS_FAILED'); }
    });
  }
}
