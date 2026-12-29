import { performance } from 'node:perf_hooks';

const BASE_URL = process.env.BENCH_URL || 'http://127.0.0.1:3000';
const LABEL = process.argv[2] || 'run';

// Realistic multi-turn Arabic conversation history (10 turns, ~160 chars each)
const SAMPLE_HISTORY = Array.from({ length: 10 }, (_, idx) => ({
  role: idx % 2 === 0 ? 'user' : 'assistant',
  text:
    idx % 2 === 0
      ? `سؤال سابق رقم ${idx + 1}: ممكن تكلمني شوية عن استخدامات التكنولوجيا في التعليم والمذاكرة اليومية؟`
      : `إجابة سابقة رقم ${idx + 1}: التكنولوجيا بتسهل المذاكرة جداً عن طريق التنظيم والملخصات السريعة والأمثلة العملية عشان المعلومة تثبت بسهولة.`,
}));

const PROMPTS = [
  {
    id: 'short',
    label: 'Short Arabic (greeting)',
    message: 'إزيك يا هيماز عامل إيه النهاردة؟',
  },
  {
    id: 'medium',
    label: 'Medium Arabic (educational)',
    message: 'اشرحلي ببساطة قانون نيوتن التاني مع مثال عملي من حياتنا اليومية',
  },
  {
    id: 'long',
    label: 'Long Arabic (structured explanation)',
    message:
      'اعمللي مقارنة تفصيلية ومنظمة خطوة بخطوة بين الذاكرة RAM ووحدة التخزين SSD من حيث السرعة والسعة وطريقة العمل وتأثير كل واحدة على أداء الكمبيوتر.',
  },
];

// Dynamically import current SentenceChunker and parseMarkdownBlocks via tsx when available
async function loadFrontendHelpers() {
  const [{ SentenceChunker }, { parseMarkdownBlocks }] = await Promise.all([
    import('../src/lib/sentenceQueue.ts'),
    import('../src/lib/sanitize.ts'),
  ]);
  return { SentenceChunker, parseMarkdownBlocks };
}

