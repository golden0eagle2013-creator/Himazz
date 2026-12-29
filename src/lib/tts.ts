import type { TtsAttemptReport } from './ai';
import { apiUrl } from './config';
import type { Expression } from './face';
import {
  type ActiveVoiceReport,
  containsArabicText,
  describeVoice,
  detectSpokenLanguageType,
  getArabicVoiceOptions,
  prepareTextForSpeech,
  selectBestArabicVoice,
  selectBestEnglishVoice,
  splitMixedLanguageSegments,
  type SpokenLanguageType,
  type VoiceInfo,
} from './speechPrep';
import type { CharacterState } from './character';
import { localArabicTts } from './localArabicTts';
import type { SupportedLanguage, VoiceGenderPref, VoiceMode, VoiceName } from './storage';

export type TtsEngine =
  | 'local-onnx-kareem'
  | 'gemini-stream'
  | 'gemini-neural'
  | 'gemini-cache'
  | 'browser-fallback';

export interface LocalArabicSynthesizer {
  isSupported(): boolean;
  synthesize(
    text: string,
    opts?: { speed?: number }
  ): Promise<{
    audio: Float32Array;
    sampleRate: number;
    synthMs: number;
    rtf: number;
  }>;
}

export interface NeuralCooldownInfo {
  active: boolean;
  dailyQuotaExhausted?: boolean;
  retryAfterKnown?: boolean;
  retryAt?: number | null;
  remainingSec: number;
  until: number | null;
  reason: string | null;
  code: string | null;
}

export function formatRetryWindowAr(info: {
  remainingSec?: number;
  retryAfterKnown?: boolean;
  dailyQuotaExhausted?: boolean;
}): string {
  if (info.retryAfterKnown && typeof info.remainingSec === 'number' && info.remainingSec > 0) {
    const s = Math.ceil(info.remainingSec);
    if (s >= 3600) {
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      return m > 0 ? `${h}س ${m}د` : `${h}س`;
    }
    if (s >= 60) {
      const m = Math.floor(s / 60);
      const rem = s % 60;
      return rem > 0 ? `${m}د ${rem}ث` : `${m}د`;
    }
    return `${s}ث`;
  }
  if (info.dailyQuotaExhausted) return 'موعد التجدد غير محدد من المزود';
  if (typeof info.remainingSec === 'number' && info.remainingSec > 0) return `${Math.ceil(info.remainingSec)}ث`;
  return 'غير محدد';
}

export interface SentenceSpeechResult {
  text: string;
  engine: ActiveVoiceReport['engine'];
  voiceName: string;
  language: string;
  model?: string;
  isBackupModel?: boolean;
  headersMs?: number | null;
  firstAudioMs: number | null;
  decodeMs?: number | null;
  totalMs?: number | null;
  bytesReceived?: number;
  errorCode?: string | null;
  httpStatus?: number | null;
  attempts?: TtsAttemptReport[];
  spokenType: SpokenLanguageType;
  status: 'spoken' | 'blocked' | 'error';
  note: string;
}

export interface SpeakOptions {
  text: string;
  language: SupportedLanguage;
  voice: VoiceName;
  voiceMode?: VoiceMode;
  offlineMode?: boolean;
  useLocalOnnxArabic?: boolean;
  voiceGenderPref?: VoiceGenderPref;
  characterState?: CharacterState;
  browserVoiceURI?: string;
  expression: Expression;
  preferBrowserTts?: boolean;
  /** True ONLY on explicit user click ("اسمع الرد تاني") so cache & non-exhausted backup models are checked directly. */
  forceRetry?: boolean;
  /** True to check client/server cache ONLY with zero upstream API requests. */
  cacheOnly?: boolean;
  onStart?: (engine: TtsEngine) => void;
  onVoiceReport?: (report: ActiveVoiceReport) => void;
  onSentenceResult?: (result: SentenceSpeechResult) => void;
  onBlockedArabic?: (info: { text: string; reason: string; remainingSec: number }) => void;
  onLevel?: (level: number) => void;
  onFirstAudio?: (engine: TtsEngine, ttsFirstAudioMs: number) => void;
  onFallbackStateChange?: (cooldownActive: boolean) => void;
  onEnd?: () => void;
  onFallbackNotice?: (reason: string) => void;
}

interface QueueItem {
  id: number;
  text: string;
  options: SpeakOptions;
  enqueuedAt: number;
  prefetchPromise: Promise<PrefetchResult> | null;
  abortController: AbortController;
}

