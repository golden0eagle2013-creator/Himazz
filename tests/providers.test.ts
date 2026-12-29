import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createApiApp } from '../server.ts';
import { createGroqAiAdapter, createOpenRouterAiAdapter } from '../server/providers/ai/openaiCompatible.ts';
import {
  isOriginAllowed,
  loadProviderConfig,
  parseAllowedOrigins,
  validateProviderConfig,
} from '../server/providers/config.ts';
import { createGroqWhisperSttAdapter } from '../server/providers/stt/groqWhisper.ts';
import {
  buildAzureSsml,
  createAzureTtsAdapter,
  escapeXml,
  resolveAzureVoice,
} from '../server/providers/tts/azure.ts';
import { createElevenLabsTtsAdapter } from '../server/providers/tts/elevenlabs.ts';
import { ProviderError, redactSecrets } from '../server/providers/types.ts';
import { apiUrl, isExternalApiConfigured, normalizeApiBaseUrl } from '../src/lib/config.ts';
import { loadMessages, loadSettings } from '../src/lib/storage.ts';

async function startTestServer(app: ReturnType<typeof createApiApp>) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Failed to bind ephemeral port');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function makeSseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

describe('Phase 1: Provider Config, Security & Secret Redaction', () => {
  it('keeps Gemini strictly as active default when env vars are unset', () => {
    const cfg = loadProviderConfig({});
    assert.equal(cfg.aiProvider, 'gemini');
    assert.equal(cfg.aiBackupProvider, null);
    assert.equal(cfg.ttsProvider, 'gemini');
    assert.equal(cfg.ttsBackupProvider, null);
    assert.equal(cfg.sttProvider, 'gemini');
    assert.equal(cfg.serveStatic, true);
    assert.deepEqual(cfg.allowedOrigins, []);
  });

  it('validates missing provider settings without exposing secret values', () => {
    const env: NodeJS.ProcessEnv = {
      AI_PROVIDER: 'groq',
      AI_BACKUP_PROVIDER: 'openrouter',
      TTS_PROVIDER: 'azure',
      TTS_BACKUP_PROVIDER: 'elevenlabs',
      STT_PROVIDER: 'groq',
      ALLOWED_ORIGINS: '*,ftp://bad.example.com,https://himazz-ai.pages.dev',
    };
    const cfg = loadProviderConfig(env);
    const warnings = validateProviderConfig(cfg, env);
    const missingVars = warnings.flatMap((w) => w.missingVars);
    assert.ok(missingVars.includes('GROQ_API_KEY'));
    assert.ok(missingVars.includes('OPENROUTER_API_KEY'));
    assert.ok(missingVars.includes('AZURE_SPEECH_KEY'));
    assert.ok(missingVars.includes('AZURE_SPEECH_REGION'));
    assert.ok(missingVars.includes('ELEVENLABS_API_KEY'));
    assert.ok(missingVars.includes('ELEVENLABS_VOICE_ID'));
    assert.ok(missingVars.includes('ALLOWED_ORIGINS'));
    assert.deepEqual(cfg.allowedOrigins, ['https://himazz-ai.pages.dev']);
  });

  it('rejects wildcard and non-http(s) origins in CORS allowlist', () => {
    const parsed = parseAllowedOrigins('*, https://himazz.pages.dev/, javascript:alert(1), http://localhost:5173');
    assert.deepEqual(parsed.origins, ['https://himazz.pages.dev', 'http://localhost:5173']);
    assert.equal(isOriginAllowed('https://himazz.pages.dev', parsed.origins), true);
    assert.equal(isOriginAllowed('https://evil.example.com', parsed.origins), false);
    assert.equal(isOriginAllowed(undefined, parsed.origins), false);
  });

  it('redacts known API key patterns and explicit secret strings', () => {
    const sample =
      'Error with gsk_1234567890abcdef and sk-abcdef1234567890 and AIzaSyA1234567890 and Bearer tok_9876543210abc and secret-val-xyz';
    const clean = redactSecrets(sample, ['secret-val-xyz']);
    assert.equal(clean.includes('gsk_'), false);
    assert.equal(clean.includes('sk-abcdef'), false);
    assert.equal(clean.includes('AIza'), false);
    assert.equal(clean.includes('tok_9876543210abc'), false);
    assert.equal(clean.includes('secret-val-xyz'), false);
    assert.ok(clean.includes('[REDACTED]'));
  });
});

