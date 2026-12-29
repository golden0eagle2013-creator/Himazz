import {
  type AiGenerateRequest,
  type AiProviderAdapter,
  type AiProviderId,
  type AiStreamResult,
  mapHttpProviderStatus,
  ProviderError,
  redactSecrets,
} from '../types.ts';

export interface OpenAiCompatibleOptions {
  providerId: Exclude<AiProviderId, 'gemini'>;
  providerLabel: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  extraHeaders?: Record<string, string>;
  fetchFn?: typeof fetch;
  defaultTimeoutMs?: number;
}

interface OpenAiChatPayload {
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  stream: boolean;
  max_tokens: number;
  temperature: number;
}

function buildMessages(req: AiGenerateRequest): OpenAiChatPayload['messages'] {
  const messages: OpenAiChatPayload['messages'] = [];
  if (req.systemInstruction.trim()) {
    messages.push({ role: 'system', content: req.systemInstruction });
  }
  for (const turn of req.history) {
    const text = turn.text.trim();
    if (!text) continue;
    messages.push({ role: turn.role, content: text });
  }
  messages.push({ role: 'user', content: req.message });
  return messages;
}

function createCombinedSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

export function extractOpenAiErrorDetail(rawText: string): string {
  try {
    const parsed = JSON.parse(rawText) as { error?: { message?: unknown } | string; message?: unknown };
    if (typeof parsed.error === 'string') return parsed.error;
    if (parsed.error && typeof parsed.error === 'object' && typeof parsed.error.message === 'string') {
      return parsed.error.message;
    }
    if (typeof parsed.message === 'string') return parsed.message;
  } catch {
    // Plain text error body
  }
  return rawText.slice(0, 200);
}

/**
 * Reusable OpenAI-compatible Chat Completions adapter used for Groq, OpenRouter,
 * and future self-hosted open-source servers (e.g., vLLM / Ollama).
 */