interface PrefetchResult {
  kind: 'pcm' | 'fallback';
  sampleRate?: number;
  cached?: boolean;
  model?: string;
  isBackupModel?: boolean;
  headersMs?: number | null;
  serverFirstAudioMs?: number | null;
  totalMs?: number | null;
  bytesReceived?: number;
  pcmChunks?: Uint8Array[];
  quotaHit?: boolean;
  errorCode?: string | null;
  httpStatus?: number | null;
  attempts?: TtsAttemptReport[];
  reason?: string;
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function pcm16ToFloat32(bytes: Uint8Array): Float32Array<ArrayBuffer> {
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
  const ab = new ArrayBuffer(sampleCount * 4);
  const out = new Float32Array(ab);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

/**
 * Reliable zero-loss sentence-based pipelined TTS engine:
 * - Queues speakable sentences as they stream from Gemini.
 * - Immediately trips a cooldown circuit breaker on HTTP 429 / quota / 503 so it NEVER retries an exhausted service.
 * - Preserves the exact sentence queue and speaks every remaining sentence via Browser Speech Synthesis with zero loss and zero duplicates.
 * - Tracks spoken sentence IDs per turn so nothing is ever repeated.
 */
export class HimazzTtsEngine {
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private activeSources: Set<AudioBufferSourceNode> = new Set();
  private rafId: number | null = null;
  private synthTimer: number | null = null;

  private queue: QueueItem[] = [];
  private spokenIds: Set<number> = new Set();
  private processingQueue = false;
  private nextItemId = 1;
  private generation = 0;
  private speaking = false;
  private currentEngine: TtsEngine | null = null;
  private neuralCooldownUntil = 0; // 0 = ready, finite future = timed wait, Infinity = daily quota exhausted w/ unknown reset
  private neuralDailyQuotaExhausted = false;
  private neuralRetryAfterKnown = false;
  private neuralRetryAt: number | null = null;
  private neuralCooldownReason: string | null = null;
  private neuralCooldownCode: string | null = null;
  private blockedArabicSentences: string[] = [];
  private fallbackNoticeSentForTurn = false;
  private firstAudioReportedForTurn = false;
  private currentOnLevel: ((level: number) => void) | null = null;
  private lastTurnEndCallback: (() => void) | null = null;
  private lastVoiceReport: ActiveVoiceReport | null = null;

  private clientCache = new Map<string, { pcm: Uint8Array; sampleRate: number; model?: string }>();
  private readonly maxClientCache = 24;
  private readonly localArabicSynth: LocalArabicSynthesizer;
  private voiceListCache: { signature: string; gender: VoiceGenderPref; options: VoiceInfo[] } | null = null;

  constructor(deps?: { localArabicSynth?: LocalArabicSynthesizer }) {
    this.localArabicSynth = deps?.localArabicSynth ?? localArabicTts;
  }

  private getKareemSpeed(options: SpeakOptions): number {
    const cState = options.characterState;
    const expr = options.expression;
    if (cState === 'LAUGHING') return 1.08;
    if (cState === 'HAPPY' || expr === 'happy') return 1.05;
    if (cState === 'SURPRISED' || expr === 'excited') return 1.04;
    if (cState === 'THINKING' || expr === 'thinking') return 0.95;
    if (cState === 'SLEEPING' || cState === 'YAWNING' || expr === 'tired') return 0.89;
    if (cState === 'SAD' || expr === 'sad') return 0.92;
    return 1.02;
  }

  private canUseLocalOnnxForText(text: string, options: SpeakOptions, effectiveMode: VoiceMode): boolean {
    // Archived optional backup: NEVER auto-activate unless user explicitly opts in.
    if (options.useLocalOnnxArabic !== true) return false;
    if (effectiveMode === 'cloud-optional') return false;
    if (!containsArabicText(text)) return false;
    return this.localArabicSynth.isSupported();
  }

  public isSpeaking(): boolean {
    return this.speaking || this.processingQueue || this.queue.length > 0;
  }

  public getCurrentEngine(): TtsEngine | null {
    return this.currentEngine;
  }

  public getLastVoiceReport(): ActiveVoiceReport | null {
    return this.lastVoiceReport;
  }

  public getBlockedArabicSentences(): string[] {
    return [...this.blockedArabicSentences];
  }

  private clearExpiredCooldown(): void {
    if (
      Number.isFinite(this.neuralCooldownUntil) &&
      this.neuralCooldownUntil > 0 &&
      Date.now() >= this.neuralCooldownUntil
    ) {
      this.neuralCooldownUntil = 0;
      this.neuralDailyQuotaExhausted = false;
      this.neuralRetryAfterKnown = false;
      this.neuralRetryAt = null;
      this.neuralCooldownReason = null;
      this.neuralCooldownCode = null;
    }
  }

  public getNeuralCooldownInfo(): NeuralCooldownInfo {
    this.clearExpiredCooldown();
    const hasFinite = Number.isFinite(this.neuralCooldownUntil) && this.neuralCooldownUntil > 0;
    const remainingSec = hasFinite
      ? Math.max(0, Math.ceil((this.neuralCooldownUntil - Date.now()) / 1000))
      : 0;
    const active = this.neuralDailyQuotaExhausted || remainingSec > 0;
    return {
      active,
      dailyQuotaExhausted: this.neuralDailyQuotaExhausted,
      retryAfterKnown: this.neuralRetryAfterKnown && hasFinite && remainingSec > 0,
      retryAt: this.neuralRetryAfterKnown && hasFinite && remainingSec > 0 ? this.neuralRetryAt : null,
      remainingSec,
      until: hasFinite && remainingSec > 0 ? this.neuralCooldownUntil : null,
      reason: active ? this.neuralCooldownReason : null,
      code: active ? this.neuralCooldownCode : null,
    };
  }

  public isDailyQuotaExhausted(): boolean {
    return this.getNeuralCooldownInfo().dailyQuotaExhausted === true;
  }

  public hasCachedAudio(
    text: string,
    opts: Pick<SpeakOptions, 'language' | 'voice' | 'expression'>
  ): boolean {
    const cleanText = prepareTextForSpeech(text, opts.language);
    if (!cleanText) return false;
    return this.clientCache.has(`${opts.language}:${opts.voice}:${opts.expression}:${cleanText}`);
  }

  public syncServerCooldown(info: {
    active?: boolean;
    dailyQuotaExhausted?: boolean;
    retryAfterKnown?: boolean;
    retryAt?: number | null;
    remainingSec?: number;
    reason?: string | null;
    code?: string | null;
  }): void {
    if (info.active || info.dailyQuotaExhausted) {
      const daily = Boolean(info.dailyQuotaExhausted);
      const hasKnownSec = typeof info.remainingSec === 'number' && info.remainingSec > 0;
      const retryAfterKnown = info.retryAfterKnown === true && hasKnownSec;
      this.neuralDailyQuotaExhausted = daily;
      if (retryAfterKnown) {
        const until =
          typeof info.retryAt === 'number' && info.retryAt > Date.now()
            ? info.retryAt
            : Date.now() + info.remainingSec! * 1000;
        this.neuralCooldownUntil = until;
        this.neuralRetryAfterKnown = true;
        this.neuralRetryAt = until;
      } else if (daily) {
        // NEVER fabricate a fake countdown when provider gave no Retry-After!
        this.neuralCooldownUntil = Number.POSITIVE_INFINITY;
        this.neuralRetryAfterKnown = false;
        this.neuralRetryAt = null;
      } else if (hasKnownSec) {
        const until = Date.now() + info.remainingSec! * 1000;
        this.neuralCooldownUntil = until;
        this.neuralRetryAfterKnown = info.retryAfterKnown === true;
        this.neuralRetryAt = this.neuralRetryAfterKnown ? until : null;
      }
      this.neuralCooldownReason = info.reason || 'الصوت العصبي متوقف مؤقتاً.';
      this.neuralCooldownCode = info.code || (daily ? 'TTS_DAILY_QUOTA' : 'TTS_COOLDOWN');
    } else if (info.active === false) {
      this.clearExpiredCooldown();
      if (!this.neuralDailyQuotaExhausted && Date.now() >= this.neuralCooldownUntil) {
        this.neuralCooldownUntil = 0;
        this.neuralRetryAfterKnown = false;
        this.neuralRetryAt = null;
        this.neuralCooldownReason = null;
        this.neuralCooldownCode = null;
      }
    }
  }

  public isNeuralCooldownActive(): boolean {
    return this.getNeuralCooldownInfo().active;
  }

  public isBrowserSpeechAvailable(): boolean {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  private getRawVoices(): SpeechSynthesisVoice[] {
    if (!this.isBrowserSpeechAvailable()) return [];
    try {
      return window.speechSynthesis.getVoices() || [];
    } catch {
      return [];
    }
  }

  public getAllVoices(): VoiceInfo[] {
    return this.getRawVoices().map((v) =>
      describeVoice({
        voiceURI: v.voiceURI ?? v.name,
        name: v.name,
        lang: v.lang,
        localService: v.localService,
      })
    );
  }

  public getAvailableArabicVoices(preferredGender: VoiceGenderPref = 'female'): VoiceInfo[] {
    const raw = this.getRawVoices();
    const signature = `${raw.length}:${raw.map((v) => v.voiceURI ?? v.name).join('|')}`;
    if (
      this.voiceListCache &&
      this.voiceListCache.signature === signature &&
      this.voiceListCache.gender === preferredGender
    ) {
      return this.voiceListCache.options;
    }
    const options = getArabicVoiceOptions(
      raw.map((v) => ({
        voiceURI: v.voiceURI ?? v.name,
        name: v.name,
        lang: v.lang,
        localService: v.localService,
      })),
      preferredGender
    );
    this.voiceListCache = { signature, gender: preferredGender, options };
    return options;
  }

  public subscribeVoicesChanged(cb: () => void): () => void {
    if (!this.isBrowserSpeechAvailable()) return () => undefined;
    const synth = window.speechSynthesis;
    const handler = () => cb();
    if (typeof synth.addEventListener === 'function') {
      synth.addEventListener('voiceschanged', handler);
      return () => {
        synth.removeEventListener('voiceschanged', handler);
      };
    }
    const prev = synth.onvoiceschanged;
    synth.onvoiceschanged = function (ev) {
      if (typeof prev === 'function') {
        prev.call(synth, ev);
      }
      cb();
    };
    return () => {
      if (synth.onvoiceschanged === handler) {
        synth.onvoiceschanged = prev;
      }
    };
  }

  public async waitForVoices(timeoutMs = 450): Promise<SpeechSynthesisVoice[]> {
    const immediate = this.getRawVoices();
    if (immediate.length > 0 || !this.isBrowserSpeechAvailable()) {
      return immediate;
    }

    return new Promise<SpeechSynthesisVoice[]>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        unsubscribe();
        resolve(this.getRawVoices());
      };
      const unsubscribe = this.subscribeVoicesChanged(() => {
        if (this.getRawVoices().length > 0) {
          done();
        }
      });
      const timer = window.setTimeout(done, timeoutMs);
    });
  }

