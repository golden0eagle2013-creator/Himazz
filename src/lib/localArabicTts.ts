import { stripControlChars } from './sanitize';

export interface LocalArabicVoiceStatus {
  state: 'idle' | 'loading' | 'ready' | 'error';
  progressPct: number;
  stage: string;
  error: string | null;
  sampleRate: number;
  modelName: string;
  dialect: 'ar-JO';
  isGenuineEgyptian: false;
  license: string;
  modelSizeLabel: string;
}

export interface LocalSynthesisResult {
  audio: Float32Array;
  sampleRate: number;
  words: Array<{ text: string; start: number; end: number }>;
  synthMs: number;
  rtf: number;
}

const CACHE_NAME = 'himazz-kareem-v1';

// Light pronunciation fixes for Kareem (ar_JO + libtashkeel) so common Egyptian & tech words read cleanly
// without claiming the voice itself is Egyptian Arabic.
const KAREEM_PREP_RULES: ReadonlyArray<[RegExp, string]> = [
  [/\u0640+/g, ''],
  [/\bHIMAZZ\b/gi, 'هيماز'],
  [/\bAI\b/g, 'إيه آي'],
  [/\bAPI\b/g, 'إيه بي آي'],
  [/\bTTS\b/g, 'تي تي إس'],
  [/\bSTT\b/g, 'إس تي تي'],
  [/\bONNX\b/gi, 'أونيكس'],
  [/\bPWA\b/g, 'بي دبليو إيه'],
  [/\bOLED\b/g, 'أوليد'],
  [/\bWi-?Fi\b/gi, 'واي فاي'],
  [/\bBluetooth\b/gi, 'بلوتوث'],
  [/\bJavaScript\b/gi, 'جافاسكريبت'],
  [/\bTypeScript\b/gi, 'تايبسكريبت'],
  [/\bPython\b/gi, 'بايثون'],
  [/\bGoogle\b/gi, 'جوجل'],
  [/\bChrome\b/gi, 'كروم'],
  [/\bAndroid\b/gi, 'أندرويد'],
  // Normalize percentages & scientific symbols for clearer reading
  [/(\d+)\s*%/g, '$1 في المئة'],
  [/°\s*C\b/gi, ' درجة مئوية'],
  [/\bH2O\b/g, 'إتش تو أو'],
  [/\bCO2\b/g, 'سي أو تو'],
];

export function prepareTextForKareem(rawText: string): string {
  let text = stripControlChars(rawText)
    .replace(/```[\s\S]*?```/g, ' يوجد كود برمجي على الشاشة. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#*_~>]/g, '')
    // Strip emojis which espeak-ng may skip or pronounce oddly
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
    // Normalize Eastern Arabic/Persian digits before unit/percentage rules
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));

  for (const [pattern, replacement] of KAREEM_PREP_RULES) {
    text = text.replace(pattern, replacement);
  }

  return text.replace(/\s+/g, ' ').trim();
}

export class LocalArabicTtsEngine {
  private worker: Worker | null = null;
  private loadPromise: Promise<boolean> | null = null;
  private requestQueue: Promise<unknown> = Promise.resolve();
  private listeners = new Set<(status: LocalArabicVoiceStatus) => void>();

  private status: LocalArabicVoiceStatus = {
    state: 'idle',
    progressPct: 0,
    stage: 'idle',
    error: null,
    sampleRate: 22050,
    modelName: 'Kareem (Piper ar_JO-kareem-medium ONNX fp16)',
    dialect: 'ar-JO',
    isGenuineEgyptian: false,
    license: 'MIT (weights/tashkeel) · GPL-3.0 (espeak-ng/G2P)',
    modelSizeLabel: '~36 MB model + ~17 MB WASM',
  };

  public getStatus(): LocalArabicVoiceStatus {
    return { ...this.status };
  }

  public isReady(): boolean {
    return this.status.state === 'ready' && this.worker !== null;
  }

  public isSupported(): boolean {
    return typeof window !== 'undefined' && typeof Worker !== 'undefined' && typeof WebAssembly !== 'undefined';
  }

