import {
  type AiProviderId,
  isValidKeyValue,
  type ProviderConfigWarning,
  type SttProviderId,
  type TtsProviderId,
} from './types.ts';

const VALID_AI_PROVIDERS: readonly AiProviderId[] = ['gemini', 'groq', 'openrouter'];
const VALID_TTS_PROVIDERS: readonly TtsProviderId[] = ['gemini', 'azure', 'elevenlabs', 'openai'];
const VALID_STT_PROVIDERS: readonly SttProviderId[] = ['gemini', 'groq'];

export const DEFAULT_GROQ_CHAT_MODEL = 'openai/gpt-oss-120b';
export const DEFAULT_GROQ_STT_MODEL = 'whisper-large-v3-turbo';
export const DEFAULT_OPENROUTER_CHAT_MODEL = 'openrouter/free';
export const DEFAULT_AZURE_TTS_VOICE_AR_MALE = 'ar-EG-ShakirNeural';
export const DEFAULT_AZURE_TTS_VOICE_AR_FEMALE = 'ar-EG-SalmaNeural';
export const DEFAULT_AZURE_TTS_VOICE_EN = 'en-US-AndrewNeural';
export const DEFAULT_ELEVENLABS_MODEL_ID = 'eleven_multilingual_v2';

export interface ProviderRuntimeConfig {
  aiProvider: AiProviderId;
  aiBackupProvider: AiProviderId | null;
  ttsProvider: TtsProviderId;
  ttsBackupProvider: TtsProviderId | null;
  sttProvider: SttProviderId;
  serveStatic: boolean;
  allowedOrigins: string[];
  appUrl: string;

  // Keys (server-side only — never returned in API responses or logs)
  geminiApiKey: string;
  groqApiKey: string;
  openrouterApiKey: string;
  azureSpeechKey: string;
  azureSpeechRegion: string;
  elevenlabsApiKey: string;
  openaiApiKey: string;

  // Model / voice choices
  groqChatModel: string;
  groqSttModel: string;
  openrouterChatModel: string;
  azureVoiceArMale: string;
  azureVoiceArFemale: string;
  azureVoiceEn: string;
  elevenlabsVoiceId: string;
  elevenlabsModelId: string;
}

function normalizeProviderId<T extends string>(
  raw: string | undefined,
  allowed: readonly T[],
  fallback: T
): T {
  const val = (raw || '').trim().toLowerCase();
  if ((allowed as readonly string[]).includes(val)) {
    return val as T;
  }
  return fallback;
}

function normalizeOptionalProviderId<T extends string>(
  raw: string | undefined,
  allowed: readonly T[]
): T | null {
  const val = (raw || '').trim().toLowerCase();
  if (!val || val === 'none' || val === 'off') return null;
  if ((allowed as readonly string[]).includes(val)) {
    return val as T;
  }
  return null;
}

/**
 * Parses a comma-separated ALLOWED_ORIGINS allowlist.
 * Only explicit http:// or https:// origins are accepted (wildcards rejected).
 */
export function parseAllowedOrigins(raw: string | undefined): {
  origins: string[];
  invalidEntries: string[];
} {
  const origins: string[] = [];
  const invalidEntries: string[] = [];
  if (!raw || !raw.trim()) {
    return { origins, invalidEntries };
  }

  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed === '*') {
      invalidEntries.push('*');
      continue;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        invalidEntries.push(trimmed);
        continue;
      }
      const normalized = parsed.origin;
      if (!origins.includes(normalized)) {
        origins.push(normalized);
      }
    } catch {
      invalidEntries.push(trimmed);
    }
  }
  return { origins, invalidEntries };
}

export function isOriginAllowed(origin: string | undefined, allowlist: string[]): boolean {
  if (!origin || allowlist.length === 0) return false;
  try {
    const normalized = new URL(origin).origin;
    return allowlist.includes(normalized);
  } catch {
    return false;
  }
}

