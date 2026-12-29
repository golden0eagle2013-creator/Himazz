import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import {
  classifyQuestionComplexity,
  createApiApp,
  ExpressionTagStreamParser,
  HIMAZZ_IDENTITY_AR,
} from '../server.ts';
import { SentenceChunker } from '../src/lib/sentenceQueue.ts';
import {
  type ActiveVoiceReport,
  describeVoice,
  detectSpokenLanguageType,
  getArabicVoiceOptions,
  prepareTextForSpeech,
  selectBestArabicVoice,
  splitMixedLanguageSegments,
  VOICE_TEST_SENTENCES,
} from '../src/lib/speechPrep.ts';
import { HimazzTtsEngine, type SentenceSpeechResult } from '../src/lib/tts.ts';
import {
  EXPRESSION_CONFIG,
  EXPRESSIONS,
  getSpeakingMouthDimensions,
  isValidExpression,
  normalizeExpression,
} from '../src/lib/face.ts';
import {
  escapeHtml,
  MAX_MESSAGE_LENGTH,
  parseMarkdownBlocks,
  sanitizeUrl,
  sanitizeUserMessage,
  stripMarkdownForSpeech,
  tokenizeInlineMarkdown,
} from '../src/lib/sanitize.ts';

describe('HIMAZZ Identity & Face Expressions', () => {
  it('defines the permanent Egyptian Arabic identity mentioning Ibrahim Mohamed', () => {
    assert.equal(HIMAZZ_IDENTITY_AR, 'أنا HIMAZZ، المساعد الذكي بتاعك. عملني إبراهيم محمد.');
    assert.ok(HIMAZZ_IDENTITY_AR.includes('HIMAZZ'));
    assert.ok(HIMAZZ_IDENTITY_AR.includes('إبراهيم محمد'));
  });

  it('defines exactly seven expressions with valid colors and Arabic/English labels', () => {
    assert.deepEqual(
      [...EXPRESSIONS],
      ['normal', 'happy', 'sad', 'excited', 'confused', 'thinking', 'tired']
    );
    for (const id of EXPRESSIONS) {
      const cfg = EXPRESSION_CONFIG[id];
      assert.equal(cfg.id, id);
      assert.ok(cfg.labelAr.length > 0);
      assert.ok(cfg.labelEn.length > 0);
      assert.match(cfg.primaryColor, /^#[0-9A-Fa-f]{6}$/);
      assert.match(cfg.secondaryColor, /^#[0-9A-Fa-f]{6}$/);
      assert.ok(cfg.mouthBasePath.startsWith('M '));
      assert.equal(isValidExpression(id), true);
    }
  });

  it('normalizes expression aliases and rejects unknown inputs safely', () => {
    assert.equal(normalizeExpression('HAPPY'), 'happy');
    assert.equal(normalizeExpression('curious'), 'confused');
    assert.equal(normalizeExpression('sleepy'), 'tired');
    assert.equal(normalizeExpression('unknown_mood'), 'normal');
    assert.equal(normalizeExpression(null), 'normal');
    assert.equal(isValidExpression('angry'), false);
  });

  it('computes bounded mouth geometry for speaking audio levels', () => {
    const quiet = getSpeakingMouthDimensions(0, 'normal');
    const loud = getSpeakingMouthDimensions(0.95, 'excited');
    assert.ok(loud.height > quiet.height);
    assert.ok(loud.width > quiet.width);
    const clamped = getSpeakingMouthDimensions(5, 'normal');
    assert.ok(clamped.height <= 42);
  });
});

describe('Input Sanitization & Safe Markdown', () => {
  it('validates user messages and rejects empty, non-string, or oversized text', () => {
    assert.equal(sanitizeUserMessage('  إزيك يا HIMAZZ  ').ok, true);
    assert.equal(sanitizeUserMessage('').ok, false);
    assert.equal(sanitizeUserMessage('   \u0007  ').ok, false);
    assert.equal(sanitizeUserMessage(123).ok, false);
    assert.equal(sanitizeUserMessage('a'.repeat(MAX_MESSAGE_LENGTH + 1)).ok, false);
  });

  it('escapes HTML special characters against XSS', () => {
    const escaped = escapeHtml('<script>alert("xss")</script>');
    assert.equal(escaped.includes('<script>'), false);
    assert.ok(escaped.includes('&lt;script&gt;'));
  });

  it('blocks dangerous URL schemes while allowing https and mailto', () => {
    assert.equal(sanitizeUrl('javascript:alert(1)'), null);
    assert.equal(sanitizeUrl('JavaScript: alert(1)'), null);
    assert.equal(sanitizeUrl('data:text/html,<script>alert(1)</script>'), null);
    assert.equal(sanitizeUrl('vbscript:msgbox(1)'), null);
    assert.equal(sanitizeUrl('https://example.com/docs'), 'https://example.com/docs');
    assert.equal(sanitizeUrl('mailto:test@example.com'), 'mailto:test@example.com');
  });

  it('tokenizes Markdown safely without emitting unsafe link hrefs', () => {
    const tokens = tokenizeInlineMarkdown('اضغط [هنا](javascript:alert(1)) أو **مهم** `code`');
    assert.equal(
      tokens.some((t) => t.type === 'link'),
      false
    );
    assert.equal(
      tokens.some((t) => t.type === 'bold' && t.value === 'مهم'),
      true
    );
    assert.equal(
      tokens.some((t) => t.type === 'code' && t.value === 'code'),
      true
    );
  });

  it('parses fenced code blocks and lists and strips Markdown for TTS', () => {
    const blocks = parseMarkdownBlocks('# عنوان\n- أول خطوة\n```js\nconsole.log(1);\n```');
    assert.equal(blocks[0].type, 'heading');
    assert.equal(blocks[1].type, 'list');
    assert.equal(blocks[2].type, 'codeblock');

    const speech = stripMarkdownForSpeech('**أهلاً** بيك! ```js\nlet x=1;\n```');
    assert.equal(speech.includes('**'), false);
    assert.equal(speech.includes('```'), false);
    assert.ok(speech.includes('أهلاً'));
  });
});

describe('Express API Security, Health & Error Contracts', () => {
  let server: Server;
  let baseUrl: string;
  const originalKey = process.env.GEMINI_API_KEY;

  before(async () => {
    delete process.env.GEMINI_API_KEY;
    const app = createApiApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    if (originalKey !== undefined) {
      process.env.GEMINI_API_KEY = originalKey;
    } else {
      delete process.env.GEMINI_API_KEY;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('returns security headers and truthful health check without exposing secrets', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.ok(res.headers.get('content-security-policy')?.includes("default-src 'self'"));
    assert.ok(res.headers.get('permissions-policy')?.includes('microphone=(self)'));

    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.ok, true);
    assert.equal(body.geminiConfigured, false);
    assert.equal('apiKey' in body, false);
  });

  it('returns truthful 503 configuration error on /api/chat when GEMINI_API_KEY is missing', async () => {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'إنت مين؟' }),
    });
    assert.equal(res.status, 503);
    const body = (await res.json()) as { code?: string; error?: string };
    assert.equal(body.code, 'MISSING_API_KEY');
    assert.ok(body.error?.includes('GEMINI_API_KEY'));
  });

  it('returns truthful 503 configuration error on /api/tts when GEMINI_API_KEY is missing', async () => {
    const res = await fetch(`${baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'أهلاً بيك يا صاحبي' }),
    });
    assert.equal(res.status, 503);
    const body = (await res.json()) as { code?: string };
    assert.equal(body.code, 'MISSING_API_KEY');
  });

  it('validates invalid messages cleanly with 400 status when API key is configured', async () => {
    process.env.GEMINI_API_KEY = 'test-placeholder-only-for-validation';
    try {
      const emptyRes = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: '   ' }),
      });
      assert.equal(emptyRes.status, 400);

      const typeRes = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 42 }),
      });
      assert.equal(typeRes.status, 400);

      const longRes = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'x'.repeat(2500) }),
      });
      assert.equal(longRes.status, 400);

      const ttsBad = await fetch(`${baseUrl}/api/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '' }),
      });
      assert.equal(ttsBad.status, 400);
    } finally {
      delete process.env.GEMINI_API_KEY;
    }
  });

  it('handles malformed JSON with 400 and unknown API routes with 404', async () => {
    const badJson = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-valid-json',
    });
    assert.equal(badJson.status, 400);

    const notFound = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(notFound.status, 404);
  });

  it('reports streamingEnabled and gemini-3.5-flash-lite in /api/health', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    const body = (await res.json()) as { streamingEnabled?: boolean; chatModel?: string };
    assert.equal(body.streamingEnabled, true);
    assert.equal(body.chatModel, 'gemini-3.5-flash-lite');
  });

  it('returns truthful 503 on /api/chat/stream and /api/tts/stream when GEMINI_API_KEY is missing', async () => {
    const chatStream = await fetch(`${baseUrl}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'إزيك؟' }),
    });
    assert.equal(chatStream.status, 503);

    const ttsStream = await fetch(`${baseUrl}/api/tts/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'أهلاً بيك يا صاحبي' }),
    });
    assert.equal(ttsStream.status, 503);
  });
});