describe('Phase 1: AI Adapters (Groq & OpenRouter Mock Tests)', () => {
  it('streams chunks, sends system prompt & history, and preserves model name on Groq', async () => {
    let capturedBody: Record<string, unknown> = {};
    let capturedAuth = '';

    const adapter = createGroqAiAdapter({
      apiKey: 'gsk_mock_test_key_123456',
      model: 'openai/gpt-oss-120b',
      fetchFn: (async (_url, init) => {
        capturedAuth = (init?.headers as Record<string, string>).Authorization;
        capturedBody = JSON.parse(String(init?.body || '{}'));
        return new Response(
          makeSseStream([
            'data: {"model":"openai/gpt-oss-120b","choices":[{"delta":{"content":"[happy] أهلاً "}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"يا إسكندراني!"}}]}\n\n',
            'data: [DONE]\n\n',
          ]),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        );
      }) as typeof fetch,
    });

    const deltas: string[] = [];
    const res = await adapter.streamChat(
      {
        message: 'إزيك؟',
        history: [{ role: 'user', text: 'صباح الخير' }],
        systemInstruction: 'أنت HIMAZZ عمله إبراهيم محمد.',
        language: 'ar-EG',
        maxOutputTokens: 200,
      },
      (chunk) => deltas.push(chunk)
    );

    assert.equal(capturedAuth, 'Bearer gsk_mock_test_key_123456');
    assert.equal(capturedBody.stream, true);
    assert.equal(Array.isArray(capturedBody.messages), true);
    assert.equal((capturedBody.messages as Array<{ role: string }>)[0].role, 'system');
    assert.equal((capturedBody.messages as Array<{ role: string }>)[1].role, 'user');
    assert.equal(res.text, '[happy] أهلاً يا إسكندراني!');
    assert.equal(deltas.join(''), '[happy] أهلاً يا إسكندراني!');
    assert.equal(res.provider, 'groq');
  });

  it('maps HTTP 429 and redacts secret from provider error body on OpenRouter', async () => {
    const adapter = createOpenRouterAiAdapter({
      apiKey: 'sk-or-secret-mock-999999',
      model: 'openrouter/free',
      appUrl: 'https://himazz.pages.dev',
      fetchFn: (async () =>
        new Response(
          JSON.stringify({ error: { message: 'Quota hit for sk-or-secret-mock-999999' } }),
          { status: 429, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch,
    });

    await assert.rejects(
      () =>
        adapter.generateChat({
          message: 'Hello',
          history: [],
          systemInstruction: 'HIMAZZ',
          language: 'en-US',
          maxOutputTokens: 100,
        }),
      (err: unknown) => {
        assert.ok(err instanceof ProviderError);
        assert.equal(err.status, 429);
        assert.equal(err.retryable, true);
        assert.equal(err.message.includes('sk-or-secret-mock-999999'), false);
        return true;
      }
    );
  });
});

describe('Phase 1: TTS & STT Adapters (Azure, ElevenLabs, Groq Whisper)', () => {
  it('routes Arabic text to ar-EG-ShakirNeural or ar-EG-SalmaNeural and escapes SSML XML', () => {
    assert.equal(
      resolveAzureVoice(
        { text: 'إزيك يا صاحبي؟', language: 'ar-EG', voice: 'en-US-AndrewNeural' },
        {
          voiceArMale: 'ar-EG-ShakirNeural',
          voiceArFemale: 'ar-EG-SalmaNeural',
          voiceEn: 'en-US-AndrewNeural',
        }
      ).voiceName,
      'ar-EG-ShakirNeural'
    );

    assert.equal(
      resolveAzureVoice(
        { text: 'أهلاً بيك', language: 'ar-EG', voice: 'ar-EG-SalmaNeural' },
        {
          voiceArMale: 'ar-EG-ShakirNeural',
          voiceArFemale: 'ar-EG-SalmaNeural',
          voiceEn: 'en-US-AndrewNeural',
        }
      ).voiceName,
      'ar-EG-SalmaNeural'
    );

    const escaped = escapeXml('A <tag> & "quote" \'x\'');
    assert.equal(escaped.includes('<tag>'), false);
    const ssml = buildAzureSsml('أهلاً <break/>', 'ar-EG-ShakirNeural', 'ar-EG');
    assert.ok(ssml.includes('xml:lang="ar-EG"'));
    assert.ok(ssml.includes('&lt;break/&gt;'));
  });

  it('synthesizes audio via mocked Azure AI Speech adapter', async () => {
    let capturedUrl = '';
    let capturedKey = '';
    const wavBytes = Buffer.from('RIFFmockwavdata1234');

    const adapter = createAzureTtsAdapter({
      apiKey: 'azure_mock_key_123456',
      region: 'westeurope',
      fetchFn: (async (url, init) => {
        capturedUrl = String(url);
        capturedKey = (init?.headers as Record<string, string>)['Ocp-Apim-Subscription-Key'];
        return new Response(wavBytes, { status: 200, headers: { 'Content-Type': 'audio/wav' } });
      }) as typeof fetch,
    });

    const out = await adapter.synthesize({ text: 'مساء الفل من إسكندرية', language: 'ar-EG' });
    assert.equal(capturedUrl, 'https://westeurope.tts.speech.microsoft.com/cognitiveservices/v1');
    assert.equal(capturedKey, 'azure_mock_key_123456');
    assert.equal(out.provider, 'azure');
    assert.equal(out.voice, 'ar-EG-ShakirNeural');
    assert.equal(out.mimeType, 'audio/wav');
    assert.equal(out.bytes, wavBytes.byteLength);
  });

  it('synthesizes audio via mocked ElevenLabs adapter and rejects invalid voiceId', async () => {
    const mp3Bytes = Buffer.from('ID3mockmp3data');
    const adapter = createElevenLabsTtsAdapter({
      apiKey: 'el_mock_key_123456',
      voiceId: 'voiceEG1234',
      fetchFn: (async (_url, init) => {
        assert.equal((init?.headers as Record<string, string>)['xi-api-key'], 'el_mock_key_123456');
        return new Response(mp3Bytes, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
      }) as typeof fetch,
    });
    const out = await adapter.synthesize({ text: 'أهلاً بيك', language: 'ar-EG' });
    assert.equal(out.provider, 'elevenlabs');
    assert.equal(out.mimeType, 'audio/mpeg');
    assert.equal(out.bytes, mp3Bytes.byteLength);

    const invalid = createElevenLabsTtsAdapter({
      apiKey: 'el_mock_key_123456',
      voiceId: '../escape',
    });
    assert.equal(invalid.isConfigured(), false);
  });

  it('transcribes Egyptian Arabic audio via mocked Groq Whisper adapter', async () => {
    let sawLang = '';
    let sawModel = '';
    const adapter = createGroqWhisperSttAdapter({
      apiKey: 'gsk_mock_whisper_123456',
      model: 'whisper-large-v3-turbo',
      fetchFn: (async (_url, init) => {
        const form = init?.body as FormData;
        sawLang = String(form.get('language'));
        sawModel = String(form.get('model'));
        return new Response(JSON.stringify({ text: 'السلام عليكم يا هيماز' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch,
    });

    const out = await adapter.transcribe({
      audioBase64: Buffer.from('fake-webm-audio').toString('base64'),
      mimeType: 'audio/webm',
      language: 'ar-EG',
    });
    assert.equal(sawLang, 'ar');
    assert.equal(sawModel, 'whisper-large-v3-turbo');
    assert.equal(out.transcript, 'السلام عليكم يا هيماز');
    assert.equal(out.provider, 'groq');
  });
});

describe('Phase 1: Server Integration (Default Gemini, CORS, Opt-in Failover)', () => {
  it('keeps Gemini active by default on /api/health and enforces strict CORS allowlist', async () => {
    const app = createApiApp({
      clientFactory: () => null,
      env: {
        ALLOWED_ORIGINS: 'https://himazz-ai.pages.dev',
        GROQ_API_KEY: 'gsk_should_never_leak_987654',
      },
    });
    const srv = await startTestServer(app);
    try {
      const healthRes = await fetch(`${srv.baseUrl}/api/health`, {
        headers: { Origin: 'https://himazz-ai.pages.dev' },
      });
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.headers.get('access-control-allow-origin'), 'https://himazz-ai.pages.dev');
      const raw = await healthRes.text();
      assert.equal(raw.includes('gsk_should_never_leak_987654'), false);
      const data = JSON.parse(raw) as {
        providers: { active: { ai: string; tts: string; stt: string }; configured: { groq: boolean } };
      };
      assert.equal(data.providers.active.ai, 'gemini');
      assert.equal(data.providers.active.tts, 'gemini');
      assert.equal(data.providers.active.stt, 'gemini');
      assert.equal(data.providers.configured.groq, true);

      // Disallowed preflight origin must return 403 and no wildcard header
      const badPreflight = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://unauthorized.example.com',
          'Access-Control-Request-Method': 'POST',
        },
      });
      assert.equal(badPreflight.status, 403);
      assert.equal(badPreflight.headers.get('access-control-allow-origin'), null);
    } finally {
      await srv.close();
    }
  });

  it('fails over from opt-in Groq 429 to OpenRouter on /api/chat/stream', async () => {
    const calledUrls: string[] = [];
    const app = createApiApp({
      clientFactory: () => null,
      env: {
        AI_PROVIDER: 'groq',
        AI_BACKUP_PROVIDER: 'openrouter',
        GROQ_API_KEY: 'gsk_mock_primary_123456',
        OPENROUTER_API_KEY: 'sk-or-mock-backup-123456',
      },
      providerFetch: (async (url) => {
        calledUrls.push(String(url));
        if (String(url).includes('groq.com')) {
          return new Response(JSON.stringify({ error: { message: 'rate limited' } }), { status: 429 });
        }
        return new Response(
          makeSseStream([
            'data: {"model":"openrouter/free","choices":[{"delta":{"content":"[happy] رد من الاحتياطي"}}]}\n\n',
            'data: [DONE]\n\n',
          ]),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        );
      }) as typeof fetch,
    });

    const srv = await startTestServer(app);
    try {
      const res = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'تجربة التحويل', history: [], language: 'ar-EG' }),
      });
      assert.equal(res.status, 200);
      const sse = await res.text();
      assert.equal(calledUrls.length, 2);
      assert.ok(calledUrls[0].includes('groq.com'));
      assert.ok(calledUrls[1].includes('openrouter.ai'));
      assert.ok(sse.includes('رد من الاحتياطي'));
      assert.ok(sse.includes('"isBackup":true'));
    } finally {
      await srv.close();
    }
  });

  it('serves cached replay & cacheOnly guard for opt-in Azure TTS on /api/tts/stream', async () => {
    let azureCalls = 0;
    const app = createApiApp({
      clientFactory: () => null,
      env: {
        TTS_PROVIDER: 'azure',
        AZURE_SPEECH_KEY: 'azure_mock_key_123456',
        AZURE_SPEECH_REGION: 'westeurope',
      },
      providerFetch: (async () => {
        azureCalls++;
        return new Response(Buffer.from('RIFFmockaudio'), { status: 200 });
      }) as typeof fetch,
    });
    const srv = await startTestServer(app);
    try {
      const first = await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'أهلاً يا هيماز', language: 'ar-EG' }),
      });
      assert.equal(first.status, 200);
      assert.equal(azureCalls, 1);
      const firstBody = await first.text();
      assert.ok(firstBody.includes('"cached":false'));

      const replay = await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'أهلاً يا هيماز', language: 'ar-EG', cacheOnly: true }),
      });
      assert.equal(replay.status, 200);
      assert.equal(azureCalls, 1);
      const replayBody = await replay.text();
      assert.ok(replayBody.includes('"cached":true'));

      const miss = await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'جملة غير محفوظة', language: 'ar-EG', cacheOnly: true }),
      });
      assert.equal(miss.status, 429);
      assert.equal(azureCalls, 1);
    } finally {
      await srv.close();
    }
  });
});