export function loadProviderConfig(env: NodeJS.ProcessEnv = process.env): ProviderRuntimeConfig {
  const { origins } = parseAllowedOrigins(env.ALLOWED_ORIGINS);

  return {
    // Phase 1 invariant: Gemini remains the active default unless explicitly overridden.
    aiProvider: normalizeProviderId(env.AI_PROVIDER, VALID_AI_PROVIDERS, 'gemini'),
    aiBackupProvider: normalizeOptionalProviderId(env.AI_BACKUP_PROVIDER, VALID_AI_PROVIDERS),
    ttsProvider: normalizeProviderId(env.TTS_PROVIDER, VALID_TTS_PROVIDERS, 'gemini'),
    ttsBackupProvider: normalizeOptionalProviderId(env.TTS_BACKUP_PROVIDER, VALID_TTS_PROVIDERS),
    sttProvider: normalizeProviderId(env.STT_PROVIDER, VALID_STT_PROVIDERS, 'gemini'),
    serveStatic: (env.SERVE_STATIC || '').trim().toLowerCase() !== 'false',
    allowedOrigins: origins,
    appUrl: (env.APP_URL || '').trim(),

    geminiApiKey: isValidKeyValue(env.GEMINI_API_KEY) ? env.GEMINI_API_KEY!.trim() : '',
    groqApiKey: isValidKeyValue(env.GROQ_API_KEY) ? env.GROQ_API_KEY!.trim() : '',
    openrouterApiKey: isValidKeyValue(env.OPENROUTER_API_KEY) ? env.OPENROUTER_API_KEY!.trim() : '',
    azureSpeechKey: isValidKeyValue(env.AZURE_SPEECH_KEY) ? env.AZURE_SPEECH_KEY!.trim() : '',
    azureSpeechRegion: (env.AZURE_SPEECH_REGION || '').trim().toLowerCase(),
    elevenlabsApiKey: isValidKeyValue(env.ELEVENLABS_API_KEY) ? env.ELEVENLABS_API_KEY!.trim() : '',
    openaiApiKey: isValidKeyValue(env.OPENAI_API_KEY) ? env.OPENAI_API_KEY!.trim() : '',

    groqChatModel: (env.GROQ_CHAT_MODEL || DEFAULT_GROQ_CHAT_MODEL).trim(),
    groqSttModel: (env.GROQ_STT_MODEL || DEFAULT_GROQ_STT_MODEL).trim(),
    openrouterChatModel: (env.OPENROUTER_CHAT_MODEL || DEFAULT_OPENROUTER_CHAT_MODEL).trim(),
    azureVoiceArMale: (env.AZURE_TTS_VOICE_AR_MALE || DEFAULT_AZURE_TTS_VOICE_AR_MALE).trim(),
    azureVoiceArFemale: (env.AZURE_TTS_VOICE_AR_FEMALE || DEFAULT_AZURE_TTS_VOICE_AR_FEMALE).trim(),
    azureVoiceEn: (env.AZURE_TTS_VOICE_EN || DEFAULT_AZURE_TTS_VOICE_EN).trim(),
    elevenlabsVoiceId: (env.ELEVENLABS_VOICE_ID || '').trim(),
    elevenlabsModelId: (env.ELEVENLABS_MODEL_ID || DEFAULT_ELEVENLABS_MODEL_ID).trim(),
  };
}

function checkAiProviderVars(
  provider: AiProviderId,
  config: ProviderRuntimeConfig,
  scope: 'ai' | 'ai_backup'
): ProviderConfigWarning | null {
  if (provider === 'gemini' && !config.geminiApiKey) {
    return {
      scope,
      provider,
      message: 'مفتاح GEMINI_API_KEY غير مضبوط لمزود الذكاء الاصطناعي Gemini.',
      missingVars: ['GEMINI_API_KEY'],
    };
  }
  if (provider === 'groq' && !config.groqApiKey) {
    return {
      scope,
      provider,
      message: 'مفتاح GROQ_API_KEY غير مضبوط لمزود Groq.',
      missingVars: ['GROQ_API_KEY'],
    };
  }
  if (provider === 'openrouter' && !config.openrouterApiKey) {
    return {
      scope,
      provider,
      message: 'مفتاح OPENROUTER_API_KEY غير مضبوط لمزود OpenRouter.',
      missingVars: ['OPENROUTER_API_KEY'],
    };
  }
  return null;
}

