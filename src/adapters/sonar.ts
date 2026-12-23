import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { z } from 'zod';
import type { GateEvidence, WorkItem } from '../policy/check.js';
import { api, number, sha } from './http.js';

const issue = z.object({
  key: z.string().min(1), component: z.string(), rule: z.string(), line: number.optional(),
  type: z.enum(['CODE_SMELL', 'BUG', 'VULNERABILITY']),
  severity: z.enum(['INFO', 'MINOR', 'MAJOR', 'CRITICAL', 'BLOCKER']),
});
const paging = z.object({ total: z.number().int().nonnegative() });
const status = z.object({ projectStatus: z.object({ status: z.enum(['OK', 'ERROR', 'NONE']) }) });
const listing = z.object({ pullRequests: z.array(z.object({ key: z.string(), commit: z.object({ sha }).optional() })) });
const analysis = z.object({ analyses: z.array(z.object({ key: z.string().min(1), revision: sha.optional() })) });

export type FindingReason = 'UNAVAILABLE' | 'REVISION_MISMATCH' | 'INCOMPLETE_RESULTS'
  | 'FINDING_NOT_RETURNED' | 'AMBIGUOUS_FINDING' | 'IDENTITY_MISMATCH' | 'NOT_FIXED';
export interface FindingEvidence {
  status: 'fixed' | 'unverified';
  itemId: string;
  rule: string;
  component: string;
  pr: number;
  head: string;
  revisionBefore?: string;
  revisionAfter?: string;
  resolution?: 'FIXED';
  reason?: FindingReason;
}

export function sonarItemId(key: string) {
  return 'sonar-' + createHash('sha256').update(key).digest('hex').slice(0, 16);
}

export class Sonar {
  private readonly request;
  constructor(private readonly project: string, token = '', transport = fetch) {
    this.request = api('https://sonarcloud.io', token, transport);
  }

  private issues(params: Record<string, string>) {
    return '/api/issues/search?' + new URLSearchParams({ componentKeys: this.project, resolved: 'false', ...params });
  }

  async total() {
    return (await this.request(this.issues({ ps: '1' }), z.object({ paging }))).paging.total;
  }

  async scout(): Promise<WorkItem[]> {
    const items: WorkItem[] = [];
    const seen = new Set<string>();
    for (let page = 1; page <= 20; page++) {
      const data = await this.request(this.issues({ ps: '500', p: String(page) }), z.object({ paging, issues: z.array(issue) }));
      for (const row of data.issues) {
        if (seen.has(row.key) || !row.component.startsWith(this.project + ':')) throw new Error('Inconsistent Sonar page');
        seen.add(row.key);
        const path = row.component.slice(this.project.length + 1);
        if (!row.line || !path.endsWith('.js')) continue;
        items.push({ class: 'sonar_fixes', id: sonarItemId(row.key),
          path, line: row.line, rule: row.rule, type: row.type, severity: row.severity });
      }
      if (seen.size === data.paging.total) return items;
      if (!data.issues.length) break;
    }
    throw new Error('Incomplete Sonar results');
  }

  private async revision(pr: string) {
    const results = await this.request('/api/project_pull_requests/list?' + new URLSearchParams({ project: this.project }), listing);
    const matches = results.pullRequests.filter(item => item.key === pr);
    return matches.length === 1 ? matches[0]?.commit?.sha : undefined;
  }

