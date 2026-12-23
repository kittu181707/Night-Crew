import { z } from 'zod';
import type { LockedPolicy } from '../policy/loader.js';
import { safePath } from '../policy/paths.js';
import { sha as digest } from './http.js';
import { run, type Run } from './process.js';

const sha = digest.length(40);
const branch = /^nightcrew\/[0-9a-f]{32}(?![\s\S])/;
const applied = 'Applied a Night Crew maintenance change\n\nAssisted-by: Tirion';
const proposal = 'Proposed by Tirion. Policy checks passed. Review fresh tests and SonarQube before merging.\n\nAssisted-by: Tirion';
const maxBytes = 8 * 1024 ** 2;
const entry = z.strictObject({
  path: z.string().refine(safePath), mode: z.literal('100644'), type: z.literal('blob'),
  content: z.string().max(1048576),
});

function ensure(ok: unknown): asserts ok {
  if (!ok) throw new Error('GitHub transport refused');
}

function writeBody(path: string, method: string, input: unknown, lock: LockedPolicy): unknown {
  const { trust_level: level, target } = lock.policy;
  ensure(level === 1 || level === 2);
  if (method === 'POST') {
    if (path === '/git/trees') {
      return z.strictObject({ base_tree: sha, tree: z.array(entry).min(1).max(lock.policy.limits.max_files_per_change)
        .refine((items) => new Set(items.map((item) => item.path)).size === items.length) }).parse(input);
    }
    if (path === '/git/commits') {
      return z.strictObject({ tree: sha, parents: z.tuple([sha]), message: z.string().refine((value) =>
        value === applied || (level === 2 && /^Reverted Night Crew squash [0-9a-f]{40} after a red quality gate(?![\s\S])/.test(value))) }).parse(input);
    }
    if (path === '/git/refs') {
      return z.strictObject({ ref: z.string().regex(/^refs\/heads\/nightcrew\/[0-9a-f]{32}(?![\s\S])/), sha }).parse(input);
    }
    if (path === '/pulls') {
      return z.strictObject({ head: z.string().regex(branch), base: z.literal(target.base_branch),
        title: z.string().regex(/^Night Crew maintenance [a-z0-9-]{1,48}(?![\s\S])/i), body: z.literal(proposal) }).parse(input);
    }
  }
  ensure(level === 2);
  if (method === 'PATCH' && path === '/git/refs/heads/' + target.base_branch) {
    return z.strictObject({ sha, force: z.literal(false) }).parse(input);
  }
  if (method === 'PUT' && /^\/pulls\/[1-9][0-9]*\/merge$/.test(path)) {
    ensure(Number.isSafeInteger(Number(path.split('/')[2])));
    return z.strictObject({ sha, merge_method: z.literal('squash'), commit_message: z.literal('Assisted-by: Tirion') }).parse(input);
  }
  throw new Error('GitHub transport refused');
}

function readable(url: URL, path: string, lock: LockedPolicy): boolean {
  if (path === '/pulls') {
    if (url.search === '?' + new URLSearchParams({ state: 'open', base: lock.policy.target.base_branch, per_page: '100' }).toString()) return true;
    const owner = lock.policy.target.repo.split('/')[0]!;
    const head = url.searchParams.get('head');
    if (!head?.startsWith(owner + ':') || !branch.test(head.slice(owner.length + 1))) return false;
    // Match exactly the query produced by GitHub.find; no duplicate or override parameters.
    return url.search === '?' + new URLSearchParams({ state: 'all', head }).toString();
  }
  if (/^\/git\/trees\/[0-9a-f]{40}$/.test(path)) return url.search === '?recursive=1';
  if (url.search) return false;
  return path === '' || path === '/git/ref/heads/' + lock.policy.target.base_branch
    || /^\/git\/ref\/heads\/nightcrew\/[0-9a-f]{32}$/.test(path)
    || /^\/(?:git\/(?:blobs|commits)|commits)\/[0-9a-f]{40}$/.test(path);
}

function response(stdout: string, code: number, method: string): Response {
  ensure(typeof stdout === 'string' && Buffer.byteLength(stdout) <= maxBytes);
  const boundary = /\r?\n\r?\n/.exec(stdout);
  ensure(boundary && boundary.index <= 65536);
  const header = stdout.slice(0, boundary.index);
  const lines = header.split(/\r?\n/);
  const statusLine = /^HTTP\/(?:1\.[01]|2(?:\.0)?) ([1-5][0-9]{2})(?: [^\r\n]*)?$/.exec(lines.shift() ?? '');
  ensure(statusLine && lines.every((line) => /^[!#$%&'*+.^_`|~0-9A-Za-z-]+:[^\r\n]*$/.test(line)));
  const status = Number(statusLine[1]);
  ensure(status >= 200);
  if (status >= 200 && status < 300) {
    ensure(code === 0);
    const body = stdout.slice(boundary.index + boundary[0].length);
    ensure(![204, 205].includes(status) || body === '');
    return new Response([204, 205].includes(status) ? null : body, { status });
  }
  // gh exits nonzero for HTTP errors, including the missing-ref GET used for resume.
  // Never expose response headers, diagnostic output or remote error bodies.
  if (status === 404 && method === 'GET') return new Response(null, { status: 404 });
  return new Response(null, { status: status >= 400 ? status : 502 });
}

/** Fork-only supervisor transport. run supplies a credential-free environment;
 * gh discovers its existing login through its normal OS credential store.
 */
export function forkTransport(lock: LockedPolicy, execute: Run = run): typeof fetch {
  return async (input, options) => {
    try {
      ensure(input instanceof URL);
      const url = new URL(input.href);
      const root = '/repos/' + lock.policy.target.repo;
      ensure(url.protocol === 'https:' && url.hostname === 'api.github.com' && !url.port
        && !url.username && !url.password && !url.hash && !url.pathname.includes('%')
        && (url.pathname === root || url.pathname.startsWith(root + '/')));
      ensure(options?.redirect === undefined || options.redirect === 'error');
      ensure(!options?.credentials || options.credentials === 'omit');
      ensure(!options?.mode || options.mode !== 'no-cors');
      const headers = new Headers(options?.headers);
      headers.forEach((value, key) => ensure((key === 'accept' || key === 'content-type') && value === 'application/json'));
      const method = options?.method ?? 'GET';
      const path = url.pathname.slice(root.length);
      let body: string | undefined;
      if (method === 'GET') {
        ensure(options?.body === undefined || options.body === null);
        ensure(readable(url, path, lock));
      } else {
        ensure(!url.search && typeof options?.body === 'string' && Buffer.byteLength(options.body) <= maxBytes);
        body = JSON.stringify(writeBody(path, method, JSON.parse(options.body), lock));
      }
      options?.signal?.throwIfAborted();
      lock.assertUnchanged();
      // Never add --header, --field, token environment variables or diagnostics.
      const result = await execute({ file: 'gh', args: ['api', '--hostname', 'github.com', '--method', method,
        url.pathname + url.search, '--include', ...(body === undefined ? [] : ['--input', '-'])],
      ...(body === undefined ? {} : { input: body }), timeout: 30000 });
      options?.signal?.throwIfAborted();
      lock.assertUnchanged();
      return response(result.stdout, result.code, method);
    } catch { throw new Error('GitHub transport failed'); }
  };
}