describe('Fast Streaming Optimizations', () => {
  it('routes simple, educational, and complex questions to optimal thinking levels', () => {
    const simple = classifyQuestionComplexity('إزيك عامل إيه؟');
    assert.equal(simple.complexity, 'simple');
    assert.equal(simple.thinkingLevel, 'minimal');

    const edu = classifyQuestionComplexity('اشرحلي قانون نيوتن التاني ببساطة');
    assert.equal(edu.complexity, 'educational');
    assert.equal(edu.thinkingLevel, 'low');

    const complex = classifyQuestionComplexity('اكتب كود JavaScript لترتيب مصفوفة بالتفصيل');
    assert.equal(complex.complexity, 'complex');
    assert.ok(complex.maxOutputTokens > edu.maxOutputTokens);
  });

  it('parses leading [expression] tags split across arbitrary SSE chunks', () => {
    const p1 = new ExpressionTagStreamParser();
    assert.deepEqual(p1.push('[hap'), { text: '' });
    assert.deepEqual(p1.push('py] أهلاً '), { expression: 'happy', text: 'أهلاً ' });
    assert.deepEqual(p1.push('بيك!'), { text: 'بيك!' });

    const p2 = new ExpressionTagStreamParser();
    assert.deepEqual(p2.push('مرحباً بدون وسم'), { expression: 'normal', text: 'مرحباً بدون وسم' });

    const p3 = new ExpressionTagStreamParser();
    assert.deepEqual(p3.push('[unknown] تمام'), { expression: 'normal', text: 'تمام' });
  });

  it('splits Arabic and English sentences cleanly while skipping decimals and code blocks', () => {
    const chunker = new SentenceChunker();
    const out1 = chunker.push('أهلاً! إزيك يا صاحبي النهاردة؟ ');
    assert.equal(out1.length, 1);
    assert.ok(out1[0].includes('إزيك يا صاحبي النهاردة؟'));

    const decimal = chunker.push('قيمة باي بتساوي 3.14 تقريباً في الرياضيات. ');
    assert.equal(decimal.length, 1);
    assert.ok(decimal[0].includes('3.14'));

    const code = chunker.push('شوف الكود ده: ```js\nconst a = 1;\n``` تمام كده.');
    assert.ok(code.some((s) => s.includes('كود برمجي')));
    const tail = chunker.flush();
    assert.ok([...code, ...tail].some((s) => s.includes('تمام')));
  });

  it('splits long Arabic run-on clauses on Arabic comma when exceeding maxClauseChars', () => {
    const chunker = new SentenceChunker({ minSentenceChars: 15, maxClauseChars: 55 });
    const text =
      'القوة بتساوي الكتلة مضروبة في التسارع عشان تفهم الموضوع بسهولة جداً، وبعد كده تقدر تحل أي مسألة بسرعة.';
    const firstPass = chunker.push(text);
    const rest = chunker.flush();
    assert.ok(firstPass.length >= 1);
    assert.ok(firstPass.length + rest.length >= 2);
  });
});

async function startInjectedServer(options: Parameters<typeof createApiApp>[0]) {
  const app = createApiApp(options);
  let srv!: Server;
  await new Promise<void>((resolve) => {
    srv = app.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = srv.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
  };
}

function parseSseEvents(raw: string): Array<{ event: string; data: Record<string, unknown> }> {
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  for (const block of raw.split('\n\n')) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of trimmed.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length > 0) {
      events.push({ event, data: JSON.parse(dataLines.join('\n')) });
    }
  }
  return events;
}

