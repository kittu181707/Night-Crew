import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

type Counts = Record<string, unknown>;
type Result = { status: string };
interface NotifyOptions {
  enabled?: boolean;
  url?: string | undefined;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
}
const { notify } = await import(pathToFileURL(resolve('scripts/notify.js')).href) as {
  notify: (counts: Counts, options?: NotifyOptions) => Promise<Result>;
};
const { report } = await import(pathToFileURL(resolve('scripts/report.js')).href) as {
  report: (args: string[], env: Record<string, string | undefined>,
    generate: (directory: string, id: string) => { path: string; counts: Counts },
    send: (counts: Counts, options: NotifyOptions) => Promise<Result>, output: (text: string) => void) => Promise<Result>;
};
const counts = { seen: 8, merged: 1, waiting: 2, refused: 3, failed: 1, reverted: 0, unfinished: 1 };
const slack = 'https://hooks.slack.com/services/T123/B456/' + 'x'.repeat(24);
const discord = 'https://discord.com/api/webhooks/123456789012345678/' + 'y'.repeat(68);
const forbidden = async (): Promise<Response> => { assert.fail('Network must not be called'); };

test('notification requires both explicit opt-ins and rejects non-allowlisted destinations without fetching', async () => {
  assert.deepEqual(await notify(counts, { url: slack, fetchImpl: forbidden }), { status: 'skipped' });
  assert.deepEqual(await notify(counts, { enabled: true, fetchImpl: forbidden }), { status: 'skipped' });
  for (const url of [
    'http://hooks.slack.com/services/T123/B456/' + 'x'.repeat(24),
    'https://localhost/services/T123/B456/' + 'x'.repeat(24),
    slack.replace('hooks.slack.com', 'hooks.slack.com.evil.test'),
    slack.replace('hooks.slack.com', 'hooks.slack.com@evil.test'),
    slack.replace('https://', 'https://user:secret@'),
    slack.replace('.com/', '.com:444/'), slack.replace('.com/', '.com:443/'),
    slack + '?token=secret', slack + '#secret', slack + '?', slack + '#', slack + '/',
    slack.replace('/services/', '/other/'), slack.replace('/services/', '/x/../services/'),
    slack.replace('/services/', '/%73ervices/'), slack.replace('hooks.slack.com', 'HOOKS.SLACK.COM'),
    discord.replace('/api/webhooks/', '/api/v10/webhooks/'), discord + '?wait=true',
    'https://discord.com/api/webhooks/1/short', 'not a URL', 'https://127.0.0.1/',
  ]) {
    assert.deepEqual(await notify(counts, { enabled: true, url, fetchImpl: forbidden }), { status: 'invalid' });
  }
});

test('only safe integer aggregates leave the process; both providers disable redirects', async () => {
  for (const url of [slack, discord]) {
    let calls = 0;
    const result = await notify({ ...counts, repo: 'PRIVATE/REPO', token: 'SECRET', text: '@everyone' }, {
      enabled: true, url, fetchImpl: async (endpoint, init) => {
        calls++;
        assert.equal(endpoint, url);
        assert.equal(init.method, 'POST');
        assert.equal(init.redirect, 'error');
        assert.ok(init.signal);
        assert.deepEqual(init.headers, { 'Content-Type': 'application/json' });
        const payload = JSON.parse(String(init.body));
        assert.equal(payload.text ?? payload.content, 'Night Crew Morning Report · seen: 8 · merged: 1 · waiting: 2 · refused: 3 · failed: 1 · reverted: 0 · unfinished: 1');
        assert.doesNotMatch(String(init.body), /PRIVATE|REPO|SECRET|everyone|https:/);
        if (url === discord) assert.deepEqual(payload.allowed_mentions, { parse: [] });
        return new Response(null, { status: 204 });
      },
    });
    assert.deepEqual(result, { status: 'sent' });
    assert.equal(calls, 1);
  }
  for (const bad of [-1, 1.5, Infinity, NaN, '1', undefined, Number.MAX_SAFE_INTEGER + 1]) {
    assert.deepEqual(await notify({ ...counts, merged: bad }, { enabled: true, url: slack, fetchImpl: forbidden }), { status: 'invalid' });
  }
});

test('aggregate values are read once and accessor failures cannot expose errors', async () => {
  let reads = 0;
  const changing = { ...counts, get merged() { return ++reads === 1 ? 1 : 'SECRET'; } };
  assert.deepEqual(await notify(changing, { enabled: true, url: slack, fetchImpl: async (_url, init) => {
    assert.doesNotMatch(String(init.body), /SECRET/);
    return new Response(null, { status: 204 });
  } }), { status: 'sent' });
  assert.equal(reads, 1);
  assert.deepEqual(await notify({ ...counts, get merged() { throw new Error('SECRET'); } }, {
    enabled: true, url: slack, fetchImpl: forbidden,
  }), { status: 'invalid' });
});

test('redirects, HTTP failures, transport errors, and hanging fetches return fixed secret-free statuses', async () => {
  for (const status of [301, 302, 307, 400, 429, 500]) {
    let calls = 0;
    const result = await notify(counts, { enabled: true, url: slack, fetchImpl: async () => {
      calls++;
      return new Response('SECRET remote error ' + slack, { status, headers: { Location: 'https://evil.test' } });
    } });
    assert.deepEqual(result, { status: 'failed' });
    assert.equal(calls, 1);
  }
  assert.deepEqual(await notify(counts, { enabled: true, url: discord, fetchImpl: async () => {
    throw new Error('SECRET ' + discord);
  } }), { status: 'failed' });
  let signal: AbortSignal | null | undefined;
  const result = await notify(counts, { enabled: true, url: slack, timeoutMs: 5, fetchImpl: async (_url, init) => {
    signal = init.signal;
    return new Promise<Response>(() => {});
  } });
  assert.deepEqual(result, { status: 'failed' });
  assert.equal(signal?.aborted, true);
});

test('report CLI defaults never send, --notify requires env, and invalid flags do not generate', async () => {
  const output: string[] = [];
  let generated = 0;
  let sent = 0;
  const generate = (directory: string, id: string) => {
    assert.equal(directory, 'runs');
    assert.equal(id, 'trial');
    generated++;
    return { path: 'runs/trial/index.html', counts };
  };
  const send = async (summary: Counts, options: NotifyOptions) => {
    sent++;
    return notify(summary, { ...options, fetchImpl: async () => new Response(null, { status: 204 }) });
  };
  const write = (text: string) => { output.push(text); };
  assert.deepEqual(await report(['trial'], { NIGHTCREW_WEBHOOK_URL: slack }, generate, send, write), { status: 'skipped' });
  assert.equal(sent, 0);
  assert.deepEqual(await report(['trial', '--notify'], {}, generate, send, write), { status: 'skipped' });
  assert.deepEqual(await report(['trial', '--notify'], { NIGHTCREW_WEBHOOK_URL: slack }, generate, send, write), { status: 'sent' });
  assert.deepEqual(await report(['trial', '--notify'], { NIGHTCREW_WEBHOOK_URL: 'SECRET' }, generate, send, write), { status: 'invalid' });
  assert.doesNotMatch(output.join(''), /https:|SECRET/);
  for (const args of [[], ['--notify'], ['trial', '--other'], ['trial', '--notify', '--notify']]) {
    await assert.rejects(() => report(args, {}, generate, send, write), /Usage:/);
  }
  assert.equal(generated, 4);
});
