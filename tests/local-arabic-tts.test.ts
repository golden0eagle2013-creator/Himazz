import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LocalArabicTtsEngine,
  prepareTextForKareem,
} from '../src/lib/localArabicTts';
import type { ActiveVoiceReport } from '../src/lib/speechPrep';
import { HimazzTtsEngine, type SentenceSpeechResult } from '../src/lib/tts';

test('prepareTextForKareem normalizes tech terms, tatweel, emojis, digits, and units cleanly', () => {
  const input = 'أهلاً بيك في هيمـاز HIMAZZ 😊 السرعة ٩٥% ودرجة الحرارة 30°C عبر API و ONNX';
  const out = prepareTextForKareem(input);
  assert.equal(out.includes('\u0640'), false);
  assert.equal(out.includes('😊'), false);
  assert.ok(out.includes('هيماز'));
  assert.ok(out.includes('95 في المئة'));
  assert.ok(out.includes('30 درجة مئوية'));
  assert.ok(out.includes('إيه بي آي'));
  assert.ok(out.includes('أونيكس'));
});

test('LocalArabicTtsEngine reports honest ar-JO non-Egyptian metadata and license info', () => {
  const engine = new LocalArabicTtsEngine();
  const status = engine.getStatus();
  assert.equal(status.dialect, 'ar-JO');
  assert.equal(status.isGenuineEgyptian, false);
  assert.equal(status.sampleRate, 22050);
  assert.ok(status.modelName.includes('kareem'));
  assert.ok(status.license.includes('MIT'));
  assert.ok(status.license.includes('GPL-3.0'));
});

test('HimazzTtsEngine routes Arabic through bundled local Kareem ONNX with ZERO cloud fetch and drives AudioContext lip-sync', async () => {
  const originalWindow = (globalThis as Record<string, unknown>).window;
  const originalFetch = globalThis.fetch;

  let fetchCalls = 0;
  let synthCalls = 0;
  let lastSpeed: number | undefined;
  let copyToChannelCalled = false;
  let startedAudioSource = false;

  globalThis.fetch = (async () => {
    fetchCalls++;
    throw new Error('Cloud fetch must NOT be called when local Kareem ONNX is active!');
  }) as typeof fetch;

  (globalThis as Record<string, unknown>).window = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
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
      public createBuffer(_ch: number, len: number, sr: number) {
        return {
          duration: len / sr,
          copyToChannel: () => {
            copyToChannelCalled = true;
          },
        };
      }
      public createBufferSource() {
        const src = {
          buffer: null,
          onended: null as (() => void) | null,
          connect: () => undefined,
          disconnect: () => undefined,
          stop: () => undefined,
          start: () => {
            startedAudioSource = true;
            setTimeout(() => src.onended?.(), 5);
          },
        };
        return src;
      }
    },
  };

  try {
    const engine = new HimazzTtsEngine({
      localArabicSynth: {
        isSupported: () => true,
        async synthesize(_text, opts) {
          synthCalls++;
          lastSpeed = opts?.speed;
          return {
            audio: new Float32Array([0.1, -0.2, 0.3, -0.1]),
            sampleRate: 22050,
            synthMs: 42,
            rtf: 0.41,
          };
        },
      },
    });

    let report: ActiveVoiceReport | null = null;
    let sentenceResult: SentenceSpeechResult | null = null;

    await new Promise<void>((resolve) => {
      engine.speak({
        text: 'أهلاً بيك يا صاحبي!',
        language: 'ar-EG',
        voice: 'Kore',
        voiceMode: 'local-first',
        useLocalOnnxArabic: true,
        expression: 'happy',
        onVoiceReport: (r) => {
          report = r;
        },
        onSentenceResult: (r) => {
          sentenceResult = r;
        },
        onEnd: () => resolve(),
      });
    });

    assert.equal(fetchCalls, 0, 'Must make ZERO cloud TTS requests');
    assert.equal(synthCalls, 1);
    assert.equal(lastSpeed, 1.05, 'Happy expression should use gentle upbeat speed');
    assert.equal(copyToChannelCalled, true);
    assert.equal(startedAudioSource, true);

    const finalReport = report as ActiveVoiceReport | null;
    assert.ok(finalReport);
    assert.equal(finalReport.engine, 'local-onnx-kareem');
    assert.equal(finalReport.activeOrigin, 'local');
    assert.equal(finalReport.language, 'ar-JO');
    assert.equal(finalReport.isGenuineEgyptian, false);
    assert.equal(finalReport.status, 'spoken');

    const finalSentence = sentenceResult as SentenceSpeechResult | null;
    assert.ok(finalSentence);
    assert.equal(finalSentence.engine, 'local-onnx-kareem');
    assert.equal(finalSentence.status, 'spoken');
    assert.ok(finalSentence.note.includes('RTF 0.41'));
  } finally {
    globalThis.fetch = originalFetch;
    (globalThis as Record<string, unknown>).window = originalWindow;
  }
});

