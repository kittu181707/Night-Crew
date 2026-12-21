import { z } from 'zod';

export const sha = z.string().regex(/^[0-9a-f]{40}$/);
export const number = z.number().int().positive();
export function api(origin: 'https://api.github.com' | 'https://sonarcloud.io', token: string, transport = fetch) {
  return async <T>(path: string, schema: z.ZodType<T>, method = 'GET', body?: unknown, missing = false) => {
    try {
      const url = new URL(path, origin);
      if (url.origin !== origin) throw new Error();
      const headers = new Headers({ Accept: 'application/json' });
      if (token) headers.set('Authorization', 'Bearer ' + token);
      if (body) headers.set('Content-Type', 'application/json');
      const response = await transport(url, { method, headers, redirect: 'error', signal: AbortSignal.timeout(30000),
        ...(body ? { body: JSON.stringify(body) } : {}) });
      if (missing && response.status === 404) return schema.parse(null);
      if (!response.ok) throw new Error();
      return schema.parse(await response.json());
    } catch { throw new Error('Service request failed'); }
  };
}
