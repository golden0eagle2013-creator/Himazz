import { type ProviderRuntimeConfig } from '../config.ts';
import type { AiProviderAdapter, AiProviderId } from '../types.ts';
import { createGroqAiAdapter, createOpenRouterAiAdapter } from './openaiCompatible.ts';

export interface AiAdapterFactoryOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Resolves non-Gemini AI provider adapters.
 * Gemini continues to run through its existing Interactions adapter in server.ts.
 */
export function createExternalAiAdapter(
  providerId: AiProviderId,
  config: ProviderRuntimeConfig,
  opts: AiAdapterFactoryOptions = {}
): AiProviderAdapter | null {
  if (providerId === 'groq') {
    return createGroqAiAdapter({
      apiKey: config.groqApiKey,
      model: config.groqChatModel,
      fetchFn: opts.fetchFn,
      defaultTimeoutMs: opts.timeoutMs,
    });
  }
  if (providerId === 'openrouter') {
    return createOpenRouterAiAdapter({
      apiKey: config.openrouterApiKey,
      model: config.openrouterChatModel,
      appUrl: config.appUrl,
      fetchFn: opts.fetchFn,
      defaultTimeoutMs: opts.timeoutMs,
    });
  }
  return null;
}
