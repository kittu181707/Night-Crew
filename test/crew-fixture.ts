import type { TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pull } from '../src/adapters/github.js';
import type { Options, Services } from '../src/crew/contracts.js';
import { counts, dependency, dependencyChanges, policy, shaA, shaB, sonar, source } from './policy-fixtures.js';

export function modelFor(select: (role: string, actions: string[], evidence: unknown) => string): Options['model'] {
  return {
    id: 'test', supports: ['text'],
    async generate(request) {
      const data = JSON.parse(String(request.messages.at(-1)?.content));
      return { content: select(request.agent.id, data.allowedActions, data.evidence) };
    },
  };
}

export const firstChoice = modelFor((_, choices) => choices[0]!);

export function dependencyFixture(t: TestContext, level = 2) {
  const setup = fixture(t, level);
  const changes = dependencyChanges();
  setup.services.sonar.scout = async () => [];
  setup.services.docker.audit = async () => [dependency];
  setup.services.git.file = async (_, path) => changes.find(change => change.path === path)!.before!;
  setup.services.git.diff = async () => changes;
  setup.services.docker.refresh = async () => changes[1]!.after!;
  setup.services.tirion.edit = async () => { setup.calls.fixes++; return changes[0]!.after!; };
  return setup;
}

export function fixture(t: TestContext, level = 1) {
  const directory = mkdtempSync(join(tmpdir(), 'crew-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const config = policy({ trust_level: level });
  const repo = { full_name: config.target.repo };
  const calls = { fixes: 0, refs: 0, pulls: 0, merges: 0, reverts: 0, tests: 0 };
  const remote: { head?: string; pull?: Pull; base: string } = { base: shaA };
  const services: Services = {
    git: {
      base: async () => remote.base,
      head: async () => remote.head,
      find: async () => remote.pull,
      file: async () => source.before!,
      prepare: async () => shaB,
      publish: async (_, sha) => { calls.refs++; remote.head = sha; },
      diff: async () => [source],
      open: async (name) => {
        calls.pulls++;
        remote.pull = { number: 1, state: 'open', merged_at: null, merge_commit_sha: null,
          head: { ref: name, sha: shaB, repo }, base: { ref: 'main', sha: shaA, repo } };
        return remote.pull;
      },
      merge: async () => {
        calls.merges++;
        remote.base = 'c'.repeat(40);
        remote.pull = { ...remote.pull!, state: 'closed', merged_at: new Date().toISOString(), merge_commit_sha: remote.base };
        return remote.base;
      },
      matches: async () => true,
      revert: async () => { calls.reverts++; remote.base = 'd'.repeat(40); return remote.base; },
    },
    sonar: {
      scout: async () => [sonar],
      gate: async (_, head) => ({ head, status: 'OK', newIssues: 0 }),
      finding: async (item, pr, head) => ({
        status: 'fixed', resolution: 'FIXED', itemId: item.id, rule: item.rule,
        component: config.target.sonar_project_key + ':' + item.path, pr, head,
        revisionBefore: head, revisionAfter: head,
      }),
    },
    docker: { audit: async () => [], refresh: async () => '', test: async () => { calls.tests++; return counts; } },
    tirion: { edit: async () => { calls.fixes++; return source.after!; } },
  };
  const options: Options = { model: firstChoice, directory, runId: 'trial', lock: { policy: config, hash: 'f'.repeat(64), assertUnchanged() {} }, services };
  return { options, services, remote, calls };
}