  public unlockAudio(): void {
    if (typeof window === 'undefined') return;
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      this.analyser = null;
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.audioCtx = new AudioCtx();
      }
    }
    if (this.audioCtx && !this.analyser) {
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.55;
      this.analyser.connect(this.audioCtx.destination);
    }
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => undefined);
    }
    // Eagerly warm OS/browser voice list on first user gesture so first reply speaks without waiting
    if (this.isBrowserSpeechAvailable()) {
      this.getRawVoices();
    }
  }

  public resetTurnMetrics(): void {
    this.firstAudioReportedForTurn = false;
    this.fallbackNoticeSentForTurn = false;
    this.blockedArabicSentences = [];
    this.spokenIds.clear();
  }

  public stop(): void {
    this.generation++;
    for (const item of this.queue) {
      item.abortController.abort();
    }
    this.queue = [];
    this.spokenIds.clear();
    this.processingQueue = false;

    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.synthTimer !== null) {
      window.clearInterval(this.synthTimer);
      this.synthTimer = null;
    }
    for (const src of this.activeSources) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // Ignore already stopped
      }
    }
    this.activeSources.clear();

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }

    this.speaking = false;
    this.currentEngine = null;
    this.currentOnLevel?.(0);
    this.currentOnLevel = null;
    this.lastTurnEndCallback = null;
  }

  public async speak(options: SpeakOptions): Promise<TtsEngine | null> {
    this.stop();
    this.resetTurnMetrics();
    const cleanText = prepareTextForSpeech(options.text, options.language);
    if (!cleanText) {
      options.onLevel?.(0);
      options.onEnd?.();
      return null;
    }
    this.enqueueSentence({ ...options, text: cleanText });
    return this.currentEngine;
  }

  public enqueueSentence(options: SpeakOptions): void {
    const cleanText = prepareTextForSpeech(options.text, options.language);
    if (!cleanText) return;

    this.currentOnLevel = options.onLevel ?? this.currentOnLevel;
    this.lastTurnEndCallback = options.onEnd ?? this.lastTurnEndCallback;

    const item: QueueItem = {
      id: this.nextItemId++,
      text: cleanText,
      options,
      enqueuedAt: performance.now(),
      prefetchPromise: null,
      abortController: new AbortController(),
    };

    const effectiveMode: VoiceMode = options.offlineMode
      ? 'local-only'
      : options.voiceMode ?? (options.preferBrowserTts === false ? 'cloud-optional' : 'local-first');
    const wantsArabic = containsArabicText(cleanText) || options.language === 'ar-EG';
    const hasLocalArabic = this.getAvailableArabicVoices(options.voiceGenderPref ?? 'male').length > 0;
    const willUseLocalOnnx = this.canUseLocalOnnxForText(cleanText, options, effectiveMode);
    const isCachedLocally = this.clientCache.has(this.getCacheKey(item));
    const cdInfo = this.getNeuralCooldownInfo();

    // Only attempt cloud TTS when explicitly allowed by mode AND local Kareem ONNX is not handling Arabic
    const shouldTryCloud =
      effectiveMode === 'cloud-optional' ||
      (effectiveMode === 'local-first' &&
        !willUseLocalOnnx &&
        wantsArabic &&
        !hasLocalArabic &&
        !isCachedLocally &&
        !cdInfo.active);
    const allowFetch =
      effectiveMode !== 'local-only' &&
      !options.offlineMode &&
      !willUseLocalOnnx &&
      (isCachedLocally ||
        (!cdInfo.active && !options.cacheOnly) ||
        (Boolean(options.forceRetry || options.cacheOnly) && !this.processingQueue));

    if (shouldTryCloud && allowFetch && !this.processingQueue) {
      item.prefetchPromise = this.fetchPcmStreamBuffer(item);
    }

    this.queue.push(item);

    if (!this.processingQueue) {
      void this.drainQueue(this.generation);
    }
  }

  private tripNeuralCooldown(
    durationMs: number,
    options: SpeakOptions,
    reason?: string,
    code?: string,
    meta?: { dailyQuotaExhausted?: boolean; retryAfterKnown?: boolean; retryAt?: number | null }
  ): void {
    const daily = Boolean(meta?.dailyQuotaExhausted);
    if (daily) {
      this.neuralDailyQuotaExhausted = true;
      if (meta?.retryAfterKnown && durationMs > 0) {
        const until = typeof meta.retryAt === 'number' && meta.retryAt > Date.now() ? meta.retryAt : Date.now() + durationMs;
        this.neuralCooldownUntil = until;
        this.neuralRetryAfterKnown = true;
        this.neuralRetryAt = until;
      } else {
        this.neuralCooldownUntil = Number.POSITIVE_INFINITY;
        this.neuralRetryAfterKnown = false;
        this.neuralRetryAt = null;
      }
    } else if (durationMs > 0) {
      const until = Date.now() + durationMs;
      if (!Number.isFinite(this.neuralCooldownUntil) || until > this.neuralCooldownUntil) {
        this.neuralCooldownUntil = until;
      }
      if (meta?.retryAfterKnown !== undefined) {
        this.neuralRetryAfterKnown = meta.retryAfterKnown;
        this.neuralRetryAt = meta.retryAfterKnown ? this.neuralCooldownUntil : null;
      }
    }
    if (reason) this.neuralCooldownReason = reason;
    if (code) this.neuralCooldownCode = code;
    // Cancel in-flight neural prefetches for queued sentences WITHOUT removing them from the queue!
    for (const queued of this.queue) {
      queued.abortController.abort();
      queued.prefetchPromise = null;
    }
    options.onFallbackStateChange?.(true);
  }

  private getCacheKey(item: QueueItem): string {
    return `${item.options.language}:${item.options.voice}:${item.options.expression}:${item.text}`;
  }

  private saveClientCache(key: string, pcm: Uint8Array, sampleRate: number, model?: string): void {
    if (pcm.byteLength > 900_000) return;
    if (this.clientCache.has(key)) this.clientCache.delete(key);
    this.clientCache.set(key, { pcm, sampleRate, model });
    while (this.clientCache.size > this.maxClientCache) {
      const oldest = this.clientCache.keys().next().value;
      if (oldest) this.clientCache.delete(oldest);
      else break;
    }
  }

  private async fetchPcmStreamBuffer(item: QueueItem): Promise<PrefetchResult> {
    const key = this.getCacheKey(item);
    const cached = this.clientCache.get(key);
    if (cached) {
      return {
        kind: 'pcm',
        sampleRate: cached.sampleRate,
        cached: true,
        model: cached.model,
        headersMs: 0,
        serverFirstAudioMs: 0,
        totalMs: 0,
        bytesReceived: cached.pcm.byteLength,
        pcmChunks: [cached.pcm],
      };
    }

    // Skip network on automatic calls when all providers are cooling down / daily-exhausted.
    // On explicit user Replay (forceRetry/cacheOnly) during daily exhaustion, send cacheOnly=true so ZERO impossible upstream requests fire!
    const cd = this.getNeuralCooldownInfo();
    const requestCacheOnly = Boolean(item.options.cacheOnly || (cd.dailyQuotaExhausted && item.options.forceRetry));
    if (cd.active && !item.options.forceRetry && !item.options.cacheOnly) {
      return {
        kind: 'fallback',
        quotaHit: true,
        errorCode: cd.code || 'TTS_COOLDOWN',
        httpStatus: 429,
        reason: cd.reason || 'خدمة الصوت العصبي متوقفة مؤقتاً.',
      };
    }

    const reqStart = performance.now();
    let headersMs: number | null = null;
    let firstAudioServerMs: number | null = null;
    let modelName: string | undefined;
    let isBackupModel = false;
    let lastErrCode: string | null = null;
    let lastHttpStatus: number | null = null;
    let attempts: TtsAttemptReport[] = [];

    try {
      const res = await fetch(apiUrl('/api/tts/stream'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: item.text,
          language: item.options.language,
          voice: item.options.voice,
          expression: item.options.expression,
          ...(item.options.forceRetry && !requestCacheOnly ? { forceRetry: true } : {}),
          ...(requestCacheOnly ? { cacheOnly: true } : {}),
        }),
        signal: item.abortController.signal,
      });

      headersMs = Math.round(performance.now() - reqStart);
      lastHttpStatus = res.status;

      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as {
          error?: string;
          code?: string;
          cooldownReasonCode?: string;
          dailyQuotaExhausted?: boolean;
          retryAfterKnown?: boolean;
          retryAt?: number | null;
          cooldownRemainingSec?: number;
          attempts?: TtsAttemptReport[];
        };
        if (Array.isArray(err.attempts)) attempts = err.attempts;
        lastErrCode = err.cooldownReasonCode || err.code || `HTTP_${res.status}`;
        if (res.status === 429 || err.code === 'TTS_COOLDOWN' || err.code === 'TTS_CACHE_MISS_QUOTA') {
          const daily = err.dailyQuotaExhausted === true;
          const retryAfterKnown = err.retryAfterKnown === true;
          const secs =
            typeof err.cooldownRemainingSec === 'number' && err.cooldownRemainingSec > 0
              ? err.cooldownRemainingSec
              : daily && !retryAfterKnown
                ? 0
                : 30;
          const reason = err.error || 'تم استنفاد حصة خدمة الصوت مؤقتاً.';
          this.tripNeuralCooldown(secs * 1000, item.options, reason, lastErrCode, {
            dailyQuotaExhausted: daily,
            retryAfterKnown,
            retryAt: typeof err.retryAt === 'number' ? err.retryAt : null,
          });
          return {
            kind: 'fallback',
            quotaHit: true,
            headersMs,
            totalMs: Math.round(performance.now() - reqStart),
            errorCode: lastErrCode,
            httpStatus: res.status,
            attempts,
            reason,
          };
        }
        if (res.status === 503 || res.status === 504) {
          const reason =
            err.error ||
            (res.status === 504
              ? 'انتهت مهلة الاتصال بالصوت العصبي مؤقتاً (504).'
              : 'خدمة الصوت العصبي غير متاحة مؤقتاً (503).');
          this.tripNeuralCooldown(30_000, item.options, reason, lastErrCode);
          return {
            kind: 'fallback',
            headersMs,
            totalMs: Math.round(performance.now() - reqStart),
            errorCode: lastErrCode,
            httpStatus: res.status,
            attempts,
            reason,
          };
        }
        const distinctMsg =
          err.error ||
          (res.status === 401
            ? 'مفتاح Gemini API غير مصرح به (401).'
            : res.status === 403
              ? 'مفتاح Gemini API لا يملك صلاحية للخدمة (403).'
              : res.status === 404
                ? 'موديل الصوت العصبي غير متاح (404).'
                : `تعذر تشغيل الصوت العصبي (${res.status}).`);
        return {
          kind: 'fallback',
          headersMs,
          totalMs: Math.round(performance.now() - reqStart),
          errorCode: lastErrCode,
          httpStatus: res.status,
          reason: distinctMsg,
        };
      }

      if (!res.body) {
        return {
          kind: 'fallback',
          headersMs,
          totalMs: Math.round(performance.now() - reqStart),
          errorCode: 'NO_STREAM_BODY',
          httpStatus: res.status,
          reason: 'تعذر قراءة تدفق الصوت العصبي.',
        };
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let sampleRate = 24000;
      let isCached = false;
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;

      const handleBlock = (block: string) => {
        const lines = block.split('\n');
        let ev = 'message';
        const dataLines: string[] = [];
        for (const l of lines) {
          if (l.startsWith('event:')) ev = l.slice(6).trim();
          else if (l.startsWith('data:')) dataLines.push(l.slice(5).trim());
        }
        if (dataLines.length === 0) return;
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
        } catch {
          return;
        }
        if (ev === 'meta') {
          if (typeof payload.sampleRate === 'number') sampleRate = payload.sampleRate;
          if (payload.cached === true) isCached = true;
          if (typeof payload.model === 'string') modelName = payload.model;
          if (payload.isBackup === true) isBackupModel = true;
        } else if (ev === 'audio' && typeof payload.data === 'string') {
          if (firstAudioServerMs === null) {
            firstAudioServerMs = Math.round(performance.now() - reqStart);
          }
          try {
            const decoded = base64ToUint8Array(payload.data);
            if (decoded.byteLength > 0) {
              chunks.push(decoded);
              totalBytes += decoded.byteLength;
            }
          } catch {
            lastErrCode = 'AUDIO_DECODE_ERROR';
            throw new Error('تعذر فك ترميز بيانات الصوت الواردة (AUDIO_DECODE_ERROR).');
          }
        } else if (ev === 'done') {
          if (typeof payload.model === 'string') modelName = payload.model;
          if (payload.isBackup === true) isBackupModel = true;
          if (Array.isArray(payload.attempts)) attempts = payload.attempts as TtsAttemptReport[];
        } else if (ev === 'error') {
          const status = typeof payload.status === 'number' ? payload.status : 0;
          const code = typeof payload.code === 'string' ? payload.code : '';
          const errMsg = typeof payload.error === 'string' ? payload.error : 'خطأ في الصوت العصبي.';
          const reasonCode =
            typeof payload.cooldownReasonCode === 'string' ? payload.cooldownReasonCode : code;
          if (typeof payload.model === 'string') modelName = payload.model;
          if (Array.isArray(payload.attempts)) attempts = payload.attempts as TtsAttemptReport[];
          lastHttpStatus = status || lastHttpStatus;
          lastErrCode = reasonCode || code || (status ? `HTTP_${status}` : 'STREAM_ERROR');
          if (status === 429 || code === 'TTS_COOLDOWN' || code === 'TTS_CACHE_MISS_QUOTA') {
            const daily = payload.dailyQuotaExhausted === true;
            const retryAfterKnown = payload.retryAfterKnown === true;
            const secs =
              typeof payload.cooldownRemainingSec === 'number' && payload.cooldownRemainingSec > 0
                ? payload.cooldownRemainingSec
                : daily && !retryAfterKnown
                  ? 0
                  : 30;
            this.tripNeuralCooldown(secs * 1000, item.options, errMsg, lastErrCode, {
              dailyQuotaExhausted: daily,
              retryAfterKnown,
              retryAt: typeof payload.retryAt === 'number' ? payload.retryAt : null,
            });
          } else if (status === 503 || status === 504) {
            this.tripNeuralCooldown(30_000, item.options, errMsg, lastErrCode);
          }
          throw new Error(errMsg);
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let sep = buf.indexOf('\n\n');
        while (sep !== -1) {
          const block = buf.slice(0, sep).trim();
          buf = buf.slice(sep + 2);
          if (block) handleBlock(block);
          sep = buf.indexOf('\n\n');
        }
      }
      if (buf.trim()) handleBlock(buf.trim());

      const totalMs = Math.round(performance.now() - reqStart);
      if (chunks.length === 0 || totalBytes === 0) {
        return {
          kind: 'fallback',
          model: modelName,
          isBackupModel,
          headersMs,
          totalMs,
          bytesReceived: 0,
          errorCode: lastErrCode || 'EMPTY_AUDIO',
          httpStatus: lastHttpStatus,
          reason: 'لم يرجع الصوت العصبي بيانات صوتية (EMPTY_AUDIO).',
        };
      }

      // Align byte length to even 16-bit PCM sample boundary before merging & caching
      const mergedRaw = new Uint8Array(totalBytes);
      let offset = 0;
      for (const c of chunks) {
        mergedRaw.set(c, offset);
        offset += c.byteLength;
      }
      const alignedLength = mergedRaw.byteLength - (mergedRaw.byteLength % 2);
      if (alignedLength <= 0) {
        return {
          kind: 'fallback',
          model: modelName,
          isBackupModel,
          headersMs,
          totalMs,
          bytesReceived: mergedRaw.byteLength,
          errorCode: 'AUDIO_DECODE_ERROR',
          httpStatus: lastHttpStatus,
          reason: 'بيانات الصوت الخام غير مكتملة أو تالفة (AUDIO_DECODE_ERROR).',
        };
      }
      const merged = alignedLength === mergedRaw.byteLength ? mergedRaw : mergedRaw.subarray(0, alignedLength);
      this.saveClientCache(key, merged, sampleRate, modelName);

      return {
        kind: 'pcm',
        sampleRate,
        cached: isCached,
        model: modelName,
        isBackupModel,
        headersMs,
        serverFirstAudioMs: firstAudioServerMs,
        totalMs,
        bytesReceived: merged.byteLength,
        attempts,
        pcmChunks: [merged],
      };
    } catch (err) {
      const totalMs = Math.round(performance.now() - reqStart);
      if (err instanceof DOMException && err.name === 'AbortError') {
        return {
          kind: 'fallback',
          errorCode: 'ABORT',
          reason: 'fallback-after-abort',
          totalMs,
        };
      }
      const msg = err instanceof Error ? err.message : 'تعذر الاتصال بالصوت العصبي.';
      return {
        kind: 'fallback',
        model: modelName,
        isBackupModel,
        headersMs,
        totalMs,
        errorCode: lastErrCode || 'NETWORK_ERROR',
        httpStatus: lastHttpStatus,
        attempts,
        reason: msg,
      };
    }
  }

  private async drainQueue(gen: number): Promise<void> {
    this.processingQueue = true;

    while (this.queue.length > 0 && gen === this.generation) {
      const item = this.queue.shift()!;

      // Guarantee each sentence is spoken at most once per turn
      if (this.spokenIds.has(item.id)) continue;

      const cdInfo = this.getNeuralCooldownInfo();
      if (!cdInfo.active && this.neuralCooldownUntil > 0) {
        item.options.onFallbackStateChange?.(false);
      }

      const genderPref: VoiceGenderPref = item.options.voiceGenderPref ?? 'male';
      const isOffline =
        Boolean(item.options.offlineMode) ||
        (typeof navigator !== 'undefined' && navigator.onLine === false);
      const effectiveMode: VoiceMode = isOffline
        ? 'local-only'
        : item.options.voiceMode ?? (item.options.preferBrowserTts === false ? 'cloud-optional' : 'local-first');

      // 1) Bundled offline Arabic ONNX engine (Kareem ar-JO) — ZERO cloud calls, ZERO daily quota!
      const useLocalOnnx = this.canUseLocalOnnxForText(item.text, item.options, effectiveMode);
      if (useLocalOnnx) {
        try {
          const synth = await this.localArabicSynth.synthesize(item.text, {
            speed: this.getKareemSpeed(item.options),
          });
          if (gen !== this.generation) break;
          if (synth.audio.length > 0) {
            this.spokenIds.add(item.id);
            await this.playFloat32Audio(synth.audio, synth.sampleRate, 'local-onnx-kareem', item, gen, {
              synthMs: synth.synthMs,
              rtf: synth.rtf,
            });
            if (this.queue.length > 0 && gen === this.generation) {
              await new Promise<void>((r) => window.setTimeout(r, 20));
            }
            continue;
          }
        } catch (err) {
          if (gen !== this.generation) break;
          const msg = err instanceof Error ? err.message : 'تعذر تشغيل الصوت العربي المحلي (Kareem).';
          if (!this.fallbackNoticeSentForTurn) {
            this.fallbackNoticeSentForTurn = true;
            item.options.onFallbackNotice?.(
              `تعذر تشغيل محرك Kareem المحلي (${msg}) — جارٍ التحويل لصوت عربي محلي على الجهاز إن وُجد.`
            );
          }
          // Fall through strictly to local matching Arabic browser voice; NEVER call cloud Gemini TTS here.
          this.spokenIds.add(item.id);
          const playedFallback = await this.playBrowserFallback(item, gen);
          if (playedFallback && this.queue.length > 0 && gen === this.generation) {
            await new Promise<void>((r) => window.setTimeout(r, 20));
          }
          continue;
        }
      }

      const wantsArabic = containsArabicText(item.text) || item.options.language === 'ar-EG';
      let hasLocalArabic = this.getAvailableArabicVoices(genderPref).length > 0;
      if (effectiveMode !== 'cloud-optional' && wantsArabic && !hasLocalArabic) {
        await this.waitForVoices();
        if (gen !== this.generation) break;
        hasLocalArabic = this.getAvailableArabicVoices(genderPref).length > 0;
      }

      const isCachedLocally = this.clientCache.has(this.getCacheKey(item));
      const allowLocalFirst =
        effectiveMode === 'local-only' ||
        (effectiveMode === 'local-first' && (!wantsArabic || hasLocalArabic));
      const cloudBlockedByCooldown =
        !isCachedLocally && cdInfo.active && !item.options.forceRetry && !item.options.cacheOnly;

      // NEVER call cloud TTS API in local-only / offlineMode (unless cached locally)!
      const skipCloud =
        effectiveMode === 'local-only'
          ? !isCachedLocally
          : allowLocalFirst || cloudBlockedByCooldown;

      if (!skipCloud) {
        const result = item.prefetchPromise
          ? await item.prefetchPromise
          : await this.fetchPcmStreamBuffer(item);

        if (gen !== this.generation) break;

        if (result.kind === 'pcm' && result.pcmChunks && result.pcmChunks.length > 0) {
          this.spokenIds.add(item.id);
          // Clear stale client cooldown ONLY when fresh (non-cached) Neural TTS audio actually arrives!
          if (!result.cached && (this.neuralCooldownUntil > 0 || this.neuralDailyQuotaExhausted)) {
            this.neuralCooldownUntil = 0;
            this.neuralDailyQuotaExhausted = false;
            this.neuralRetryAfterKnown = false;
            this.neuralRetryAt = null;
            this.neuralCooldownReason = null;
            this.neuralCooldownCode = null;
            item.options.onFallbackStateChange?.(false);
          }
          // Look-ahead prefetch next sentence smoothly (including when current chunk came from cache!)
          const next = this.queue[0];
          if (next && !next.prefetchPromise && !this.isNeuralCooldownActive()) {
            const nextIsOffline =
              Boolean(next.options.offlineMode) ||
              (typeof navigator !== 'undefined' && navigator.onLine === false);
            const nextMode: VoiceMode = nextIsOffline
              ? 'local-only'
              : next.options.voiceMode ?? (next.options.preferBrowserTts === false ? 'cloud-optional' : 'local-first');
            const nextWantsArabic =
              containsArabicText(next.text) || next.options.language === 'ar-EG';
            const nextUsesLocalOnnx = this.canUseLocalOnnxForText(next.text, next.options, nextMode);
            const nextAllowLocal =
              nextMode === 'local-only' ||
              nextUsesLocalOnnx ||
              (nextMode === 'local-first' && (!nextWantsArabic || hasLocalArabic));
            if (!nextAllowLocal && !result.isBackupModel) {
              next.prefetchPromise = this.fetchPcmStreamBuffer(next);
            }
          }
          const engine: TtsEngine = result.cached ? 'gemini-cache' : 'gemini-stream';
          await this.playPcmBuffers(result, engine, item, gen);
          continue;
        }

        if (
          !this.fallbackNoticeSentForTurn &&
          result.reason &&
          result.reason !== 'fallback-after-abort'
        ) {
          this.fallbackNoticeSentForTurn = true;
          const latestCd = this.getNeuralCooldownInfo();
          if (latestCd.dailyQuotaExhausted && !hasLocalArabic && wantsArabic) {
            const waitLabel = formatRetryWindowAr(latestCd);
            item.options.onFallbackNotice?.(
              `الرد النصي شغال تمام — الحصة اليومية للصوت السحابي انتهت مؤقتاً (${waitLabel})، ومفيش صوت عربي محلي مثبّت على الجهاز. لم يُستخدم صوت إنجليزي للعربية.`
            );
          } else {
            item.options.onFallbackNotice?.(result.reason);
          }
        }
      } else if (!allowLocalFirst && !this.fallbackNoticeSentForTurn && effectiveMode === 'cloud-optional') {
        this.fallbackNoticeSentForTurn = true;
        const latestCd = this.getNeuralCooldownInfo();
        const waitLabel = formatRetryWindowAr(latestCd);
        const notice = hasLocalArabic
          ? `تم التحويل تلقائياً لصوت عربي محلي بدون حصة (${waitLabel}).`
          : latestCd.dailyQuotaExhausted
            ? `الرد النصي شغال تمام — الصوت السحابي وصل للحد اليومي (${waitLabel}) ومفيش صوت عربي محلي مثبّت على الجهاز حالياً.`
            : `${latestCd.reason || 'الصوت السحابي في انتظار مؤقت.'} (${waitLabel}) — تم منع استخدام صوت إنجليزي (en-US) للجمل العربية.`;
        item.options.onFallbackNotice?.(notice);
      }

      if (gen !== this.generation) break;

      // Speak via local Browser Speech ONLY with matching language voice (never feed Arabic to en-US!)
      this.spokenIds.add(item.id);
      const playedAny = await this.playBrowserFallback(item, gen);
      if (playedAny && this.queue.length > 0 && gen === this.generation) {
        await new Promise<void>((r) => window.setTimeout(r, 12));
      }
    }

    if (gen === this.generation) {
      this.processingQueue = false;
      this.speaking = false;
      this.currentEngine = null;
      this.currentOnLevel?.(0);
      this.lastTurnEndCallback?.();
      this.lastTurnEndCallback = null;
    }
  }

  private startMouthMeter(): void {
    if (this.rafId !== null || !this.analyser) return;
    const data = new Uint8Array(this.analyser.frequencyBinCount);
    const loop = () => {
      if (!this.speaking || !this.analyser) {
        this.currentOnLevel?.(0);
        this.rafId = null;
        return;
      }
      this.analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const s = (data[i] - 128) / 128;
        sum += s * s;
      }
      const rms = Math.sqrt(sum / data.length);
      this.currentOnLevel?.(Math.min(1, rms * 3.8));
      this.rafId = window.requestAnimationFrame(loop);
    };
    this.rafId = window.requestAnimationFrame(loop);
  }

  private async playFloat32Audio(
    samples: Float32Array,
    sampleRate: number,
    engine: TtsEngine,
    item: QueueItem,
    gen: number,
    meta: { synthMs: number; rtf: number }
  ): Promise<void> {
    const spokenType = detectSpokenLanguageType(item.text);
    this.unlockAudio();
    if (!this.audioCtx || !this.analyser) {
      item.options.onSentenceResult?.({
        text: item.text,
        engine: 'none',
        voiceName: 'Kareem (Piper ar_JO-kareem-medium ONNX fp16)',
        language: 'ar-JO',
        firstAudioMs: null,
        totalMs: meta.synthMs,
        errorCode: 'AUDIO_CONTEXT_ERROR',
        spokenType,
        status: 'error',
        note: 'تعذر تهيئة AudioContext لتشغيل الصوت المحلي.',
      });
      return;
    }

    const copied = new Float32Array(new ArrayBuffer(samples.length * 4));
    copied.set(samples);
    const buffer = this.audioCtx.createBuffer(1, copied.length, sampleRate);
    buffer.copyToChannel(copied, 0);

    if (gen !== this.generation) return;

    this.speaking = true;
    this.currentEngine = engine;
    const firstAudioMs = Math.round(performance.now() - item.enqueuedAt);
    const report: ActiveVoiceReport = {
      engine,
      activeOrigin: 'local',
      voiceName: 'Kareem (Piper ar_JO-kareem-medium ONNX fp16)',
      language: 'ar-JO',
      isGenuineEgyptian: false,
      spokenType,
      status: 'spoken',
      dialectNoteAr: 'صوت محلي أوفلاين بدون حصة (Kareem — أردني/فصحى ar-JO، ليس مصرياً)',
      dialectNoteEn:
        'Bundled offline local voice, no quota (Kareem — Jordanian/MSA ar-JO, not Egyptian)',
    };
    this.lastVoiceReport = report;
    item.options.onVoiceReport?.(report);
    item.options.onStart?.(engine);
    item.options.onSentenceResult?.({
      text: item.text,
      engine,
      voiceName: report.voiceName,
      language: 'ar-JO',
      model: 'ar_JO-kareem-medium-fp16',
      firstAudioMs,
      totalMs: meta.synthMs,
      bytesReceived: copied.byteLength,
      spokenType,
      status: 'spoken',
      note: `تم النطق محلياً بدون حصة (RTF ${meta.rtf}) · أردني/فصحى (ar-JO)`,
    });

    if (!this.firstAudioReportedForTurn) {
      this.firstAudioReportedForTurn = true;
      item.options.onFirstAudio?.(engine, firstAudioMs);
    }

    this.startMouthMeter();

    const source = this.audioCtx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.analyser);
    this.activeSources.add(source);

    await new Promise<void>((resolve) => {
      source.onended = () => {
        this.activeSources.delete(source);
        resolve();
      };
      source.start();
    });
  }

  private async playPcmBuffers(
    result: PrefetchResult,
    engine: TtsEngine,
    item: QueueItem,
    gen: number
  ): Promise<void> {
    const chunks = result.pcmChunks ?? [];
    const sampleRate = result.sampleRate ?? 24000;
    const spokenType = detectSpokenLanguageType(item.text);

    this.unlockAudio();
    if (!this.audioCtx || !this.analyser) {
      item.options.onSentenceResult?.({
        text: item.text,
        engine: 'none',
        voiceName: item.options.voice,
        language: item.options.language,
        model: result.model,
        isBackupModel: result.isBackupModel,
        headersMs: result.headersMs ?? null,
        firstAudioMs: null,
        totalMs: result.totalMs ?? null,
        bytesReceived: result.bytesReceived ?? 0,
        errorCode: 'AUDIO_DECODE_ERROR',
        spokenType,
        status: 'error',
        note: 'تعذر تهيئة AudioContext لتشغيل الصوت.',
      });
      return;
    }

    const decodeStart = performance.now();
    const buffers: AudioBuffer[] = [];
    try {
      for (const chunk of chunks) {
        if (gen !== this.generation) return;
        const samples = pcm16ToFloat32(chunk);
        if (samples.length === 0) continue;
        const buffer = this.audioCtx.createBuffer(1, samples.length, sampleRate);
        buffer.copyToChannel(samples, 0);
        buffers.push(buffer);
      }
    } catch {
      const decodeMs = Math.round(performance.now() - decodeStart);
      item.options.onSentenceResult?.({
        text: item.text,
        engine: 'none',
        voiceName: item.options.voice,
        language: item.options.language,
        model: result.model,
        isBackupModel: result.isBackupModel,
        headersMs: result.headersMs ?? null,
        firstAudioMs: null,
        decodeMs,
        totalMs: result.totalMs ?? null,
        bytesReceived: result.bytesReceived ?? 0,
        errorCode: 'AUDIO_DECODE_ERROR',
        spokenType,
        status: 'error',
        note: 'فشل فك ترميز الصوت الخام (AUDIO_DECODE_ERROR).',
      });
      return;
    }

    const decodeMs = Math.round(performance.now() - decodeStart);
    if (buffers.length === 0) {
      item.options.onSentenceResult?.({
        text: item.text,
        engine: 'none',
        voiceName: item.options.voice,
        language: item.options.language,
        model: result.model,
        headersMs: result.headersMs ?? null,
        firstAudioMs: null,
        decodeMs,
        totalMs: result.totalMs ?? null,
        bytesReceived: 0,
        errorCode: 'EMPTY_AUDIO',
        spokenType,
        status: 'error',
        note: 'بيانات الصوت فارغة (EMPTY_AUDIO).',
      });
      return;
    }

    this.speaking = true;
    this.currentEngine = engine;
    const firstAudioMs = Math.round(performance.now() - item.enqueuedAt);
    const report: ActiveVoiceReport = {
      engine,
      activeOrigin: engine === 'gemini-cache' ? 'local' : 'cloud',
      voiceName: item.options.voice,
      language: item.options.language,
      isGenuineEgyptian: null,
      spokenType,
      status: 'spoken',
      dialectNoteAr:
        item.options.language === 'ar-EG'
          ? `صوت سحابي اختياري (${result.model || 'Gemini'}) بتوجيه لهجة مصرية`
          : `صوت سحابي اختياري (${result.model || 'Gemini'}) بالإنجليزية`,
      dialectNoteEn:
        item.options.language === 'ar-EG'
          ? `Optional cloud voice (${result.model || 'Gemini'}) guided for Egyptian Arabic`
          : `Optional cloud voice (${result.model || 'Gemini'}) (English)`,
    };
    this.lastVoiceReport = report;
    item.options.onVoiceReport?.(report);
    item.options.onStart?.(engine);
    item.options.onSentenceResult?.({
      text: item.text,
      engine,
      voiceName: item.options.voice,
      language: item.options.language,
      model: result.model,
      isBackupModel: result.isBackupModel,
      headersMs: result.headersMs ?? null,
      firstAudioMs,
      decodeMs,
      totalMs: result.totalMs ?? null,
      bytesReceived: result.bytesReceived ?? 0,
      attempts: result.attempts,
      spokenType,
      status: 'spoken',
      note:
        engine === 'gemini-cache'
          ? 'تم التشغيل من ذاكرة الصوت العصبي'
          : result.isBackupModel && result.model
            ? `تم التشغيل عبر الموديل الاحتياطي (${result.model})`
            : `تم التشغيل عبر ${result.model || 'Gemini Neural TTS'}`,
    });

    if (!this.firstAudioReportedForTurn) {
      this.firstAudioReportedForTurn = true;
      item.options.onFirstAudio?.(engine, firstAudioMs);
    }

    this.startMouthMeter();

    let nextStart = this.audioCtx.currentTime;
    const waitNodes: Promise<void>[] = [];

    for (const buffer of buffers) {
      if (gen !== this.generation) break;
      const source = this.audioCtx.createBufferSource();
      source.buffer = buffer;
      source.connect(this.analyser);
      this.activeSources.add(source);

      const p = new Promise<void>((resolve) => {
        source.onended = () => {
          this.activeSources.delete(source);
          resolve();
        };
      });
      waitNodes.push(p);
      source.start(nextStart);
      nextStart += buffer.duration;
    }

    await Promise.all(waitNodes);
  }

  private async playBrowserFallback(item: QueueItem, gen: number): Promise<boolean> {
    const spokenType = detectSpokenLanguageType(item.text);

    if (!this.isBrowserSpeechAvailable()) {
      const cd = this.getNeuralCooldownInfo();
      const reason = cd.active
        ? `نطق المتصفح غير مدعوم والصوت العصبي في انتظار مؤقت (${cd.remainingSec}ث).`
        : 'نطق المتصفح غير مدعوم على هذا الجهاز.';
      const unavailableReport: ActiveVoiceReport = {
        engine: 'none',
        voiceName: 'Unavailable',
        language: item.options.language,
        isGenuineEgyptian: false,
        spokenType,
        status: 'unavailable',
        blockedReason: reason,
        dialectNoteAr: reason,
        dialectNoteEn: 'Browser speech synthesis is unavailable on this device.',
      };
      this.lastVoiceReport = unavailableReport;
      item.options.onVoiceReport?.(unavailableReport);
      item.options.onSentenceResult?.({
        text: item.text,
        engine: 'none',
        voiceName: 'Unavailable',
        language: item.options.language,
        firstAudioMs: null,
        spokenType,
        status: 'error',
        note: reason,
      });
      return false;
    }

    const rawVoices = await this.waitForVoices();
    if (gen !== this.generation) return false;

    const voiceDescriptors = rawVoices.map((v) => ({
      voiceURI: v.voiceURI ?? v.name,
      name: v.name,
      lang: v.lang,
      localService: v.localService,
    }));

    const prepared = prepareTextForSpeech(item.text, item.options.language);
    const segments = splitMixedLanguageSegments(prepared, item.options.language);
    if (segments.length === 0) return false;

    const genderPref: VoiceGenderPref = item.options.voiceGenderPref ?? 'male';
    const arabicChoice = selectBestArabicVoice(voiceDescriptors, item.options.browserVoiceURI, genderPref);
    const englishChoice = selectBestEnglishVoice(voiceDescriptors, genderPref);

    let spokeAny = false;
    let blockedAnyArabic = false;
    let lastVoiceName = 'none';
    let lastLang: string = item.options.language;
    let sentenceFirstAudioMs: number | null = null;
    let reportedPrimaryArabic = false;
    let blockedNote = '';

    for (let i = 0; i < segments.length; i++) {
      if (gen !== this.generation) return false;
      const seg = segments[i];
      const isArabicSeg = seg.lang === 'ar-EG';
      const chosenInfo = isArabicSeg ? arabicChoice : englishChoice;

      // HARD GUARD: Never use Microsoft David or ANY en-US / non-Arabic voice for Arabic speech!
      if (isArabicSeg && (!chosenInfo || !chosenInfo.isArabic)) {
        blockedAnyArabic = true;
        const cd = this.getNeuralCooldownInfo();
        const isOfflineNow =
          Boolean(item.options.offlineMode) ||
          (typeof navigator !== 'undefined' && navigator.onLine === false);
        const reasonAr = isOfflineNow
          ? 'وضع أوفلاين مفعّل: الرد النصي شغال تمام، لكن مفيش صوت عربي محلي مثبّت على الجهاز. نزّل حزمة صوت عربي من إعدادات الجهاز.'
          : cd.active
            ? `مفيش صوت عربي محلي مثبّت على الجهاز، والصوت السحابي الاختياري متوقف (${formatRetryWindowAr(cd)}). تم منع استخدام صوت إنجليزي للعربية.`
            : 'الرد النصي شغال تمام — مفيش صوت عربي محلي مثبّت على الجهاز. تم منع استخدام صوت إنجليزي (en-US) للجمل العربية.';
        blockedNote = reasonAr;
        this.blockedArabicSentences.push(item.text);

        const blockedReport: ActiveVoiceReport = {
          engine: 'none',
          activeOrigin: 'none',
          voiceName: 'لا يوجد صوت عربي محلي',
          language: 'ar-EG',
          isGenuineEgyptian: false,
          spokenType,
          status: 'blocked',
          blockedReason: reasonAr,
          dialectNoteAr: reasonAr,
          dialectNoteEn:
            'No local Arabic voice installed on this device. Non-Arabic voices (e.g. Microsoft David en-US) are strictly blocked for Arabic speech.',
        };
        reportedPrimaryArabic = true;
        this.lastVoiceReport = blockedReport;
        item.options.onVoiceReport?.(blockedReport);
        item.options.onBlockedArabic?.({
          text: item.text,
          reason: reasonAr,
          remainingSec: cd.remainingSec,
        });
        if (!this.fallbackNoticeSentForTurn) {
          this.fallbackNoticeSentForTurn = true;
          item.options.onFallbackNotice?.(reasonAr);
        }
        continue;
      }

      const nativeVoice = chosenInfo
        ? rawVoices.find(
            (v) => (v.voiceURI ?? v.name) === chosenInfo.voiceURI && v.name === chosenInfo.name
          ) ?? rawVoices.find((v) => v.name === chosenInfo.name)
        : undefined;

      // Secondary guard: if matching native voice object is missing for Arabic, still refuse browser default!
      if (isArabicSeg && (!nativeVoice || !nativeVoice.lang.toLowerCase().startsWith('ar'))) {
        blockedAnyArabic = true;
        blockedNote = 'تم منع استخدام الصوت الافتراضي غير العربي لنطق جملة عربية.';
        this.blockedArabicSentences.push(item.text);
        continue;
      }

      const report: ActiveVoiceReport = chosenInfo
        ? isArabicSeg
          ? {
              engine: 'browser-fallback',
              activeOrigin: 'local',
              voiceName: chosenInfo.name,
              language: chosenInfo.lang,
              isGenuineEgyptian: chosenInfo.isGenuineEgyptian,
              spokenType,
              status: 'spoken',
              dialectNoteAr: chosenInfo.isGenuineEgyptian
                ? `صوت محلي مصري حقيقي (${chosenInfo.lang})${
                    chosenInfo.genderHint === 'male'
                      ? ' · ذكر'
                      : chosenInfo.genderHint === 'female'
                        ? ' · أنثى'
                        : ''
                  }`
                : `صوت عربي محلي (${chosenInfo.dialectLabelAr}) — ليس مصرياً`,
              dialectNoteEn: chosenInfo.isGenuineEgyptian
                ? `Local genuine Egyptian Arabic (${chosenInfo.lang})${
                    chosenInfo.genderHint === 'male'
                      ? ' · male'
                      : chosenInfo.genderHint === 'female'
                        ? ' · female'
                        : ''
                  }`
                : `Local Arabic voice (${chosenInfo.dialectLabelEn}) — not Egyptian`,
            }
          : {
              engine: 'browser-fallback',
              activeOrigin: 'local',
              voiceName: chosenInfo.name,
              language: chosenInfo.lang,
              isGenuineEgyptian: null,
              spokenType,
              status: 'spoken',
              dialectNoteAr: `صوت محلي إنجليزي مخصص للنص الإنجليزي فقط (${chosenInfo.lang})`,
              dialectNoteEn: `Local English voice used strictly for English text (${chosenInfo.lang})`,
            }
        : {
            engine: 'browser-fallback',
            activeOrigin: 'local',
            voiceName: 'Browser default (en)',
            language: 'en-US',
            isGenuineEgyptian: null,
            spokenType,
            status: 'spoken',
            dialectNoteAr: 'صوت المتصفح الافتراضي للنص الإنجليزي فقط.',
            dialectNoteEn: 'Browser default voice used strictly for English text.',
          };

      if (isArabicSeg) {
        reportedPrimaryArabic = true;
        this.lastVoiceReport = report;
        item.options.onVoiceReport?.(report);
      } else if (!reportedPrimaryArabic) {
        this.lastVoiceReport = report;
        item.options.onVoiceReport?.(report);
      }

      const segResult = await this.speakSingleBrowserSegment(seg.text, seg.lang, nativeVoice, item, gen);
      if (segResult.ok) {
        spokeAny = true;
        lastVoiceName = chosenInfo?.name || 'Browser default (en)';
        lastLang = chosenInfo?.lang || seg.lang;
        if (sentenceFirstAudioMs === null && segResult.firstAudioMs !== null) {
          sentenceFirstAudioMs = segResult.firstAudioMs;
        }
      }

      // Shorter natural gap between mixed-language segments
      if (i < segments.length - 1 && gen === this.generation && segResult.ok) {
        await new Promise<void>((r) => window.setTimeout(r, 25));
      }
    }

    item.options.onSentenceResult?.({
      text: item.text,
      engine: spokeAny ? 'browser-fallback' : 'none',
      voiceName: spokeAny ? lastVoiceName : 'لا يوجد صوت عربي محلي',
      language: spokeAny ? lastLang : 'ar-EG',
      firstAudioMs: sentenceFirstAudioMs,
      spokenType,
      status: blockedAnyArabic && !spokeAny ? 'blocked' : spokeAny ? 'spoken' : 'error',
      note: blockedAnyArabic && !spokeAny
        ? blockedNote
        : blockedAnyArabic && spokeAny
          ? 'تم نطق الجزء الإنجليزي فقط ومنع الصوت الإنجليزي من نطق الجزء العربي.'
          : spokeAny
            ? 'تم النطق عبر صوت المتصفح المطابق للغة'
            : 'لم يبدأ محرك النطق',
    });

    return spokeAny;
  }

  private speakSingleBrowserSegment(
    text: string,
    segLang: 'ar-EG' | 'en-US',
    nativeVoice: SpeechSynthesisVoice | undefined,
    item: QueueItem,
    gen: number
  ): Promise<{ ok: boolean; firstAudioMs: number | null }> {
    return new Promise<{ ok: boolean; firstAudioMs: number | null }>((resolve) => {
      let settled = false;
      let watchdog: number | null = null;
      let firstAudioMs: number | null = null;

      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = nativeVoice?.lang || segLang;
      if (nativeVoice) {
        utterance.voice = nativeVoice;
      }

      const cState = item.options.characterState;
      const expr = item.options.expression;
      const genderPref = item.options.voiceGenderPref ?? 'male';
      const basePitch = genderPref === 'female' ? 1.06 : genderPref === 'male' ? 0.98 : 1.0;

      // Soft, youthful, consistent medium pace with calm natural modulation
      if (cState === 'LAUGHING') {
        utterance.rate = segLang === 'ar-EG' ? 1.04 : 1.06;
        utterance.pitch = basePitch + 0.05;
      } else if (cState === 'HAPPY' || expr === 'happy') {
        utterance.rate = segLang === 'ar-EG' ? 1.02 : 1.03;
        utterance.pitch = basePitch + 0.03;
      } else if (cState === 'SURPRISED' || expr === 'excited') {
        utterance.rate = segLang === 'ar-EG' ? 1.0 : 1.02;
        utterance.pitch = basePitch + 0.05;
      } else if (cState === 'THINKING' || expr === 'thinking') {
        utterance.rate = segLang === 'ar-EG' ? 0.93 : 0.94;
        utterance.pitch = basePitch - 0.03;
      } else if (cState === 'SLEEPING' || cState === 'YAWNING' || expr === 'tired') {
        utterance.rate = segLang === 'ar-EG' ? 0.87 : 0.89;
        utterance.pitch = basePitch - 0.06;
      } else if (cState === 'SAD' || expr === 'sad') {
        utterance.rate = segLang === 'ar-EG' ? 0.9 : 0.92;
        utterance.pitch = basePitch - 0.06;
      } else {
        utterance.rate = segLang === 'ar-EG' ? 0.97 : 0.98;
        utterance.pitch = basePitch;
      }

      let boundaryBoost = 0;
      let sawBoundary = false;
      utterance.onboundary = () => {
        sawBoundary = true;
        boundaryBoost = 0.85;
      };

      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (watchdog !== null) {
          window.clearTimeout(watchdog);
          watchdog = null;
        }
        if (this.synthTimer !== null) {
          window.clearInterval(this.synthTimer);
          this.synthTimer = null;
        }
        this.currentOnLevel?.(0);
        resolve({ ok, firstAudioMs });
      };

      utterance.onstart = () => {
        if (gen !== this.generation) {
          try {
            window.speechSynthesis.cancel();
          } catch {
            // Ignore
          }
          finish(false);
          return;
        }
        firstAudioMs = Math.round(performance.now() - item.enqueuedAt);
        const startedAt = performance.now();
        this.speaking = true;
        this.currentEngine = 'browser-fallback';
        item.options.onStart?.('browser-fallback');
        if (!this.firstAudioReportedForTurn) {
          this.firstAudioReportedForTurn = true;
          item.options.onFirstAudio?.('browser-fallback', firstAudioMs);
        }
        let phase = 0;
        if (this.synthTimer !== null) window.clearInterval(this.synthTimer);
        this.synthTimer = window.setInterval(() => {
          phase += 0.38;
          boundaryBoost *= 0.68;
          if (boundaryBoost < 0.02) boundaryBoost = 0;
          if (sawBoundary) {
            // Drive mouth strictly from real word boundaries; rest at 0 during silent gaps
            this.currentOnLevel?.(Math.min(1, boundaryBoost));
          } else if (performance.now() - startedAt > 250) {
            // Gentle fallback only if this browser never fires onboundary events
            const subtle = 0.14 + Math.abs(Math.sin(phase)) * 0.2;
            this.currentOnLevel?.(subtle);
          } else {
            this.currentOnLevel?.(0);
          }
        }, 65);
      };

      utterance.onend = () => finish(true);
      utterance.onerror = () => finish(false);

      // Watchdog prevents silent stall bug on mobile Chrome if onend never fires
      const watchdogMs = Math.max(10_000, text.length * 180 + 4_000);
      watchdog = window.setTimeout(() => {
        if (gen === this.generation && !settled) {
          try {
            window.speechSynthesis.cancel();
          } catch {
            // Ignore
          }
        }
        finish(false);
      }, watchdogMs);

      try {
        if (window.speechSynthesis.paused) {
          window.speechSynthesis.resume();
        }
        window.speechSynthesis.speak(utterance);
      } catch {
        finish(false);
      }
    });
  }
}

export const ttsEngine = new HimazzTtsEngine();