export function createOpenAiCompatibleAiAdapter(options: OpenAiCompatibleOptions): AiProviderAdapter {
  const fetchFn = options.fetchFn ?? fetch;
  const endpoint = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const defaultTimeoutMs = options.defaultTimeoutMs ?? 22_000;

  const buildHeaders = (): Record<string, string> => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${options.apiKey}`,
    ...(options.extraHeaders ?? {}),
  });

  const handleFetchError = (err: unknown, didTimeout: boolean): never => {
    if (err instanceof ProviderError) throw err;
    if (didTimeout) {
      throw new ProviderError(`انتهت مهلة الرد من ${options.providerLabel}.`, {
        status: 504,
        code: 'PROVIDER_TIMEOUT',
        provider: options.providerLabel,
        retryable: true,
      });
    }
    if (err instanceof Error && err.name === 'AbortError') {
      throw err;
    }
    const msg = redactSecrets(err instanceof Error ? err.message : String(err), [options.apiKey]);
    throw new ProviderError(`تعذر الاتصال بـ ${options.providerLabel}: ${msg}`, {
      status: 502,
      code: 'PROVIDER_NETWORK_ERROR',
      provider: options.providerLabel,
      retryable: true,
    });
  };

  const ensureConfigured = () => {
    if (!options.apiKey.trim()) {
      throw new ProviderError(`مفتاح API غير مضبوط لمزود ${options.providerLabel}.`, {
        status: 503,
        code: 'MISSING_API_KEY',
        provider: options.providerLabel,
        retryable: false,
      });
    }
  };

  return {
    id: options.providerId,
    model: options.model,
    isConfigured: () => Boolean(options.apiKey.trim()),

    async streamChat(req: AiGenerateRequest, onDelta: (chunk: string) => void): Promise<AiStreamResult> {
      ensureConfigured();
      const timeoutMs = req.timeoutMs ?? defaultTimeoutMs;
      const { signal, cleanup, didTimeout } = createCombinedSignal(timeoutMs, req.signal);
      const payload: OpenAiChatPayload = {
        model: options.model,
        messages: buildMessages(req),
        stream: true,
        max_tokens: req.maxOutputTokens,
        temperature: req.temperature ?? 0.65,
      };

      try {
        const res = await fetchFn(endpoint, {
          method: 'POST',
          headers: buildHeaders(),
          body: JSON.stringify(payload),
          signal,
        });

        if (!res.ok) {
          const bodyText = await res.text().catch(() => '');
          const detail = redactSecrets(extractOpenAiErrorDetail(bodyText), [options.apiKey]);
          throw mapHttpProviderStatus(options.providerLabel, res.status, detail);
        }

        if (!res.body) {
          throw new ProviderError(`الاستجابة المتدفقة غير متوفرة من ${options.providerLabel}.`, {
            status: 502,
            code: 'NO_STREAM_BODY',
            provider: options.providerLabel,
            retryable: true,
          });
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let accumulated = '';
        let resolvedModel = options.model;

        const processLine = (line: string): boolean => {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith('data:')) return false;
          const data = trimmed.slice(5).trim();
          if (data === '[DONE]') return true;
          try {
            const parsed = JSON.parse(data) as {
              model?: string;
              choices?: Array<{ delta?: { content?: string | null } }>;
              error?: { message?: string };
            };
            if (parsed.error?.message) {
              throw new ProviderError(
                redactSecrets(parsed.error.message, [options.apiKey]),
                {
                  status: 502,
                  code: 'STREAM_PROVIDER_ERROR',
                  provider: options.providerLabel,
                  retryable: true,
                }
              );
            }
            if (typeof parsed.model === 'string' && parsed.model.trim()) {
              resolvedModel = parsed.model.trim();
            }
            const delta = parsed.choices?.[0]?.delta?.content;
            if (typeof delta === 'string' && delta.length > 0) {
              accumulated += delta;
              onDelta(delta);
            }
          } catch (err) {
            if (err instanceof ProviderError) throw err;
            // Skip malformed SSE heartbeat fragments safely
          }
          return false;
        };

        let doneStream = false;
        while (!doneStream) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            if (processLine(line)) {
              doneStream = true;
              break;
            }
          }
        }
        if (!doneStream && buffer.trim()) {
          processLine(buffer);
        }

        return {
          text: accumulated,
          model: resolvedModel,
          provider: options.providerId,
        };
      } catch (err) {
        return handleFetchError(err, didTimeout());
      } finally {
        cleanup();
      }
    },

    async generateChat(req: AiGenerateRequest): Promise<AiStreamResult> {
      ensureConfigured();
      const timeoutMs = req.timeoutMs ?? defaultTimeoutMs;
      const { signal, cleanup, didTimeout } = createCombinedSignal(timeoutMs, req.signal);
      const payload: OpenAiChatPayload = {
        model: options.model,
        messages: buildMessages(req),
        stream: false,
        max_tokens: req.maxOutputTokens,
        temperature: req.temperature ?? 0.65,
      };

      try {
        const res = await fetchFn(endpoint, {
          method: 'POST',
          headers: buildHeaders(),
          body: JSON.stringify(payload),
          signal,
        });

        if (!res.ok) {
          const bodyText = await res.text().catch(() => '');
          const detail = redactSecrets(extractOpenAiErrorDetail(bodyText), [options.apiKey]);
          throw mapHttpProviderStatus(options.providerLabel, res.status, detail);
        }

        const data = (await res.json()) as {
          model?: string;
          choices?: Array<{ message?: { content?: string | null } }>;
        };
        const text = data.choices?.[0]?.message?.content ?? '';
        return {
          text,
          model: typeof data.model === 'string' && data.model.trim() ? data.model.trim() : options.model,
          provider: options.providerId,
        };
      } catch (err) {
        return handleFetchError(err, didTimeout());
      } finally {
        cleanup();
      }
    },
  };
}

export function createGroqAiAdapter(opts: {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  fetchFn?: typeof fetch;
  defaultTimeoutMs?: number;
}): AiProviderAdapter {
  return createOpenAiCompatibleAiAdapter({
    providerId: 'groq',
    providerLabel: 'Groq',
    baseUrl: opts.baseUrl || 'https://api.groq.com/openai/v1',
    apiKey: opts.apiKey,
    model: (opts.model || 'openai/gpt-oss-120b').trim(),
    fetchFn: opts.fetchFn,
    defaultTimeoutMs: opts.defaultTimeoutMs,
  });
}

export function createOpenRouterAiAdapter(opts: {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  appUrl?: string;
  appTitle?: string;
  fetchFn?: typeof fetch;
  defaultTimeoutMs?: number;
}): AiProviderAdapter {
  const extraHeaders: Record<string, string> = {
    'X-Title': opts.appTitle || 'HIMAZZ AI Voice Assistant',
  };
  if (opts.appUrl && /^https?:\/\//i.test(opts.appUrl)) {
    extraHeaders['HTTP-Referer'] = opts.appUrl;
  }
  return createOpenAiCompatibleAiAdapter({
    providerId: 'openrouter',
    providerLabel: 'OpenRouter',
    baseUrl: opts.baseUrl || 'https://openrouter.ai/api/v1',
    apiKey: opts.apiKey,
    model: (opts.model || 'openrouter/free').trim(),
    extraHeaders,
    fetchFn: opts.fetchFn,
    defaultTimeoutMs: opts.defaultTimeoutMs,
  });
}
