import { apiUrl } from './config';
import type { QuestionComplexity } from './diagnostics';
import { type Expression, normalizeExpression } from './face';
import type { ChatMessage, SupportedLanguage } from './storage';

export interface TtsAttemptReport {
  model: string;
  role: 'primary' | 'backup' | 'external';
  httpStatus: number;
  code: string;
  reason: string;
  headersMs: number | null;
  firstAudioMs: number | null;
  durationMs: number;
  bytes: number;
  switchedReason?: string | null;
}

export interface TtsModelHealth {
  model: string;
  status: 'ready' | 'unverified' | 'cooldown' | 'exhausted' | 'error' | 'missing_key' | 'not_configured';
  verified: boolean;
  dailyQuotaExhausted?: boolean;
  retryAfterKnown?: boolean;
  retryAt?: number | null;
  cooldownRemainingSec: number;
  reason: string | null;
  code: string | null;
  lastFirstAudioMs: number | null;
  lastTotalMs: number | null;
  lastBytes: number | null;
  lastVerifiedAt: number | null;
}

export interface FallbackStatusSnapshot {
  primaryAi: {
    model: string;
    status: 'ready' | 'cooldown' | 'missing_key';
    cooldownRemainingSec: number;
  };
  backupAi: {
    model: string;
    configured: boolean;
    status: 'ready' | 'cooldown' | 'missing_key' | 'not_configured';
    cooldownRemainingSec: number;
  };
  neuralTts: {
    model: string;
    primaryModel?: string;
    backupModel?: string | null;
    verified?: boolean;
    dailyQuotaExhausted?: boolean;
    retryAfterKnown?: boolean;
    retryAt?: number | null;
    status: 'ready' | 'unverified' | 'cooldown' | 'exhausted' | 'error' | 'missing_key';
    cooldownRemainingSec: number;
    cooldownUntil?: number | null;
    reason?: string | null;
    code?: string | null;
    lastFirstAudioMs?: number | null;
    lastTotalMs?: number | null;
    lastBytes?: number | null;
    lastVerifiedAt?: number | null;
    lastError?: { status: number; code: string; message: string; model: string; at: number } | null;
    models?: TtsModelHealth[];
  };
  externalTts?: TtsModelHealth & {
    provider: 'openai-tts';
    configured: boolean;
  };
  allVoiceEnginesExhausted?: boolean;
  browserSpeech: {
    status: 'client_managed';
  };
}

export interface HealthResponse {
  ok: boolean;
  service: string;
  geminiConfigured: boolean;
  chatModel: string;
  backupChatModel?: string;
  ttsModel: string;
  backupTtsModel?: string | null;
  ttsVerified?: boolean;
  ttsDailyQuotaExhausted?: boolean;
  ttsRetryAfterKnown?: boolean;
  ttsRetryAt?: number | null;
  defaultTtsVoice?: string;
  availableTtsVoices?: string[];
  sttModel: string;
  streamingEnabled?: boolean;
  ttsCooldownActive?: boolean;
  ttsCooldownReason?: string | null;
  ttsCooldownCode?: string | null;
  ttsCooldownRemainingSec?: number;
  ttsCacheSize?: number;
  fallbackStatus?: FallbackStatusSnapshot;
  providers?: {
    active: {
      ai: 'gemini' | 'groq' | 'openrouter';
      aiBackup: 'gemini' | 'groq' | 'openrouter' | null;
      tts: 'gemini' | 'azure' | 'elevenlabs' | 'openai';
      ttsBackup: 'gemini' | 'azure' | 'elevenlabs' | 'openai' | null;
      stt: 'gemini' | 'groq';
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
    warnings: Array<{
      scope: string;
      provider: string;
      message: string;
      missingVars: string[];
    }>;
  };
  optionalProviders: {
    openaiConfigured: boolean;
    groqConfigured: boolean;
    openrouterConfigured?: boolean;
    azureTtsConfigured?: boolean;
    elevenlabsTtsConfigured?: boolean;
  };
  timestamp: string;
}

export interface ChatApiResult {
  reply: string;
  expression: Expression;
  model: string;
  isBackup: boolean;
  fallbackFrom: string | null;
  complexity: QuestionComplexity;
  historyTurnsSent: number;
  aiFirstTokenMs: number;
  aiTotalMs: number;
  charsPerSec?: number;
  approxTokensPerSec?: number;
}

export interface StreamChatCallbacks {
  onMeta?: (meta: {
    model: string;
    isBackup: boolean;
    fallbackFrom: string | null;
    complexity: QuestionComplexity;
    historyTurnsSent: number;
  }) => void;
  onExpression?: (expression: Expression) => void;
  onDelta?: (chunk: string, accumulated: string, firstTokenMs: number) => void;
  onDone?: (result: ChatApiResult) => void;
}

export class ChatStreamError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryable: boolean;
  public readonly partial: boolean;
  public readonly partialText: string;
  public readonly fallbackStatus?: FallbackStatusSnapshot;

