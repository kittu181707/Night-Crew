import { isScalar, parseDocument } from 'yaml';
import { satisfies, valid } from 'semver';
import { triage, verifyChange } from '../dist/src/policy/check.js';
import { branchFor } from '../dist/src/adapters/github.js';

const sections = ['dependencies', 'devDependencies', 'optionalDependencies'];
const HOUR = 60 * 60 * 1000;

// A deterministic, read-only preview, NOT a Tirion proposal or a verified receipt.
export function previewManifest(source, item) {
  try {
    const data = JSON.parse(source);
    const doc = parseDocument(source, { uniqueKeys: true, strict: true });
    if (doc.errors.length || doc.warnings.length) return null;
    const found = sections.filter(key => Object.hasOwn(data[key] ?? {}, item.name));
    if (found.length !== 1 || !valid(item.wanted) || !/^\d+\.\d+\.\d+$/.test(item.wanted)) return null;
    const node = doc.getIn([found[0], item.name], true);
    if (!isScalar(node) || !node.range || typeof node.value !== 'string') return null;
    const spec = /^([~^]?)(\d+\.\d+\.\d+)$/.exec(node.value);
    if (!spec || !valid(spec[2]) || !satisfies(item.current, node.value)) return null;
    const [start, end] = node.range;
    if (source.slice(start, end) !== JSON.stringify(node.value)) return null;
    return source.slice(0, start) + JSON.stringify(spec[1] + item.wanted) + source.slice(end);
  } catch { return null; }
}

// Apply the deadline to the actual child process, not just Promise.race: no
// abandoned Docker refresh can keep running after preflight has stopped waiting.
export function budgetRunner(execute, deadline, now = Date.now) {
  return async command => {
    const cleanup = command.file === 'docker' && command.args[0] === 'volume' && command.args[1] === 'rm';
    const remaining = deadline - now();
    if (!cleanup && remaining <= 0) throw new Error('PREFLIGHT_TIMEOUT');
    const args = [...command.args];
    const timer = command.file === 'docker' && args[0] === 'run' ? args.indexOf('timeout') : -1;
    if (timer >= 0) args[timer + 1] = String(Math.max(1, Math.min(Number(args[timer + 1]), Math.floor(remaining / 1000))));
    const result = await execute({ ...command, args,
      timeout: Math.min(command.timeout ?? 630000, cleanup ? 10000 : remaining) });
    if (!cleanup && now() > deadline) throw new Error('PREFLIGHT_TIMEOUT');
    return result;
  };
}

export async function probePrimary(worker, now = Date.now) {
  const primary = worker.route.mode === 'groq' ? 'groq' : 'local';
  const traces = [];
  const started = now();
  try {
    await worker.create(trace => traces.push({ provider: trace.provider, outcome: trace.outcome })).probe();
    const at = now();
    const success = traces.length > 0 && traces.every(trace => trace.provider === primary)
      && traces.at(-1).outcome === 'completed' && at >= started && at - started <= HOUR;
    return { status: success ? 'PRIMARY_PROBE_OK' : 'PRIMARY_PROBE_FAILED', primary,
      at: new Date(at).toISOString() };
  } catch {
    return { status: 'PRIMARY_PROBE_FAILED', primary, at: new Date(now()).toISOString() };
  }
}

export function requireFreshProbe(probe, route, now = Date.now()) {
  const primary = route.mode === 'groq' ? 'groq' : 'local';
  const at = Date.parse(probe?.at);
  if (probe?.status !== 'PRIMARY_PROBE_OK' || probe.primary !== primary || !Number.isFinite(at)
    || !Number.isFinite(now) || now < at || now - at > HOUR) throw new Error('PRIMARY_PROBE_REQUIRED');
}

export async function dependencyPreviews({ lock, git, head, manifest, packageLock, items, refresh,
  deadline, now = Date.now }) {
  const counts = { inventory: items.length, triaged: 0, viable: 0, refused: 0, duplicate: 0, unknown: 0, errors: 0 };
  const candidates = [];
  const seen = new Set();
  for (const item of items) {
    const record = (status, reason) => {
      counts[status]++;
      // IDs originate in the audit adapter; never echo package data or diagnostics.
      candidates.push({ id: item.id, status, reason });
    };
    const eligibility = triage(lock.policy, item);
    if (!eligibility.ok) { record('refused', eligibility.reason); continue; }
    counts.triaged++;
    if (seen.has(item.id)) { record('duplicate', 'DUPLICATE_WORK'); continue; }
    seen.add(item.id);
    if (now() >= deadline) { record('unknown', 'PREVIEW_BUDGET_EXHAUSTED'); continue; }
    let stage = 'DUPLICATE_CHECK_FAILED';
    try {
      lock.assertUnchanged();
      if (await git.hasOpenItem(item.id)) { record('duplicate', 'DUPLICATE_WORK'); continue; }
      const branch = branchFor(item.id, head);
      if (await git.head(branch) || await git.find(branch)) { record('duplicate', 'DUPLICATE_WORK'); continue; }
      const after = previewManifest(manifest, item);
      if (after === null) { record('refused', 'UNSUPPORTED_DEPENDENCY_SPEC'); continue; }
      if (now() >= deadline) { record('unknown', 'PREVIEW_BUDGET_EXHAUSTED'); continue; }
      stage = 'PREVIEW_REFRESH_FAILED';
      const refreshed = await refresh(after, packageLock, Math.min(deadline, now() + 120000));
      if (now() >= deadline) { record('unknown', 'PREVIEW_BUDGET_EXHAUSTED'); continue; }
      lock.assertUnchanged();
      const result = verifyChange(lock.policy, item, [
        { path: 'package.json', before: manifest, after },
        { path: 'package-lock.json', before: packageLock, after: refreshed },
      ], { action: 'pr', usage: { prs: 0, merges: 0 } });
      record(result.ok ? 'viable' : 'refused', result.ok ? 'PREVIEW_POLICY_OK' : result.reason);
    } catch {
      // Policy changes are fatal, not just an unavailable candidate.
      lock.assertUnchanged();
      record('errors', stage);
    }
  }
  return { counts, candidates };
}
