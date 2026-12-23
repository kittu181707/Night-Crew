import { isScalar, parseDocument } from 'yaml';
import { branchFor } from '../adapters/github.js';
import { alignLockFloor, discoverDevFloors } from '../policy/floors.js';
import { verifyChange, type FileChange, type WorkItem } from '../policy/check.js';
import type { LockedPolicy } from '../policy/loader.js';
import type { Context, Options, Receipt, Services, State } from './contracts.js';

export function isDevFloor(item: WorkItem) {
  return item.class === 'dependency_bumps' && item.kind === 'dev_floor';
}

export const floorExplanation = 'Dev floor alignment tightens one devDependency numeric minimum to its already tested, installed stable compatible lock version. It changes no installed package versions, npm version or artifacts; it is not an upgrade or install. All independent policy, build, test and Sonar checks remain required.';

type FloorOptions = {
  lock: Options['lock'];
  recoverDependencies?: Options['recoverDependencies'];
  promotions?: Options['promotions'];
};

export function floorConfig(options: FloorOptions) {
  const config = options.lock.policy.classes.dependency_bumps;
  return config.enabled && !options.recoverDependencies && options.promotions === undefined
    ? config.dev_floor_alignment : undefined;
}

function key(r: Pick<Receipt, 'item' | 'base'>) { return r.base + ':' + r.item.id; }

/** Reservations survive failed requests and restarts; ambiguous publication never refunds a slot. */
export function floorSlots(state: State) {
  const slots = new Set(state.devFloorSlots ?? []);
  for (const r of state.receipts) if (isDevFloor(r.item) && r.pr) slots.add(key(r));
  const active = state.active;
  if (active && isDevFloor(active.receipt.item) && (active.receipt.pr || active.publishing)) slots.add(key(active.receipt));
  return slots;
}

export function floorCapacity(ctx: Context) {
  const config = floorConfig(ctx);
  return config ? Math.max(0, Math.min(config.max_per_run - floorSlots(ctx.state).size,
    ctx.lock.policy.limits.max_prs_per_night - ctx.state.usage.prs)) : 0;
}

export function floorAvailable(ctx: Context, r?: Receipt) {
  const config = floorConfig(ctx);
  const slots = floorSlots(ctx.state);
  return !!config && slots.size <= config.max_per_run
    && ((!!r && slots.has(key(r))) || floorCapacity(ctx) > 0);
}

export function reserveFloor(ctx: Context, r: Receipt) {
  if (!floorAvailable(ctx, r)) return false;
  const slots = floorSlots(ctx.state);
  slots.add(key(r));
  ctx.state.devFloorSlots = [...slots];
  ctx.save();
  return true;
}

/** Preview only: replace the exact quoted scalar, never serialize a manifest. */
export function previewFloorManifest(source: string, item: WorkItem): string {
  if (item.class !== 'dependency_bumps' || !isDevFloor(item)) throw new Error('Invalid floor');
  const data = JSON.parse(source);
  const doc = parseDocument(source, { uniqueKeys: true, strict: true });
  if (doc.errors.length || doc.warnings.length) throw new Error('Invalid manifest');
  const sections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
    .filter(section => Object.hasOwn(data[section] ?? {}, item.name));
  if (sections.length !== 1 || sections[0] !== 'devDependencies') throw new Error('Ambiguous declaration');
  const node = doc.getIn(['devDependencies', item.name], true);
  if (!isScalar(node) || !node.range || typeof node.value !== 'string') throw new Error('Invalid scalar');
  const spec = /^([~^]?)(\d+\.\d+\.\d+)$/.exec(node.value);
  const [start, end] = node.range;
  if (!spec || spec[2] !== item.current || source.slice(start, end) !== JSON.stringify(node.value)) throw new Error('Stale declaration');
  return source.slice(0, start) + JSON.stringify(spec[1] + item.wanted) + source.slice(end);
}