  constructor(
    message: string,
    opts: {
      status?: number;
      code?: string;
      retryable?: boolean;
      partial?: boolean;
      partialText?: string;
      fallbackStatus?: FallbackStatusSnapshot;
    } = {}
  ) {
    super(message);
    this.name = 'ChatStreamError';
    this.status = opts.status ?? 0;
    this.code = opts.code ?? 'CHAT_ERROR';
    this.retryable = opts.retryable ?? true;
    this.partialText = opts.partialText ?? '';
    this.partial = opts.partial ?? this.partialText.length > 0;
    this.fallbackStatus = opts.fallbackStatus;
  }
}

const CLIENT_COMPLEX_RE =
  /(اكتب\s+كود|برمج|دالة|كود|خطأ\s+برمجي|مقارنة\s+تفصيلية|بالتفصيل|خطوة\s+بخطوة|write\s+code|debug|algorithm|refactor|architecture|detailed|compare|essay|prove)/i;
const CLIENT_EDUCATIONAL_RE =
  /(اشرح|شرح|يعني\s+إيه|ليه|إزاي|قانون|فيزياء|كيمياء|أحياء|رياضيات|تاريخ|جغرافيا|معادلة|نظرية|درس|واجب|سؤال\s+مدرس|explain|why\s+does|how\s+does|formula|theorem|physics|chemistry|biology|math|history|lesson)/i;

/**
 * Mirrors server-side dynamic context sizing so simple prompts send tiny HTTP payloads
 * while educational and complex prompts retain deep context, with adjacent duplicates collapsed.
 */
export function trimHistoryForPrompt(
  message: string,
  history: ReadonlyArray<Pick<ChatMessage, 'role' | 'text'>>
): Array<{ role: 'user' | 'assistant'; text: string }> {
  const cleanMsg = message.trim();
  const lower = cleanMsg.toLowerCase();
  let maxTurns = 2;
  let maxChars = 320;
  if (CLIENT_COMPLEX_RE.test(lower) || cleanMsg.length > 220) {
    maxTurns = 10;
    maxChars = 600;
  } else if (CLIENT_EDUCATIONAL_RE.test(lower) || cleanMsg.length > 85) {
    maxTurns = 6;
    maxChars = 480;
  }
  const out: Array<{ role: 'user' | 'assistant'; text: string }> = [];
  for (const m of history.slice(-maxTurns)) {
    const normalized = m.text
      .replace(/[ \t\f\v]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, maxChars);
    if (!normalized) continue;
    const prev = out[out.length - 1];
    if (prev && prev.role === m.role && prev.text === normalized) continue;
    out.push({ role: m.role, text: normalized });
  }
  return out;
}

