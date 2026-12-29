import assert from 'node:assert/strict';
import test from 'node:test';
import { HimazzTtsEngine } from '../src/lib/tts';
import { HimazzVoiceEngine } from '../src/lib/voice';

function createMockSpeechRecognitionClass() {
  const instances: Array<{
    lang: string;
    continuous: boolean;
    interimResults: boolean;
    maxAlternatives: number;
    started: boolean;
    aborted: boolean;
    onstart: (() => void) | null;
    onend: (() => void) | null;
    onerror: ((ev: { error: string }) => void) | null;
    onresult: ((ev: unknown) => void) | null;
    start(): void;
    stop(): void;
    abort(): void;
  }> = [];

  class MockSpeechRecognition extends EventTarget {
    public lang = 'ar-EG';
    public continuous = true;
    public interimResults = true;
    public maxAlternatives = 1;
    public started = false;
    public aborted = false;
    public onstart: (() => void) | null = null;
    public onend: (() => void) | null = null;
    public onerror: ((ev: { error: string }) => void) | null = null;
    public onresult: ((ev: unknown) => void) | null = null;
    constructor() {
      super();
      instances.push(this);
    }
    start() {
      this.started = true;
      this.onstart?.();
    }
    stop() {
      this.onend?.();
    }
    abort() {
      this.aborted = true;
    }
  }

  return { MockSpeechRecognition, instances };
}

function setupMockMicWindow(SpeechRecognitionCtor: unknown) {
  const originalWindow = (globalThis as Record<string, unknown>).window;
  const originalNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  const mockTrack = {
    enabled: true,
    readyState: 'live',
    onended: null,
    onmute: null,
    onunmute: null,
    stop: () => {
      mockTrack.readyState = 'ended';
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
    SpeechRecognition: SpeechRecognitionCtor,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    AudioContext: class MockAudioContext {
      public state = 'running';
      public onstatechange: (() => void) | null = null;
      public resume = async () => {
        this.state = 'running';
      };
      public close = async () => {
        this.state = 'closed';
      };
      public createMediaStreamSource() {
        return { connect: () => undefined };
      }
      public createAnalyser() {
        return {
          fftSize: 512,
          smoothingTimeConstant: 0.65,
          frequencyBinCount: 16,
          getByteTimeDomainData: (arr: Uint8Array) => arr.fill(128),
        };
      }
    },
  };

  return {
    restore: () => {
      (globalThis as Record<string, unknown>).window = originalWindow;
      if (originalNavigatorDesc) {
        Object.defineProperty(globalThis, 'navigator', originalNavigatorDesc);
      } else {
        delete (globalThis as Record<string, unknown>).navigator;
      }
    },
    mockTrack,
  };
}

test('HimazzVoiceEngine.stop() clears pending interim without firing a surprise onFinal AI request', async () => {
  const { MockSpeechRecognition, instances } = createMockSpeechRecognitionClass();
  const env = setupMockMicWindow(MockSpeechRecognition);
  const finals: string[] = [];
  const interims: string[] = [];

  try {
    const engine = new HimazzVoiceEngine(
      {
        onInterim: (t) => interims.push(t),
        onFinal: (t) => finals.push(t),
        onMicLevel: () => undefined,
        onListeningChange: () => undefined,
        onError: () => undefined,
      },
      {
        language: 'ar-EG',
        continuous: true,
        vadSensitivity: 0.5,
        getIsAssistantSpeaking: () => false,
        bargeInEnabled: () => false,
      }
    );

    await engine.start();
    const rec = instances[0];
    assert.ok(rec);
    rec.onresult?.({
      resultIndex: 0,
      results: {
        length: 1,
        0: { isFinal: false, length: 1, 0: { transcript: 'نص غير مكتمل', confidence: 0.8 } },
      },
    });
    engine.stop();
    assert.deepEqual(finals, []);
    assert.equal(interims[interims.length - 1], '');
  } finally {
    env.restore();
  }
});

test('HimazzVoiceEngine deduplicates identical final transcripts fired within 1600ms', async () => {
  const { MockSpeechRecognition, instances } = createMockSpeechRecognitionClass();
  const env = setupMockMicWindow(MockSpeechRecognition);
  const finals: string[] = [];

  try {
    const engine = new HimazzVoiceEngine(
      {
        onInterim: () => undefined,
        onFinal: (t) => finals.push(t),
        onMicLevel: () => undefined,
        onListeningChange: () => undefined,
        onError: () => undefined,
      },
      {
        language: 'ar-EG',
        continuous: true,
        vadSensitivity: 0.5,
        getIsAssistantSpeaking: () => false,
        bargeInEnabled: () => false,
      }
    );

    await engine.start();
    const rec = instances[0];
    const event = {
      resultIndex: 0,
      results: {
        length: 1,
        0: { isFinal: true, length: 1, 0: { transcript: 'إزيك يا هيماز', confidence: 0.9 } },
      },
    };
    rec.onresult?.(event);
    rec.onresult?.(event);
    assert.deepEqual(finals, ['إزيك يا هيماز']);
    engine.stop();
  } finally {
    env.restore();
  }
});

test('HimazzVoiceEngine pauses auto-recovery loop on network error instead of flickering', async () => {
  const { MockSpeechRecognition, instances } = createMockSpeechRecognitionClass();
  const env = setupMockMicWindow(MockSpeechRecognition);
  const errors: string[] = [];
  const listeningStates: boolean[] = [];

  try {
    const engine = new HimazzVoiceEngine(
      {
        onInterim: () => undefined,
        onFinal: () => undefined,
        onMicLevel: () => undefined,
        onListeningChange: (active) => listeningStates.push(active),
        onError: (_msg, code) => errors.push(code),
      },
      {
        language: 'ar-EG',
        continuous: true,
        vadSensitivity: 0.5,
        getIsAssistantSpeaking: () => false,
        bargeInEnabled: () => false,
      }
    );

    await engine.start();
    const rec = instances[0];
    rec.onerror?.({ error: 'network' });
    rec.onend?.();
    await new Promise((r) => setTimeout(r, 750));

    assert.deepEqual(errors, ['network']);
    assert.equal(instances.length, 1, 'Should NOT spawn restart loop after network error');
    assert.equal(listeningStates[listeningStates.length - 1], false);
    engine.stop();
  } finally {
    env.restore();
  }
});

test('HimazzTtsEngine never falls back to Kareem on cloud TTS 429 error', async () => {
  const originalWindow = (globalThis as Record<string, unknown>).window;
  const originalFetch = globalThis.fetch;
  let kareemCalls = 0;

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        error: 'quota exhausted',
        code: 'TTS_DAILY_QUOTA',
        retryAfterSec: 3600,
      }),
      { status: 429, headers: { 'content-type': 'application/json' } }
    )) as typeof fetch;

  (globalThis as Record<string, unknown>).window = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    speechSynthesis: {
      getVoices: () => [],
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

    await new Promise<void>((resolve) => {
      engine.speak({
        text: 'اختبار التحويل بدون كريم',
        language: 'ar-EG',
        voice: 'Puck',
        voiceMode: 'cloud-optional',
        useLocalOnnxArabic: false,
        expression: 'normal',
        onEnd: () => resolve(),
      });
    });

    assert.equal(kareemCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    (globalThis as Record<string, unknown>).window = originalWindow;
  }
});

