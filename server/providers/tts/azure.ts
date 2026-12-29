import {
  DEFAULT_AZURE_TTS_VOICE_AR_FEMALE,
  DEFAULT_AZURE_TTS_VOICE_AR_MALE,
  DEFAULT_AZURE_TTS_VOICE_EN,
} from '../config.ts';
import {
  hasArabicChars,
  mapHttpProviderStatus,
  ProviderError,
  redactSecrets,
  type SupportedLanguage,
  type TtsProviderAdapter,
  type TtsSynthesizeRequest,
  type TtsSynthesizeResult,
} from '../types.ts';

export const AZURE_EGYPTIAN_VOICES = [
  DEFAULT_AZURE_TTS_VOICE_AR_MALE,
  DEFAULT_AZURE_TTS_VOICE_AR_FEMALE,
] as const;

export interface AzureTtsOptions {
  apiKey: string;
  region: string;
  voiceArMale?: string;
  voiceArFemale?: string;
  voiceEn?: string;
  outputFormat?: 'audio-24khz-48kbitrate-mono-mp3' | 'riff-24khz-16bit-mono-pcm';
  fetchFn?: typeof fetch;
  defaultTimeoutMs?: number;
}

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function resolveAzureVoice(
  req: { text: string; language: SupportedLanguage; voice?: string },
  opts: { voiceArMale: string; voiceArFemale: string; voiceEn: string }
): { voiceName: string; xmlLang: SupportedLanguage } {
  const isArabicText = hasArabicChars(req.text);
  const requested = (req.voice || '').trim();

  // Explicit Egyptian Arabic voice choices
  if (requested === 'ar-EG-SalmaNeural' || requested === opts.voiceArFemale) {
    return { voiceName: opts.voiceArFemale, xmlLang: 'ar-EG' };
  }
  if (requested === 'ar-EG-ShakirNeural' || requested === opts.voiceArMale) {
    return { voiceName: opts.voiceArMale, xmlLang: 'ar-EG' };
  }

  // Strict guard: never route Arabic text through an English voice
  if (isArabicText || req.language === 'ar-EG') {
    const preferFemale = requested === 'Kore' || requested === 'Zephyr';
    return {
      voiceName: preferFemale ? opts.voiceArFemale : opts.voiceArMale,
      xmlLang: 'ar-EG',
    };
  }

  // English-only text
  if (requested.startsWith('en-') && /Neural$/i.test(requested)) {
    return { voiceName: requested, xmlLang: 'en-US' };
  }
  return { voiceName: opts.voiceEn, xmlLang: 'en-US' };
}

export function buildAzureSsml(text: string, voiceName: string, xmlLang: SupportedLanguage): string {
  return [
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${escapeXml(xmlLang)}">`,
    `<voice name="${escapeXml(voiceName)}">${escapeXml(text)}</voice>`,
    `</speak>`,
  ].join('');
}

export function createAzureTtsAdapter(options: AzureTtsOptions): TtsProviderAdapter {
  const fetchFn = options.fetchFn ?? fetch;
  const outputFormat = options.outputFormat ?? 'riff-24khz-16bit-mono-pcm';
  const voiceArMale = (options.voiceArMale || DEFAULT_AZURE_TTS_VOICE_AR_MALE).trim();
  const voiceArFemale = (options.voiceArFemale || DEFAULT_AZURE_TTS_VOICE_AR_FEMALE).trim();
  const voiceEn = (options.voiceEn || DEFAULT_AZURE_TTS_VOICE_EN).trim();
  const region = options.region.trim().toLowerCase();
  const defaultTimeoutMs = options.defaultTimeoutMs ?? 15_000;

  const isValidRegion = (r: string) => /^[a-z0-9-]{3,32}$/.test(r);

  return {
    id: 'azure',
    model: voiceArMale,
    isConfigured: () => Boolean(options.apiKey.trim() && isValidRegion(region)),

    async synthesize(req: TtsSynthesizeRequest): Promise<TtsSynthesizeResult> {
      if (!options.apiKey.trim() || !isValidRegion(region)) {
        throw new ProviderError('إعدادات Azure AI Speech غير مكتملة (المفتاح أو المنطقة).', {
          status: 503,
          code: 'MISSING_API_KEY',
          provider: 'Azure AI Speech',
          retryable: false,
        });
      }

      const cleanText = req.text.trim();
      if (!cleanText) {
        throw new ProviderError('النص المطلوب نطقه فارغ.', {
          status: 400,
          code: 'EMPTY_TEXT',
          provider: 'Azure AI Speech',
          retryable: false,
        });
      }

      const { voiceName, xmlLang } = resolveAzureVoice(
        { text: cleanText, language: req.language, voice: req.voice },
        { voiceArMale, voiceArFemale, voiceEn }
      );

      // Double safety check against English voice on Arabic text
      if (hasArabicChars(cleanText) && /^en-/i.test(voiceName)) {
        throw new ProviderError('تم منع استخدام صوت إنجليزي لنطق نص عربي.', {
          status: 422,
          code: 'VOICE_LANGUAGE_MISMATCH',
          provider: 'Azure AI Speech',
          retryable: false,
        });
      }

      const endpoint = `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`;
      const ssml = buildAzureSsml(cleanText, voiceName, xmlLang);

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
            'Ocp-Apim-Subscription-Key': options.apiKey.trim(),
            'Content-Type': 'application/ssml+xml',
            'X-Microsoft-OutputFormat': outputFormat,
            'User-Agent': 'himazz-voice-assistant',
          },
          body: ssml,
          signal: controller.signal,
        });

        if (!res.ok) {
          const bodyText = await res.text().catch(() => '');
          throw mapHttpProviderStatus(
            'Azure AI Speech',
            res.status,
            redactSecrets(bodyText, [options.apiKey])
          );
        }

        const audioBuf = Buffer.from(await res.arrayBuffer());
        if (audioBuf.byteLength === 0) {
          throw new ProviderError('Azure AI Speech أعاد استجابة صوتية فارغة.', {
            status: 502,
            code: 'EMPTY_AUDIO',
            provider: 'Azure AI Speech',
            retryable: true,
          });
        }

        const mimeType =
          outputFormat === 'audio-24khz-48kbitrate-mono-mp3' ? 'audio/mpeg' : 'audio/wav';

        return {
          audioBase64: audioBuf.toString('base64'),
          mimeType,
          sampleRate: 24_000,
          provider: 'azure',
          model: voiceName,
          voice: voiceName,
          bytes: audioBuf.byteLength,
        };
      } catch (err) {
        if (err instanceof ProviderError) throw err;
        if (timedOut) {
          throw new ProviderError('انتهت مهلة الرد من Azure AI Speech.', {
            status: 504,
            code: 'PROVIDER_TIMEOUT',
            provider: 'Azure AI Speech',
            retryable: true,
          });
        }
        if (err instanceof Error && err.name === 'AbortError') throw err;
        throw new ProviderError(
          `تعذر الاتصال بـ Azure AI Speech: ${redactSecrets(
            err instanceof Error ? err.message : String(err),
            [options.apiKey]
          )}`,
          {
            status: 502,
            code: 'PROVIDER_NETWORK_ERROR',
            provider: 'Azure AI Speech',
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
