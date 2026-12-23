import { URL } from 'node:url';
import { setTimeout, clearTimeout } from 'node:timers';

const fields = ['seen', 'merged', 'waiting', 'refused', 'failed', 'reverted', 'unfinished'];

function destination(raw) {
  if (typeof raw !== 'string' || raw.length > 512) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || raw.includes('?') || raw.includes('#') || url.href !== raw) return undefined;
    if (url.hostname === 'hooks.slack.com' && /^\/services\/T[A-Z0-9]{1,32}\/B[A-Z0-9]{1,32}\/[A-Za-z0-9]{16,128}$/.test(url.pathname)) return 'slack';
    if (url.hostname === 'discord.com' && /^\/api\/webhooks\/[0-9]{17,20}\/[A-Za-z0-9_-]{60,100}$/.test(url.pathname)) return 'discord';
  } catch { /* Never expose the URL or a parser error. */ }
  return undefined;
}

/**
 * Safe end-of-run API: notify(counts, { enabled: true, url, fetchImpl?, timeoutMs? }).
 * Both enabled === true and an explicit URL are required; this helper never reads env.
 * Only seven nonnegative safe-integer aggregates leave the process. Extra fields are ignored.
 * Fixed status results never contain endpoints, response bodies, or exception messages.
 */
export async function notify(counts, { enabled = false, url, fetchImpl = globalThis.fetch, timeoutMs = 3000 } = {}) {
  if (enabled !== true || !url) return { status: 'skipped' };
  const provider = destination(url);
  if (!provider) return { status: 'invalid' };
  let values;
  try { values = fields.map(k => counts?.[k]); } catch { return { status: 'invalid' }; }
  if (!values.every(n => Number.isSafeInteger(n) && n >= 0)) return { status: 'invalid' };
  const text = 'Night Crew Morning Report · ' + fields.map((k, i) => `${k}: ${values[i]}`).join(' · ');
  const controller = new globalThis.AbortController();
  const deadline = Number.isFinite(timeoutMs) ? Math.max(1, Math.min(5000, timeoutMs)) : 3000;
  let timer;
  try {
    const expired = new Promise(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve({ status: 'failed' }); }, deadline);
    });
    const send = async () => {
      try {
        const response = await fetchImpl(url, {
          method: 'POST', redirect: 'error', signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(provider === 'slack' ? { text } : { content: text, allowed_mentions: { parse: [] } }),
        });
        // Do not read or log server-controlled response text, including error bodies.
        if (response.body) void response.body.cancel().catch(() => {});
        return { status: response.status >= 200 && response.status < 300 ? 'sent' : 'failed' };
      } catch { return { status: 'failed' }; }
    };
    return await Promise.race([send(), expired]);
  } catch {
    return { status: 'failed' };
  } finally {
    clearTimeout(timer);
  }
}