test('HimazzTtsEngine never calls cloud Gemini or en-US browser voice if local Kareem throws', async () => {
  const originalWindow = (globalThis as Record<string, unknown>).window;
  const originalFetch = globalThis.fetch;

  let fetchCalls = 0;
  let englishSpokeCount = 0;
  let notice: string | null = null;

  globalThis.fetch = (async () => {
    fetchCalls++;
    throw new Error('Cloud fetch must NOT be called when Kareem fails in local-first mode');
  }) as typeof fetch;

  (globalThis as Record<string, unknown>).window = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    speechSynthesis: {
      getVoices: () => [
        { voiceURI: 'david', name: 'Microsoft David', lang: 'en-US', localService: true },
      ],
      speak: () => {
        englishSpokeCount++;
      },
      cancel: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      paused: false,
      resume: () => undefined,
    },
    SpeechSynthesisUtterance: class {
      text: string;
      lang = '';
      constructor(t: string) {
        this.text = t;
      }
    },
  };

  try {
    const engine = new HimazzTtsEngine({
      localArabicSynth: {
        isSupported: () => true,
        async synthesize() {
          throw new Error('WASM load failure');
        },
      },
    });

    await new Promise<void>((resolve) => {
      engine.speak({
        text: 'إزيك يا صديقي؟',
        language: 'ar-EG',
        voice: 'Kore',
        voiceMode: 'local-first',
        useLocalOnnxArabic: true,
        expression: 'normal',
        onFallbackNotice: (n) => {
          notice = n;
        },
        onEnd: () => resolve(),
      });
    });

    assert.equal(fetchCalls, 0);
    assert.equal(englishSpokeCount, 0);
    assert.ok(notice && String(notice).includes('Kareem'));
  } finally {
    globalThis.fetch = originalFetch;
    (globalThis as Record<string, unknown>).window = originalWindow;
  }
});

test('HimazzTtsEngine routes pure English sentences directly to local English voice without invoking Kareem', async () => {
  const originalWindow = (globalThis as Record<string, unknown>).window;
  const originalUtterance = (globalThis as Record<string, unknown>).SpeechSynthesisUtterance;
  let kareemCalls = 0;
  let englishSpokeText = '';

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

  (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = MockUtterance;
  (globalThis as Record<string, unknown>).window = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    SpeechSynthesisUtterance: MockUtterance,
    speechSynthesis: {
      getVoices: () => [
        { voiceURI: 'david', name: 'Microsoft David', lang: 'en-US', localService: true },
      ],
      speak: (u: MockUtterance) => {
        englishSpokeText = u.text;
        u.onstart?.();
        setTimeout(() => u.onend?.(), 5);
      },
      cancel: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      paused: false,
      resume: () => undefined,
    },
  };

  try {
    const engine = new HimazzTtsEngine({
      localArabicSynth: {
        isSupported: () => true,
        async synthesize() {
          kareemCalls++;
          return { audio: new Float32Array(0), sampleRate: 22050, synthMs: 0, rtf: 0 };
        },
      },
    });

    await new Promise<void>((resolve) => {
      engine.speak({
        text: 'Hello, this is a pure English sentence.',
        language: 'ar-EG',
        voice: 'Kore',
        voiceMode: 'local-first',
        useLocalOnnxArabic: true,
        expression: 'normal',
        onEnd: () => resolve(),
      });
    });

    assert.equal(kareemCalls, 0);
    assert.equal(englishSpokeText, 'Hello, this is a pure English sentence.');
  } finally {
    (globalThis as Record<string, unknown>).window = originalWindow;
    (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = originalUtterance;
  }
});

test('HimazzTtsEngine NEVER invokes Kareem when useLocalOnnxArabic is undefined or false', async () => {
  const originalWindow = (globalThis as Record<string, unknown>).window;
  const originalUtterance = (globalThis as Record<string, unknown>).SpeechSynthesisUtterance;
  let kareemCalls = 0;

  class MockUtterance {
    public text: string;
    public lang = '';
    public voice: unknown = null;
    public rate = 1;
    public pitch = 1;
    public onstart: (() => void) | null = null;
    public onend: (() => void) | null = null;
    public onerror: (() => void) | null = null;
    public onboundary: (() => void) | null = null;
    constructor(text: string) {
      this.text = text;
    }
  }

  (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = MockUtterance;
  (globalThis as Record<string, unknown>).window = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    SpeechSynthesisUtterance: MockUtterance,
    speechSynthesis: {
      getVoices: () => [
        { voiceURI: 'ar-eg-test', name: 'Shakir', lang: 'ar-EG', localService: true },
      ],
      speak: (u: MockUtterance) => {
        u.onstart?.();
        setTimeout(() => u.onend?.(), 5);
      },
      cancel: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      paused: false,
      resume: () => undefined,
    },
  };

  try {
    const engine = new HimazzTtsEngine({
      localArabicSynth: {
        isSupported: () => true,
        async synthesize() {
          kareemCalls++;
          return { audio: new Float32Array([0.1]), sampleRate: 22050, synthMs: 5, rtf: 0.2 };
        },
      },
    });

    for (const flag of [undefined, false] as const) {
      await new Promise<void>((resolve) => {
        engine.speak({
          text: 'إزيك عامل إيه؟',
          language: 'ar-EG',
          voice: 'Puck',
          voiceMode: 'local-first',
          useLocalOnnxArabic: flag,
          expression: 'normal',
          onEnd: () => resolve(),
        });
      });
    }

    assert.equal(kareemCalls, 0);
  } finally {
    (globalThis as Record<string, unknown>).window = originalWindow;
    (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = originalUtterance;
  }
});