test('HimazzTtsEngine browser speech decays lip-sync level on gaps after onboundary and resets to 0 on end', async () => {
  const originalWindow = (globalThis as Record<string, unknown>).window;
  const originalUtterance = (globalThis as Record<string, unknown>).SpeechSynthesisUtterance;
  const levels: number[] = [];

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
        u.onboundary?.();
        setTimeout(() => u.onend?.(), 320);
      },
      cancel: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      paused: false,
      resume: () => undefined,
    },
  };

  try {
    const engine = new HimazzTtsEngine();
    await new Promise<void>((resolve) => {
      engine.speak({
        text: 'أهلاً بيك',
        language: 'ar-EG',
        voice: 'Puck',
        voiceMode: 'local-only',
        useLocalOnnxArabic: false,
        expression: 'normal',
        onLevel: (lvl) => levels.push(lvl),
        onEnd: () => resolve(),
      });
    });

    assert.ok(levels.length >= 2, 'Expected multiple lip-sync level updates');
    assert.ok(levels[0] > 0.3, `Expected initial boundary spike, got ${levels[0]}`);
    const beforeEnd = levels[levels.length - 2];
    assert.ok(beforeEnd < levels[0], `Expected decay during silence gap (${beforeEnd} < ${levels[0]})`);
    assert.equal(levels[levels.length - 1], 0, 'Expected final level to reset immediately to 0');
  } finally {
    (globalThis as Record<string, unknown>).window = originalWindow;
    (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = originalUtterance;
  }
});