export async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch(apiUrl('/api/health'), { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Health check failed (${res.status})`);
  }
  return (await res.json()) as HealthResponse;
}

export async function streamChatMessage(
  params: {
    message: string;
    history: ChatMessage[];
    language: SupportedLanguage;
    signal?: AbortSignal;
  },
  callbacks: StreamChatCallbacks
): Promise<ChatApiResult> {
  const startedAt = performance.now();
  const compactHistory = trimHistoryForPrompt(params.message, params.history);

  const timeoutController = new AbortController();
  const forwardAbort = () => timeoutController.abort();
  if (params.signal) {
    if (params.signal.aborted) {
      timeoutController.abort();
    } else {
      params.signal.addEventListener('abort', forwardAbort, { once: true });
    }
  }
  let timedOut = false;
  const headerTimer = globalThis.setTimeout(() => {
    timedOut = true;
    timeoutController.abort();
  }, 18_000);

  let res: Response;
  try {
    res = await fetch(apiUrl('/api/chat/stream'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: params.message,
        history: compactHistory,
        language: params.language,
      }),
      signal: timeoutController.signal,
    });
  } catch (err) {
    globalThis.clearTimeout(headerTimer);
    params.signal?.removeEventListener('abort', forwardAbort);
    if (timedOut) {
      throw new ChatStreamError(
        params.language === 'ar-EG'
          ? 'انتهت مهلة انتظار الرد من الخادم. سؤالك محفوظ وتقدر تعيد المحاولة.'
          : 'The server took too long to respond. Your question is saved and you can retry.',
        { code: 'TIMEOUT_ERROR', retryable: true }
      );
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new ChatStreamError(
      'انقطع الاتصال بالشبكة. سؤالك محفوظ وتقدر تعيد المحاولة لما الاتصال يرجع.',
      { code: 'NETWORK_ERROR', retryable: true }
    );
  } finally {
    globalThis.clearTimeout(headerTimer);
  }

  if (!res.ok) {
    const errPayload = (await res.json().catch(() => ({}))) as {
      error?: string;
      code?: string;
      retryable?: boolean;
      fallbackStatus?: FallbackStatusSnapshot;
    };
    throw new ChatStreamError(
      errPayload.error || `تعذر الحصول على رد من الخادم (${res.status}). سؤالك محفوظ.`,
      {
        status: res.status,
        code: errPayload.code ?? `HTTP_${res.status}`,
        retryable: errPayload.retryable ?? (res.status >= 500 || res.status === 429),
        fallbackStatus: errPayload.fallbackStatus,
      }
    );
  }

  if (!res.body) {
    throw new ChatStreamError('المتصفح لم يدعم قراءة الرد المتدفق.', { code: 'NO_STREAM_BODY' });
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = '';

  let accumulated = '';
  let expression: Expression = 'normal';
  let model = 'gemini-3.5-flash-lite';
  let isBackup = false;
  let fallbackFrom: string | null = null;
  let complexity: QuestionComplexity = 'simple';
  let historyTurnsSent = compactHistory.length;
  let firstTokenMs: number | null = null;
  let doneResult: ChatApiResult | null = null;

  const processEventBlock = (block: string) => {
    const lines = block.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length === 0) return;

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
    } catch {
      return;
    }

    if (eventName === 'meta') {
      if (typeof payload.model === 'string') model = payload.model;
      isBackup = payload.isBackup === true;
      fallbackFrom = typeof payload.fallbackFrom === 'string' ? payload.fallbackFrom : null;
      if (
        payload.complexity === 'simple' ||
        payload.complexity === 'educational' ||
        payload.complexity === 'complex'
      ) {
        complexity = payload.complexity;
      }
      if (typeof payload.historyTurnsSent === 'number') {
        historyTurnsSent = payload.historyTurnsSent;
      }
      callbacks.onMeta?.({ model, isBackup, fallbackFrom, complexity, historyTurnsSent });
    } else if (eventName === 'expression') {
      expression = normalizeExpression(payload.expression);
      callbacks.onExpression?.(expression);
    } else if (eventName === 'delta') {
      const text = typeof payload.text === 'string' ? payload.text : '';
      if (text) {
        if (firstTokenMs === null) {
          firstTokenMs = Math.round(performance.now() - startedAt);
        }
        accumulated += text;
        callbacks.onDelta?.(text, accumulated, firstTokenMs);
      }
    } else if (eventName === 'done') {
      const totalMs = Math.round(performance.now() - startedAt);
      doneResult = {
        reply: typeof payload.reply === 'string' ? payload.reply : accumulated.trim(),
        expression: normalizeExpression(payload.expression ?? expression),
        model: typeof payload.model === 'string' ? payload.model : model,
        isBackup: payload.isBackup === true || isBackup,
        fallbackFrom: typeof payload.fallbackFrom === 'string' ? payload.fallbackFrom : fallbackFrom,
        complexity:
          payload.complexity === 'simple' ||
          payload.complexity === 'educational' ||
          payload.complexity === 'complex'
            ? payload.complexity
            : complexity,
        historyTurnsSent:
          typeof payload.historyTurnsSent === 'number' ? payload.historyTurnsSent : historyTurnsSent,
        aiFirstTokenMs:
          firstTokenMs ?? (typeof payload.aiFirstTokenMs === 'number' ? payload.aiFirstTokenMs : totalMs),
        aiTotalMs: totalMs,
        charsPerSec: typeof payload.charsPerSec === 'number' ? payload.charsPerSec : undefined,
        approxTokensPerSec:
          typeof payload.approxTokensPerSec === 'number' ? payload.approxTokensPerSec : undefined,
      };
      callbacks.onDone?.(doneResult);
    } else if (eventName === 'error') {
      throw new ChatStreamError(
        typeof payload.error === 'string' ? payload.error : 'حصل خطأ أثناء استقبال الرد. سؤالك محفوظ.',
        {
          status: typeof payload.status === 'number' ? payload.status : 0,
          code: typeof payload.code === 'string' ? payload.code : 'STREAM_ERROR',
          retryable: payload.retryable !== false,
          partial: payload.partial === true || accumulated.length > 0,
          partialText: accumulated,
          fallbackStatus: payload.fallbackStatus as FallbackStatusSnapshot | undefined,
        }
      );
    }
  };

  let streamIdleTimer: ReturnType<typeof setTimeout> | null = null;
  const resetStreamIdleTimer = () => {
    if (streamIdleTimer !== null) globalThis.clearTimeout(streamIdleTimer);
    streamIdleTimer = globalThis.setTimeout(() => {
      timedOut = true;
      timeoutController.abort();
    }, 14_000);
  };

  try {
    resetStreamIdleTimer();
    while (true) {
      const { done, value } = await reader.read();
      resetStreamIdleTimer();
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });
      let splitIdx = sseBuffer.indexOf('\n\n');
      while (splitIdx !== -1) {
        const block = sseBuffer.slice(0, splitIdx).trim();
        sseBuffer = sseBuffer.slice(splitIdx + 2);
        if (block) processEventBlock(block);
        splitIdx = sseBuffer.indexOf('\n\n');
      }
    }
  } catch (err) {
    if (timedOut) {
      throw new ChatStreamError(
        params.language === 'ar-EG'
          ? 'الرد اتأخر أثناء الإرسال وتوقف لحماية التطبيق. الجزء اللي وصلك وسؤالك محفوظين وتقدر تعيد المحاولة.'
          : 'The response stalled and timed out cleanly. Received text and your prompt are saved.',
        {
          code: 'STREAM_TIMEOUT',
          retryable: true,
          partial: accumulated.length > 0,
          partialText: accumulated,
        }
      );
    }
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    if (err instanceof ChatStreamError) throw err;
    throw new ChatStreamError(
      'انقطع الاتصال أثناء وصول الرد. الجزء اللي وصلك وسؤالك محفوظين وتقدر تعيد المحاولة.',
      {
        code: 'STREAM_DISCONNECTED',
        retryable: true,
        partial: accumulated.length > 0,
        partialText: accumulated,
      }
    );
  } finally {
    if (streamIdleTimer !== null) globalThis.clearTimeout(streamIdleTimer);
    params.signal?.removeEventListener('abort', forwardAbort);
  }

  if (sseBuffer.trim()) {
    processEventBlock(sseBuffer.trim());
  }

  if (doneResult) {
    return doneResult;
  }

  throw new ChatStreamError(
    'انتهى الاتصال قبل اكتمال الرد. الجزء اللي وصلك وسؤالك محفوظين وتقدر تعيد المحاولة.',
    {
      code: 'STREAM_INCOMPLETE',
      retryable: true,
      partial: accumulated.length > 0,
      partialText: accumulated,
    }
  );
}

export async function sendChatMessage(params: {
  message: string;
  history: ChatMessage[];
  language: SupportedLanguage;
  signal?: AbortSignal;
}): Promise<ChatApiResult> {
  return streamChatMessage(params, {});
}
