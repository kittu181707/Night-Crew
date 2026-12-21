import type { Receipt } from '../crew/contracts.js';
import type { RunEvent } from '../state/run-log.js';

type ResumeInfo = {
  line: number;
  timestamp: string;
  previous?: RunEvent;
  next?: RunEvent;
};

type Summary = {
  seen: number;
  merged: number;
  waiting: number;
  refused: number;
  failed: number;
  reverted: number;
  readOnly: number;
  unfinished: number;
  start: string | undefined;
  end: string | undefined;
  durationMs: number | undefined;
  resumes: ResumeInfo[];
};

export function summarize(receipts: readonly Receipt[], events: readonly RunEvent[]): Summary {
  const receiptMap = new Map<string, Receipt>();
  for (const r of receipts) {
    receiptMap.set(r.item.id, r);
  }

  const counts = dispositions(receiptMap);
  let { seen, unfinished } = counts;

  // Determine unfinished items: items that appear in events but have no receipt
  const eventItemIds = new Set<string>();
  for (const ev of events) {
    if (ev.itemId) {
      eventItemIds.add(ev.itemId);
    }
  }
  for (const id of eventItemIds) {
    if (!receiptMap.has(id)) {
      seen++;
      unfinished++;
    }
  }

  // Compute start and end times from system run events
  const systemRunEvents = events.filter(
    (e) => e.agent === 'system' && e.stage === 'run' && (e.event === 'started' || e.event === 'completed')
  );

  const startEvent = systemRunEvents.find((e) => e.event === 'started');
  const endEvent = systemRunEvents
    .filter((e) => e.event === 'completed')
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    .pop();

  const start = startEvent?.timestamp;
  const end = endEvent?.timestamp;

  let durationMs: number | undefined;
  if (start && end) {
    const startMs = Date.parse(start);
    const endMs = Date.parse(end);
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs)) {
      durationMs = endMs - startMs;
    }
  }

  // Collect resume information
  const resumes: ResumeInfo[] = [];
  events.forEach((event, i) => {
    if (event.event !== 'resumed' || event.agent !== 'system') return;
    const previous = events[i - 1];
    const next = events[i + 1];
    resumes.push({ line: i + 1, timestamp: event.timestamp, ...(previous && { previous }), ...(next && { next }) });
  });

  return {
    ...counts,
    seen,
    unfinished,
    start,
    end,
    durationMs,
    resumes,
  };
}
function dispositions(receiptMap: Map<string, Receipt>) {
  let seen = 0;
  let merged = 0;
  let waiting = 0;
  let refused = 0;
  let failed = 0;
  let reverted = 0;
  let readOnly = 0;
  let unfinished = 0;

  // Count receipts by verdict
  for (const r of receiptMap.values()) {
    seen++;
    switch (r.ended ? r.verdict : undefined) {
      case 'merged':
        merged++;
        break;
      case 'needs_human':
      case 'pr_open':
        waiting++;
        break;
      case 'refused':
        refused++;
        break;
      case 'failed':
        failed++;
        break;
      case 'reverted':
        reverted++;
        break;
      case 'read_only':
        readOnly++;
        break;
      default:
        unfinished++;
        break;
    }
  }

  return { seen, merged, waiting, refused, failed, reverted, readOnly, unfinished };
}