describe('Reliable Fallback System (Simulated — Zero Real Quota)', () => {
  it('fails over from Primary AI 429 to Backup AI preserving exact message and history', async () => {
    const seenCalls: Array<{ model: string; input: unknown }> = [];
    const srv = await startInjectedServer({
      primaryModel: 'primary-test',
      backupModel: 'backup-test',
      clientFactory: () => ({
        ai: {
          interactions: {
            async create(params) {
              seenCalls.push({ model: String(params.model), input: params.input });
              if (params.model === 'primary-test') {
                const err = Object.assign(new Error('429 Rate limit exceeded per day'), { statusCode: 429 });
                throw err;
              }
              return (async function* () {
                yield { event_type: 'step.delta', delta: { type: 'text', text: '[happy] رد حقيقي من الاحتياطي!' } };
              })();
            },
          },
        },
        audioAi: { interactions: { async create() { throw new Error('unused'); } } },
      }),
    });

    try {
      const history = [{ role: 'user', text: 'اسمي أحمد' }, { role: 'assistant', text: 'أهلاً يا أحمد!' }];
      const res = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'اسمي إيه؟', history, language: 'ar-EG' }),
      });
      assert.equal(res.status, 200);
      const events = parseSseEvents(await res.text());
      const done = events.find((e) => e.event === 'done');
      assert.ok(done);
      assert.equal(done.data.model, 'backup-test');
      assert.equal(done.data.isBackup, true);
      assert.equal(done.data.fallbackFrom, 'primary-test');
      assert.equal(done.data.reply, 'رد حقيقي من الاحتياطي!');

      // Verify exact history & message were passed to the backup model unchanged
      assert.equal(seenCalls.length, 2);
      assert.equal(seenCalls[1].model, 'backup-test');
      assert.equal((seenCalls[1].input as unknown[]).length, 3);

      // Verify /api/health accurately shows Primary AI on cooldown & Backup AI ready
      const health = (await (await fetch(`${srv.baseUrl}/api/health`)).json()) as {
        fallbackStatus: {
          primaryAi: { status: string; cooldownRemainingSec: number };
          backupAi: { status: string };
        };
      };
      assert.equal(health.fallbackStatus.primaryAi.status, 'cooldown');
      assert.ok(health.fallbackStatus.primaryAi.cooldownRemainingSec > 0);
      assert.equal(health.fallbackStatus.backupAi.status, 'ready');
    } finally {
      await srv.close();
    }
  });

  it('returns truthful 429 and enters cooldown without faking replies when BOTH models hit 429', async () => {
    let upstreamHits = 0;
    const srv = await startInjectedServer({
      primaryModel: 'primary-test',
      backupModel: 'backup-test',
      clientFactory: () => ({
        ai: {
          interactions: {
            async create() {
              upstreamHits++;
              throw Object.assign(new Error('429 quota exceeded per day'), { statusCode: 429 });
            },
          },
        },
        audioAi: { interactions: { async create() { throw new Error('unused'); } } },
      }),
    });

    try {
      const r1 = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'سؤال مهم جداً' }),
      });
      const ev1 = parseSseEvents(await r1.text());
      const err1 = ev1.find((e) => e.event === 'error');
      assert.ok(err1);
      assert.equal(err1.data.status, 429);
      assert.equal(ev1.some((e) => e.event === 'done'), false);
      assert.equal(upstreamHits, 2);

      // Second request must fail fast with ALL_AI_COOLDOWN WITHOUT calling upstream again!
      const r2 = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'سؤال مهم جداً' }),
      });
      assert.equal(r2.status, 429);
      const b2 = (await r2.json()) as { code?: string };
      assert.equal(b2.code, 'ALL_AI_COOLDOWN');
      assert.equal(upstreamHits, 2);
    } finally {
      await srv.close();
    }
  });

  it('fails over cleanly on HTTP 503 and timeout errors', async () => {
    const srv503 = await startInjectedServer({
      primaryModel: 'primary-503',
      backupModel: 'backup-ok',
      clientFactory: () => ({
        ai: {
          interactions: {
            async create(params) {
              if (params.model === 'primary-503') {
                throw Object.assign(new Error('503 Service Unavailable'), { statusCode: 503 });
              }
              return { output_text: '[normal] Backup recovered!' };
            },
          },
        },
        audioAi: { interactions: { async create() { throw new Error('unused'); } } },
      }),
    });

    const srvTimeout = await startInjectedServer({
      primaryModel: 'primary-slow',
      backupModel: 'backup-none',
      chatTimeoutMs: 40,
      clientFactory: () => ({
        ai: {
          interactions: {
            async create() {
              await new Promise((r) => setTimeout(r, 200));
              return { output_text: 'too late' };
            },
          },
        },
        audioAi: { interactions: { async create() { throw new Error('unused'); } } },
      }),
    });

    try {
      const r503 = await fetch(`${srv503.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'hello' }),
      });
      assert.equal(r503.status, 200);
      const b503 = (await r503.json()) as { model: string; isBackup: boolean };
      assert.equal(b503.model, 'backup-ok');
      assert.equal(b503.isBackup, true);

      const rTimeout = await fetch(`${srvTimeout.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'hello' }),
      });
      assert.equal(rTimeout.status, 504);
      const bTimeout = (await rTimeout.json()) as { code: string; retryable: boolean };
      assert.equal(bTimeout.code, 'UPSTREAM_TIMEOUT');
      assert.equal(bTimeout.retryable, true);
    } finally {
      await srv503.close();
      await srvTimeout.close();
    }
  });

  it('reports partial error honestly on mid-stream network disconnection', async () => {
    const srv = await startInjectedServer({
      primaryModel: 'primary-drop',
      backupModel: 'backup-drop',
      clientFactory: () => ({
        ai: {
          interactions: {
            async create() {
              return (async function* () {
                yield { event_type: 'step.delta', delta: { type: 'text', text: '[thinking] جزء أول من ' } };
                throw new Error('socket hang up / network disconnected');
              })();
            },
          },
        },
        audioAi: { interactions: { async create() { throw new Error('unused'); } } },
      }),
    });

    try {
      const res = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'اشرحلي الجاذبية' }),
      });
      const events = parseSseEvents(await res.text());
      assert.equal(events.some((e) => e.event === 'delta'), true);
      const errEv = events.find((e) => e.event === 'error');
      assert.ok(errEv);
      assert.equal(errEv.data.partial, true);
      assert.equal(events.some((e) => e.event === 'done'), false);
    } finally {
      await srv.close();
    }
  });

  it('switches /api/tts/stream to cooldown fast-fail on 429 without hammering upstream', async () => {
    let ttsHits = 0;
    const srv = await startInjectedServer({
      clientFactory: () => ({
        ai: { interactions: { async create() { throw new Error('unused'); } } },
        audioAi: {
          interactions: {
            async create() {
              ttsHits++;
              throw Object.assign(new Error('429 Rate limit exceeded per day'), { statusCode: 429 });
            },
          },
        },
      }),
    });

    try {
      const first = await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'الجملة الأولى', language: 'ar-EG', voice: 'Puck', expression: 'happy' }),
      });
      const evs = parseSseEvents(await first.text());
      assert.equal(evs.find((e) => e.event === 'error')?.data.code, 'TTS_COOLDOWN');
      // Both primary (flash-lite) and backup (flash-tts) are tried once before global cooldown engages
      assert.equal(ttsHits, 2);

      const second = await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'الجملة الثانية', language: 'ar-EG', voice: 'Puck', expression: 'happy' }),
      });
      assert.equal(second.status, 429);
      const body = (await second.json()) as { code?: string };
      assert.equal(body.code, 'TTS_COOLDOWN');
      // Second request MUST fast-fail without hitting upstream again
      assert.equal(ttsHits, 2);
    } finally {
      await srv.close();
    }
  });

  it('preserves full sentence queue with zero loss and zero duplicates when TTS hits 429', async () => {
    const spokenTexts: string[] = [];
    let fetchCalls = 0;

    const origWindow = (globalThis as { window?: unknown }).window;
    const origUtterance = (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;
    const origFetch = globalThis.fetch;

    class MockUtterance {
      public text: string;
      public lang = '';
      public rate = 1;
      public pitch = 1;
      public voice: unknown = null;
      public onstart: (() => void) | null = null;
      public onend: (() => void) | null = null;
      public onerror: (() => void) | null = null;
      public onboundary: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }

    (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = MockUtterance;
    (globalThis as { window?: unknown }).window = {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => undefined,
      atob: (s: string) => Buffer.from(s, 'base64').toString('binary'),
      speechSynthesis: {
        getVoices: () => [{ lang: 'ar-EG', name: 'Mock Egyptian' }],
        cancel: () => undefined,
        speak: (u: MockUtterance) => {
          spokenTexts.push(u.text);
          u.onstart?.();
          setTimeout(() => u.onend?.(), 5);
        },
      },
    };
    globalThis.fetch = (async () => {
      fetchCalls++;
      return new Response(
        JSON.stringify({ code: 'TTS_COOLDOWN', cooldownRemainingSec: 900, error: 'quota hit' }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    try {
      const engine = new HimazzTtsEngine();
      let cooldownObserved = false;
      await new Promise<void>((resolve) => {
        const opts = {
          language: 'ar-EG' as const,
          voice: 'Puck' as const,
          voiceMode: 'cloud-optional' as const,
          expression: 'happy' as const,
          onFallbackStateChange: (active: boolean) => {
            cooldownObserved = active;
          },
          onEnd: () => resolve(),
        };
        engine.enqueueSentence({ ...opts, text: 'الجملة الأولى.' });
        engine.enqueueSentence({ ...opts, text: 'الجملة الثانية.' });
        engine.enqueueSentence({ ...opts, text: 'الجملة الثالثة.' });
      });

      assert.equal(cooldownObserved, true);
      assert.equal(engine.isNeuralCooldownActive(), true);
      assert.deepEqual(spokenTexts, ['الجملة الأولى.', 'الجملة الثانية.', 'الجملة الثالثة.']);
      // Must trigger cooldown on the VERY FIRST 429 with zero wasted parallel retries!
      assert.equal(fetchCalls, 1);
      const callsAfterCooldown = fetchCalls;

      // Next sentence must go straight to Browser Speech with ZERO fetch calls
      await new Promise<void>((resolve) => {
        engine.enqueueSentence({
          text: 'الجملة الرابعة.',
          language: 'ar-EG',
          voice: 'Puck',
          expression: 'normal',
          onEnd: () => resolve(),
        });
      });
      assert.equal(fetchCalls, callsAfterCooldown);
      assert.equal(spokenTexts[3], 'الجملة الرابعة.');
    } finally {
      globalThis.fetch = origFetch;
      (globalThis as { window?: unknown }).window = origWindow;
      (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = origUtterance;
    }
  });
});

describe('Voice Quality, Dialect Honesty & Speech Prep (Simulated — Zero Real Quota)', () => {
  it('strictly prefers genuine ar-EG male voice and never labels non-Egyptian dialects as Egyptian', () => {
    const saudi = describeVoice({ voiceURI: 'sa-1', name: 'Saudi Hamed', lang: 'ar-SA', localService: true });
    const emirati = describeVoice({ voiceURI: 'ae-1', name: 'Emirati Hamdan', lang: 'ar-AE', localService: true });
    const msa = describeVoice({ voiceURI: 'xa-1', name: 'Arabic XA', lang: 'ar-XA', localService: false });
    const generic = describeVoice({ voiceURI: 'ar-1', name: 'Arabic Generic', lang: 'ar', localService: true });
    assert.equal(saudi.isGenuineEgyptian, false);
    assert.equal(emirati.isGenuineEgyptian, false);
    assert.equal(msa.isGenuineEgyptian, false);
    assert.equal(generic.isGenuineEgyptian, false);
    assert.ok(saudi.dialectLabelAr.includes('سعودي'));

    const mockVoices = [
      { voiceURI: 'sa-male', name: 'Microsoft Hamed Online', lang: 'ar-SA', localService: false },
      { voiceURI: 'eg-female', name: 'Microsoft Salma Online', lang: 'ar-EG', localService: false },
      { voiceURI: 'eg-male', name: 'Microsoft Shakir Online', lang: 'ar-EG', localService: false },
      { voiceURI: 'en-male', name: 'Google US English', lang: 'en-US', localService: false },
    ];

    const best = selectBestArabicVoice(mockVoices, 'auto');
    assert.ok(best);
    assert.equal(best.voiceURI, 'eg-female');
    assert.equal(best.isGenuineEgyptian, true);
    assert.equal(best.genderHint, 'female');

    const bestMale = selectBestArabicVoice(mockVoices, 'auto', 'male');
    assert.ok(bestMale);
    assert.equal(bestMale.voiceURI, 'eg-male');
    assert.equal(bestMale.genderHint, 'male');

    const manual = selectBestArabicVoice(mockVoices, 'sa-male');
    assert.ok(manual);
    assert.equal(manual.voiceURI, 'sa-male');
    assert.equal(manual.isGenuineEgyptian, false);

    const ordered = getArabicVoiceOptions(mockVoices);
    assert.deepEqual(
      ordered.map((v) => v.voiceURI),
      ['eg-female', 'eg-male', 'sa-male']
    );
  });

  it('prepares Egyptian colloquial text, tatweel, tech acronyms, units, and digits without losing meaning', () => {
    const s1 = prepareTextForSpeech(VOICE_TEST_SENTENCES[0], 'ar-EG');
    assert.equal(s1.includes('\u0640'), false);
    assert.ok(s1.includes('هيماز'));
    assert.ok(s1.includes('المساعد الذكي'));

    const s2 = prepareTextForSpeech(VOICE_TEST_SENTENCES[1], 'ar-EG');
    assert.ok(s2.includes('النهاردة'));
    assert.ok(s2.includes('إزَّيَّك؟'));

    const s3 = prepareTextForSpeech(VOICE_TEST_SENTENCES[2], 'ar-EG');
    assert.ok(s3.includes('الهيدروجين والأكسجين'));

    const s4 = prepareTextForSpeech(VOICE_TEST_SENTENCES[3], 'en-US');
    assert.equal(s4, VOICE_TEST_SENTENCES[3]);

    const mixed = prepareTextForSpeech('سرعة HIMAZZ على شاشة OLED وصلت ٩٥% ودرجة الحرارة 30°C في H2O = ١', 'ar-EG');
    assert.ok(mixed.includes('هيماز'));
    assert.ok(mixed.includes('أوليد'));
    assert.ok(mixed.includes('95 في المية'));
    assert.ok(mixed.includes('30 درجة مئوية'));
    assert.ok(mixed.includes('إتش تو أو'));
    assert.ok(mixed.includes('بيساوي 1'));
  });

  it('splits mixed Arabic-English sentences preserving exact word order and script tags', () => {
    const pureEn = splitMixedLanguageSegments(VOICE_TEST_SENTENCES[3], 'ar-EG');
    assert.equal(pureEn.length, 1);
    assert.equal(pureEn[0].lang, 'en-US');
    assert.equal(pureEn[0].text, VOICE_TEST_SENTENCES[3]);

    const mixed = splitMixedLanguageSegments('قانون Newton التاني بيشرح العلاقة بين force و acceleration', 'ar-EG');
    assert.ok(mixed.some((s) => s.lang === 'ar-EG' && s.text.includes('قانون')));
    assert.ok(mixed.some((s) => s.lang === 'en-US' && s.text === 'Newton'));
    assert.ok(mixed.some((s) => s.lang === 'en-US' && s.text === 'force'));
    assert.ok(mixed.some((s) => s.lang === 'en-US' && s.text === 'acceleration'));
    const rejoined = mixed.map((s) => s.text).join(' ');
    assert.equal(rejoined, 'قانون Newton التاني بيشرح العلاقة بين force و acceleration');
  });

  it('speaks all 4 required test sentences sequentially using ar-EG male for Arabic and en-US for English', async () => {
    const calls: Array<{ text: string; lang: string; voiceName: string; rate: number }> = [];
    const reports: ActiveVoiceReport[] = [];

    const origWindow = (globalThis as { window?: unknown }).window;
    const origUtterance = (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;

    class MockUtterance {
      public text: string;
      public lang = '';
      public rate = 1;
      public pitch = 1;
      public voice: { name?: string; lang?: string } | null = null;
      public onstart: (() => void) | null = null;
      public onend: (() => void) | null = null;
      public onerror: (() => void) | null = null;
      public onboundary: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }

    const voices = [
      { voiceURI: 'sa-male', name: 'Saudi Male', lang: 'ar-SA', localService: true },
      { voiceURI: 'eg-male', name: 'Egyptian Shakir', lang: 'ar-EG', localService: false },
      { voiceURI: 'en-us-male', name: 'US English Male', lang: 'en-US', localService: false },
    ];

    (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = MockUtterance;
    (globalThis as { window?: unknown }).window = {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => undefined,
      atob: (s: string) => Buffer.from(s, 'base64').toString('binary'),
      speechSynthesis: {
        paused: false,
        resume: () => undefined,
        getVoices: () => voices,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        cancel: () => undefined,
        speak: (u: MockUtterance) => {
          calls.push({
            text: u.text,
            lang: u.lang,
            voiceName: u.voice?.name ?? 'default',
            rate: u.rate,
          });
          u.onstart?.();
          setTimeout(() => u.onend?.(), 5);
        },
      },
    };

    try {
      const engine = new HimazzTtsEngine();
      await new Promise<void>((resolve) => {
        VOICE_TEST_SENTENCES.forEach((sentence, idx) => {
          engine.enqueueSentence({
            text: sentence,
            language: idx === 3 ? 'en-US' : 'ar-EG',
            voice: 'Puck',
            browserVoiceURI: 'auto',
            expression: 'normal',
            preferBrowserTts: true,
            onVoiceReport: (r) => reports.push(r),
            onEnd: () => resolve(),
          });
        });
      });

      assert.equal(calls.length, 4);
      assert.equal(calls[0].voiceName, 'Egyptian Shakir');
      assert.equal(calls[0].lang, 'ar-EG');
      assert.equal(calls[0].text.includes('\u0640'), false);
      assert.ok(calls[0].text.includes('هيماز'));
      assert.ok(calls[1].text.includes('النهاردة'));
      assert.ok(calls[2].text.includes('الهيدروجين والأكسجين'));
      assert.equal(calls[3].voiceName, 'US English Male');
      assert.equal(calls[3].lang, 'en-US');
      assert.equal(calls[3].text, VOICE_TEST_SENTENCES[3]);
      assert.equal(reports.some((r) => r.isGenuineEgyptian === true), true);
    } finally {
      (globalThis as { window?: unknown }).window = origWindow;
      (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = origUtterance;
    }
  });

  it('reports isGenuineEgyptian=false truthfully when only a non-Egyptian Arabic voice exists', async () => {
    const reports: ActiveVoiceReport[] = [];
    const origWindow = (globalThis as { window?: unknown }).window;
    const origUtterance = (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;

    class MockUtterance {
      public text: string;
      public lang = '';
      public rate = 1;
      public pitch = 1;
      public voice: unknown = null;
      public onstart: (() => void) | null = null;
      public onend: (() => void) | null = null;
      public onerror: (() => void) | null = null;
      public onboundary: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }

    (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = MockUtterance;
    (globalThis as { window?: unknown }).window = {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => undefined,
      atob: (s: string) => Buffer.from(s, 'base64').toString('binary'),
      speechSynthesis: {
        paused: false,
        resume: () => undefined,
        getVoices: () => [{ voiceURI: 'sa-1', name: 'Saudi Hamed', lang: 'ar-SA', localService: true }],
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        cancel: () => undefined,
        speak: (u: MockUtterance) => {
          u.onstart?.();
          setTimeout(() => u.onend?.(), 5);
        },
      },
    };

    try {
      const engine = new HimazzTtsEngine();
      await new Promise<void>((resolve) => {
        engine.speak({
          text: VOICE_TEST_SENTENCES[0],
          language: 'ar-EG',
          voice: 'Puck',
          browserVoiceURI: 'auto',
          expression: 'normal',
          preferBrowserTts: true,
          onVoiceReport: (r) => reports.push(r),
          onEnd: () => resolve(),
        });
      });
      assert.equal(reports.length, 1);
      assert.equal(reports[0].voiceName, 'Saudi Hamed');
      assert.equal(reports[0].language, 'ar-SA');
      assert.equal(reports[0].isGenuineEgyptian, false);
      assert.ok(reports[0].dialectNoteAr.includes('سعودي'));
    } finally {
      (globalThis as { window?: unknown }).window = origWindow;
      (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = origUtterance;
    }
  });

  it('STRICTLY blocks Microsoft David (en-US) from speaking Arabic text while allowing it for English only', async () => {
    const spokenCalls: Array<{ text: string; lang: string; voiceName: string }> = [];
    const results: SentenceSpeechResult[] = [];
    const origWindow = (globalThis as { window?: unknown }).window;
    const origUtterance = (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;
    const origFetch = globalThis.fetch;

    const davidOnly = [
      {
        voiceURI: 'Microsoft David - English (United States)',
        name: 'Microsoft David - English (United States)',
        lang: 'en-US',
        localService: true,
      },
    ];

    // Even if manual preferredVoiceURI points to Microsoft David, selectBestArabicVoice MUST return null!
    assert.equal(selectBestArabicVoice(davidOnly, 'Microsoft David - English (United States)'), null);
    assert.equal(selectBestArabicVoice(davidOnly, 'auto'), null);
    assert.equal(detectSpokenLanguageType(VOICE_TEST_SENTENCES[0]), 'ar');
    assert.equal(detectSpokenLanguageType(VOICE_TEST_SENTENCES[3]), 'en');
    assert.equal(detectSpokenLanguageType('قانون Newton التاني'), 'mixed');

    class MockUtterance {
      public text: string;
      public lang = '';
      public rate = 1;
      public pitch = 1;
      public voice: { name?: string; lang?: string } | null = null;
      public onstart: (() => void) | null = null;
      public onend: (() => void) | null = null;
      public onerror: (() => void) | null = null;
      public onboundary: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }

    (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = MockUtterance;
    (globalThis as { window?: unknown }).window = {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => undefined,
      atob: (s: string) => Buffer.from(s, 'base64').toString('binary'),
      speechSynthesis: {
        paused: false,
        resume: () => undefined,
        getVoices: () => davidOnly,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        cancel: () => undefined,
        speak: (u: MockUtterance) => {
          spokenCalls.push({ text: u.text, lang: u.lang, voiceName: u.voice?.name ?? 'default' });
          u.onstart?.();
          setTimeout(() => u.onend?.(), 5);
        },
      },
    };

    // Simulate Neural TTS on cooldown (429) so fallback executes
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          code: 'TTS_COOLDOWN',
          cooldownReasonCode: 'TTS_RATE_LIMIT',
          cooldownRemainingSec: 45,
          error: 'تم تجاوز حد الطلبات في الدقيقة مؤقتاً.',
        }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    try {
      const engine = new HimazzTtsEngine();
      await new Promise<void>((resolve) => {
        VOICE_TEST_SENTENCES.forEach((sentence, idx) => {
          engine.enqueueSentence({
            text: sentence,
            language: idx === 3 ? 'en-US' : 'ar-EG',
            voice: 'Puck',
            browserVoiceURI: 'Microsoft David - English (United States)',
            expression: 'normal',
            onSentenceResult: (r) => results.push(r),
            onEnd: () => resolve(),
          });
        });
      });

      // ZERO Arabic sentences may be sent to Microsoft David (en-US)!
      assert.equal(spokenCalls.length, 1);
      assert.equal(spokenCalls[0].voiceName, 'Microsoft David - English (United States)');
      assert.equal(spokenCalls[0].lang, 'en-US');
      assert.equal(spokenCalls[0].text, VOICE_TEST_SENTENCES[3]);

      assert.equal(results.length, 4);
      assert.equal(results[0].status, 'blocked');
      assert.equal(results[0].spokenType, 'ar');
      assert.equal(results[1].status, 'blocked');
      assert.equal(results[2].status, 'blocked');
      assert.equal(results[3].status, 'spoken');
      assert.equal(results[3].spokenType, 'en');
      assert.equal(results[3].voiceName, 'Microsoft David - English (United States)');
      assert.equal(engine.getBlockedArabicSentences().length, 3);

      const cdInfo = engine.getNeuralCooldownInfo();
      assert.equal(cdInfo.active, true);
      assert.ok(cdInfo.remainingSec > 0);
      assert.ok(cdInfo.reason?.includes('الدقيقة'));
      assert.equal(cdInfo.code, 'TTS_RATE_LIMIT');

      // Test mixed Arabic-English sentence: English segment speaks via David, Arabic segment is blocked!
      spokenCalls.length = 0;
      let mixedResult: SentenceSpeechResult | null = null;
      await new Promise<void>((resolve) => {
        engine.speak({
          text: 'قانون Newton التاني',
          language: 'ar-EG',
          voice: 'Puck',
          expression: 'normal',
          onSentenceResult: (r) => {
            mixedResult = r;
          },
          onEnd: () => resolve(),
        });
      });
      assert.equal(spokenCalls.length, 1);
      assert.equal(spokenCalls[0].text, 'Newton');
      const finalMixed = mixedResult as SentenceSpeechResult | null;
      assert.equal(finalMixed?.spokenType, 'mixed');
      assert.equal(finalMixed?.status, 'spoken');
    } finally {
      globalThis.fetch = origFetch;
      (globalThis as { window?: unknown }).window = origWindow;
      (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = origUtterance;
    }
  });

  it('keeps Gemini Neural TTS primary for Arabic even when preferBrowserTts=true and only en-US exists', async () => {
    let fetchHits = 0;
    const origWindow = (globalThis as { window?: unknown }).window;
    const origFetch = globalThis.fetch;

    const davidOnly = [
      {
        voiceURI: 'Microsoft David - English (United States)',
        name: 'Microsoft David - English (United States)',
        lang: 'en-US',
        localService: true,
      },
    ];

    let capturedBody: Record<string, unknown> | null = null;
    (globalThis as { window?: unknown }).window = {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => undefined,
      atob: (s: string) => Buffer.from(s, 'base64').toString('binary'),
      AudioContext: class MockAudioContext {
        public state = 'running';
        public currentTime = 0;
        public destination = {};
        public resume = async () => undefined;
        public createAnalyser() {
          return {
            fftSize: 512,
            smoothingTimeConstant: 0.55,
            frequencyBinCount: 16,
            connect: () => undefined,
            getByteTimeDomainData: (arr: Uint8Array) => arr.fill(128),
          };
        }
        public createBuffer(_ch: number, len: number, _sr: number) {
          return { duration: len / 24000, copyToChannel: () => undefined };
        }
        public createBufferSource() {
          const src = {
            buffer: null,
            onended: null as (() => void) | null,
            connect: () => undefined,
            disconnect: () => undefined,
            stop: () => undefined,
            start: () => setTimeout(() => src.onended?.(), 5),
          };
          return src;
        }
      },
      speechSynthesis: {
        paused: false,
        resume: () => undefined,
        getVoices: () => davidOnly,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        cancel: () => undefined,
        speak: () => {
          throw new Error('MUST NOT call browser speech for Arabic when only en-US exists!');
        },
      },
    };

    const pcmBase64 = Buffer.from(new Uint8Array(64)).toString('base64');
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      fetchHits++;
      capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      const sse = [
        'event: meta',
        'data: {"mimeType":"audio/l16","sampleRate":24000,"cached":false}',
        '',
        'event: audio',
        `data: {"data":"${pcmBase64}"}`,
        '',
        'event: done',
        'data: {"firstAudioMs":10,"totalMs":12,"cached":false}',
        '',
        '',
      ].join('\n');
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }) as typeof fetch;

    try {
      const engine = new HimazzTtsEngine();
      let result: SentenceSpeechResult | null = null;
      await new Promise<void>((resolve) => {
        engine.speak({
          text: VOICE_TEST_SENTENCES[0],
          language: 'ar-EG',
          voice: 'Puck',
          expression: 'normal',
          preferBrowserTts: true, // MUST still use Gemini Neural TTS for Arabic!
          onSentenceResult: (r) => {
            result = r;
          },
          onEnd: () => resolve(),
        });
      });

      const finalBody = capturedBody as Record<string, unknown> | null;
      const finalResult = result as SentenceSpeechResult | null;
      assert.equal(fetchHits, 1);
      assert.equal(finalBody?.voice, 'Puck');
      assert.equal(finalBody?.language, 'ar-EG');
      assert.ok(finalResult);
      assert.equal(finalResult.engine, 'gemini-stream');
      assert.equal(finalResult.voiceName, 'Puck');
      assert.equal(finalResult.language, 'ar-EG');
      assert.equal(finalResult.spokenType, 'ar');
      assert.equal(finalResult.status, 'spoken');
      assert.equal(typeof finalResult.firstAudioMs, 'number');
    } finally {
      globalThis.fetch = origFetch;
      (globalThis as { window?: unknown }).window = origWindow;
    }
  });

  it('exposes cooldown reason/code on server and auto-clears expired cooldown cleanly', async () => {
    let srvHits = 0;
    const srv = await startInjectedServer({
      clientFactory: () => ({
        ai: { interactions: { async create() { throw new Error('unused'); } } },
        audioAi: {
          interactions: {
            async create() {
              srvHits++;
              throw Object.assign(new Error('429 Rate limit exceeded per minute'), { statusCode: 429 });
            },
          },
        },
      }),
    });

    try {
      await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'اختبار سبب الانتظار', language: 'ar-EG', voice: 'Puck', expression: 'normal' }),
      });

      const health = (await (await fetch(`${srv.baseUrl}/api/health`)).json()) as {
        defaultTtsVoice: string;
        fallbackStatus: {
          neuralTts: { status: string; cooldownRemainingSec: number; reason: string; code: string };
        };
      };
      assert.equal(health.defaultTtsVoice, 'Puck');
      assert.equal(health.fallbackStatus.neuralTts.status, 'cooldown');
      assert.equal(health.fallbackStatus.neuralTts.code, 'TTS_RATE_LIMITED');
      assert.ok(health.fallbackStatus.neuralTts.reason.includes('الدقيقة'));
      assert.ok(health.fallbackStatus.neuralTts.cooldownRemainingSec > 0);
      assert.equal(srvHits, 2);

      // Client auto-clears expired cooldown cleanly
      const engine = new HimazzTtsEngine();
      engine.syncServerCooldown({ active: true, remainingSec: 0.05, reason: 'اختبار', code: 'TTS_RATE_LIMITED' });
      assert.equal(engine.isNeuralCooldownActive(), true);
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(engine.isNeuralCooldownActive(), false);
      assert.equal(engine.getNeuralCooldownInfo().reason, null);
    } finally {
      await srv.close();
    }
  });
});

describe('TTS Root-Cause Diagnostics, Distinct Errors & Honest Verification (Simulated)', () => {
  it('distinguishes 401, 403, 404, 429 daily/minute, 500, 503, 504 timeout, and EMPTY_AUDIO without tripping bogus cooldown', async () => {
    const cases: Array<{
      name: string;
      err?: Error & { statusCode?: number };
      emptyAudio?: boolean;
      expectedStatus: number;
      expectedCode: string;
      shouldCooldown: boolean;
    }> = [
      {
        name: '401 unauthorized',
        err: Object.assign(new Error('API_KEY_INVALID'), { statusCode: 401 }),
        expectedStatus: 401,
        expectedCode: 'AUTH_UNAUTHORIZED',
        shouldCooldown: false,
      },
      {
        name: '403 forbidden',
        err: Object.assign(new Error('PERMISSION_DENIED'), { statusCode: 403 }),
        expectedStatus: 403,
        expectedCode: 'AUTH_FORBIDDEN',
        shouldCooldown: false,
      },
      {
        name: '404 model not found',
        err: Object.assign(new Error('NOT_FOUND'), { statusCode: 404 }),
        expectedStatus: 404,
        expectedCode: 'MODEL_NOT_FOUND',
        shouldCooldown: false,
      },
      {
        name: '429 daily quota',
        err: Object.assign(new Error('429 Rate limit exceeded (limit: 10 requests per day)'), { statusCode: 429 }),
        expectedStatus: 429,
        expectedCode: 'TTS_DAILY_QUOTA',
        shouldCooldown: true,
      },
      {
        name: '429 per minute',
        err: Object.assign(new Error('429 Rate limit exceeded per minute'), { statusCode: 429 }),
        expectedStatus: 429,
        expectedCode: 'TTS_RATE_LIMITED',
        shouldCooldown: true,
      },
      {
        name: '500 server error',
        err: Object.assign(new Error('Internal Server Error'), { statusCode: 500 }),
        expectedStatus: 500,
        expectedCode: 'SERVER_ERROR',
        shouldCooldown: false,
      },
      {
        name: '503 unavailable',
        err: Object.assign(new Error('Service Unavailable'), { statusCode: 503 }),
        expectedStatus: 503,
        expectedCode: 'SERVICE_UNAVAILABLE',
        shouldCooldown: true,
      },
      {
        name: '504 timeout',
        err: Object.assign(new Error('Gateway Timeout'), { statusCode: 504 }),
        expectedStatus: 504,
        expectedCode: 'UPSTREAM_TIMEOUT',
        shouldCooldown: true,
      },
      {
        name: 'empty audio stream',
        emptyAudio: true,
        expectedStatus: 502,
        expectedCode: 'EMPTY_AUDIO',
        shouldCooldown: false,
      },
    ];

    for (const tc of cases) {
      let seenRetries: unknown = undefined;
      const srv = await startInjectedServer({
        ttsModel: 'single-test-tts',
        backupTtsModel: '',
        clientFactory: () => ({
          ai: { interactions: { async create() { throw new Error('unused'); } } },
          audioAi: {
            interactions: {
              async create(_params, opts) {
                seenRetries = opts?.retries;
                if (tc.emptyAudio) {
                  return (async function* () {
                    yield { event_type: 'step.start' };
                  })();
                }
                throw tc.err;
              },
            },
          },
        }),
      });

      try {
        // Before any request, status MUST be 'unverified' (never falsely 'ready'!)
        const beforeHealth = (await (await fetch(`${srv.baseUrl}/api/health`)).json()) as {
          ttsVerified: boolean;
          fallbackStatus: { neuralTts: { status: string } };
        };
        assert.equal(beforeHealth.ttsVerified, false, `${tc.name}: ttsVerified must start false`);
        assert.equal(beforeHealth.fallbackStatus.neuralTts.status, 'unverified', `${tc.name}: must start unverified`);

        const resp = await fetch(`${srv.baseUrl}/api/tts/stream`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: 'أهلاً بيك.', language: 'ar-EG', voice: 'Puck', expression: 'normal' }),
        });
        const events = parseSseEvents(await resp.text());
        const errEv = events.find((e) => e.event === 'error');
        assert.ok(errEv, `${tc.name}: must emit SSE error event`);
        assert.equal(errEv.data.status, tc.expectedStatus, `${tc.name}: status mismatch`);
        assert.equal(errEv.data.cooldownReasonCode ?? errEv.data.code, tc.expectedCode, `${tc.name}: code mismatch`);
        assert.deepEqual(seenRetries, { strategy: 'none' }, `${tc.name}: must disable SDK retries`);

        const afterHealth = (await (await fetch(`${srv.baseUrl}/api/health`)).json()) as {
          ttsVerified: boolean;
          ttsCooldownActive: boolean;
          fallbackStatus: { neuralTts: { status: string } };
        };
        assert.equal(afterHealth.ttsVerified, false);
        assert.equal(afterHealth.ttsCooldownActive, tc.shouldCooldown, `${tc.name}: cooldown mismatch`);
        assert.equal(
          afterHealth.fallbackStatus.neuralTts.status,
          tc.expectedCode === 'TTS_DAILY_QUOTA' ? 'exhausted' : tc.shouldCooldown ? 'cooldown' : 'error',
          `${tc.name}: health status mismatch`
        );
      } finally {
        await srv.close();
      }
    }
  });

  it('fails over from primary TTS 429 to backup TTS 200 and flips status from unverified to verified ready', async () => {
    const calledModels: string[] = [];
    const samplePcm = Buffer.alloc(128, 7).toString('base64');
    const srv = await startInjectedServer({
      ttsModel: 'gemini-3.8-flash-lite-tts',
      backupTtsModel: 'gemini-3.8-flash-tts',
      clientFactory: () => ({
        ai: { interactions: { async create() { throw new Error('unused'); } } },
        audioAi: {
          interactions: {
            async create(params, opts) {
              assert.deepEqual(opts?.retries, { strategy: 'none' });
              const model = String(params.model);
              calledModels.push(model);
              if (model === 'gemini-3.8-flash-lite-tts') {
                throw Object.assign(new Error('429 Rate limit exceeded per day'), { statusCode: 429 });
              }
              return (async function* () {
                yield { event_type: 'step.delta', delta: { type: 'audio', data: samplePcm } };
              })();
            },
          },
        },
      }),
    });

    try {
      const resp = await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'الماء بيتكوّن من الهيدروجين والأكسجين.', language: 'ar-EG', voice: 'Puck', expression: 'normal' }),
      });
      const events = parseSseEvents(await resp.text());
      const done = events.find((e) => e.event === 'done');
      assert.ok(done);
      assert.equal(done.data.model, 'gemini-3.8-flash-tts');
      assert.equal(done.data.isBackup, true);
      assert.equal(done.data.fallbackFrom, 'gemini-3.8-flash-lite-tts');
      assert.equal(done.data.bytes, 128);
      assert.equal(typeof done.data.headersMs, 'number');
      assert.equal(typeof done.data.firstAudioMs, 'number');
      assert.deepEqual(calledModels, ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts']);

      const health = (await (await fetch(`${srv.baseUrl}/api/health`)).json()) as {
        ttsVerified: boolean;
        ttsCooldownActive: boolean;
        fallbackStatus: {
          neuralTts: {
            status: string;
            model: string;
            models: Array<{ model: string; status: string; code: string | null }>;
          };
        };
      };
      assert.equal(health.ttsVerified, true);
      assert.equal(health.ttsCooldownActive, false);
      assert.equal(health.fallbackStatus.neuralTts.status, 'ready');
      assert.equal(health.fallbackStatus.neuralTts.model, 'gemini-3.8-flash-tts');
      assert.equal(
        health.fallbackStatus.neuralTts.models.find((m) => m.model === 'gemini-3.8-flash-lite-tts')?.status,
        'exhausted'
      );
      assert.equal(
        health.fallbackStatus.neuralTts.models.find((m) => m.model === 'gemini-3.8-flash-lite-tts')?.code,
        'TTS_DAILY_QUOTA'
      );
      assert.equal(
        health.fallbackStatus.neuralTts.models.find((m) => m.model === 'gemini-3.8-flash-tts')?.status,
        'ready'
      );
    } finally {
      await srv.close();
    }
  });

  it('reports AUDIO_DECODE_ERROR honestly on corrupt base64 audio without pretending speech succeeded', async () => {
    const origWindow = (globalThis as { window?: unknown }).window;
    const origFetch = globalThis.fetch;

    (globalThis as { window?: unknown }).window = {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => undefined,
      atob: () => {
        throw new Error('InvalidCharacterError');
      },
      speechSynthesis: {
        getVoices: () => [],
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        cancel: () => undefined,
      },
    };

    globalThis.fetch = (async () => {
      const sse = [
        'event: meta',
        'data: {"mimeType":"audio/l16","sampleRate":24000,"model":"gemini-3.8-flash-tts"}',
        '',
        'event: audio',
        'data: {"data":"%%%corrupt%%%"}',
        '',
        'event: done',
        'data: {"firstAudioMs":12,"totalMs":15,"bytes":8}',
        '',
        '',
      ].join('\n');
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }) as typeof fetch;

    try {
      const engine = new HimazzTtsEngine();
      let notice = '';
      let sentenceRes: SentenceSpeechResult | null = null;
      await new Promise<void>((resolve) => {
        engine.speak({
          text: 'أهلاً بيك.',
          language: 'ar-EG',
          voice: 'Puck',
          expression: 'normal',
          onFallbackNotice: (r) => {
            notice = r;
          },
          onSentenceResult: (r) => {
            sentenceRes = r;
          },
          onEnd: () => resolve(),
        });
      });

      assert.ok(notice.includes('AUDIO_DECODE_ERROR'));
      const finalRes = sentenceRes as SentenceSpeechResult | null;
      assert.equal(finalRes?.status, 'blocked');
      assert.equal(engine.isNeuralCooldownActive(), false);
    } finally {
      globalThis.fetch = origFetch;
      (globalThis as { window?: unknown }).window = origWindow;
    }
  });
});

describe('TTS Replay, Per-Model Cooldown Isolation & Dual-Model Failure (Zero Real Quota)', () => {
  it('serves cached audio on /api/tts/stream and /api/tts even when BOTH models are on cooldown (0 upstream hits)', async () => {
    let calls = 0;
    let shouldFail = false;
    const samplePcm = Buffer.alloc(128, 3).toString('base64');
    const srv = await startInjectedServer({
      ttsModel: 'gemini-3.8-flash-lite-tts',
      backupTtsModel: 'gemini-3.8-flash-tts',
      clientFactory: () => ({
        ai: { interactions: { async create() { throw new Error('unused'); } } },
        audioAi: {
          interactions: {
            async create(params) {
              calls++;
              if (shouldFail) {
                throw Object.assign(new Error('429 limit: 10 requests per day'), { statusCode: 429 });
              }
              if (params.response_format && (params.response_format as { type?: string }).type === 'audio' && !params.stream) {
                return { output_audio: { data: samplePcm, mime_type: 'audio/wav' } };
              }
              return (async function* () {
                yield { event_type: 'step.delta', delta: { type: 'audio', data: samplePcm } };
              })();
            },
          },
        },
      }),
    });

    try {
      // Warm cache on both stream and unary endpoints
      const warmStream = await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'أهلاً بيك.', language: 'ar-EG', voice: 'Puck', expression: 'normal' }),
      });
      const warmEvents = parseSseEvents(await warmStream.text());
      assert.equal(warmEvents.find((e) => e.event === 'meta')?.data.cached, false);

      const warmUnary = await fetch(`${srv.baseUrl}/api/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'إزيك يا صاحبي.', language: 'ar-EG', voice: 'Puck', expression: 'normal' }),
      });
      assert.equal(warmUnary.status, 200);
      assert.equal(((await warmUnary.json()) as { cached: boolean }).cached, false);

      // Now force BOTH models into cooldown via an uncached sentence
      shouldFail = true;
      const beforeFailCalls = calls;
      const failRes = await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'جملة غير مخزنة.', language: 'ar-EG', voice: 'Puck', expression: 'normal' }),
      });
      const failEvents = parseSseEvents(await failRes.text());
      assert.ok(failEvents.find((e) => e.event === 'error'));
      assert.equal(calls - beforeFailCalls, 2);

      // Both cached sentences MUST still play instantly with 0 upstream calls even while cooling down!
      const callsBeforeReplay = calls;
      const replayStream = await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'أهلاً بيك.',
          language: 'ar-EG',
          voice: 'Puck',
          expression: 'normal',
          forceRetry: true,
        }),
      });
      assert.equal(replayStream.status, 200);
      const replayEvs = parseSseEvents(await replayStream.text());
      assert.equal(replayEvs.find((e) => e.event === 'meta')?.data.cached, true);
      assert.equal(replayEvs.some((e) => e.event === 'audio'), true);

      const replayUnary = await fetch(`${srv.baseUrl}/api/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'إزيك يا صاحبي.',
          language: 'ar-EG',
          voice: 'Puck',
          expression: 'normal',
          forceRetry: true,
        }),
      });
      assert.equal(replayUnary.status, 200);
      assert.equal(((await replayUnary.json()) as { cached: boolean }).cached, true);
      assert.equal(calls, callsBeforeReplay);
    } finally {
      await srv.close();
    }
  });

  it('gives transient/burst 429 a short per-model cooldown (<=90s) and never leaks primary 900s cooldown to backup', async () => {
    const samplePcm = Buffer.alloc(128, 9).toString('base64');
    const calledModels: string[] = [];
    let backupShouldFail = true;

    const srv = await startInjectedServer({
      ttsModel: 'gemini-3.8-flash-lite-tts',
      backupTtsModel: 'gemini-3.8-flash-tts',
      clientFactory: () => ({
        ai: { interactions: { async create() { throw new Error('unused'); } } },
        audioAi: {
          interactions: {
            async create(params) {
              const model = String(params.model);
              calledModels.push(model);
              if (model === 'gemini-3.8-flash-lite-tts') {
                throw Object.assign(new Error('429 limit: 10 requests per day on Free Tier'), {
                  statusCode: 429,
                  headers: { 'retry-after': '58000' },
                });
              }
              if (backupShouldFail) {
                throw Object.assign(new Error('429 Resource exhausted, retry in 20s'), {
                  statusCode: 429,
                  headers: { 'retry-after': '20' },
                });
              }
              return (async function* () {
                yield { event_type: 'step.delta', delta: { type: 'audio', data: samplePcm } };
              })();
            },
          },
        },
      }),
    });

    try {
      const r1 = await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'اختبار الكولداون المنفصل.', language: 'ar-EG', voice: 'Puck', expression: 'normal' }),
      });
      const evs1 = parseSseEvents(await r1.text());
      const err1 = evs1.find((e) => e.event === 'error');
      assert.ok(err1);
      // Cooldown reported to client MUST be backup's short cooldown (~20s), NEVER primary's 900s!
      const reportedCd = Number(err1.data.cooldownRemainingSec ?? 0);
      assert.ok(reportedCd > 0 && reportedCd <= 25, `Expected short backup cooldown <=25s, got ${reportedCd}s`);
      assert.equal(err1.data.cooldownReasonCode, 'TTS_RATE_LIMITED');

      // Dual-model failure MUST expose BOTH models' real HTTP status and reason
      const attempts1 = err1.data.attempts as Array<{ model: string; httpStatus: number; code: string }>;
      assert.equal(attempts1.length, 2);
      assert.equal(attempts1[0].model, 'gemini-3.8-flash-lite-tts');
      assert.equal(attempts1[0].httpStatus, 429);
      assert.equal(attempts1[0].code, 'TTS_DAILY_QUOTA');
      assert.equal(attempts1[1].model, 'gemini-3.8-flash-tts');
      assert.equal(attempts1[1].httpStatus, 429);
      assert.equal(attempts1[1].code, 'TTS_RATE_LIMITED');
      const errMsg = String(err1.data.error ?? '');
      assert.ok(errMsg.includes('gemini-3.8-flash-lite-tts'));
      assert.ok(errMsg.includes('gemini-3.8-flash-tts'));

      // Check /api/health strictly isolates cooldown per model
      const health = (await (await fetch(`${srv.baseUrl}/api/health`)).json()) as {
        fallbackStatus: {
          neuralTts: {
            cooldownRemainingSec: number;
            models: Array<{ model: string; status: string; code: string | null; cooldownRemainingSec: number }>;
          };
        };
      };
      const primary = health.fallbackStatus.neuralTts.models.find((m) => m.model === 'gemini-3.8-flash-lite-tts');
      const backup = health.fallbackStatus.neuralTts.models.find((m) => m.model === 'gemini-3.8-flash-tts');
      assert.ok(primary && primary.cooldownRemainingSec >= 800);
      assert.ok(backup && backup.cooldownRemainingSec > 0 && backup.cooldownRemainingSec <= 25);
      assert.ok(health.fallbackStatus.neuralTts.cooldownRemainingSec <= 25);

      // Next automatic (non-forceRetry) call must fast-fail WITHOUT hitting upstream randomly
      const countBeforeAuto = calledModels.length;
      const rAuto = await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'اختبار الكولداون المنفصل.', language: 'ar-EG', voice: 'Puck', expression: 'normal' }),
      });
      assert.equal(rAuto.status, 429);
      const bAuto = (await rAuto.json()) as { code: string; cooldownRemainingSec: number; attempts: unknown[] };
      assert.equal(bAuto.code, 'TTS_COOLDOWN');
      assert.ok(bAuto.cooldownRemainingSec <= 25);
      assert.equal(bAuto.attempts.length, 2);
      assert.equal(calledModels.length, countBeforeAuto);
    } finally {
      await srv.close();
    }
  });

  it('recovers via client forceRetry Replay after 429, disables parallel prefetch on backup model, and keeps David blocked on dual failure', async () => {
    const origWindow = (globalThis as { window?: unknown }).window;
    const origFetch = globalThis.fetch;
    const fetchBodies: Array<{ text: string; forceRetry?: boolean }> = [];
    const speechResults: SentenceSpeechResult[] = [];
    let mode: 'dual429' | 'backup200' = 'dual429';

    const davidOnly = [
      {
        voiceURI: 'Microsoft David - English (United States)',
        name: 'Microsoft David - English (United States)',
        lang: 'en-US',
        localService: true,
      },
    ];

    (globalThis as { window?: unknown }).window = {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => undefined,
      atob: (s: string) => Buffer.from(s, 'base64').toString('binary'),
      AudioContext: class MockAudioContext {
        public state = 'running';
        public currentTime = 0;
        public destination = {};
        public resume = async () => undefined;
        public createAnalyser() {
          return {
            fftSize: 512,
            smoothingTimeConstant: 0.55,
            frequencyBinCount: 16,
            connect: () => undefined,
            getByteTimeDomainData: (arr: Uint8Array) => arr.fill(128),
          };
        }
        public createBuffer(_ch: number, len: number, _sr: number) {
          return { duration: len / 24000, copyToChannel: () => undefined };
        }
        public createBufferSource() {
          const src = {
            buffer: null,
            onended: null as (() => void) | null,
            connect: () => undefined,
            disconnect: () => undefined,
            stop: () => undefined,
            start: () => setTimeout(() => src.onended?.(), 5),
          };
          return src;
        }
      },
      speechSynthesis: {
        paused: false,
        resume: () => undefined,
        getVoices: () => davidOnly,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        cancel: () => undefined,
        speak: () => {
          throw new Error('MUST NOT speak Arabic using Microsoft David (en-US)!');
        },
      },
    };

    const pcmBase64 = Buffer.alloc(64, 5).toString('base64');
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}')) as { text: string; forceRetry?: boolean };
      fetchBodies.push(body);
      if (mode === 'dual429') {
        return new Response(
          JSON.stringify({
            code: 'TTS_COOLDOWN',
            cooldownReasonCode: 'TTS_RATE_LIMITED',
            cooldownRemainingSec: 25,
            error: 'gemini-3.8-flash-lite-tts: HTTP 429 (TTS_DAILY_QUOTA) | gemini-3.8-flash-tts: HTTP 429 (TTS_RATE_LIMITED)',
            attempts: [
              { model: 'gemini-3.8-flash-lite-tts', role: 'primary', httpStatus: 429, code: 'TTS_DAILY_QUOTA', reason: 'daily', headersMs: 90, firstAudioMs: null, durationMs: 90, bytes: 0, switchedReason: null },
              { model: 'gemini-3.8-flash-tts', role: 'backup', httpStatus: 429, code: 'TTS_RATE_LIMITED', reason: 'rate', headersMs: 95, firstAudioMs: null, durationMs: 95, bytes: 0, switchedReason: '429 TTS_DAILY_QUOTA' },
            ],
          }),
          { status: 429, headers: { 'Content-Type': 'application/json' } }
        );
      }

      const sse = [
        'event: meta',
        'data: {"mimeType":"audio/l16","sampleRate":24000,"cached":false,"model":"gemini-3.8-flash-tts","isBackup":true}',
        '',
        'event: audio',
        `data: {"data":"${pcmBase64}"}`,
        '',
        'event: done',
        'data: {"model":"gemini-3.8-flash-tts","isBackup":true,"firstAudioMs":120,"totalMs":140,"bytes":64,"attempts":[{"model":"gemini-3.8-flash-lite-tts","role":"primary","httpStatus":429,"code":"TTS_DAILY_QUOTA","reason":"cooldown","headersMs":null,"firstAudioMs":null,"durationMs":0,"bytes":0,"switchedReason":null},{"model":"gemini-3.8-flash-tts","role":"backup","httpStatus":200,"code":"OK","reason":"ok","headersMs":80,"firstAudioMs":120,"durationMs":140,"bytes":64,"switchedReason":"429 TTS_DAILY_QUOTA (cooldown)"}]}',
        '',
        '',
      ].join('\n');
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }) as typeof fetch;

    try {
      const engine = new HimazzTtsEngine();
      let dualNotice = '';

      // 1. Dual 429 puts client into cooldown and blocks Microsoft David from speaking Arabic
      await new Promise<void>((resolve) => {
        engine.speak({
          text: 'أهلاً بيك يا إبراهيم.',
          language: 'ar-EG',
          voice: 'Puck',
          expression: 'normal',
          onFallbackNotice: (msg) => {
            dualNotice = msg;
          },
          onSentenceResult: (r) => speechResults.push(r),
          onEnd: () => resolve(),
        });
      });

      assert.equal(engine.isNeuralCooldownActive(), true);
      assert.ok(dualNotice.includes('gemini-3.8-flash-lite-tts'));
      assert.ok(dualNotice.includes('gemini-3.8-flash-tts'));
      assert.equal(speechResults[0]?.status, 'blocked');

      // 2. User clicks "اسمع الرد تاني" (forceRetry: true): MUST bypass client cooldown, hit server with forceRetry: true,
      //    recover on backup model, clear stale client cooldown, and NOT fire parallel prefetch for the 2nd sentence!
      mode = 'backup200';
      fetchBodies.length = 0;
      speechResults.length = 0;
      let inFlight = 0;
      let maxConcurrent = 0;
      const realFetch = globalThis.fetch;
      globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
        inFlight++;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        try {
          await new Promise((r) => setTimeout(r, 15));
          return await realFetch(url as RequestInfo | URL, init);
        } finally {
          inFlight--;
        }
      }) as typeof fetch;

      await new Promise<void>((resolve) => {
        const base = {
          language: 'ar-EG' as const,
          voice: 'Puck' as const,
          expression: 'normal' as const,
          forceRetry: true,
          onSentenceResult: (r: SentenceSpeechResult) => speechResults.push(r),
          onEnd: () => resolve(),
        };
        engine.enqueueSentence({ ...base, text: 'الجملة الأولى.' });
        engine.enqueueSentence({ ...base, text: 'الجملة الثانية.' });
      });

      assert.equal(fetchBodies.length, 2);
      assert.equal(fetchBodies[0].forceRetry, true);
      assert.equal(fetchBodies[1].forceRetry, true);
      assert.equal(maxConcurrent, 1, 'Backup model MUST NOT trigger parallel prefetch burst requests');
      assert.equal(engine.isNeuralCooldownActive(), false, 'Successful backup playback must clear stale client cooldown');
      assert.equal(speechResults.length, 2);
      assert.equal(speechResults[0].status, 'spoken');
      assert.equal(speechResults[0].model, 'gemini-3.8-flash-tts');
      assert.equal(speechResults[0].isBackupModel, true);
      assert.equal(speechResults[0].attempts?.length, 2);
      assert.equal(speechResults[1].status, 'spoken');
    } finally {
      globalThis.fetch = origFetch;
      (globalThis as { window?: unknown }).window = origWindow;
    }
  });
});

