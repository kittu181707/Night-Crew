import assert from 'node:assert/strict';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pull } from '../src/adapters/github.js';
import type { Options, Receipt, Services } from '../src/crew/contracts.js';
import { runCrew } from '../src/crew/run.js';
import { modelFor } from './crew-fixture.js';
import { counts, dependency, dependencyChanges, policy, shaA, shaB } from './policy-fixtures.js';

export interface KillState {
  remote: { base: string; head?: string; pull?: Pull };
  calls: { fixes: number; prepares: number; refs: number; pulls: number; merges: number; reverts: number; tests: number };
  decisions: Record<string, number>;
}

// Only test services are installed: no credentials, network, real fork or worker CLI.
async function main() {
  const directory = process.argv[2];
  const mode = process.argv[3];
  assert.ok(directory);
  assert.ok(mode === 'kill' || mode === 'resume');
  assert.ok(process.send, 'The parent must provide an IPC channel');
  const file = join(directory, 'remote.json');
  const state: KillState = existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8')) as KillState
    : {
      remote: { base: shaA },
      calls: { fixes: 0, prepares: 0, refs: 0, pulls: 0, merges: 0, reverts: 0, tests: 0 },
      decisions: {},
    };
  const save = () => {
    writeFileSync(file + '.tmp', JSON.stringify(state) + '\n', { flush: true });
    renameSync(file + '.tmp', file);
  };
  save();
  const config = policy({ trust_level: 2 });
  const repo = { full_name: config.target.repo };
  const { remote, calls } = state;
  const changes = dependencyChanges();
  const services: Services = {
    git: {
      base: async () => remote.base,
      head: async () => remote.head,
      find: async () => remote.pull,
      file: async (_, path) => changes.find(change => change.path === path)!.before!,
      prepare: async () => { calls.prepares++; save(); return shaB; },
      publish: async (_, sha) => {
        calls.refs++;
        remote.head = sha;
        save();
        if (mode === 'kill') {
          // The remote accepted the ref; never return its response to the Verifier.
          // Keep the event loop alive until the parent really kills this process.
          setInterval(() => {}, 1000);
          process.send!({ event: 'published' });
          await new Promise<void>(() => {});
        }
      },
      diff: async () => changes,
      open: async (name) => {
        calls.pulls++;
        remote.pull = { number: 1, state: 'open', merged_at: null, merge_commit_sha: null,
          head: { ref: name, sha: shaB, repo }, base: { ref: 'main', sha: shaA, repo } };
        save();
        return remote.pull;
      },
      merge: async () => {
        calls.merges++;
        remote.base = 'c'.repeat(40);
        remote.pull = { ...remote.pull!, state: 'closed', merged_at: new Date().toISOString(), merge_commit_sha: remote.base };
        save();
        return remote.base;
      },
      matches: async () => true,
      revert: async () => { calls.reverts++; remote.base = 'd'.repeat(40); save(); return remote.base; },
    },
    sonar: { scout: async () => [], gate: async (_, head) => ({ head, status: 'OK', newIssues: 0 }) },
    docker: { audit: async () => [dependency], refresh: async () => changes[1]!.after!, test: async () => { calls.tests++; save(); return counts; } },
    tirion: { edit: async () => { calls.fixes++; save(); return changes[0]!.after!; } },
  };
  const options: Options = {
    directory, runId: 'plug', services, maxItems: 1,
    lock: { policy: config, hash: 'f'.repeat(64), assertUnchanged() {} },
    model: modelFor((role, choices) => {
      state.decisions[role] = (state.decisions[role] ?? 0) + 1;
      save();
      return choices[0]!;
    }),
  };
  const receipts: Receipt[] = await runCrew(options);
  writeFileSync(join(directory, 'result.json'), JSON.stringify(receipts) + '\n', { flush: true });
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (process.connected) process.disconnect();
}
