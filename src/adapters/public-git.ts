import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePolicy } from '../policy/loader.js';
import { run, type Run } from './process.js';

const options = ['-c', 'credential.helper=', '-c', 'core.askPass=', '-c', 'http.followRedirects=false'];
const paths = ['package.json', 'package-lock.json'];
const maxBytes = 1024 ** 2;
function ensure(ok: boolean): asserts ok {
  if (!ok) throw new Error('Public Git read refused');
}
function validSha(value: string): boolean { return value.length === 40 && /^[0-9a-f]{40}$/.test(value); }

/** Anonymous, pinned manifest reads in a disposable bare repository. */
export async function publicGit(repo: string, execute: Run = run) {
  const target = parsePolicy(JSON.stringify({ target: { repo } })).target;
  ensure(!/[\r\n]/.test(target.repo));
  const url = 'https://github.com/' + target.repo + '.git';
  async function git(args: string[], cwd?: string): Promise<string> {
    const result = await execute({ file: 'git', args: [...options, ...args], timeout: 60000,
      ...(cwd === undefined ? {} : { cwd }) });
    ensure(result.code === 0);
    return result.stdout;
  }
  async function remote() {
    const lines = (await git(['ls-remote', '--symref', url, 'HEAD'])).split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    ensure(lines.length === 2);
    const ref = /^ref: refs\/heads\/([^\r\n]+)\tHEAD$/.exec(lines[0]!);
    const head = /^([0-9a-f]{40})\tHEAD$/.exec(lines[1]!);
    ensure(!!ref && !!head);
    const branch = parsePolicy(JSON.stringify({ target: { repo: target.repo, base_branch: ref[1] } })).target.base_branch;
    ensure(validSha(head[1]!));
    return { branch, sha: head[1]! };
  }
  const initial = await remote();
  const directory = await mkdtemp(join(tmpdir(), 'nightcrew-public-git-'));
  try {
    await chmod(directory, 0o700);
    await git(['init', '--bare'], directory);
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }

  let closed = false;
  let pending: Promise<unknown> = Promise.resolve();
  let closing: Promise<void> | undefined;
  const trees = new Map<string, Promise<Map<string, string>>>();
  function serial<T>(operation: () => Promise<T>): Promise<T> {
    if (closed) return Promise.reject(new Error('Public Git reader closed'));
    const next = pending.then(operation);
    pending = next.catch(() => undefined);
    return next;
  }
  async function tree(sha: string) {
    let result = trees.get(sha);
    if (!result) {
      result = (async () => {
        await git(['fetch', '--depth=1', '--no-tags', url, sha], directory);
        const text = await git(['ls-tree', '-z', sha, '--', ...paths], directory);
        const entries = new Map<string, string>();
        const records = text.split('\0');
        ensure(records.pop() === '');
        for (const record of records) {
          const entry = /^100644 blob ([0-9a-f]{40})\t(package\.json|package-lock\.json)$/.exec(record);
          ensure(!!entry && entry[0] === record && validSha(entry[1]!) && !entries.has(entry[2]!));
          entries.set(entry[2]!, entry[1]!);
        }
        return entries;
      })();
      trees.set(sha, result);
    }
    return result;
  }
  function check(sha: string, path: string) { ensure(validSha(sha) && paths.includes(path)); }
  return {
    branch: initial.branch,
    base: () => serial(async () => {
      const current = await remote();
      ensure(current.branch === initial.branch);
      return current.sha;
    }),
    has: (sha: string, path: string) => serial(async () => {
      check(sha, path);
      return (await tree(sha)).has(path);
    }),
    file: (sha: string, path: string) => serial(async () => {
      check(sha, path);
      const oid = (await tree(sha)).get(path);
      ensure(oid !== undefined);
      const sizeText = await git(['cat-file', '-s', oid], directory);
      const size = Number(sizeText);
      ensure(Number.isSafeInteger(size) && size >= 0 && size <= maxBytes
        && (sizeText === String(size) || sizeText === size + '\n'));
      const text = await git(['cat-file', 'blob', oid], directory);
      ensure(Buffer.byteLength(text, 'utf8') === size && size <= maxBytes);
      return text;
    }),
    close: (): Promise<void> => {
      closed = true;
      closing ??= pending.then(() => rm(directory, { recursive: true, force: true }));
      return closing;
    },
  };
}