describe('Phase 1: Frontend API URL, Legacy localStorage & Secret-Leak Guard', () => {
  it('defaults apiUrl to same-origin and supports external API base URL safely', () => {
    assert.equal(normalizeApiBaseUrl(''), '');
    assert.equal(normalizeApiBaseUrl('javascript:alert(1)'), '');
    assert.equal(normalizeApiBaseUrl('https://api.himazz.example.com/'), 'https://api.himazz.example.com');
    assert.equal(apiUrl('/api/health', ''), '/api/health');
    assert.equal(apiUrl('/api/health', 'https://api.himazz.example.com/'), 'https://api.himazz.example.com/api/health');
    assert.equal(isExternalApiConfigured(''), false);
    assert.equal(isExternalApiConfigured('https://api.himazz.example.com'), true);
  });

  it('loads legacy localStorage chat history with old gemini-* ttsEngine values intact', () => {
    const store = new Map<string, string>();
    const origWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    };
    try {
      store.set(
        'himazz_messages_v1',
        JSON.stringify([
          {
            id: 'm1',
            role: 'assistant',
            text: 'أنا HIMAZZ، المساعد الذكي بتاعك. عملني إبراهيم محمد.',
            expression: 'happy',
            timestamp: 1700000000000,
            ttsEngine: 'gemini-stream',
          },
          {
            id: 'm2',
            role: 'assistant',
            text: 'رد من الكاش القديم.',
            timestamp: 1700000001000,
            ttsEngine: 'gemini-cache',
          },
        ])
      );
      store.set(
        'himazz_settings_v1',
        JSON.stringify({
          language: 'ar-EG',
          voice: 'Puck',
          autoSpeak: true,
          continuousListening: false,
        })
      );
      const msgs = loadMessages();
      const settings = loadSettings();
      assert.equal(msgs.length, 2);
      assert.equal(msgs[0].ttsEngine, 'gemini-stream');
      assert.equal(msgs[1].ttsEngine, 'gemini-cache');
      assert.equal(settings.language, 'ar-EG');
      assert.equal(settings.continuousListening, false);
    } finally {
      (globalThis as { window?: unknown }).window = origWindow;
    }
  });

  it('guarantees zero server API key references exist in frontend source or Cloudflare config', () => {
    const forbidden = [
      'GEMINI_API_KEY',
      'GROQ_API_KEY',
      'OPENROUTER_API_KEY',
      'AZURE_SPEECH_KEY',
      'ELEVENLABS_API_KEY',
      'OPENAI_API_KEY',
      'VITE_GEMINI',
      'VITE_GROQ',
      'VITE_AZURE',
      'VITE_OPENROUTER',
      'VITE_ELEVENLABS',
    ];
    const checkDir = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          checkDir(full);
        } else if (/\.(ts|tsx|js|jsx|html|toml)$/.test(entry.name)) {
          const content = fs.readFileSync(full, 'utf8');
          for (const token of forbidden) {
            assert.equal(
              content.includes(token),
              false,
              `Secret env var reference "${token}" leaked into frontend file: ${full}`
            );
          }
        }
      }
    };
    checkDir(path.resolve(process.cwd(), 'src'));
    const wrangler = fs.readFileSync(path.resolve(process.cwd(), 'wrangler.toml'), 'utf8');
    assert.equal(/\b(gsk_|sk-|AIza)[A-Za-z0-9_-]{8,}/.test(wrangler), false);
  });
});
