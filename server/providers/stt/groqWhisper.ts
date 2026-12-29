import { DEFAULT_GROQ_STT_MODEL } from '../config.ts';
import {
  mapHttpProviderStatus,
  ProviderError,
  redactSecrets,
  type SttProviderAdapter,
  type SttTranscribeRequest,
  type SttTranscribeResult,
} from '../types.ts';

export interface GroqWhisperSttOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  fetchFn?: typeof fetch;
  defaultTimeoutMs?: number;
}

function extensionForMime(mimeType: string): string {
  const clean = mimeType.split(';')[0].trim().toLowerCase();
  if (clean === 'audio/mp3' || clean === 'audio/mpeg') return 'mp3';
  if (clean === 'audio/wav') return 'wav';
  if (clean === 'audio/ogg') return 'ogg';
  if (clean === 'audio/mp4') return 'm4a';
  return 'webm';
}

export function createGroqWhisperSttAdapter(options: GroqWhisperSttOptions): SttProviderAdapter {
  const fetchFn = options.fetchFn ?? fetch;
  const model = (options.model || DEFAULT_GROQ_STT_MODEL).trim();
  const endpoint = `${(options.baseUrl || 'https://api.groq.com/openai/v1').replace(/\/+$/, '')}/audio/transcriptions`;
  const defaultTimeoutMs = options.defaultTimeoutMs ?? 20_000;

  return {
    id: 'groq',
    model,
    isConfigured: () => Boolean(options.apiKey.trim()),

    async transcribe(req: SttTranscribeRequest): Promise<SttTranscribeResult> {
      if (!options.apiKey.trim()) {
        throw new ProviderError('مفتاح GROQ_API_KEY غير مضبوط لخدمة Groq Whisper STT.', {
          status: 503,
          code: 'MISSING_API_KEY',
          provider: 'Groq Whisper',
          retryable: false,
        });
      }

      const audioBuffer = Buffer.from(req.audioBase64, 'base64');
      if (audioBuffer.byteLength === 0) {
        throw new ProviderError('بيانات الصوت فارغة.', {
          status: 400,
          code: 'EMPTY_AUDIO',
          provider: 'Groq Whisper',
          retryable: false,
        });
      }

      const mimeType = req.mimeType.split(';')[0].trim().toLowerCase() || 'audio/webm';
      const fileName = `audio.${extensionForMime(mimeType)}`;
      const form = new FormData();
      form.append('file', new Blob([audioBuffer], { type: mimeType }), fileName);
      form.append('model', model);
      form.append('language', req.language === 'ar-EG' ? 'ar' : 'en');
      form.append('response_format', 'json');

      const controller = new AbortController();
      let timedOut = false;
      const onExternalAbort = () => controller.abort(req.signal?.reason);
      if (req.signal) {
        if (req.signal.aborted) controller.abort(req.signal.reason);
        else req.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, req.timeoutMs ?? defaultTimeoutMs);

      try {
        const res = await fetchFn(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${options.apiKey.trim()}`,
          },
          body: form,
          signal: controller.signal,
        });

        if (!res.ok) {
          const bodyText = await res.text().catch(() => '');
          throw mapHttpProviderStatus(
            'Groq Whisper',
            res.status,
            redactSecrets(bodyText, [options.apiKey])
          );
        }

        const payload = (await res.json()) as { text?: unknown };
        return {
          transcript: typeof payload.text === 'string' ? payload.text.trim() : '',
          provider: 'groq',
          model,
        };
      } catch (err) {
        if (err instanceof ProviderError) throw err;
        if (timedOut) {
          throw new ProviderError('انتهت مهلة تفريغ الصوت من Groq Whisper.', {
            status: 504,
            code: 'PROVIDER_TIMEOUT',
            provider: 'Groq Whisper',
            retryable: true,
          });
        }
        if (err instanceof Error && err.name === 'AbortError') throw err;
        throw new ProviderError(
          `تعذر الاتصال بـ Groq Whisper: ${redactSecrets(
            err instanceof Error ? err.message : String(err),
            [options.apiKey]
          )}`,
          {
            status: 502,
            code: 'PROVIDER_NETWORK_ERROR',
            provider: 'Groq Whisper',
            retryable: true,
          }
        );
      } finally {
        clearTimeout(timer);
        req.signal?.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}