  public subscribe(listener: (status: LocalArabicVoiceStatus) => void): () => void {
    this.listeners.add(listener);
    listener(this.getStatus());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private updateStatus(partial: Partial<LocalArabicVoiceStatus>): void {
    this.status = { ...this.status, ...partial };
    const snap = this.getStatus();
    for (const cb of this.listeners) cb(snap);
  }

  private sendWorkerMsg<T>(payload: Record<string, unknown>, timeoutMs = 90_000): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (!this.worker) {
        reject(new Error('Local Arabic TTS worker is unavailable.'));
        return;
      }
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const timer = window.setTimeout(() => {
        this.worker?.removeEventListener('message', onMessage);
        reject(new Error('Local Arabic voice engine timed out.'));
      }, timeoutMs);

      const onMessage = (ev: MessageEvent) => {
        const data = ev.data;
        if (!data) return;
        if (data.type === 'progress') {
          const loaded = typeof data.loaded === 'number' ? data.loaded : 0;
          const total = typeof data.totalBytes === 'number' ? data.totalBytes : 0;
          const pct = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : this.status.progressPct;
          const stage = typeof data.stage === 'string' ? data.stage : typeof data.file === 'string' ? data.file : 'loading';
          this.updateStatus({ state: 'loading', progressPct: pct, stage, error: null });
          return;
        }
        if (data.id !== id) return;
        window.clearTimeout(timer);
        this.worker?.removeEventListener('message', onMessage);
        if (data.type === 'error') {
          reject(new Error(String(data.error || 'Local Arabic TTS error')));
        } else {
          resolve(data as T);
        }
      };

      this.worker.addEventListener('message', onMessage);
      this.worker.postMessage({ ...payload, id });
    });
  }

  public async ensureLoaded(): Promise<boolean> {
    if (this.isReady()) return true;
    if (!this.isSupported()) {
      this.updateStatus({
        state: 'error',
        error: 'المتصفح لا يدعم Web Worker / WebAssembly لتشغيل الصوت العربي المحلي.',
      });
      return false;
    }
    if (this.loadPromise) return this.loadPromise;

    this.updateStatus({ state: 'loading', progressPct: 5, stage: 'initializing', error: null });

    this.loadPromise = (async () => {
      try {
        const worker = new Worker(new URL('../workers/kareem.worker.ts', import.meta.url), {
          type: 'module',
        });
        worker.onerror = (ev) => {
          this.updateStatus({
            state: 'error',
            error: ev.message || 'تعذر تشغيل محرك الصوت العربي المحلي (Worker Error).',
          });
        };
        this.worker = worker;

        const origin = window.location.origin;
        const info = await this.sendWorkerMsg<{ sampleRate: number }>(
          {
            type: 'load',
            baseUrl: `${origin}/models/kareem/`,
            ortUrl: `${origin}/ort/ort.wasm.min.mjs`,
            espeakUrl: `${origin}/espeak/espeak-ng.mjs`,
            espeakWasmUrl: `${origin}/espeak/espeak-ng.wasm`,
            cacheName: CACHE_NAME,
            precision: 'fp16',
          },
          120_000
        );

        this.updateStatus({
          state: 'ready',
          progressPct: 100,
          stage: 'ready',
          error: null,
          sampleRate: info.sampleRate || 22050,
        });
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'تعذر تحميل نموذج الصوت العربي المحلي.';
        this.dispose();
        this.updateStatus({ state: 'error', progressPct: 0, stage: 'error', error: msg });
        return false;
      } finally {
        this.loadPromise = null;
      }
    })();

    return this.loadPromise;
  }

  public async synthesize(
    rawText: string,
    opts?: { speed?: number; noiseScale?: number; noiseW?: number }
  ): Promise<LocalSynthesisResult> {
    const clean = prepareTextForKareem(rawText);
    if (!clean) {
      return { audio: new Float32Array(0), sampleRate: this.status.sampleRate, words: [], synthMs: 0, rtf: 0 };
    }

    const ok = await this.ensureLoaded();
    if (!ok) {
      throw new Error(this.status.error || 'Local Arabic voice engine unavailable.');
    }

    const run = async (): Promise<LocalSynthesisResult> => {
      const t0 = performance.now();
      const res = await this.sendWorkerMsg<{
        sampleRate: number;
        audioBuffer: ArrayBuffer;
        words: Array<{ text: string; start: number; end: number }>;
      }>(
        {
          type: 'synthesize',
          text: clean,
          speed: opts?.speed ?? 1.02,
          noiseScale: opts?.noiseScale ?? 0.667,
          noiseW: opts?.noiseW ?? 0.8,
        },
        45_000
      );
      const synthMs = Math.round(performance.now() - t0);
      const audio = new Float32Array(res.audioBuffer);
      const sampleRate = res.sampleRate || 22050;
      const durationSec = audio.length / sampleRate;
      const rtf = durationSec > 0 ? +(synthMs / 1000 / durationSec).toFixed(3) : 0;
      return {
        audio,
        sampleRate,
        words: res.words || [],
        synthMs,
        rtf,
      };
    };

    const next = this.requestQueue.then(run, run);
    this.requestQueue = next.catch(() => undefined);
    return next;
  }

  public dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    if (this.status.state !== 'error') {
      this.updateStatus({ state: 'idle', progressPct: 0, stage: 'idle' });
    }
  }
}

export const localArabicTts = new LocalArabicTtsEngine();
