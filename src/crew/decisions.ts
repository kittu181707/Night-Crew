import { sonarRuleContext, strategies } from '../adapters/tirion.js';
import { floorAvailable, floorConfig, floorExplanation, isDevFloor } from './dev-floors.js';
import type { Context } from './contracts.js';
import type { Role, Turn } from './omega.js';
import { triage, type WorkItem } from '../policy/check.js';
import { diffLines } from 'diff';

// Give both discovery sources a place even when one fills the whole window.
function shortlist(queue: WorkItem[], limit: number) {
  if (queue.length <= limit) return queue;
  const category = (item: WorkItem) => isDevFloor(item) ? 'dev_floor' : item.class;
  const groups = [...new Set(queue.map(category))].map(kind => queue.filter(item => category(item) === kind));
  const items: WorkItem[] = [];
  for (let index = 0; items.length < limit; index++) {
    for (const group of groups) {
      const item = group[index];
      if (item && items.length < limit) items.push(item);
    }
  }
  return items;
}

function reviewPolicy(ctx: Context) {
  return {
    limits: ctx.lock.policy.limits,
    dependency_bumps: ctx.lock.policy.classes.dependency_bumps,
    lockfileLimits: 'If max_lockfile_diff_lines is configured, it caps lockfile added plus removed lines separately from the shared max_diff_lines budget. Otherwise the lockfile shares that budget.',
    lockedRequirements: 'Absent or false allow_locked_requirement_changes forbids dependency range changes inside the locked direct package. True permits only existing range values there to change, with unchanged dependency names and installed artifacts satisfying both old and new ranges; v2 requires consistent legacy requires. Transitive artifact churn and unrelated metadata edits remain forbidden. Policy checks are mandatory.',
  };
}

export async function turn(ctx: Context, role: Role): Promise<Turn> {
  const job = ctx.state.active;
  const r = job?.receipt;
  const level = ctx.lock.policy.trust_level;

  const skip = { instructions: 'No action available', choices: ['skip'], evidence: null };

  if (role === 'scout') {
    const candidates = r
      ? [r.item]
      : shortlist((ctx.state.queue ?? []).filter(item => !isDevFloor(item) || floorAvailable(ctx)), ctx.scoutWindow ?? 12);
    const choices = candidates.length
      ? (candidates.map(i => i.id) as readonly string[])
      : (['empty'] as const);
    const evidence = candidates.map(item => {
      const base = r?.base ?? ctx.state.base;
      const floorPreview = isDevFloor(item) && ctx.devFloorPreview?.base === base
        ? ctx.devFloorPreview.candidates.find(candidate => candidate.id === item.id)?.status : undefined;
      const preview = item.class === 'dependency_bumps'
        ? floorPreview ?? ctx.scoutPreview?.(base, item.id) : undefined;
      const observed = preview !== undefined && ['viable', 'refused', 'duplicate', 'unknown', 'errors'].includes(preview);
      return {
        item,
        eligible: triage(ctx.lock.policy, item).ok,
        ...(observed ? { preview } : {}),
        ...(isDevFloor(item) ? { maintenance: floorExplanation } : {}),
      };
    });
    return {
      instructions:
        'Select the highest priority low-risk eligible issue, or if none eligible pick a refusal to document.' +
        (ctx.scoutPreview || floorConfig(ctx) ? ' Prefer low-risk policy-viable read-only previews where available over speculative package updates. Preview statuses are advisory, not proof or approval; unavailable previews do not imply safety. Selection remains your model choice. A real Tirion proposal and all policy, independent verification, build, test and Sonar checks are still required.' : '') +
        (candidates.some(isDevFloor) ? ' ' + floorExplanation : ''),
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
    if (r.item.class === 'sonar_fixes' || (isDevFloor(r.item)
      && (floorConfig(ctx)?.max_trust_level !== 2 || !floorAvailable(ctx, r)))) return skip;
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
          policy: reviewPolicy(ctx),
          ...(isDevFloor(r.item) ? { maintenance: floorExplanation } : {}),
        },
      };
    }
  }

  if (r.verdict) return skip;
  if (role === 'triage') {
    const eligible = triage(ctx.lock.policy, r.item).ok;
    const { item } = r;
    const source = eligible && level && item.class === 'sonar_fixes'
      ? await ctx.services.git.file(r.base, item.path) : undefined;
    return {
      instructions: 'Assess whether a scoped maintenance proposal can safely be requested. Severity describes the existing finding. Proceed permits policy checks and a proposal only. The verifier separately checks the diff, clean builds, tests and Sonar. Defer when scope or behavior is uncertain.',
      choices: ['proceed', 'defer'] as const,
      evidence: {
        item: r.item,
        level,
        eligible, source, ruleContext: sonarRuleContext(item), limits: ctx.lock.policy.limits,
        ...(isDevFloor(item) ? { maintenance: floorExplanation } : {}),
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
        previousVerifierFeedback: r.verifierFeedback,
        ...(isDevFloor(r.item) ? { maintenance: floorExplanation } : {}),
      },
    };
  }

  if (role === 'verifier') {
    const changes = (job?.proposal ?? [])
      .filter(f => f.path !== 'package-lock.json')
      .map(f => ({
        path: f.path,
        context: r.item.class === 'sonar_fixes' ? f.before : undefined,
        proposed: r.item.class === 'sonar_fixes' ? f.after : undefined,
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
    const canRevise = r.item.class === 'sonar_fixes' && !!job?.proposal && r.attempts.length > 0
      && r.attempts.length < ctx.lock.policy.limits.max_attempts_per_item
      && !r.head && !r.pr && !r.merged && !job.publishing && !job.merging && ctx.promotions === undefined;
    return {
      instructions:
        'Review the diff against the item and surrounding source. Impact is advisory evidence of the refreshed proposal, not runtime reachability or approval; missing or limited observations are not zero risk. Defer risky changes, including regressions in compatibility, behavior or scope. Verify sends a proposal through independent diff, fresh-clone test and Sonar checks. It cannot grant merge approval. Only when offered, revise explicitly requests another unpublished Sonar proposal with a bounded critique; it does not run tests or bypass policy. Defer ends work without retry.',
      choices: canRevise ? ['verify', 'revise', 'defer'] : ['verify', 'defer'],
      evidence: {
        item: r.item,
        level, changes, impact: r.impact, policy: reviewPolicy(ctx), ruleContext: sonarRuleContext(r.item),
        ...(isDevFloor(r.item) ? { maintenance: floorExplanation } : {}),
      },
    };
  }

  return skip;
}
