import { performance } from 'node:perf_hooks';
import { SentenceChunker } from '../src/lib/sentenceQueue.ts';
import { prepareTextForSpeech } from '../src/lib/speechPrep.ts';
import { HimazzVoiceEngine } from '../src/lib/voice.ts';

function installMockBrowser() {
  const instances: any[] = [];
  class MockSpeechRecognition extends EventTarget {
    lang = 'ar-EG';
    continuous = true;
    interimResults = true;
    maxAlternatives = 1;
    onstart: (() => void) | null = null;
    onend: (() => void) | null = null;
    onerror: ((e: any) => void) | null = null;
    onresult: ((e: any) => void) | null = null;
    constructor() {
      super();
      instances.push(this);
    }
    start() {
      this.onstart?.();
    }
    stop() {
      this.onend?.();
    }
    abort() {}
  }

  const mockTrack = {
    enabled: true,
    readyState: 'live',
    onended: null,
    onmute: null,
    onunmute: null,
    stop() {
      this.readyState = 'ended';
    },
  };

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: async () => ({
          active: true,
          getAudioTracks: () => [mockTrack],
          getTracks: () => [mockTrack],
        }),
      },
    },
  });

  (globalThis as Record<string, unknown>).window = {
    SpeechRecognition: MockSpeechRecognition,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    AudioContext: class MockAudioContext {
      state = 'running';
      onstatechange = null;
      async resume() {
        this.state = 'running';
      }
      async close() {
        this.state = 'closed';
      }
      createMediaStreamSource() {
        return { connect() {} };
      }
      createAnalyser() {
        return {
          fftSize: 512,
          smoothingTimeConstant: 0.65,
          frequencyBinCount: 16,
          getByteTimeDomainData(a: Uint8Array) {
            a.fill(128);
          },
        };
      }
    },
  };

  return { instances };
}

async function benchMic() {
  const { instances } = installMockBrowser();
  let finalResolve: ((v: number) => void) | null = null;
  let restartResolve: ((v: number) => void) | null = null;
  let eosStart = 0;
  let restartStart = 0;

  const engine = new HimazzVoiceEngine(
    {
      onInterim() {},
      onFinal() {
        finalResolve?.(Math.round(performance.now() - eosStart));
        finalResolve = null;
      },
      onMicLevel() {},
      onListeningChange(active) {
        if (active && restartStart > 0 && restartResolve) {
          restartResolve(Math.round(performance.now() - restartStart));
          restartResolve = null;
        }
      },
      onError() {},
    },
    {
      language: 'ar-EG',
      continuous: true,
      vadSensitivity: 0.5,
      getIsAssistantSpeaking: () => false,
      bargeInEnabled: () => false,
    }
  );

  const startT0 = performance.now();
  await engine.start();
  const micStartMs = Number((performance.now() - startT0).toFixed(2));

  // Measure end-of-speech silence timer latency on punctuated Egyptian question
  const eosPromise = new Promise<number>((r) => {
    finalResolve = r;
  });
  eosStart = performance.now();
  instances[0].onresult?.({
    resultIndex: 0,
    results: {
      length: 1,
      0: { isFinal: false, length: 1, 0: { transcript: 'إزيك عامل إيه النهارده؟', confidence: 0.9 } },
    },
  });
  const eosPunctuatedMs = await eosPromise;

  // Measure clean recognition-ended restart latency
  const restartPromise = new Promise<number>((r) => {
    restartResolve = r;
  });
  restartStart = performance.now();
  instances[0].onend?.();
  const cleanRestartMs = await restartPromise;

  engine.stop();
  return { micStartMs, eosPunctuatedMs, cleanRestartMs };
}

function benchChunker() {
  const sample =
    'إزيك؟ عامل إيه النهارده؟ بص، أنا موجود معاك، وخلّينا ناخد الموضوع واحدة واحدة، من غير استعجال. ولو في حاجة مش واضحة، هشرحها لك بهدوء.';
  const chunker = new SentenceChunker();
  let charsToFirstEmit = -1;
  let totalChars = 0;
  let firstChunk = '';

  const t0 = performance.now();
  // Simulate streaming 8-char chunks
  for (let i = 0; i < sample.length; i += 8) {
    const piece = sample.slice(i, i + 8);
    totalChars += piece.length;
    const out = chunker.push(piece);
    if (charsToFirstEmit === -1 && out.length > 0) {
      charsToFirstEmit = totalChars;
      firstChunk = out[0];
    }
  }
  const rest = chunker.flush();
  const chunkerMs = Number((performance.now() - t0).toFixed(3));

  // Run-on Egyptian Arabic clause without hard punctuation until end
  const runOn =
    'الموضوع بسيط جداً ومش محتاج أي استعجال، خليك هادي وركز معايا في أول خطوة، وبعدها هنمشي سوا واحدة واحدة لحد ما تفهم كل حاجة تماماً.';
  const c2 = new SentenceChunker();
  let runOnCharsToFirstEmit = -1;
  let runOnTotal = 0;
  for (let i = 0; i < runOn.length; i += 8) {
    const piece = runOn.slice(i, i + 8);
    runOnTotal += piece.length;
    const out = c2.push(piece);
    if (runOnCharsToFirstEmit === -1 && out.length > 0) {
      runOnCharsToFirstEmit = runOnTotal;
    }
  }

  // Stress speech prep (1000 iterations)
  const p0 = performance.now();
  let prepared = '';
  for (let i = 0; i < 1000; i++) {
    prepared = prepareTextForSpeech(sample, 'ar-EG');
  }
  const prep1000Ms = Number((performance.now() - p0).toFixed(2));

  return {
    charsToFirstEmit,
    firstChunk,
    runOnCharsToFirstEmit,
    chunkerMs,
    prep1000Ms,
    preparedPreview: prepared.slice(0, 60),
    tailCount: rest.length,
  };
}

async function main() {
  const memStart = process.memoryUsage();
  const cpuStart = process.cpuUsage();
  const mic = await benchMic();
  const chunker = benchChunker();
  const cpuDelta = process.cpuUsage(cpuStart);
  const memEnd = process.memoryUsage();

  console.log(
    JSON.stringify(
      {
        mode: 'SIMULATED_LOCAL_HARNESS',
        mic,
        chunker,
        resources: {
          rssMB: Number((memEnd.rss / 1024 / 1024).toFixed(2)),
          rssDeltaMB: Number(((memEnd.rss - memStart.rss) / 1024 / 1024).toFixed(2)),
          cpuUserMs: Math.round(cpuDelta.user / 1000),
          cpuSystemMs: Math.round(cpuDelta.system / 1000),
        },
      },
      null,
      2
    )
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