async function runSinglePrompt(prompt, helpers) {
  const cpuStart = process.cpuUsage();
  const memStart = process.memoryUsage().rss;
  const startedAt = performance.now();

  let httpHeadersMs = null;
  let metaMs = null;
  let expressionMs = null;
  let firstDeltaMs = null;
  let firstVisibleMs = null;
  let firstSentenceMs = null;
  let firstSentenceText = '';
  let deltaCount = 0;
  let parseCostMs = 0;
  let accumulated = '';
  let model = '';
  let historyTurnsSent = null;
  let status = 200;
  let errorText = null;

  const chunker = new helpers.SentenceChunker();

  const res = await fetch(`${BASE_URL}/api/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: prompt.message,
      history: SAMPLE_HISTORY,
      language: 'ar-EG',
    }),
  });
  httpHeadersMs = Math.round(performance.now() - startedAt);
  status = res.status;

  if (!res.ok || !res.body) {
    errorText = await res.text().catch(() => `HTTP ${res.status}`);
    return { id: prompt.id, status, error: errorText.slice(0, 180) };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';

  const handleBlock = (block) => {
    const lines = block.split('\n');
    let ev = 'message';
    const dataLines = [];
    for (const l of lines) {
      if (l.startsWith('event:')) ev = l.slice(6).trim();
      else if (l.startsWith('data:')) dataLines.push(l.slice(5).trim());
    }
    if (!dataLines.length) return;
    let payload;
    try {
      payload = JSON.parse(dataLines.join('\n'));
    } catch {
      return;
    }
    const elapsed = Math.round(performance.now() - startedAt);
    if (ev === 'meta') {
      metaMs = elapsed;
      if (typeof payload.model === 'string') model = payload.model;
      if (typeof payload.historyTurnsSent === 'number') historyTurnsSent = payload.historyTurnsSent;
    } else if (ev === 'expression') {
      expressionMs = elapsed;
    } else if (ev === 'delta' && typeof payload.text === 'string' && payload.text) {
      deltaCount++;
      if (firstDeltaMs === null) {
        firstDeltaMs = elapsed;
      }
      accumulated += payload.text;
      // Measure markdown parse cost (simulating per-delta vs batched render)
      const p0 = performance.now();
      helpers.parseMarkdownBlocks(accumulated);
      parseCostMs += performance.now() - p0;
      if (firstVisibleMs === null) {
        firstVisibleMs = Math.round(performance.now() - startedAt);
      }
      if (firstSentenceMs === null) {
        const sentences = chunker.push(payload.text);
        if (sentences.length > 0) {
          firstSentenceMs = Math.round(performance.now() - startedAt);
          firstSentenceText = sentences[0];
        }
      }
    } else if (ev === 'done') {
      if (typeof payload.model === 'string') model = payload.model;
      if (firstSentenceMs === null) {
        const tail = chunker.flush();
        if (tail.length > 0) {
          firstSentenceMs = Math.round(performance.now() - startedAt);
          firstSentenceText = tail[0];
        }
      }
    } else if (ev === 'error') {
      errorText = payload.error || payload.code || 'stream error';
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx = buf.indexOf('\n\n');
    while (idx !== -1) {
      const blk = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 2);
      if (blk) handleBlock(blk);
      idx = buf.indexOf('\n\n');
    }
  }
  if (buf.trim()) handleBlock(buf.trim());

  const totalMs = Math.round(performance.now() - startedAt);
  const cpuUsed = process.cpuUsage(cpuStart);
  const cpuMs = Math.round((cpuUsed.user + cpuUsed.system) / 1000);
  const memEnd = process.memoryUsage().rss;
  const replyChars = accumulated.length;
  // Approximate Arabic/mixed tokens (~3.6 chars/token heuristic — explicitly labeled approx!)
  const approxTokens = Math.max(1, Math.round(replyChars / 3.6));
  const streamWindowSec = Math.max(0.05, (totalMs - (firstDeltaMs ?? totalMs)) / 1000);
  const charsPerSec = Math.round(replyChars / (totalMs / 1000));
  const approxTokensPerSec = +(approxTokens / streamWindowSec).toFixed(1);

  return {
    id: prompt.id,
    label: prompt.label,
    status,
    model,
    historyTurnsSent,
    httpHeadersMs,
    metaMs,
    expressionMs,
    firstDeltaMs,
    firstVisibleMs,
    firstSentenceMs,
    totalMs,
    deltaCount,
    replyChars,
    approxTokens,
    charsPerSec,
    approxTokensPerSec,
    parseCostMs: +parseCostMs.toFixed(2),
    firstSentenceChars: firstSentenceText.length,
    cpuMs,
    rssMb: +(memEnd / (1024 * 1024)).toFixed(1),
    rssDeltaMb: +((memEnd - memStart) / (1024 * 1024)).toFixed(2),
    error: errorText,
  };
}

async function main() {
  const helpers = await loadFrontendHelpers();
  const health = await fetch(`${BASE_URL}/api/health`).then((r) => r.json()).catch(() => null);
  console.log(`\n=== HIMAZZ Pipeline Benchmark [${LABEL}] ===`);
  console.log(`Server: ${BASE_URL} | Chat Model: ${health?.chatModel ?? 'unknown'} | Gemini Configured: ${health?.geminiConfigured}`);

  const results = [];
  for (const p of PROMPTS) {
    const r = await runSinglePrompt(p, helpers);
    results.push(r);
    console.log(JSON.stringify(r));
  }

  // Also benchmark synthetic deterministic fast-path & SentenceChunker/Markdown CPU cost
  const longSample =
    'الفرق الأساسي بين **RAM** و **SSD** مهم جداً، عشان تفهم أداء جهازك بوضوح.\n' +
    '1. الرام (RAM) ذاكرة سريعة جداً ومؤقتة، بتخزن البيانات اللي البرامج شغالة عليها دلوقتي.\n' +
    '2. التخزين (SSD) أبطأ شوية من الرام لكنه دائم، وبيحفظ نظام التشغيل وملفاتك حتى بعد إطفاء الجهاز.\n' +
    'لو عندك رام قليلة الجهاز بيهنج مع فتح برامج كتير، ولو عندك SSD سريع الجهاز بيفتح في ثوانٍ.';

  const mdT0 = performance.now();
  const iters = 200;
  for (let i = 0; i < iters; i++) {
    helpers.parseMarkdownBlocks(longSample.slice(0, Math.max(10, Math.floor(((i + 1) / iters) * longSample.length))));
  }
  const mdMs = +(performance.now() - mdT0).toFixed(2);
  console.log(JSON.stringify({ syntheticMarkdown200IncrementalParsesMs: mdMs }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
