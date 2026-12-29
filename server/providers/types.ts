export type AiProviderId = 'gemini' | 'groq' | 'openrouter';
export type TtsProviderId = 'gemini' | 'azure' | 'elevenlabs' | 'openai';
export type SttProviderId = 'gemini' | 'groq';

export type SupportedLanguage = 'ar-EG' | 'en-US';

export interface AiHistoryTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface AiGenerateRequest {
  message: string;
  history: AiHistoryTurn[];
  systemInstruction: string;
  language: SupportedLanguage;
  maxOutputTokens: number;
  temperature?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface AiStreamResult {
  text: string;
  model: string;
  provider: AiProviderId;
}

export interface AiProviderAdapter {
  readonly id: AiProviderId;
  readonly model: string;
  isConfigured(): boolean;
  streamChat(
    req: AiGenerateRequest,
    onDelta: (chunk: string) => void
  ): Promise<AiStreamResult>;
  generateChat(req: AiGenerateRequest): Promise<AiStreamResult>;
}

export interface TtsSynthesizeRequest {
  text: string;
  language: SupportedLanguage;
  voice?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface TtsSynthesizeResult {
  audioBase64: string;
  mimeType: string;
  sampleRate?: number;
  provider: TtsProviderId;
  model: string;
  voice: string;
  bytes: number;
}

export interface TtsProviderAdapter {
  readonly id: TtsProviderId;
  readonly model: string;
  isConfigured(): boolean;
  synthesize(req: TtsSynthesizeRequest): Promise<TtsSynthesizeResult>;
}

export interface SttTranscribeRequest {
  audioBase64: string;
  mimeType: string;
  language: SupportedLanguage;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface SttTranscribeResult {
  transcript: string;
  provider: SttProviderId;
  model: string;
}

export interface SttProviderAdapter {
  readonly id: SttProviderId;
  readonly model: string;
  isConfigured(): boolean;
  transcribe(req: SttTranscribeRequest): Promise<SttTranscribeResult>;
}

export class ProviderError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly provider: string;
  public readonly retryable: boolean;

  constructor(
    message: string,
    opts: {
      status?: number;
      code?: string;
      provider: string;
      retryable?: boolean;
    }
  ) {
    super(redactSecrets(message));
    this.name = 'ProviderError';
    this.status = opts.status ?? 502;
    this.code = opts.code ?? 'PROVIDER_ERROR';
    this.provider = opts.provider;
    this.retryable = opts.retryable ?? (this.status === 429 || this.status >= 500);
  }
}

export interface ProviderConfigWarning {
  scope: 'ai' | 'ai_backup' | 'tts' | 'tts_backup' | 'stt' | 'cors';
  provider: string;
  message: string;
  missingVars: string[];
}

export interface ProviderHealthSummary {
  active: {
    ai: AiProviderId;
    aiBackup: AiProviderId | null;
    tts: TtsProviderId;
    ttsBackup: TtsProviderId | null;
    stt: SttProviderId;
  };
  configured: {
    gemini: boolean;
    groq: boolean;
    openrouter: boolean;
    azureTts: boolean;
    elevenlabsTts: boolean;
    openaiTts: boolean;
    groqWhisper: boolean;
  };
  warnings: ProviderConfigWarning[];
}

/**
 * Redacts common API key patterns and bearer tokens so secrets never appear
 * in logs, error messages, or API responses.
 */
export function redactSecrets(input: string, extraSecrets: Array<string | undefined> = []): string {
  let out = String(input || '');
  for (const secret of extraSecrets) {
    const trimmed = secret?.trim();
    if (trimmed && trimmed.length >= 6) {
      out = out.split(trimmed).join('[REDACTED]');
    }
  }
  return out
    .replace(/\b(sk-[A-Za-z0-9_-]{10,})\b/g, '[REDACTED]')
    .replace(/\b(gsk_[A-Za-z0-9_-]{10,})\b/g, '[REDACTED]')
    .replace(/\b(AIza[0-9A-Za-z_-]{10,})\b/g, '[REDACTED]')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._-]{10,}/gi, '$1[REDACTED]')
    .replace(/(Ocp-Apim-Subscription-Key\s*[:=]\s*)[A-Za-z0-9_-]{8,}/gi, '$1[REDACTED]')
    .replace(/(xi-api-key\s*[:=]\s*)[A-Za-z0-9_-]{8,}/gi, '$1[REDACTED]');
}

export function hasArabicChars(text: string): boolean {
  return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(text);
}

export function isValidKeyValue(raw: string | undefined, placeholders: string[] = []): boolean {
  const trimmed = (raw || '').trim();
  if (!trimmed) return false;
  if (placeholders.includes(trimmed)) return false;
  if (/^MY_[A-Z0-9_]+$/.test(trimmed)) return false;
  return true;
}

export function mapHttpProviderStatus(
  providerLabel: string,
  status: number,
  detail: string
): ProviderError {
  const safeDetail = redactSecrets(detail).slice(0, 180);
  if (status === 401) {
    return new ProviderError(`مفتاح ${providerLabel} غير صالح أو غير مصرح به (401).`, {
      status: 401,
      code: 'PROVIDER_AUTH_FAILED',
      provider: providerLabel,
      retryable: false,
    });
  }
  if (status === 403) {
    return new ProviderError(`الوصول مرفوض من ${providerLabel} (403). تأكد من صلاحية المفتاح.`, {
      status: 403,
      code: 'PROVIDER_FORBIDDEN',
      provider: providerLabel,
      retryable: false,
    });
  }
  if (status === 404) {
    return new ProviderError(`الموديل أو المسار المطلوب غير موجود لدى ${providerLabel} (404).`, {
      status: 404,
      code: 'PROVIDER_NOT_FOUND',
      provider: providerLabel,
      retryable: false,
    });
  }
  if (status === 429) {
    return new ProviderError(`تم بلوغ حد الطلبات أو الحصة لدى ${providerLabel} مؤقتاً (429).`, {
      status: 429,
      code: 'PROVIDER_RATE_LIMITED',
      provider: providerLabel,
      retryable: true,
    });
  }
  if (status >= 500) {
    return new ProviderError(`خدمة ${providerLabel} غير متاحة مؤقتاً (${status}).`, {
      status: 503,
      code: 'PROVIDER_UNAVAILABLE',
      provider: providerLabel,
      retryable: true,
    });
  }
  return new ProviderError(
    safeDetail
      ? `خطأ من ${providerLabel} (${status}): ${safeDetail}`
      : `خطأ من ${providerLabel} (${status}).`,
    {
      status: status >= 400 && status < 600 ? status : 502,
      code: 'PROVIDER_HTTP_ERROR',
      provider: providerLabel,
      retryable: status === 408 || status === 429 || status >= 500,
    }
  );
}
