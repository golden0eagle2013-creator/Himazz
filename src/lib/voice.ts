import { AudioLaughterDetector } from './character';
import type { SupportedLanguage } from './storage';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
  message?: string;
}

interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  }
}

export interface VoiceCallbacks {
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onMicLevel: (level: number) => void;
  onListeningChange: (active: boolean) => void;
  onSpeechDetected?: () => void;
  onSpeechActivity?: (active: boolean) => void;
  onLaughterDetected?: (confidence: number) => void;
  onFatalRecoveryFailure?: (message: string) => void;
  onError: (message: string, code: string) => void;
}

export interface VoiceOptions {
  language: SupportedLanguage;
  continuous: boolean;
  vadSensitivity: number; // 0.1..1.0
  getIsAssistantSpeaking: () => boolean;
  bargeInEnabled: () => boolean;
  onBargeIn?: () => void;
}

export function isSpeechRecognitionSupported(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export class HimazzVoiceEngine {
  private recognition: SpeechRecognitionLike | null = null;
  private mediaStream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private rafId: number | null = null;
  private restartTimer: number | null = null;
  private silenceTimer: number | null = null;
  private stallTimer: number | null = null;

  private shouldListen = false;
  private starting = false;
  private sessionId = 0;
  private muted = false;
  private paused = false;
  private recognitionActive = false;
  private permissionDenied = false;
  private recoveryAttempts = 0;
  private readonly maxRecoveryAttempts = 3;
  private lastTranscript = '';
  private lastFinalText = '';
  private lastFinalAt = 0;
  private networkPaused = false;
  private lastBargeInAt = 0;
  private loudFrames = 0;
  private speechActive = false;
  private laughterDetector = new AudioLaughterDetector();

  private callbacks: VoiceCallbacks;
  private options: VoiceOptions;

  constructor(callbacks: VoiceCallbacks, options: VoiceOptions) {
    this.callbacks = callbacks;
    this.options = options;
  }

  public updateOptions(partial: Partial<VoiceOptions>): void {
    const prevLang = this.options.language;
    this.options = { ...this.options, ...partial };
    if (this.recognition && prevLang !== this.options.language) {
      this.recognition.lang = this.options.language;
      if (this.recognitionActive && this.shouldListen && !this.muted && !this.paused) {
        try {
          this.recognition.stop();
        } catch {
          // Will restart cleanly with new language on end
        }
      }
    }
  }

  public async start(): Promise<boolean> {
    if (this.starting) return true;
    if (this.shouldListen && !this.paused && !this.muted && this.recognitionActive) {
      return true;
    }

    this.starting = true;
    const mySession = ++this.sessionId;
    this.permissionDenied = false;
    this.networkPaused = false;
    this.recoveryAttempts = 0;
    this.shouldListen = true;
    this.paused = false;

    try {
      const micOk = await this.ensureMicrophoneStream(mySession);
      if (mySession !== this.sessionId) {
        return false;
      }
      if (!micOk) {
        this.shouldListen = false;
        this.callbacks.onListeningChange(false);
        return false;
      }

      if (!this.muted) {
        this.startVadLoop();
        if (isSpeechRecognitionSupported()) {
          this.startRecognition(mySession);
        } else {
          this.callbacks.onListeningChange(false);
          this.callbacks.onError(
            this.options.language === 'ar-EG'
              ? 'المتصفح مش بيدعم التعرف المباشر على الصوت هنا. تقدر تستخدم الكتابة أو تجرب متصفح Chrome على أندرويد.'
              : 'Live Speech Recognition is not supported in this browser. Please type or use Chrome on Android.',
            'unsupported'
          );
        }
      }

      return true;
    } finally {
      if (mySession === this.sessionId) {
        this.starting = false;
      }
    }
  }

  public stop(): void {
    this.sessionId++;
    this.starting = false;
    this.shouldListen = false;
    this.paused = false;
    this.networkPaused = false;
    this.recoveryAttempts = 0;
    this.lastTranscript = '';
    this.callbacks.onInterim('');
    this.clearTimers();
    this.stopRecognition();
    this.stopVadLoop();
    this.releaseMediaStream();
    this.callbacks.onMicLevel(0);
    this.callbacks.onListeningChange(false);
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.mediaStream) {
      for (const track of this.mediaStream.getAudioTracks()) {
        track.enabled = !muted;
      }
    }
    if (muted) {
      this.lastTranscript = '';
      this.callbacks.onInterim('');
      this.clearTimers();
      this.stopRecognition();
      this.callbacks.onMicLevel(0);
      this.callbacks.onListeningChange(false);
    } else if (this.shouldListen && !this.paused) {
      this.networkPaused = false;
      void this.resumeCapturePipeline();
    }
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      this.lastTranscript = '';
      this.callbacks.onInterim('');
      this.clearTimers();
      this.stopRecognition();
      this.callbacks.onMicLevel(0);
      this.callbacks.onListeningChange(false);
    } else if (this.shouldListen && !this.muted) {
      this.networkPaused = false;
      void this.resumeCapturePipeline();
    }
  }

  private async resumeCapturePipeline(): Promise<void> {
    const mySession = this.sessionId;
    const hasLiveTrack =
      Boolean(this.mediaStream?.active) &&
      this.mediaStream!.getAudioTracks().some((t) => t.readyState === 'live');
    if (!hasLiveTrack || !this.audioCtx || this.audioCtx.state === 'closed') {
      const ok = await this.ensureMicrophoneStream(mySession);
      if (!ok || mySession !== this.sessionId || !this.shouldListen || this.muted || this.paused) {
        return;
      }
    } else if (this.audioCtx.state === 'suspended') {
      try {
        await this.audioCtx.resume();
      } catch {
        const ok = await this.ensureMicrophoneStream(mySession);
        if (!ok || mySession !== this.sessionId || !this.shouldListen || this.muted || this.paused) {
          return;
        }
      }
    }
    if (mySession !== this.sessionId || !this.shouldListen || this.muted || this.paused) {
      return;
    }
    this.startVadLoop();
    if (isSpeechRecognitionSupported()) {
      this.startRecognition(mySession);
    }
  }

  public isActive(): boolean {
    return this.recognitionActive && this.shouldListen && !this.muted && !this.paused;
  }

  public resetBargeInCooldown(): void {
    this.lastBargeInAt = 0;
  }

  private async ensureMicrophoneStream(mySession: number): Promise<boolean> {
    if (this.mediaStream && this.mediaStream.active) {
      const liveTrack = this.mediaStream.getAudioTracks().some((t) => t.readyState === 'live');
      if (liveTrack) {
        for (const track of this.mediaStream.getAudioTracks()) {
          track.enabled = !this.muted;
        }
        return true;
      }
    }

    // Always clean up any old stream/tracks before requesting a replacement
    this.releaseMediaStream();

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      this.callbacks.onError(
        this.options.language === 'ar-EG'
          ? 'المتصفح مش قادر يوصل للمايكروفون على الصفحة دي.'
          : 'Microphone access is unavailable in this browser context.',
        'no-media-devices'
      );
      return false;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      if (mySession !== this.sessionId || !this.shouldListen) {
        for (const t of stream.getTracks()) t.stop();
        return false;
      }

      this.mediaStream = stream;
      for (const track of stream.getAudioTracks()) {
        track.enabled = !this.muted;
        track.onended = () => {
          if (mySession !== this.sessionId || !this.shouldListen || this.muted || this.paused) return;
          this.scheduleRecovery(mySession, 'track-ended');
        };
        track.onmute = () => {
          if (mySession !== this.sessionId || !this.shouldListen || this.muted || this.paused) return;
          this.callbacks.onMicLevel(0);
        };
        track.onunmute = () => {
          if (mySession !== this.sessionId || !this.shouldListen || this.muted || this.paused) return;
          this.recoveryAttempts = 0;
        };
      }

      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!this.audioCtx || this.audioCtx.state === 'closed') {
        this.audioCtx = new AudioCtx();
      }
      this.audioCtx.onstatechange = () => {
        if (!this.audioCtx || mySession !== this.sessionId || !this.shouldListen || this.muted || this.paused) return;
        if (this.audioCtx.state === 'suspended') {
          this.audioCtx.resume().catch(() => {
            this.scheduleRecovery(mySession, 'audiocontext-suspended');
          });
        }
      };
      if (this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume();
      }
      const source = this.audioCtx.createMediaStreamSource(this.mediaStream);
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.65;
      source.connect(this.analyser);
      return true;
    } catch (err) {
      const name = err instanceof Error ? err.name : 'UnknownError';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        this.permissionDenied = true;
        this.callbacks.onError(
          this.options.language === 'ar-EG'
            ? 'مفيش صلاحية للمايكروفون. اسمح بالمايك من إعدادات المتصفح وجرب تاني.'
            : 'Microphone permission was denied. Please allow microphone access in your browser settings.',
          'permission-denied'
        );
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        this.callbacks.onError(
          this.options.language === 'ar-EG'
            ? 'مفيش مايكروفون متصل بالجهاز دلوقتي.'
            : 'No microphone was detected on this device.',
          'not-found'
        );
      } else {
        this.callbacks.onError(
          this.options.language === 'ar-EG'
            ? 'حصلت مشكلة في تشغيل المايكروفون. جرب تاني.'
            : 'Could not start the microphone. Please try again.',
          name
        );
      }
      return false;
    }
  }

  private emitFinal(rawText: string): void {
    const normalized = rawText.trim().replace(/\s+/g, ' ');
    if (!normalized) return;
    const now = Date.now();
    // Deduplicate duplicate final events fired by Chrome continuous SpeechRecognition
    if (this.lastFinalText === normalized && now - this.lastFinalAt < 1600) {
      return;
    }
    this.lastFinalText = normalized;
    this.lastFinalAt = now;
    if (this.options.getIsAssistantSpeaking() && this.options.bargeInEnabled()) {
      this.options.onBargeIn?.();
    }
    this.callbacks.onFinal(normalized);
  }

  private flushPendingTranscript(): void {
    const flushed = this.lastTranscript.trim();
    if (!flushed) return;
    this.lastTranscript = '';
    this.callbacks.onInterim('');
    this.emitFinal(flushed);
  }

  private clearStallTimer(): void {
    if (this.stallTimer !== null) {
      window.clearTimeout(this.stallTimer);
      this.stallTimer = null;
    }
  }

  private armStallWatchdog(mySession: number, timeoutMs = 4500): void {
    this.clearStallTimer();
    this.stallTimer = window.setTimeout(() => {
      if (mySession !== this.sessionId || !this.shouldListen || this.muted || this.paused) return;
      if (!this.recognitionActive) {
        this.scheduleRecovery(mySession, 'recognition-stall');
      }
    }, timeoutMs);
  }

  private scheduleRecovery(mySession: number, reason: string): void {
    if (
      mySession !== this.sessionId ||
      !this.shouldListen ||
      this.muted ||
      this.paused ||
      this.permissionDenied ||
      this.networkPaused
    ) {
      return;
    }

    this.flushPendingTranscript();
    this.stopRecognition();
    this.callbacks.onListeningChange(false);

    if (this.recoveryAttempts >= this.maxRecoveryAttempts) {
      const msg =
        this.options.language === 'ar-EG'
          ? 'المايكروفون وقف ومقدرش يرجع يشتغل لوحده. اضغط تشغيل تاني أو اكتب رسالتك.'
          : 'Microphone stopped and could not auto-recover. Tap Start again or type your message.';
      this.shouldListen = false;
      this.stopVadLoop();
      this.releaseMediaStream();
      this.callbacks.onMicLevel(0);
      this.callbacks.onListeningChange(false);
      this.callbacks.onFatalRecoveryFailure?.(msg);
      this.callbacks.onError(msg, reason);
      return;
    }

    const hasLiveTrack =
      Boolean(this.mediaStream?.active) &&
      this.mediaStream!.getAudioTracks().some((t) => t.readyState === 'live');
    const isCleanRestart =
      reason === 'recognition-ended' &&
      this.recoveryAttempts === 0 &&
      hasLiveTrack &&
      Boolean(this.audioCtx && this.audioCtx.state !== 'closed');

    const delays = [600, 1400, 2800];
    const delay = isCleanRestart
      ? 120
      : delays[Math.min(this.recoveryAttempts, delays.length - 1)];
    if (!isCleanRestart) {
      this.recoveryAttempts++;
    }

    if (this.restartTimer !== null) window.clearTimeout(this.restartTimer);
    this.restartTimer = window.setTimeout(async () => {
      if (
        mySession !== this.sessionId ||
        !this.shouldListen ||
        this.muted ||
        this.paused ||
        this.permissionDenied ||
        this.networkPaused
      ) {
        return;
      }
      if (!isCleanRestart) {
        const micOk = await this.ensureMicrophoneStream(mySession);
        if (!micOk || mySession !== this.sessionId) {
          if (mySession === this.sessionId && this.shouldListen) {
            this.scheduleRecovery(mySession, 'mic-reopen-failed');
          }
          return;
        }
      }
      this.startVadLoop();
      if (isSpeechRecognitionSupported()) {
        this.startRecognition(mySession);
      }
    }, delay);
  }

  private startRecognition(mySession: number): void {
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor || this.recognitionActive || this.permissionDenied || mySession !== this.sessionId) return;

    this.stopRecognition();
    const rec = new Ctor();
    rec.lang = this.options.language;
    rec.continuous = this.options.continuous;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      if (mySession !== this.sessionId) {
        try { rec.abort(); } catch { /* ignore */ }
        return;
      }
      this.clearStallTimer();
      this.recognitionActive = true;
      this.recoveryAttempts = 0;
      this.callbacks.onListeningChange(true);
    };

    rec.onresult = (event) => {
      if (mySession !== this.sessionId || this.muted || this.paused) return;

      // Skip capturing self-echo while assistant speaks unless barge-in is enabled
      if (this.options.getIsAssistantSpeaking() && !this.options.bargeInEnabled()) {
        return;
      }

      let interim = '';
      let finalChunk = '';

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const transcript = res[0]?.transcript ?? '';
        if (res.isFinal) {
          finalChunk += transcript;
        } else {
          interim += transcript;
        }
      }

      if (interim.trim()) {
        this.lastTranscript = interim.trim();
        this.callbacks.onInterim(this.lastTranscript);
        this.resetSilenceTimer();
      }

      if (finalChunk.trim()) {
        this.clearSilenceTimer();
        this.lastTranscript = '';
        this.callbacks.onInterim('');
        this.emitFinal(finalChunk);
      }
    };

    rec.onerror = (event) => {
      if (mySession !== this.sessionId) return;
      const code = event.error || 'unknown';
      if (code === 'no-speech' || code === 'aborted') {
        return;
      }
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        this.permissionDenied = true;
        this.shouldListen = false;
        this.clearTimers();
        this.stopRecognition();
        this.stopVadLoop();
        this.releaseMediaStream();
        this.callbacks.onListeningChange(false);
        this.callbacks.onError(
          this.options.language === 'ar-EG'
            ? 'المتصفح رفض صلاحية التعرف على الصوت. اتأكد من سماح المايكروفون.'
            : 'Speech recognition permission was blocked by the browser.',
          code
        );
        return;
      }
      if (code === 'audio-capture') {
        this.scheduleRecovery(mySession, 'audio-capture');
        return;
      }
      if (code === 'network') {
        this.networkPaused = true;
        this.clearTimers();
        this.callbacks.onListeningChange(false);
        this.callbacks.onError(
          this.options.language === 'ar-EG'
            ? 'في مشكلة في الاتصال بخدمة التعرف على الصوت. اضغط المايك للمحاولة تاني أو اكتب رسالتك.'
            : 'Network issue with speech recognition. Tap the mic to retry or type your message.',
          code
        );
      }
    };

    rec.onend = () => {
      if (mySession !== this.sessionId) return;
      this.clearStallTimer();
      this.recognitionActive = false;
      this.callbacks.onListeningChange(false);

      // Flush pending interim transcript if recognition closed after user paused speaking
      if (this.lastTranscript.trim() && this.shouldListen && !this.muted && !this.paused && !this.networkPaused) {
        this.flushPendingTranscript();
      }

      // Capped exponential-backoff auto-recovery when continuous listening is active
      if (
        this.shouldListen &&
        !this.muted &&
        !this.paused &&
        !this.permissionDenied &&
        !this.networkPaused &&
        this.options.continuous
      ) {
        this.scheduleRecovery(mySession, 'recognition-ended');
      }
    };

    this.recognition = rec;
    this.armStallWatchdog(mySession);
    try {
      rec.start();
    } catch {
      this.clearStallTimer();
      this.recognitionActive = false;
      this.callbacks.onListeningChange(false);
      this.scheduleRecovery(mySession, 'recognition-start-failed');
    }
  }

  private stopRecognition(): void {
    this.clearStallTimer();
    if (this.recognition) {
      const rec = this.recognition;
      this.recognition = null;
      rec.onend = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onstart = null;
      try {
        rec.abort();
      } catch {
        // Ignore
      }
    }
    this.recognitionActive = false;
  }

  private resetSilenceTimer(): void {
    this.clearSilenceTimer();
    const pending = this.lastTranscript.trim();
    const endsWithSentencePunct = /[؟?!.۔]$/.test(pending);
    const delayMs = endsWithSentencePunct ? 850 : 1050;
    this.silenceTimer = window.setTimeout(() => {
      if (!this.lastTranscript.trim() || this.muted || this.paused) return;
      // Do not cut the user off if live VAD detects they are still actively speaking
      if (this.speechActive) {
        this.silenceTimer = window.setTimeout(() => {
          if (this.lastTranscript.trim() && !this.muted && !this.paused) {
            const flushed = this.lastTranscript.trim();
            this.lastTranscript = '';
            this.callbacks.onInterim('');
            this.emitFinal(flushed);
          }
        }, 350);
        return;
      }
      const flushed = this.lastTranscript.trim();
      this.lastTranscript = '';
      this.callbacks.onInterim('');
      this.emitFinal(flushed);
    }, delayMs);
  }

  private clearSilenceTimer(): void {
    if (this.silenceTimer) {
      window.clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
  }

  private startVadLoop(): void {
    if (this.rafId !== null || !this.analyser) return;
    const data = new Uint8Array(this.analyser.frequencyBinCount);

    const tick = () => {
      if (!this.analyser || !this.shouldListen || this.muted || this.paused) {
        this.rafId = null;
        this.callbacks.onMicLevel(0);
        return;
      }

      this.analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / data.length);
      const normalized = Math.min(1, rms * 5.2);
      this.callbacks.onMicLevel(normalized);

      // Threshold scales inversely with sensitivity slider (0.1 = strict, 1.0 = sensitive)
      const speechThreshold = 0.42 - this.options.vadSensitivity * 0.28;
      if (normalized > speechThreshold) {
        this.loudFrames++;
        if (this.loudFrames >= 4) {
          if (!this.speechActive) {
            this.speechActive = true;
            this.callbacks.onSpeechActivity?.(true);
          }
          this.callbacks.onSpeechDetected?.();
          if (
            this.options.getIsAssistantSpeaking() &&
            this.options.bargeInEnabled() &&
            normalized > speechThreshold + 0.14 &&
            Date.now() - this.lastBargeInAt > 1200
          ) {
            this.lastBargeInAt = Date.now();
            this.options.onBargeIn?.();
          }
        }
      } else {
        this.loudFrames = Math.max(0, this.loudFrames - 1);
        if (this.speechActive && this.loudFrames === 0) {
          this.speechActive = false;
          this.callbacks.onSpeechActivity?.(false);
        }
      }

      // Confidence-aware laughter burst detection from real active microphone audio
      if (!this.options.getIsAssistantSpeaking()) {
        const laugh = this.laughterDetector.sample(normalized, performance.now());
        if (laugh.detected) {
          this.callbacks.onLaughterDetected?.(laugh.confidence);
        }
      }

      this.rafId = window.requestAnimationFrame(tick);
    };

    this.rafId = window.requestAnimationFrame(tick);
  }

  private stopVadLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private clearTimers(): void {
    if (this.restartTimer) {
      window.clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.clearStallTimer();
    this.clearSilenceTimer();
  }

  private releaseMediaStream(): void {
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        track.onended = null;
        track.onmute = null;
        track.onunmute = null;
        track.stop();
      }
      this.mediaStream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.onstatechange = null;
      this.audioCtx.close().catch(() => undefined);
      this.audioCtx = null;
    }
    this.analyser = null;
  }
}
