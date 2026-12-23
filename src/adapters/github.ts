import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { FileChange } from '../policy/check.js';
import type { LockedPolicy } from '../policy/loader.js';
import { safePath } from '../policy/paths.js';
import { api, number, sha } from './http.js';

const revision = z.object({ sha });
const commit = z.object({ tree: revision, parents: z.array(revision) });
const ref = z.object({ object: revision });
const side = z.object({ ref: z.string(), sha, repo: z.object({ full_name: z.string() }) });
const pull = z.object({
  number, head: side, base: side, state: z.enum(['open', 'closed']),
  merged_at: z.string().nullable(), merge_commit_sha: sha.nullable(),
});
export type Pull = z.infer<typeof pull>;
const branch = z.string().regex(/^nightcrew\/[0-9a-f]{32}$/);
export function branchFor(id: string, base: string) {
  return 'nightcrew/' + createHash('sha256').update(JSON.stringify([id, sha.parse(base)])).digest('hex').slice(0, 32);
}

function ensure(ok: boolean): asserts ok {
  if (!ok) throw new Error('GitHub state mismatch');
}

export class GitHub {
  private readonly request;
  private readonly target;
  private readonly root;
  private readonly trees = new Map<string, Map<string, string>>();

  constructor(private readonly lock: LockedPolicy, private readonly owner: string, token = '', transport = fetch) {
    this.request = api('https://api.github.com', token, transport);
    this.target = lock.policy.target;
    this.root = '/repos/' + this.target.repo;
  }

  private async write<T>(path: string, schema: z.ZodType<T>, body: unknown, method = 'POST') {
    ensure(this.lock.policy.trust_level >= (method === 'POST' ? 1 : 2));
    const repo = await this.request(this.root, z.object({ full_name: z.string(), fork: z.boolean(), default_branch: z.string() }));
    ensure(repo.fork && repo.full_name === this.target.repo && repo.full_name.split('/')[0] === this.owner
      && repo.default_branch === this.target.base_branch);
    this.lock.assertUnchanged();
    return this.request(this.root + path, schema, method, body);
  }

  async base() {
    return (await this.request(this.root + '/git/ref/heads/' + this.target.base_branch, ref)).object.sha;
  }

  async head(name: string) {
    return (await this.request(this.root + '/git/ref/heads/' + branch.parse(name), ref.nullable(), 'GET', undefined, true))?.object.sha;
  }

  private async files(at: string) {
    let tree = this.trees.get(sha.parse(at));
    if (!tree) {
      const entry = z.object({ mode: z.string(), path: z.string(), sha });
      const data = await this.request(this.root + '/git/trees/' + at + '?recursive=1',
        z.object({ truncated: z.literal(false), tree: z.array(entry) }));
      tree = new Map(data.tree.filter((e) => e.mode === '100644').map((e) => [e.path, e.sha]));
      this.trees.set(at, tree);
    }
    return tree;
  }

  async has(at: string, path: string) {
    return (await this.files(at)).has(path);
  }

  async file(at: string, path: string) {
    ensure(safePath(path));
    const id = (await this.files(at)).get(path);
    ensure(!!id);
    const blob = await this.request(this.root + '/git/blobs/' + id, z.object({
      sha, size: z.number().int().min(0).max(1048576), encoding: z.literal('base64'), content: z.string(),
    }));
    const bytes = Buffer.from(blob.content, 'base64');
    const text = bytes.toString('utf8');
    ensure(blob.sha === id && bytes.length === blob.size && bytes.equals(Buffer.from(text)));
    return text;
  }

  private validate(pr: Pull, name: string) {
    ensure(pr.head.repo.full_name === this.target.repo && pr.base.repo.full_name === this.target.repo
      && pr.head.ref === branch.parse(name) && pr.base.ref === this.target.base_branch);
    return pr;
  }

  async find(name: string) {
    const query = new URLSearchParams({ state: 'all', head: this.owner + ':' + branch.parse(name) });
    const list = await this.request(this.root + '/pulls?' + query, z.array(pull).max(1));
    return list[0] && this.validate(list[0], name);
  }

