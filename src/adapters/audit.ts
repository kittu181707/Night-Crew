import type { WorkItem } from '../policy/check.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';

export function parseOutdated(code: number, stdout: string): WorkItem[] {
  return inspectOutdated(code, stdout).workItems;
}

export function inspectOutdated(code: number, stdout: string) {
  // npm outdated exits with 0 (no outdated) or 1 (outdated found)
  if (code !== 0 && code !== 1) {
    throw new Error('Unexpected exit code from npm outdated');
  }

  const schema = z.record(
    z.string(),
    z.object({
      current: z.string(),
      wanted: z.string(),
      latest: z.string(),
    })
  );

  let data: Record<string, { current: string; wanted: string; latest: string }>;
  try {
    data = schema.parse(JSON.parse(stdout));
  } catch {
    throw new Error('Failed to parse npm outdated output');
  }

  const workItems: WorkItem[] = [];

  for (const [name, { current, wanted }] of Object.entries(data)) {
    if (current !== wanted) {
      const hash = createHash('sha256')
        .update(JSON.stringify([name, current, wanted]))
        .digest('hex')
        .slice(0, 16);
      workItems.push({
        class: 'dependency_bumps',
        name,
        current,
        wanted,
        id: `dep-${hash}`,
      });
    }
  }

  return { workItems, total: Object.keys(data).length };
}