  /** Absence from a PR search is not evidence that the original finding was fixed. */
  async finding(item: Extract<WorkItem, { class: 'sonar_fixes' }>, pr: number, head: string): Promise<FindingEvidence> {
    const evidence: FindingEvidence = {
      status: 'unverified', itemId: item.id, rule: item.rule,
      component: this.project + ':' + item.path, pr, head,
    };
    const reject = (reason: FindingReason): FindingEvidence => ({ ...evidence, reason });
    try {
      sha.parse(head);
      number.parse(pr);
      const before = await this.revision(String(pr));
      if (before !== undefined) evidence.revisionBefore = before;
      if (before !== head) return reject('REVISION_MISMATCH');
      const resolved = z.object({ key: z.string().min(1), rule: z.string(), component: z.string(),
        status: z.string(), resolution: z.string().optional(), pullRequest: z.string().optional() });
      // The response must affirm FIXED in this PR scope, not merely omit an open issue.
      const data = await this.request(this.issues({ componentKeys: evidence.component, rules: item.rule,
        resolved: 'true', pullRequest: String(pr), ps: '100' }), z.object({ paging, issues: z.array(resolved).max(100) }));
      const after = await this.revision(String(pr));
      if (after !== undefined) evidence.revisionAfter = after;
      if (after !== head) return reject('REVISION_MISMATCH');
      if (data.paging.total !== data.issues.length) return reject('INCOMPLETE_RESULTS');
      const matches = data.issues.filter(row => sonarItemId(row.key) === item.id);
      if (!matches.length) return reject('FINDING_NOT_RETURNED');
      if (matches.length !== 1) return reject('AMBIGUOUS_FINDING');
      const row = matches[0]!;
      if (row.rule !== item.rule || row.component !== evidence.component
        || (row.pullRequest !== undefined && row.pullRequest !== String(pr))) return reject('IDENTITY_MISMATCH');
      if (!['RESOLVED', 'CLOSED'].includes(row.status) || row.resolution !== 'FIXED') return reject('NOT_FIXED');
      return { ...evidence, status: 'fixed', resolution: 'FIXED' };
    } catch { return reject('UNAVAILABLE'); }
  }

  private async pull(pr: string, head: string): Promise<GateEvidence | undefined> {
    if (await this.revision(pr) !== head) return;
    const query = new URLSearchParams({ projectKey: this.project, pullRequest: pr });
    const gate = await this.request('/api/qualitygates/project_status?' + query, status);
    const data = await this.request(this.issues({ ps: '1', pullRequest: pr }), z.object({ paging }));
    if (await this.revision(pr) === head) return { head, status: gate.projectStatus.status, newIssues: data.paging.total };
  }

  private async latest(branch: string) {
    const query = new URLSearchParams({ project: this.project, branch, ps: '1' });
    const result = await this.request('/api/project_analyses/search?' + query, analysis);
    return result.analyses[0];
  }

  async branchSnapshot(branch: string, head: string): Promise<GateEvidence | undefined> {
    sha.parse(head);
    const latestInfo = await this.latest(branch);
    if (!latestInfo || latestInfo.revision !== head) return undefined;

    const gate = await this.request(
      '/api/qualitygates/project_status?analysisId=' + encodeURIComponent(latestInfo.key),
      status
    );

    const measuresQuery = new URLSearchParams({
      component: this.project,
      branch,
      metricKeys: 'new_violations',
    });
    const period = z.object({ index: z.literal(1), value: z.string().regex(/^[0-9]{1,15}$/) });
    const measure = z.object({ metric: z.literal('new_violations'), periods: z.tuple([period]) });
    const schema = z.object({ component: z.object({ measures: z.tuple([measure]) }) });
    const response = await this.request('/api/measures/component?' + measuresQuery, schema).catch(() => null);
    const newIssues = response ? Number(response.component.measures[0].periods[0].value) : null;

    // Re‑validate that the analysis revision hasn't changed after fetching measures
    const latestInfoAfter = await this.latest(branch);
    if (!latestInfoAfter || latestInfoAfter.revision !== head || latestInfoAfter.key !== latestInfo.key) {
      return undefined;
    }

    return { head, status: gate.projectStatus.status, newIssues };
  }

  async gate(target: number | string, head: string, timeoutMs: number, signal?: AbortSignal): Promise<GateEvidence> {
    sha.parse(head);
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      signal?.throwIfAborted();
      const result = typeof target === 'number' ? await this.pull(String(number.parse(target)), head) : await this.branchSnapshot(target, head);
      signal?.throwIfAborted();
      if (result && result.status !== 'NONE' && Date.now() < end) return result;
      await wait(Math.min(10000, end - Date.now()), undefined, { signal });
    }
    throw new Error('GATE_FAILED');
  }
}