export function previewFloor(lock: LockedPolicy, item: WorkItem, manifest: string, packageLock: string,
  usage?: { prs: number; merges: number }): FileChange[] | undefined {
  const changes = [
    { path: 'package.json', before: manifest, after: previewFloorManifest(manifest, item) },
    { path: 'package-lock.json', before: packageLock, after: alignLockFloor(item, packageLock) },
  ];
  return verifyChange(lock.policy, item, changes, { action: 'pr', usage: usage ?? { prs: 0, merges: 0 } }).ok ? changes : undefined;
}

export function auditNames(items: readonly WorkItem[]) {
  return new Set(items.flatMap(item => item.class === 'dependency_bumps' && !isDevFloor(item) ? [item.name] : []));
}

/** No private source or proposed edits escape this read-only preview. */
export async function devFloorPreviews(options: FloorOptions & {
  git: Services['git']; head: string; manifest: string; packageLock: string;
  audit: readonly WorkItem[]; capacity?: number;
}) {
  const { lock, git, head, manifest, packageLock, audit, capacity } = options;
  const config = floorConfig(options);
  const counts = { discovered: 0, viable: 0, duplicate: 0, errors: 0,
    capacity: config ? Math.max(0, Math.min(capacity ?? config.max_per_run, config.max_per_run,
      lock.policy.limits.max_prs_per_night)) : 0 };
  const items: WorkItem[] = [];
  const candidates: { id: string; status: 'viable' | 'duplicate' | 'errors' }[] = [];
  if (!config) return { counts, items, candidates };
  lock.assertUnchanged();
  let discovered: WorkItem[];
  try { discovered = discoverDevFloors(manifest, packageLock); }
  catch {
    lock.assertUnchanged();
    counts.errors++;
    counts.capacity = 0;
    return { counts, items, candidates };
  }
  counts.discovered = discovered.length;
  const excluded = auditNames(audit);
  const seen = new Set<string>();
  for (const item of discovered) {
    let status: 'viable' | 'duplicate' | 'errors' = 'errors';
    try {
      if (item.class !== 'dependency_bumps' || !isDevFloor(item)) throw new Error('Invalid candidate');
      const duplicate = seen.has(item.id) || seen.has('name:' + item.name) || excluded.has(item.name);
      seen.add(item.id);
      seen.add('name:' + item.name);
      if (duplicate) status = 'duplicate';
      else {
        if (!git.hasOpenItem) throw new Error('Cross-base duplicate check unavailable');
        const branch = branchFor(item.id, head);
        if (await git.hasOpenItem(item.id) || await git.head(branch) || await git.find(branch)) status = 'duplicate';
        else if (previewFloor(lock, item, manifest, packageLock)) {
          status = 'viable';
          if (counts.capacity > 0) items.push(item);
        }
      }
    } catch { lock.assertUnchanged(); }
    counts[status]++;
    candidates.push({ id: item.id, status });
  }
  lock.assertUnchanged();
  counts.capacity = Math.min(counts.capacity, counts.viable);
  return { counts, items, candidates };
}

/** Recheck live duplicates before any publication, allowing only our own durable in-flight PR. */
export async function floorDuplicate(ctx: Context, r: Receipt) {
  if (r.item.class !== 'dependency_bumps') return true;
  const { git, docker } = ctx.services;
  if (!git.hasOpenItem) return true;
  const audit = await docker.audit(await git.file(r.base, 'package.json'), await git.file(r.base, 'package-lock.json'));
  if (auditNames(audit).has(r.item.name)) return true;
  const branch = branchFor(r.item.id, r.base);
  const existing = await git.find(branch);
  const own = !!existing && !!r.head && existing.head.sha === r.head && existing.base.sha === r.base
    && existing.state === 'open' && (existing.number === r.pr || !!ctx.state.active?.publishing);
  if (await git.hasOpenItem(r.item.id) && !own) return true;
  const head = await git.head(branch);
  return (!!existing && !own) || (!!head && head !== r.head);
}
