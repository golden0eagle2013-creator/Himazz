import { DEFAULT_ELEVENLABS_MODEL_ID } from '../config.ts';
import {
  mapHttpProviderStatus,
  ProviderError,
  redactSecrets,
  type TtsProviderAdapter,
  type TtsSynthesizeRequest,
  type TtsSynthesizeResult,
} from '../types.ts';

export interface ElevenLabsTtsOptions {
  apiKey: string;
  voiceId: string;
  modelId?: string;
  fetchFn?: typeof fetch;
  defaultTimeoutMs?: number;
}

export function createElevenLabsTtsAdapter(options: ElevenLabsTtsOptions): TtsProviderAdapter {
  const fetchFn = options.fetchFn ?? fetch;
  const modelId = (options.modelId || DEFAULT_ELEVENLABS_MODEL_ID).trim();
  const voiceId = options.voiceId.trim();
  const defaultTimeoutMs = options.defaultTimeoutMs ?? 15_000;

  const isValidVoiceId = (id: string) => /^[A-Za-z0-9_-]{4,64}$/.test(id);

  return {
    id: 'elevenlabs',
    model: modelId,
    isConfigured: () => Boolean(options.apiKey.trim() && isValidVoiceId(voiceId)),

    async synthesize(req: TtsSynthesizeRequest): Promise<TtsSynthesizeResult> {
      if (!options.apiKey.trim() || !isValidVoiceId(voiceId)) {
        throw new ProviderError('إعدادات ElevenLabs غير مكتملة (المفتاح أو معرف الصوت).', {
          status: 503,
          code: 'MISSING_API_KEY',
          provider: 'ElevenLabs',
          retryable: false,
        });
      }

      const cleanText = req.text.trim();
      if (!cleanText) {
        throw new ProviderError('النص المطلوب نطقه فارغ.', {
          status: 400,
          code: 'EMPTY_TEXT',
          provider: 'ElevenLabs',
          retryable: false,
        });
      }

      const endpoint = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`;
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
            'xi-api-key': options.apiKey.trim(),
            'Content-Type': 'application/json',
            Accept: 'audio/mpeg',
          },
          body: JSON.stringify({
            text: cleanText,
            model_id: modelId,
            voice_settings: {
              stability: 0.45,
              similarity_boost: 0.78,
            },
          }),
          signal: controller.signal,
        });

        if (!res.ok) {
          const bodyText = await res.text().catch(() => '');
          throw mapHttpProviderStatus(
            'ElevenLabs',
            res.status,
            redactSecrets(bodyText, [options.apiKey])
          );
        }

        const audioBuf = Buffer.from(await res.arrayBuffer());
        if (audioBuf.byteLength === 0) {
          throw new ProviderError('ElevenLabs أعاد استجابة صوتية فارغة.', {
            status: 502,
            code: 'EMPTY_AUDIO',
            provider: 'ElevenLabs',
            retryable: true,
          });
        }

        return {
          audioBase64: audioBuf.toString('base64'),
          mimeType: 'audio/mpeg',
          provider: 'elevenlabs',
          model: modelId,
          voice: voiceId,
          bytes: audioBuf.byteLength,
        };
      } catch (err) {
        if (err instanceof ProviderError) throw err;
        if (timedOut) {
          throw new ProviderError('انتهت مهلة الرد من ElevenLabs.', {
            status: 504,
            code: 'PROVIDER_TIMEOUT',
            provider: 'ElevenLabs',
            retryable: true,
          });
        }
        if (err instanceof Error && err.name === 'AbortError') throw err;
        throw new ProviderError(
          `تعذر الاتصال بـ ElevenLabs: ${redactSecrets(
            err instanceof Error ? err.message : String(err),
            [options.apiKey]
          )}`,
          {
            status: 502,
            code: 'PROVIDER_NETWORK_ERROR',
            provider: 'ElevenLabs',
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
