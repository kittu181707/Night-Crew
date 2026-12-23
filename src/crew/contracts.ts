import type { Role } from './omega.js';
import type { AgentWorkflowCheckpoint, ModelProvider } from '@future-agi/omega-core';
import type { GitHub } from '../adapters/github.js';
import type { Sonar, FindingEvidence } from '../adapters/sonar.js';
import type { DecisionReason } from './reasons.js';
import type { Attempt, Tirion, VerifierFeedback, WorkerTrace, WorkerFailureCode } from '../adapters/tirion.js';
import type { Sandbox } from '../adapters/sandbox.js';
import type { FailureDetail, TestDiagnostics } from '../adapters/results.js';
import type { AgentIdentity, FileChange, GateEvidence, Reason, TestCounts, WorkItem } from '../policy/check.js';
import type { LockedPolicy } from '../policy/loader.js';

export interface Measurement {
  sha: string;
  at: string;
  sonar: number | null;
  outdated: number | null;
  gate?: GateEvidence | null | undefined;
}
export interface Services {
  measure?(sha: string): Promise<Measurement>;
  git: Partial<Pick<GitHub, 'has' | 'hasOpenItem'>> & Pick<GitHub, 'base' | 'head' | 'file' | 'find' | 'prepare' | 'publish' | 'diff' | 'open' | 'merge' | 'revert' | 'matches'>;
  sonar: Pick<Sonar, 'scout' | 'gate'> & Partial<Pick<Sonar, 'finding'>>;
  docker: Pick<Sandbox, 'audit' | 'refresh' | 'test'>;
  tirion: Pick<Tirion, 'edit'>;
}
export interface Options {
  directory: string;
  runId: string;
  lock: LockedPolicy;
  services: Services;
  model: ModelProvider;
  maxItems?: number;
  /** Approved prior Level 1 dependency receipts; the caller validates repo and live audit. */
  promotions?: readonly { item: WorkItem; base: string; head: string; pr: number; sourceRun: string }[];
  /** Supervised Level 2: continue only after an unused pre-publication policy refusal. */
  recoverDependencies?: boolean;
  gateTimeoutMs?: number;
  scoutWindow?: number;
  /** Read-only advisory lookup scoped to (base, item ID); never proposal or receipt evidence. */
  readonly scoutPreview?: (base: string, id: string) => 'viable' | 'refused' | 'duplicate' | 'unknown' | 'errors' | undefined;
  overnight?: { until: number; intervalMs: number; now: () => number; sleep: (ms: number) => Promise<void> };
}
export type TestRun =
  | { result: 'pass'; counts: TestCounts }
  | { result: 'TESTS_FAILED'; failure: FailureDetail; diagnostics: TestDiagnostics; exitCode?: number }
  | { result: 'BUILD_FAILED' };
export interface FlakyRetry {
  scope: 'baseline' | 'candidate';
  sha: string;
  runs: TestRun[];
  retryStarted?: boolean;
}
export type ImpactEvidence<T> = { status: 'observed'; value: T }
  | { status: 'missing' | 'invalid' | 'limit' };
export interface ImpactCounts { added: number; removed: number; changed: number }
export interface DependencyImpact {
  /** Advisory observations of the refreshed proposal, not verification or approval. */
  declared: {
    before: ImpactEvidence<{ section: string; requirement: string }>;
    after: ImpactEvidence<{ section: string; requirement: string }>;
  };
  locked: { before: ImpactEvidence<string>; after: ImpactEvidence<string> };
  inputs: Record<'manifestBefore' | 'manifestAfter' | 'lockBefore' | 'lockAfter', 'observed' | 'missing' | 'invalid' | 'limit'>;
  lines: ImpactEvidence<{ added: number; removed: number; total: number }>;
  lineCap: number;
  packages: ImpactEvidence<ImpactCounts>;
  requirements: ImpactEvidence<ImpactCounts & { sample: string[] }>;
}
export interface Receipt {
  item: WorkItem;
  policyHash: string;
  base: string;
  started: string;
  ended?: string;
  verdict?: 'refused' | 'failed' | 'needs_human' | 'pr_open' | 'merged' | 'reverted' | 'read_only';
  reason?: Reason;
  lockConflict?: ReturnType<typeof import('../policy/dependencies.js').lockConflict>;
  impact?: DependencyImpact;
  attempts: { n: Attempt; strategy: string; worker?: WorkerTrace[]; failure?: WorkerFailureCode; result?: Reason | 'pass' }[];
  decisions?: { role: Role; action: string; source: 'model' | 'constraint'; at: string; reason?: DecisionReason }[];
  /** Optional so historical receipts remain renderable without invented evidence. */
  finding?: FindingEvidence;
  verifierFeedback?: VerifierFeedback;
  hold?: { role: Role; source: 'model' | 'constraint'; reason?: DecisionReason };
  author?: AgentIdentity;
  verifier?: AgentIdentity;
  head?: string;
  diff?: { files: number; lines: number };
  tests?: { before: TestCounts; after: TestCounts };
  flaky_retry?: FlakyRetry[];
  promotion?: NonNullable<Options['promotions']>[number];
  pr?: number;
  url?: string;
  gate?: GateEvidence;
  merged?: string;
  postMerge?: GateEvidence;
  reverted?: string;
}
export interface Job {
  receipt: Receipt;
  proposal?: FileChange[];
  publishing?: boolean;
  merging?: boolean;
  retry?: boolean;
}
export interface State {
  base: string;
  promotions?: Options['promotions'];
  queue?: WorkItem[];
  before?: Measurement;
  after?: Measurement;
  observations?: Measurement[];
  baseline?: TestCounts;
  baselineFlakyRetry?: FlakyRetry;
  active?: Job;
  lastItemStartedAt?: number;
  selected?: Partial<Record<Role, string>>;
  receipts: Receipt[];
  /** Reserved floor publication slots, independent of the shared PR budget. */
  devFloorSlots?: string[];
  usage: { prs: number; merges: number };
  checkpoint?: AgentWorkflowCheckpoint;
  finished?: boolean;
}
export interface Context extends Options {
  state: State;
  /** Ephemeral Scout observations; never checkpoint or receipt proof. */
  devFloorPreview?: { base: string; candidates: { id: string; status: 'viable' | 'duplicate' | 'errors' }[] };
  save(): void;
  record(receipt: Receipt): void;
}
