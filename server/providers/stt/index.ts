import type { ProviderRuntimeConfig } from '../config.ts';
import type { SttProviderAdapter, SttProviderId } from '../types.ts';
import { createGroqWhisperSttAdapter } from './groqWhisper.ts';

export interface SttAdapterFactoryOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Resolves non-Gemini STT provider adapters (Groq Whisper).
 * Existing Gemini STT remains the active default in server.ts.
 */
export function createExternalSttAdapter(
  providerId: SttProviderId,
  config: ProviderRuntimeConfig,
  opts: SttAdapterFactoryOptions = {}
): SttProviderAdapter | null {
  if (providerId === 'groq') {
    return createGroqWhisperSttAdapter({
      apiKey: config.groqApiKey,
      model: config.groqSttModel,
      fetchFn: opts.fetchFn,
      defaultTimeoutMs: opts.timeoutMs,
    });
  }
  return null;
}

export { createGroqWhisperSttAdapter } from './groqWhisper.ts';