function checkTtsProviderVars(
  provider: TtsProviderId,
  config: ProviderRuntimeConfig,
  scope: 'tts' | 'tts_backup'
): ProviderConfigWarning | null {
  if (provider === 'gemini' && !config.geminiApiKey) {
    return {
      scope,
      provider,
      message: 'مفتاح GEMINI_API_KEY غير مضبوط لخدمة Gemini TTS.',
      missingVars: ['GEMINI_API_KEY'],
    };
  }
  if (provider === 'azure') {
    const missing: string[] = [];
    if (!config.azureSpeechKey) missing.push('AZURE_SPEECH_KEY');
    if (!config.azureSpeechRegion) missing.push('AZURE_SPEECH_REGION');
    if (missing.length > 0) {
      return {
        scope,
        provider,
        message: 'إعدادات Azure AI Speech ناقصة (المفتاح أو المنطقة).',
        missingVars: missing,
      };
    }
  }
  if (provider === 'elevenlabs') {
    const missing: string[] = [];
    if (!config.elevenlabsApiKey) missing.push('ELEVENLABS_API_KEY');
    if (!config.elevenlabsVoiceId) missing.push('ELEVENLABS_VOICE_ID');
    if (missing.length > 0) {
      return {
        scope,
        provider,
        message: 'إعدادات ElevenLabs ناقصة (المفتاح أو معرف الصوت).',
        missingVars: missing,
      };
    }
  }
  if (provider === 'openai' && !config.openaiApiKey) {
    return {
      scope,
      provider,
      message: 'مفتاح OPENAI_API_KEY غير مضبوط لمزود OpenAI TTS.',
      missingVars: ['OPENAI_API_KEY'],
    };
  }
  return null;
}

export function validateProviderConfig(
  config: ProviderRuntimeConfig,
  env: NodeJS.ProcessEnv = process.env
): ProviderConfigWarning[] {
  const warnings: ProviderConfigWarning[] = [];

  const aiWarn = checkAiProviderVars(config.aiProvider, config, 'ai');
  if (aiWarn) warnings.push(aiWarn);

  if (config.aiBackupProvider) {
    const backupWarn = checkAiProviderVars(config.aiBackupProvider, config, 'ai_backup');
    if (backupWarn) warnings.push(backupWarn);
  }

  const ttsWarn = checkTtsProviderVars(config.ttsProvider, config, 'tts');
  if (ttsWarn) warnings.push(ttsWarn);

  if (config.ttsBackupProvider) {
    const backupTtsWarn = checkTtsProviderVars(config.ttsBackupProvider, config, 'tts_backup');
    if (backupTtsWarn) warnings.push(backupTtsWarn);
  }

  if (config.sttProvider === 'gemini' && !config.geminiApiKey) {
    warnings.push({
      scope: 'stt',
      provider: 'gemini',
      message: 'مفتاح GEMINI_API_KEY غير مضبوط لخدمة Gemini STT.',
      missingVars: ['GEMINI_API_KEY'],
    });
  } else if (config.sttProvider === 'groq' && !config.groqApiKey) {
    warnings.push({
      scope: 'stt',
      provider: 'groq',
      message: 'مفتاح GROQ_API_KEY غير مضبوط لخدمة Groq Whisper STT.',
      missingVars: ['GROQ_API_KEY'],
    });
  }

  const { invalidEntries } = parseAllowedOrigins(env.ALLOWED_ORIGINS);
  if (invalidEntries.length > 0) {
    warnings.push({
      scope: 'cors',
      provider: 'cors',
      message: `تم تجاهل قيم غير صالحة في ALLOWED_ORIGINS (يُمنع استخدام * أو روابط بدون http/https).`,
      missingVars: ['ALLOWED_ORIGINS'],
    });
  }

  return warnings;
}
