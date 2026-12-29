// Detailed cold vs warm live SSE latency benchmark for HIMAZZ
const BASE_URL = process.env.HIMAZZ_URL || 'http://127.0.0.1:3000';
const WARM_RUNS = Number(process.env.WARM_RUNS || 4);

const PROMPTS = [
  {
    id: 'short',
    message: 'إزيك؟ رد بجملة واحدة قصيرة بس.',
  },
  {
    id: 'medium',
    message: 'اشرحلي باختصار في 3 نقاط إزاي أنظم وقتي في المذاكرة.',
  },
  {
    id: 'long',
    message: 'اكتبلي خطة عملية واضحة من 5 خطوات لتعلم أساسيات البرمجة للمبتدئين بشكل هادي ومنظم.',
  },
];

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function summarize(values) {
  const clean = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!clean.length) return null;
  const sorted = [...clean].sort((a, b) => a - b);
  return {
    min: sorted[0],
    median: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    max: sorted[sorted.length - 1],
    mean: Math.round(clean.reduce((s, n) => s + n, 0) / clean.length),
  };
}

function hasFirstSentence(text) {
  return /[.!؟?!\n]/.test(text) && text.trim().length >= 16;
}

async function runOnce(prompt) {
  const started = performance.now();
  let ttftMs = null;
  let firstSentenceMs = null;
  let model = null;
  let text = '';
  let error = null;

  const res = await fetch(`${BASE_URL}/api/chat/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      message: prompt.message,
      language: 'ar-EG',
      history: [],
    }),
  });

  if (!res.ok || !res.body) {
    return {
      ok: false,
      status: res.status,
      error: `HTTP ${res.status}`,
      ttftMs: null,
      firstSentenceMs: null,
      totalMs: Math.round(performance.now() - started),
      chars: 0,
      model: null,
    };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() || '';
    for (const part of parts) {
      let evName = 'message';
      let dataStr = '';
      for (const line of part.split('\n')) {
        if (line.startsWith('event:')) evName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
      }
      if (!dataStr) continue;
      let payload;
      try {
        payload = JSON.parse(dataStr);
      } catch {
        continue;
      }
      if (evName === 'meta' && payload.model) {
        model = payload.model;
      } else if (evName === 'delta' && typeof payload.text === 'string' && payload.text.length > 0) {
        if (ttftMs === null) ttftMs = Math.round(performance.now() - started);
        text += payload.text;
        if (firstSentenceMs === null && hasFirstSentence(text)) {
          firstSentenceMs = Math.round(performance.now() - started);
        }
      } else if (evName === 'done') {
        if (payload.model) model = payload.model;
      } else if (evName === 'error') {
        error = payload.message || payload.error || 'stream error';
      }
    }
  }

  const totalMs = Math.round(performance.now() - started);
  return {
    ok: !error && text.length > 0,
    error,
    model,
    ttftMs,
    firstSentenceMs: firstSentenceMs ?? totalMs,
    totalMs,
    chars: text.length,
    sampleStart: text.slice(0, 72).replace(/\s+/g, ' ').trim(),
  };
}

async function main() {
  const results = {};
  const memStart = process.memoryUsage();
  const cpuStart = process.cpuUsage();

  for (const prompt of PROMPTS) {
    const cold = await runOnce(prompt);
    const warm = [];
    for (let i = 0; i < WARM_RUNS; i++) {
      warm.push(await runOnce(prompt));
    }
    const warmOk = warm.filter((r) => r.ok);
    results[prompt.id] = {
      cold,
      warmRuns: warm,
      warmSummary: {
        okCount: `${warmOk.length}/${warm.length}`,
        ttftMs: summarize(warmOk.map((r) => r.ttftMs)),
        firstSentenceMs: summarize(warmOk.map((r) => r.firstSentenceMs)),
        totalMs: summarize(warmOk.map((r) => r.totalMs)),
        chars: summarize(warmOk.map((r) => r.chars)),
      },
    };
  }

  const cpuDelta = process.cpuUsage(cpuStart);
  const memEnd = process.memoryUsage();
  console.log(
    JSON.stringify(
      {
        baseUrl: BASE_URL,
        warmRunsPerPrompt: WARM_RUNS,
        clientBenchResources: {
          rssDeltaMB: Number(((memEnd.rss - memStart.rss) / 1024 / 1024).toFixed(2)),
          cpuUserMs: Math.round(cpuDelta.user / 1000),
          cpuSystemMs: Math.round(cpuDelta.system / 1000),
        },
        results,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