  async hasOpenItem(id: string) {
    const query = new URLSearchParams({ state: 'open', base: this.target.base_branch, per_page: '100' });
    const itemSide = z.object({ ref: z.string(), repo: z.object({ full_name: z.string() }).nullable() });
    const list = await this.request(this.root + '/pulls?' + query, z.array(z.object({
      title: z.string(), state: z.enum(['open', 'closed']), head: itemSide, base: itemSide,
    })).max(100));
    if (list.some(pr => pr.state === 'open' && pr.title === 'Night Crew maintenance ' + id
      && pr.head.repo?.full_name === this.target.repo && pr.base.repo?.full_name === this.target.repo
      && pr.base.ref === this.target.base_branch && /^nightcrew\/[0-9a-f]{32}(?![\s\S])/.test(pr.head.ref))) return true;
    // A full page cannot prove absence; never start another worker on an incomplete view.
    ensure(list.length < 100);
    return false;
  }

  async diff(base: string, head: string): Promise<FileChange[]> {
    const file = z.object({ filename: z.string(), status: z.literal('modified') });
    const data = await this.request(this.root + '/commits/' + sha.parse(head),
      z.object({ sha, parents: z.array(revision).length(1), files: z.array(file).min(1).max(29) }));
    ensure(data.sha === head && data.parents[0]?.sha === sha.parse(base));
    const result: FileChange[] = [];
    for (const { filename: path } of data.files) {
      result.push({ path, before: await this.file(base, path), after: await this.file(head, path) });
    }
    return result;
  }

  private getCommit(at: string) {
    return this.request(this.root + '/git/commits/' + sha.parse(at), commit);
  }

  async prepare(base: string, changes: FileChange[]) {
    const tree = [];
    for (const change of changes) {
      ensure(change.after !== null && change.before === await this.file(base, change.path));
      tree.push({ path: change.path, mode: '100644', type: 'blob', content: change.after });
    }
    const parent = await this.getCommit(base);
    const next = await this.write('/git/trees', revision, { base_tree: parent.tree.sha, tree });
    return (await this.write('/git/commits', revision, { tree: next.sha, parents: [base],
      message: 'Applied a Night Crew maintenance change\n\nAssisted-by: Tirion' })).sha;
  }

  async publish(name: string, head: string) {
    const saved = await this.write('/git/refs', ref, { ref: 'refs/heads/' + branch.parse(name), sha: sha.parse(head) });
    ensure(saved.object.sha === head);
  }

  async open(name: string, id: string) {
    ensure(/^[a-z0-9-]{1,48}$/i.test(id));
    return this.validate(await this.write('/pulls', pull, { head: branch.parse(name), base: this.target.base_branch,
      title: 'Night Crew maintenance ' + id,
      body: 'Proposed by Tirion. Policy checks passed. Review fresh tests and SonarQube before merging.\n\nAssisted-by: Tirion' }), name);
  }

  async merge(name: string, expected: Pull) {
    const current = await this.find(name);
    ensure(current?.state === 'open' && current.number === expected.number && current.head.sha === expected.head.sha
      && current.base.sha === expected.base.sha && await this.base() === expected.base.sha);
    const merged = await this.write('/pulls/' + current.number + '/merge', z.object({ merged: z.literal(true), sha }),
      { sha: current.head.sha, merge_method: 'squash', commit_message: 'Assisted-by: Tirion' }, 'PUT');
    return merged.sha;
  }

  async matches(at: string, parent: string, treeSource: string) {
    const head = await this.getCommit(at);
    return head.parents.length === 1 && head.parents[0]?.sha === parent
      && head.tree.sha === (await this.getCommit(treeSource)).tree.sha;
  }

  async revert(merged: string, base: string) {
    ensure(this.lock.policy.trust_level === 2 && await this.base() === merged);
    const head = await this.getCommit(merged);
    ensure(head.parents.length === 1 && head.parents[0]?.sha === base);
    const parent = await this.getCommit(base);
    const next = await this.write('/git/commits', revision, { tree: parent.tree.sha, parents: [merged],
      message: 'Reverted Night Crew squash ' + merged + ' after a red quality gate' });
    const saved = await this.write('/git/refs/heads/' + this.target.base_branch, ref, { sha: next.sha, force: false }, 'PATCH');
    ensure(saved.object.sha === next.sha);
    return next.sha;
  }
}