describe('Final Multi-Tier TTS Exhaustion, Unknown Retry-After & Recovery (Simulated)', () => {
  it('never guesses reset time or repeats impossible requests when daily quota is exhausted without Retry-After', async () => {
    let calls = 0;
    const srv = await startInjectedServer({
      ttsModel: 'gemini-3.8-flash-lite-tts',
      backupTtsModel: 'gemini-3.8-flash-tts',
      openaiApiKey: '',
      clientFactory: () => ({
        ai: { interactions: { async create() { return { output_text: '[normal] تمام، الرد النصي شغال!' }; } } },
        audioAi: {
          interactions: {
            async create() {
              calls++;
              throw Object.assign(new Error('429 limit: 10 requests per day'), { statusCode: 429 });
            },
          },
        },
      }),
    });

    try {
      const r1 = await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'اختبار الحصة.', language: 'ar-EG', voice: 'Puck', expression: 'normal' }),
      });
      const evs1 = parseSseEvents(await r1.text());
      const err1 = evs1.find((e) => e.event === 'error');
      assert.ok(err1);
      assert.equal(err1.data.dailyQuotaExhausted, true);
      assert.equal(err1.data.retryAfterKnown, false);
      assert.equal(err1.data.retryAt, null);
      assert.equal(err1.data.cooldownRemainingSec, 0);
      assert.equal(calls, 2);

      // Even explicit forceRetry: true MUST NOT hammer exhausted daily-quota models!
      const rRetry = await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'اختبار تاني.',
          language: 'ar-EG',
          voice: 'Puck',
          expression: 'normal',
          forceRetry: true,
        }),
      });
      assert.equal(rRetry.status, 429);
      const bRetry = (await rRetry.json()) as {
        dailyQuotaExhausted: boolean;
        retryAfterKnown: boolean;
        retryAt: number | null;
      };
      assert.equal(bRetry.dailyQuotaExhausted, true);
      assert.equal(bRetry.retryAfterKnown, false);
      assert.equal(bRetry.retryAt, null);
      assert.equal(calls, 2);

      // Text AI health MUST stay completely independent & ready while all voice engines are exhausted!
      const health = (await (await fetch(`${srv.baseUrl}/api/health`)).json()) as {
        ttsDailyQuotaExhausted: boolean;
        ttsRetryAfterKnown: boolean;
        ttsRetryAt: number | null;
        fallbackStatus: {
          primaryAi: { status: string };
          backupAi: { status: string };
          neuralTts: { status: string; retryAfterKnown: boolean };
          externalTts: { configured: boolean; status: string };
          allVoiceEnginesExhausted: boolean;
        };
      };
      assert.equal(health.fallbackStatus.primaryAi.status, 'ready');
      assert.equal(health.fallbackStatus.backupAi.status, 'ready');
      assert.equal(health.fallbackStatus.neuralTts.status, 'exhausted');
      assert.equal(health.fallbackStatus.neuralTts.retryAfterKnown, false);
      assert.equal(health.fallbackStatus.externalTts.configured, false);
      assert.equal(health.fallbackStatus.externalTts.status, 'not_configured');
      assert.equal(health.fallbackStatus.allVoiceEnginesExhausted, true);
      assert.equal(health.ttsDailyQuotaExhausted, true);
      assert.equal(health.ttsRetryAfterKnown, false);
      assert.equal(health.ttsRetryAt, null);

      // Chat endpoint must STILL succeed cleanly during total TTS exhaustion
      const chatRes = await fetch(`${srv.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'إزيك؟' }),
      });
      assert.equal(chatRes.status, 200);
    } finally {
      await srv.close();
    }
  });

  it('honors real Retry-After on daily quota, serves cacheOnly during exhaustion, and recovers cleanly after reset time', async () => {
    let clock = 1_700_000_000_000;
    let calls = 0;
    let exhausted = false;
    const samplePcm = Buffer.alloc(128, 4).toString('base64');

    const srv = await startInjectedServer({
      ttsModel: 'gemini-3.8-flash-lite-tts',
      backupTtsModel: 'gemini-3.8-flash-tts',
      openaiApiKey: '',
      now: () => clock,
      clientFactory: () => ({
        ai: { interactions: { async create() { throw new Error('unused'); } } },
        audioAi: {
          interactions: {
            async create() {
              calls++;
              if (exhausted) {
                throw Object.assign(new Error('429 limit: 10 requests per day'), {
                  statusCode: 429,
                  headers: { 'retry-after': '3600' },
                });
              }
              return (async function* () {
                yield { event_type: 'step.delta', delta: { type: 'audio', data: samplePcm } };
              })();
            },
          },
        },
      }),
    });

    try {
      // Warm cache
      const warm = await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'محفوظ.', language: 'ar-EG', voice: 'Puck', expression: 'normal' }),
      });
      assert.equal(warm.status, 200);
      await warm.text();

      // Exhaust both Gemini models with Retry-After: 3600
      exhausted = true;
      const beforeExhaust = calls;
      const failRes = await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'جديد.', language: 'ar-EG', voice: 'Puck', expression: 'normal' }),
      });
      const failEvs = parseSseEvents(await failRes.text());
      const errEv = failEvs.find((e) => e.event === 'error');
      assert.equal(errEv?.data.dailyQuotaExhausted, true);
      assert.equal(errEv?.data.retryAfterKnown, true);
      assert.equal(errEv?.data.cooldownRemainingSec, 3600);
      assert.equal(calls - beforeExhaust, 2);

      // Cached sentence MUST still play with cacheOnly: true and 0 upstream calls
      const beforeCacheReplay = calls;
      const hitRes = await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'محفوظ.',
          language: 'ar-EG',
          voice: 'Puck',
          expression: 'normal',
          cacheOnly: true,
        }),
      });
      assert.equal(hitRes.status, 200);
      assert.equal(parseSseEvents(await hitRes.text()).find((e) => e.event === 'meta')?.data.cached, true);
      assert.equal(calls, beforeCacheReplay);

      // Uncached sentence with cacheOnly: true MUST fail fast (429 TTS_CACHE_MISS_QUOTA) with 0 upstream calls
      const missRes = await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'غير محفوظ.',
          language: 'ar-EG',
          voice: 'Puck',
          expression: 'normal',
          cacheOnly: true,
        }),
      });
      assert.equal(missRes.status, 429);
      assert.equal(((await missRes.json()) as { code: string }).code, 'TTS_CACHE_MISS_QUOTA');
      assert.equal(calls, beforeCacheReplay);

      // Advance clock past real Retry-After (3601s) -> service recovers cleanly!
      clock += 3601 * 1000;
      exhausted = false;
      const recRes = await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'رجعت الخدمة.', language: 'ar-EG', voice: 'Puck', expression: 'normal' }),
      });
      const recEvs = parseSseEvents(await recRes.text());
      assert.equal(recEvs.find((e) => e.event === 'done')?.data.bytes, 128);
      const afterHealth = (await (await fetch(`${srv.baseUrl}/api/health`)).json()) as {
        ttsVerified: boolean;
        ttsDailyQuotaExhausted: boolean;
        fallbackStatus: { allVoiceEnginesExhausted: boolean };
      };
      assert.equal(afterHealth.ttsVerified, true);
      assert.equal(afterHealth.ttsDailyQuotaExhausted, false);
      assert.equal(afterHealth.fallbackStatus.allVoiceEnginesExhausted, false);
    } finally {
      await srv.close();
    }
  });

  it('falls back to tier-2 independent external TTS (OpenAI TTS) when BOTH Gemini models exhaust daily quota', async () => {
    const extCalls: string[] = [];
    const extPcm = Buffer.alloc(256, 11);
    const srv = await startInjectedServer({
      ttsModel: 'gemini-3.8-flash-lite-tts',
      backupTtsModel: 'gemini-3.8-flash-tts',
      openaiApiKey: 'sk-test-only-not-real',
      externalTtsFetch: (async (url: unknown) => {
        extCalls.push(String(url));
        return new Response(extPcm, { status: 200, headers: { 'Content-Type': 'audio/pcm' } });
      }) as typeof fetch,
      clientFactory: () => ({
        ai: { interactions: { async create() { throw new Error('unused'); } } },
        audioAi: {
          interactions: {
            async create() {
              throw Object.assign(new Error('429 limit: 10 requests per day'), {
                statusCode: 429,
                headers: { 'retry-after': '5000' },
              });
            },
          },
        },
      }),
    });

    try {
      const resp = await fetch(`${srv.baseUrl}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'أهلاً من المزود المستقل.', language: 'ar-EG', voice: 'Puck', expression: 'happy' }),
      });
      assert.equal(resp.status, 200);
      const evs = parseSseEvents(await resp.text());
      const done = evs.find((e) => e.event === 'done');
      assert.ok(done);
      assert.equal(done.data.bytes, 256);
      assert.equal(done.data.isBackup, true);
      const attempts = done.data.attempts as Array<{ role: string; httpStatus: number }>;
      assert.equal(attempts.length, 3);
      assert.equal(attempts[0].role, 'primary');
      assert.equal(attempts[0].httpStatus, 429);
      assert.equal(attempts[1].role, 'backup');
      assert.equal(attempts[1].httpStatus, 429);
      assert.equal(attempts[2].role, 'external');
      assert.equal(attempts[2].httpStatus, 200);
      assert.equal(extCalls.length, 1);

      const health = (await (await fetch(`${srv.baseUrl}/api/health`)).json()) as {
        fallbackStatus: {
          neuralTts: { status: string };
          externalTts: { configured: boolean; status: string; verified: boolean };
          allVoiceEnginesExhausted: boolean;
        };
      };
      assert.equal(health.fallbackStatus.neuralTts.status, 'exhausted');
      assert.equal(health.fallbackStatus.externalTts.configured, true);
      assert.equal(health.fallbackStatus.externalTts.status, 'ready');
      assert.equal(health.fallbackStatus.externalTts.verified, true);
      assert.equal(health.fallbackStatus.allVoiceEnginesExhausted, false);
    } finally {
      await srv.close();
    }
  });

  it('sends cacheOnly=true on client Replay during daily quota exhaustion and shows honest temporary-pause notice', async () => {
    const origWindow = (globalThis as { window?: unknown }).window;
    const origFetch = globalThis.fetch;
    const bodies: Array<Record<string, unknown>> = [];

    (globalThis as { window?: unknown }).window = {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => undefined,
      atob: (s: string) => Buffer.from(s, 'base64').toString('binary'),
      speechSynthesis: {
        getVoices: () => [{ voiceURI: 'david', name: 'Microsoft David - English (United States)', lang: 'en-US' }],
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        cancel: () => undefined,
        speak: () => {
          throw new Error('MUST NOT speak Arabic with en-US David!');
        },
      },
    };

    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          code: 'TTS_CACHE_MISS_QUOTA',
          dailyQuotaExhausted: true,
          retryAfterKnown: false,
          retryAt: null,
          error: 'exhausted',
        }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    try {
      const engine = new HimazzTtsEngine();
      engine.syncServerCooldown({
        active: true,
        dailyQuotaExhausted: true,
        retryAfterKnown: false,
        retryAt: null,
        remainingSec: 0,
        reason: 'daily quota',
        code: 'TTS_DAILY_QUOTA',
      });

      assert.equal(engine.isDailyQuotaExhausted(), true);
      assert.equal(engine.getNeuralCooldownInfo().retryAfterKnown, false);

      let notice = '';
      await new Promise<void>((resolve) => {
        engine.speak({
          text: 'رد جديد غير محفوظ.',
          language: 'ar-EG',
          voice: 'Puck',
          expression: 'normal',
          forceRetry: true,
          onFallbackNotice: (m) => {
            notice = m;
          },
          onEnd: () => resolve(),
        });
      });

      assert.equal(bodies.length, 1);
      assert.equal(bodies[0].cacheOnly, true);
      assert.equal(bodies[0].forceRetry, undefined);
      assert.ok(notice.includes('الرد النصي شغال تمام'));
      assert.ok(notice.includes('مؤقتاً'));
      assert.ok(notice.includes('غير محدد من المزود'));
      assert.equal(notice.includes('نص كتابة'), false);
    } finally {
      globalThis.fetch = origFetch;
      (globalThis as { window?: unknown }).window = origWindow;
    }
  });
});



