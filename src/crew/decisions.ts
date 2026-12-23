import { strategies } from '../adapters/tirion.js';
import type { Context } from './contracts.js';
import type { Role, Turn } from './omega.js';
import { triage, type WorkItem } from '../policy/check.js';
import { diffLines } from 'diff';

// Give both discovery sources a place even when one fills the whole window.
function shortlist(queue: WorkItem[], limit: number) {
  if (queue.length <= limit) return queue;
  const groups = [...new Set(queue.map(item => item.class))].map(kind => queue.filter(item => item.class === kind));
  const items: WorkItem[] = [];
  for (let index = 0; items.length < limit; index++) {
    for (const group of groups) {
      const item = group[index];
      if (item && items.length < limit) items.push(item);
    }
  }
  return items;
}

export async function turn(ctx: Context, role: Role): Promise<Turn> {
  const job = ctx.state.active;
  const r = job?.receipt;
  const level = ctx.lock.policy.trust_level;

  const skip = { instructions: 'No action available', choices: ['skip'], evidence: null };

  if (role === 'scout') {
    const candidates = r
      ? [r.item]
      : shortlist(ctx.state.queue ?? [], ctx.scoutWindow ?? 12);
    const choices = candidates.length
      ? (candidates.map(i => i.id) as readonly string[])
      : (['empty'] as const);
    const evidence = candidates.map(item => ({
      item,
      eligible: triage(ctx.lock.policy, item).ok,
    }));
    return {
      instructions:
        'Select the highest priority low-risk eligible issue, or if none eligible pick a refusal to document.',
      choices,
      evidence,
    };
  }

  if (!r) return skip;
  if (role === 'reporter') {
    return {
      instructions:
        'Select the most useful section to lead the receipt. Prefer risk for an exception, validation for test and gate evidence, and overview for a routine observation.',
      choices: ['overview', 'risk', 'validation'] as const,
      evidence: {
        item: r.item,
        verdict: r.verdict,
        reason: r.reason,
        tests: r.tests,
        gate: r.gate,
        attempts: r.attempts,
      },
    };
  }

  if (role === 'merger') {
    if (job?.merging) {
      return {
        instructions: '',
        choices: ['reconcile'] as const,
        evidence: null,
      };
    }
    if (r.verdict === 'pr_open' && level === 2) {
      return {
        instructions:
          'Assess the diff, tests and gate. Impact is advisory evidence of the refreshed proposal, not runtime reachability or approval; missing or limited observations are not zero risk. Hold on any discrepancy or unexplained risk. Merge only if gate head matches and no issues are new.',
        choices: ['merge', 'hold'] as const,
        evidence: {
          item: r.item,
          head: r.head,
          tests: r.tests,
          gate: r.gate,
          diff: r.diff,
          impact: r.impact,
        },
      };
    }
  }

  if (r.verdict) return skip;
  if (role === 'triage') {
    const eligible = triage(ctx.lock.policy, r.item).ok;
    const { item } = r;
    const excerpt = eligible && level && item.class === 'sonar_fixes'
      ? (await ctx.services.git.file(r.base, item.path)).split(/\r?\n/)
          .slice(Math.max(0, item.line - 3), item.line + 2).map(line => line.slice(0, 220))
      : undefined;
    return {
      instructions: 'Assess whether a scoped maintenance proposal can safely be requested. Severity describes the existing finding. Proceed permits policy checks and a proposal only. The verifier separately checks the diff, clean builds, tests and Sonar. Defer when scope or behavior is uncertain.',
      choices: ['proceed', 'defer'] as const,
      evidence: {
        item: r.item,
        level,
        eligible, excerpt, limits: ctx.lock.policy.limits,
      },
    };
  }

  if (role === 'fixer') {
    const used = (r.decisions ?? [])
      .filter(d => d.role === 'fixer')
      .map(d => d.action);
    const all = [...Object.keys(strategies), 'defer'];
    const choices = all.filter(c => !used.includes(c));
    return {
      instructions: 'Choose minimal for a narrow edit, context for surrounding constraints, reconstruct to redo the statement after failure, or defer if unsafe.',
      choices,
      evidence: {
        item: r.item,
        attempts: r.attempts,
      },
    };
  }

  if (role === 'verifier') {
    const changes = (job?.proposal ?? [])
      .filter(f => f.path !== 'package-lock.json')
      .map(f => ({
        path: f.path,
        context: r.item.class === 'sonar_fixes' ? (f.before ?? '').split(/\r?\n/)
          .slice(Math.max(0, r.item.line - 9), r.item.line + 8).map(line => line.slice(0, 200)) : undefined,
        edits: diffLines(f.before ?? '', f.after ?? '', {
          maxEditLength: ctx.lock.policy.limits.max_diff_lines,
        })
          ?.filter(c => c.added || c.removed)
          .slice(0, 10)
          .map(c => ({
            added: !!c.added,
            text: c.value.slice(0, 200),
          })),
      }));
    return {
      instructions:
        'Review the diff against the item and surrounding source. Impact is advisory evidence of the refreshed proposal, not runtime reachability or approval; missing or limited observations are not zero risk. Defer risky changes, including regressions in compatibility, behavior or scope. Verify sends a proposal through independent diff, fresh-clone test and Sonar checks. It cannot grant merge approval.',
      choices: ['verify', 'defer'] as const,
      evidence: {
        item: r.item,
        level, changes, impact: r.impact,
      },
    };
  }

  return skip;
}
