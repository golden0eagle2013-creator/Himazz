import type { ProviderRuntimeConfig } from '../config.ts';
import type { TtsProviderAdapter, TtsProviderId } from '../types.ts';
import { createAzureTtsAdapter } from './azure.ts';
import { createElevenLabsTtsAdapter } from './elevenlabs.ts';

export interface TtsAdapterFactoryOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Resolves new independent TTS provider adapters (Azure AI Speech, ElevenLabs).
 * Existing Gemini TTS and optional OpenAI TTS fallback remain intact in server.ts.
 */
export function createExternalTtsAdapter(
  providerId: TtsProviderId,
  config: ProviderRuntimeConfig,
  opts: TtsAdapterFactoryOptions = {}
): TtsProviderAdapter | null {
  if (providerId === 'azure') {
    return createAzureTtsAdapter({
      apiKey: config.azureSpeechKey,
      region: config.azureSpeechRegion,
      voiceArMale: config.azureVoiceArMale,
      voiceArFemale: config.azureVoiceArFemale,
      voiceEn: config.azureVoiceEn,
      fetchFn: opts.fetchFn,
      defaultTimeoutMs: opts.timeoutMs,
    });
  }
  if (providerId === 'elevenlabs') {
    return createElevenLabsTtsAdapter({
      apiKey: config.elevenlabsApiKey,
      voiceId: config.elevenlabsVoiceId,
      modelId: config.elevenlabsModelId,
      fetchFn: opts.fetchFn,
      defaultTimeoutMs: opts.timeoutMs,
    });
  }
  return null;
}

export { AZURE_EGYPTIAN_VOICES, buildAzureSsml, createAzureTtsAdapter, escapeXml, resolveAzureVoice } from './azure.ts';
export { createElevenLabsTtsAdapter } from './elevenlabs.ts';
