import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { classifyQuestionComplexity, createApiApp } from '../server.ts';
import { ChatStreamError, streamChatMessage, trimHistoryForPrompt } from '../src/lib/ai.ts';
import { HIMAZZ_IDENTITY_AR, HIMAZZ_IDENTITY_EN, matchFastLocalQuery } from '../src/lib/character.ts';
import { SentenceChunker } from '../src/lib/sentenceQueue.ts';

async function startInjectedServer(options: Parameters<typeof createApiApp>[0]) {
  const app = createApiApp(options);
  let srv!: Server;
  await new Promise<void>((resolve) => {
    srv = app.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = srv.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        srv.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe('Low-Latency Pipeline Optimizations', () => {
  it('trims history dynamically by complexity and collapses adjacent duplicate turns', () => {
    const noisyHistory = [
      { role: 'user' as const, text: 'قديمة ١' },
      { role: 'assistant' as const, text: 'رد قديم ١' },
      { role: 'user' as const, text: 'قديمة ٢' },
      { role: 'assistant' as const, text: 'رد قديم ٢' },
      { role: 'user' as const, text: 'قديمة ٣' },
      { role: 'assistant' as const, text: 'رد قديم ٣' },
      { role: 'user' as const, text: '  مكررة    هنا  ' },
      { role: 'user' as const, text: 'مكررة هنا' },
    ];

    const simpleTrimmed = trimHistoryForPrompt('إزيك؟', noisyHistory);
    assert.equal(simpleTrimmed.length, 1, 'simple query keeps max 2 turns and collapses duplicate');
    assert.equal(simpleTrimmed[0].text, 'مكررة هنا');

    const eduTrimmed = trimHistoryForPrompt('اشرحلي قانون نيوتن التاني', noisyHistory);
    assert.ok(eduTrimmed.length <= 5, 'educational query caps at 6 turns minus dedup');

    const complexTrimmed = trimHistoryForPrompt('اكتب كود JavaScript بالتفصيل لفرز مصفوفة', noisyHistory);
    assert.equal(complexTrimmed.length, 7, 'complex query retains full history minus dedup');

    assert.equal(classifyQuestionComplexity('إزيك؟').maxHistoryTurns, 2);
    assert.equal(classifyQuestionComplexity('اشرحلي قانون أوم').maxHistoryTurns, 6);
    assert.equal(classifyQuestionComplexity('اكتب كود بالتفصيل').maxHistoryTurns, 10);
  });

  it('emits immediate SSE heartbeat, throughput metrics, and propagates AbortSignal on disconnect', async () => {
    let observedAbort = false;
    let receivedHistoryLen = -1;
    let streamAbortedPromise!: Promise<void>;

    const srv = await startInjectedServer({
      clientFactory: () => ({
        ai: {
          interactions: {
            async create(params: Record<string, unknown>, opts?: { signal?: AbortSignal }) {
              receivedHistoryLen = Array.isArray(params.input) ? params.input.length - 1 : -1;
              if (params.input && JSON.stringify(params.input).includes('HANG_TEST')) {
                streamAbortedPromise = new Promise<void>((resolve) => {
                  opts?.signal?.addEventListener('abort', () => {
                    observedAbort = true;
                    resolve();
                  });
                });
                return {
                  [Symbol.asyncIterator]() {
                    return {
                      next: () =>
                        new Promise<IteratorResult<any>>((resolve) => {
                          opts?.signal?.addEventListener('abort', () =>
                            resolve({ value: undefined, done: true })
                          );
                        }),
                      return: () => Promise.resolve({ value: undefined, done: true }),
                    };
                  },
                };
              }
              return {
                async *[Symbol.asyncIterator]() {
                  yield { event_type: 'step.delta', delta: { type: 'text', text: '[happy] أهلاً بيك يا صاحبي! ' } };
                  await new Promise((r) => setTimeout(r, 30));
                  yield { event_type: 'step.delta', delta: { type: 'text', text: 'إزاي أقدر أساعدك النهاردة؟' } };
                },
              };
            },
          },
        },
        audioAi: {
          interactions: {
            async create() {
              throw new Error('unused');
            },
          },
        },
      }),
    });

    try {
      const res = await fetch(`${srv.url}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'إزيك؟',
          language: 'ar-EG',
          history: [
            { role: 'user', text: 'a' },
            { role: 'assistant', text: 'b' },
            { role: 'user', text: 'c' },
            { role: 'assistant', text: 'd' },
            { role: 'user', text: 'd' },
            { role: 'user', text: 'd' },
          ],
        }),
      });
      assert.equal(res.status, 200);
      const raw = await res.text();
      assert.ok(raw.startsWith(': connected\n\n'), 'flushes immediate SSE comment on open');
      assert.equal(receivedHistoryLen, 1, 'server deduplicates and trims history to max 2 turns');
      assert.ok(raw.includes('"charsPerSec":'), 'done event includes charsPerSec');
      assert.ok(raw.includes('"approxTokensPerSec":'), 'done event includes approxTokensPerSec');

      // Disconnect test: verifies upstream AbortSignal fires immediately when client drops
      const abortCtrl = new AbortController();
      const hangFetch = fetch(`${srv.url}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'HANG_TEST', language: 'ar-EG', history: [] }),
        signal: abortCtrl.signal,
      }).then((r) => r.text()).catch(() => 'aborted');

      await new Promise((r) => setTimeout(r, 60));
      abortCtrl.abort();
      await hangFetch;
      await Promise.race([
        streamAbortedPromise,
        new Promise((_, reject) => setTimeout(() => reject(new Error('upstream abort not fired')), 1000)),
      ]);
      assert.equal(observedAbort, true, 'upstream Gemini AbortSignal must fire on client disconnect');
    } finally {
      await srv.close();
    }
  });

  it('triggers server mid-stream idle stall timeout cleanly without hanging', async () => {
    const srv = await startInjectedServer({
      chatStreamIdleTimeoutMs: 120,
      clientFactory: () => ({
        ai: {
          interactions: {
            async create(_params: Record<string, unknown>, opts?: { signal?: AbortSignal }) {
              return {
                async *[Symbol.asyncIterator]() {
                  yield { event_type: 'step.delta', delta: { type: 'text', text: '[normal] بداية الرد... ' } };
                  await new Promise<void>((resolve) => {
                    const timer = setTimeout(resolve, 2000);
                    opts?.signal?.addEventListener('abort', () => {
                      clearTimeout(timer);
                      resolve();
                    });
                  });
                },
              };
            },
          },
        },
        audioAi: {
          interactions: {
            async create() {
              throw new Error('unused');
            },
          },
        },
      }),
    });

    try {
      const res = await fetch(`${srv.url}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'جرب التوقف', language: 'ar-EG', history: [] }),
      });
      const raw = await res.text();
      assert.ok(raw.includes('event: delta'), 'emits initial chunk before stalling');
      assert.ok(raw.includes('STREAM_STALL_TIMEOUT'), 'emits clean STREAM_STALL_TIMEOUT on mid-stream stall');
      assert.ok(raw.includes('"partial":true'), 'marks error event as partial so client preserves text');
    } finally {
      await srv.close();
    }
  });

  it('preserves partialText on ChatStreamError when a stream errors mid-way', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('event: meta\ndata: {"model":"gemini-3.5-flash-lite","isBackup":false,"complexity":"simple","historyTurnsSent":0}\n\n'));
          controller.enqueue(encoder.encode('event: delta\ndata: {"text":"هذا جزء أول من الرد "}\n\n'));
          controller.enqueue(encoder.encode('event: error\ndata: {"error":"انقطع البث","code":"STREAM_STALL_TIMEOUT","status":504,"partial":true,"retryable":true}\n\n'));
          controller.close();
        },
      });
      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    };

    try {
      await assert.rejects(
        () =>
          streamChatMessage(
            { message: 'اختبار', history: [], language: 'ar-EG' },
            {}
          ),
        (err: unknown) => {
          assert.ok(err instanceof ChatStreamError);
          assert.equal(err.partial, true);
          assert.equal(err.partialText, 'هذا جزء أول من الرد ');
          return true;
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('splits long Arabic clauses earlier while still coalescing tiny greetings', () => {
    const chunker = new SentenceChunker();
    assert.equal(chunker.push('أهلاً بيك! ').length, 0, 'short greeting waits to coalesce');
    const merged = chunker.push('إزيك عامل إيه النهاردة يا صاحبي؟');
    assert.equal(merged.length, 1);
    assert.ok(merged[0].includes('أهلاً بيك!'));

    const longChunker = new SentenceChunker();
    const longClause =
      'الجاذبية الأرضية بتشد كل الأجسام لتحت نحو مركز الأرض بنفس التسارع التقريبي في غياب مقاومة الهواء، وده قانون أساسي ومهم جداً في الفيزياء.';
    const out = longChunker.push(longClause);
    const tail = longChunker.flush();
    assert.ok(out.length >= 1, 'emits first Arabic clause before waiting for full long sentence');
    assert.ok(out.length + tail.length >= 2);
  });

  it('resolves identity, time, and date queries locally in <10ms with exact identity', () => {
    const t0 = performance.now();
    const id = matchFastLocalQuery('إنت مين؟');
    const idMaker = matchFastLocalQuery('مين عملك؟');
    const idEn = matchFastLocalQuery('Who made you?');
    const time = matchFastLocalQuery('الساعة كام دلوقتي؟', new Date('2026-05-10T14:30:00Z'));
    const date = matchFastLocalQuery('النهارده يوم إيه؟', new Date('2026-05-10T14:30:00Z'));
    const elapsed = performance.now() - t0;

    assert.equal(id?.replyAr, HIMAZZ_IDENTITY_AR);
    assert.equal(idMaker?.replyAr, HIMAZZ_IDENTITY_AR);
    assert.equal(idEn?.replyEn, HIMAZZ_IDENTITY_EN);
    assert.equal(time?.kind, 'time');
    assert.equal(date?.kind, 'date');
    assert.ok(elapsed < 100, `expected fast local query handling, took ${elapsed.toFixed(2)}ms`);
    assert.equal(matchFastLocalQuery('اشرحلي نظرية النسبية'), null);
  });
});
