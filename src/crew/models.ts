import { ChatCompletionsCompatibleProvider, withModelFallbacks, type ModelProvider } from '@future-agi/omega-core';
import type { UsageObserver } from './provider-usage.js';

export interface ModelRoute {
  provider: 'gemini' | 'groq';
  model: string;
  apiKey: string;
}

export function createModel(
  routes: readonly ModelRoute[],
  transport: typeof fetch = fetch,
  observe?: UsageObserver
): ModelProvider {
  if (!routes.length) {
    throw new Error('At least one ModelRoute must be provided.');
  }

  const providers: ModelProvider[] = routes.map((route) => {
    const { provider, model, apiKey } = route;

    if (!['gemini', 'groq'].includes(provider)) {
      throw new Error('ModelRoute.provider is required.');
    }
    if (!model?.trim()) {
      throw new Error('ModelRoute.model is required.');
    }
    if (!apiKey?.trim()) {
      throw new Error('ModelRoute.apiKey is required.');
    }

    const baseUrl =
      provider === 'gemini'
        ? 'https://generativelanguage.googleapis.com/v1beta/openai'
        : 'https://api.groq.com/openai/v1';

    const reasoningEffort = model.includes('gpt-oss-') ? 'low' : undefined;
    const fetchWrapper: typeof fetch = async (url, init) => {
      if (String(url) !== baseUrl + '/chat/completions') throw new Error('Disallowed model URL');
      let response: Response;
      try { response = await transport(url, { ...init, redirect: 'error' }); }
      catch {
        observe?.({ provider, status: 'network' });
        throw new Error('Model network request failed');
      }
      observe?.({ provider, status: response.status, headers: response.headers });
      return response;
    };

    return new ChatCompletionsCompatibleProvider({
      id: provider,
      model,
      baseUrl,
      apiKey,
      timeoutMs: 25000,
      fetch: fetchWrapper,
      ...(reasoningEffort ? { reasoningEffort } : {}),
    });
  });

  // The first provider is primary; the rest are fallbacks.
  const primary = providers[0]!;
  const fallbacks = providers.slice(1);

  return fallbacks.length ? withModelFallbacks(primary, fallbacks) : primary;
}