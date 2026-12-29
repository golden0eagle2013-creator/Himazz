import {
  History,
  Mic,
  MicOff,
  Pause,
  Play,
  Send,
  Settings,
  Smile,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  type ActiveDrawer,
  ExpressionsDrawer,
  HistoryDrawer,
  SettingsDrawer,
  type VoiceTestStatus,
} from './components/Drawers';
import { type AssistantPhase, OledFace } from './components/OledFace';
import { OfflineIndicator } from './components/PWAInstallButton';
import { SafeMarkdown } from './components/SafeMarkdown';
import { ChatStreamError, fetchHealth, type HealthResponse, streamChatMessage } from './lib/ai';
import {
  CHARACTER_POSES,
  type CharacterState,
  characterStateToExpression,
  detectTextReaction,
  expressionToCharacterState,
  getInactivityState,
  type LaughVariant,
  matchDirectCharacterCommand,
  matchFastLocalQuery,
  pickIdleComment,
  pickNextLaughVariant,
  resolveCharacterState,
} from './lib/character';
import { type PerformanceMetrics, recordPerformance } from './lib/diagnostics';
import { type Expression } from './lib/face';
import { sanitizeUserMessage } from './lib/sanitize';
import { SentenceChunker } from './lib/sentenceQueue';
import {
  type ActiveVoiceReport,
  VOICE_TEST_SENTENCES,
  type VoiceInfo,
} from './lib/speechPrep';
import {
  type ChatMessage,
  clearStoredMessages,
  loadMessages,
  loadSettings,
  saveMessages,
  saveSettings,
  type UserSettings,
} from './lib/storage';
import {
  type LocalArabicVoiceStatus,
  localArabicTts,
} from './lib/localArabicTts';
import {
  type NeuralCooldownInfo,
  type SentenceSpeechResult,
  type TtsEngine,
  ttsEngine,
} from './lib/tts';
import { HimazzVoiceEngine, isSpeechRecognitionSupported } from './lib/voice';

export default function App() {
  const [settings, setSettings] = useState<UserSettings>(() => loadSettings());
  const [messages, setMessages] = useState<ChatMessage[]>(() => loadMessages());
  const [drawer, setDrawer] = useState<ActiveDrawer>('none');
  const [diagnostics, setDiagnostics] = useState<PerformanceMetrics[]>([]);

  const [sessionActive, setSessionActive] = useState(false);
  const [micActive, setMicActive] = useState(false);
  const [micMuted, setMicMuted] = useState(false);
  const [listeningPaused, setListeningPaused] = useState(false);

  const [phase, setPhase] = useState<AssistantPhase>('idle');
  const [expression, setExpression] = useState<Expression>('normal');
  const [audioLevel, setAudioLevel] = useState(0);
  const [micLevel, setMicLevel] = useState(0);

  // Living Character state machine (centralized priority + inactivity + humor/laughter)
  const [reactionState, setReactionState] = useState<CharacterState | null>(null);
  const [previewState, setPreviewState] = useState<CharacterState | null>(null);
  const [laughVariant, setLaughVariant] = useState<LaughVariant>('chuckle');
  const [inactivityState, setInactivityState] = useState<'IDLE' | 'BORED' | 'YAWNING' | 'SLEEPING'>('IDLE');
  const [isWakingUp, setIsWakingUp] = useState(false);

  const [interimText, setInterimText] = useState('');
  const [streamingReply, setStreamingReply] = useState('');
  const [inputText, setInputText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [activeTtsEngine, setActiveTtsEngine] = useState<TtsEngine | null>(null);
  const [activeVoiceReport, setActiveVoiceReport] = useState<ActiveVoiceReport | null>(() =>
    ttsEngine.getLastVoiceReport()
  );
  const [localVoiceStatus, setLocalVoiceStatus] = useState<LocalArabicVoiceStatus>(() =>
    localArabicTts.getStatus()
  );
  const [arabicVoices, setArabicVoices] = useState<VoiceInfo[]>(() =>
    ttsEngine.getAvailableArabicVoices(settings.voiceGenderPref)
  );
  const [allVoicesCount, setAllVoicesCount] = useState<number>(() =>
    ttsEngine.getAllVoices().length
  );
  const [idleComment, setIdleComment] = useState<string | null>(null);
  const [voiceTestStatus, setVoiceTestStatus] = useState<VoiceTestStatus>({
    running: false,
    currentIndex: -1,
    completed: 0,
    total: VOICE_TEST_SENTENCES.length,
    results: VOICE_TEST_SENTENCES.map(() => null),
    lastReport: null,
    error: null,
  });
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [failedPrompt, setFailedPrompt] = useState<string | null>(null);
  const [neuralCooldownInfo, setNeuralCooldownInfo] = useState<NeuralCooldownInfo>(() =>
    ttsEngine.getNeuralCooldownInfo()
  );
  const [neuralCooldownActive, setNeuralCooldownActive] = useState(() =>
    ttsEngine.isNeuralCooldownActive()
  );
  const [noticeBanner, setNoticeBanner] = useState<string | null>(null);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  const isArabic = settings.language === 'ar-EG';
  const speechSupported = isSpeechRecognitionSupported();

  const voiceRef = useRef<HimazzVoiceEngine | null>(null);
  const settingsRef = useRef(settings);
  const messagesRef = useRef(messages);
  const chatAbortRef = useRef<AbortController | null>(null);
  const turnSeqRef = useRef(0);
  const isSendingRef = useRef(false);
  const lastActivityAtRef = useRef(Date.now());
  const inactivityStateRef = useRef<'IDLE' | 'BORED' | 'YAWNING' | 'SLEEPING'>('IDLE');
  const reactionTimerRef = useRef<number | null>(null);
  const wakeTimerRef = useRef<number | null>(null);
  const previewTimerRef = useRef<number | null>(null);
  const laughVariantRef = useRef<LaughVariant>('chuckle');
  const micActiveRef = useRef(false);
  const micMutedRef = useRef(false);
  const listeningPausedRef = useRef(false);
  const phaseRef = useRef<AssistantPhase>('idle');
  const yawnWindowUntilRef = useRef(0);
  const lastYawnAtRef = useRef(0);
  const lastSubmitRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  const lastIdleCommentRef = useRef<string | null>(null);
  const lastIdleCommentAtRef = useRef(0);
  const activePartialRef = useRef<{ id: string; text: string; expression: Expression } | null>(null);
  const streamRafRef = useRef<number | null>(null);
  const pendingStreamTextRef = useRef<string | null>(null);

  settingsRef.current = settings;
  messagesRef.current = messages;
  isSendingRef.current = isSending;
  inactivityStateRef.current = inactivityState;
  laughVariantRef.current = laughVariant;
  micActiveRef.current = micActive;
  micMutedRef.current = micMuted;
  listeningPausedRef.current = listeningPaused;
  phaseRef.current = phase;

  useEffect(() => {
    document.documentElement.lang = isArabic ? 'ar' : 'en';
    document.documentElement.dir = isArabic ? 'rtl' : 'ltr';
    saveSettings(settings);
  }, [settings, isArabic]);

  useEffect(() => {
    saveMessages(messages);
  }, [messages]);

  const refreshHealth = useCallback(async () => {
    try {
      const data = await fetchHealth();
      setHealth(data);
      setHealthError(null);
      if (data.fallbackStatus?.neuralTts) {
        const ext = data.fallbackStatus.externalTts;
        const extUsable =
          Boolean(ext?.configured) &&
          !ext?.dailyQuotaExhausted &&
          ext?.status !== 'cooldown' &&
          ext?.status !== 'error';
        const allExhausted = Boolean(data.fallbackStatus.allVoiceEnginesExhausted) || (
          Boolean(data.fallbackStatus.neuralTts.dailyQuotaExhausted) && !extUsable
        );
        ttsEngine.syncServerCooldown({
          active:
            data.fallbackStatus.neuralTts.status === 'cooldown' ||
            data.fallbackStatus.neuralTts.status === 'exhausted' ||
            allExhausted,
          dailyQuotaExhausted: allExhausted,
          retryAfterKnown: data.fallbackStatus.neuralTts.retryAfterKnown,
          retryAt: data.fallbackStatus.neuralTts.retryAt,
          remainingSec: data.fallbackStatus.neuralTts.cooldownRemainingSec,
          reason: data.fallbackStatus.neuralTts.reason,
          code: data.fallbackStatus.neuralTts.code,
        });
        const info = ttsEngine.getNeuralCooldownInfo();
        setNeuralCooldownInfo(info);
        setNeuralCooldownActive(info.active);
      }
    } catch {
      setHealthError(
        settingsRef.current.language === 'ar-EG'
          ? 'مش قادر أوصل للخادم دلوقتي.'
          : 'Unable to reach backend server.'
      );
    }
  }, []);

  const refreshVoices = useCallback(() => {
    setArabicVoices(ttsEngine.getAvailableArabicVoices(settingsRef.current.voiceGenderPref));
    setAllVoicesCount(ttsEngine.getAllVoices().length);
  }, []);

  useEffect(() => {
    refreshHealth();
  }, [refreshHealth]);

  useEffect(() => {
    if (!neuralCooldownActive) return;
    const t = window.setInterval(() => {
      const info = ttsEngine.getNeuralCooldownInfo();
      setNeuralCooldownInfo(info);
      if (!info.active) {
        setNeuralCooldownActive(false);
        void refreshHealth();
      }
    }, 1000);
    return () => window.clearInterval(t);
  }, [neuralCooldownActive, refreshHealth]);

  useEffect(() => {
    refreshVoices();
    const unsub = ttsEngine.subscribeVoicesChanged(refreshVoices);
    // Short delayed retry for Android Chrome async voice population
    const t = window.setTimeout(refreshVoices, 600);
    return () => {
      unsub();
      window.clearTimeout(t);
    };
  }, [refreshVoices]);

  useEffect(() => {
    return localArabicTts.subscribe(setLocalVoiceStatus);
  }, []);

  useEffect(() => {
    if (drawer === 'settings') {
      refreshVoices();
      const info = ttsEngine.getNeuralCooldownInfo();
      setNeuralCooldownInfo(info);
      setNeuralCooldownActive(info.active);
    }
  }, [drawer, refreshVoices]);

  useEffect(() => {
    if (!noticeBanner) return;
    const t = window.setTimeout(() => setNoticeBanner(null), 7000);
    return () => window.clearTimeout(t);
  }, [noticeBanner]);

  const triggerReaction = useCallback((state: CharacterState, durationMs = 3400) => {
    if (state === 'LAUGHING') {
      const next = pickNextLaughVariant(laughVariantRef.current);
      setLaughVariant(next);
    }
    setReactionState(state);
    if (reactionTimerRef.current) window.clearTimeout(reactionTimerRef.current);
    reactionTimerRef.current = window.setTimeout(() => {
      setReactionState((prev) => (prev === state ? null : prev));
    }, durationMs);
  }, []);

  const registerActivity = useCallback(() => {
    lastActivityAtRef.current = Date.now();
    setIdleComment(null);
    const prevInactive = inactivityStateRef.current;
    if (prevInactive === 'SLEEPING' || prevInactive === 'YAWNING' || prevInactive === 'BORED') {
      setInactivityState('IDLE');
      setIsWakingUp(true);
      if (wakeTimerRef.current) window.clearTimeout(wakeTimerRef.current);
      wakeTimerRef.current = window.setTimeout(() => {
        setIsWakingUp(false);
      }, 1500);
    }
  }, []);

  // Real inactivity timer: 0–30s IDLE, 30–60s BORED, 60–120s occasional YAWNING, >=120s SLEEPING.
  // Strictly blocked while mic is actively listening, thinking, or speaking.
  useEffect(() => {
    const onUserEvent = () => registerActivity();
    const events: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
    events.forEach((ev) => window.addEventListener(ev, onUserEvent, { passive: true }));

    const timer = window.setInterval(() => {
      const isBusy =
        isSendingRef.current ||
        ttsEngine.isSpeaking() ||
        phaseRef.current === 'thinking' ||
        phaseRef.current === 'speaking' ||
        (micActiveRef.current && !micMutedRef.current && !listeningPausedRef.current);

      if (isBusy) {
        lastActivityAtRef.current = Date.now();
        if (inactivityStateRef.current !== 'IDLE') setInactivityState('IDLE');
        return;
      }

      const now = Date.now();
      const elapsed = now - lastActivityAtRef.current;

      // Trigger an occasional ~3.4s yawn every ~18s once idle between 60s and 120s
      if (elapsed >= 60_000 && elapsed < 120_000) {
        if (now >= yawnWindowUntilRef.current && now - lastYawnAtRef.current >= 18_000) {
          lastYawnAtRef.current = now;
          yawnWindowUntilRef.current = now + 3400;
        }
      }
      const yawningNow = now < yawnWindowUntilRef.current;
      const next = getInactivityState(elapsed, { blocked: isBusy, yawningNow });
      if (next !== inactivityStateRef.current) {
        setInactivityState(next);
        if (next === 'IDLE') {
          setIdleComment(null);
        } else if (now - lastIdleCommentAtRef.current >= 22_000) {
          lastIdleCommentAtRef.current = now;
          const comment = pickIdleComment(
            next,
            lastIdleCommentRef.current,
            settingsRef.current.language === 'ar-EG'
          );
          lastIdleCommentRef.current = comment;
          setIdleComment(comment);
        }
      }
    }, 1000);

    return () => {
      events.forEach((ev) => window.removeEventListener(ev, onUserEvent));
      window.clearInterval(timer);
      if (reactionTimerRef.current) window.clearTimeout(reactionTimerRef.current);
      if (wakeTimerRef.current) window.clearTimeout(wakeTimerRef.current);
      if (previewTimerRef.current) window.clearTimeout(previewTimerRef.current);
    };
  }, [registerActivity]);

  const deriveIdleOrListenPhase = useCallback(
    (micRunning: boolean, muted: boolean, paused: boolean): AssistantPhase => {
      if (muted && sessionActive) return 'muted';
      if (micRunning && !paused && !muted) return 'listening';
      return 'idle';
    },
    [sessionActive]
  );

  const handleStopSpeaking = useCallback(() => {
    ttsEngine.stop();
    voiceRef.current?.resetBargeInCooldown();
    setAudioLevel(0);
    setActiveTtsEngine(null);
    setPhase(deriveIdleOrListenPhase(voiceRef.current?.isActive() ?? false, micMuted, listeningPaused));
  }, [deriveIdleOrListenPhase, micMuted, listeningPaused]);

  const handleStopVoiceTest = useCallback(() => {
    turnSeqRef.current++;
    ttsEngine.stop();
    setAudioLevel(0);
    setActiveTtsEngine(null);
    setVoiceTestStatus((prev) => ({ ...prev, running: false, currentIndex: -1 }));
    setPhase(deriveIdleOrListenPhase(voiceRef.current?.isActive() ?? false, micMuted, listeningPaused));
  }, [deriveIdleOrListenPhase, micMuted, listeningPaused]);

  const handleRunVoiceTest = useCallback(() => {
    const cfg = settingsRef.current;
    const myTurn = ++turnSeqRef.current;
    chatAbortRef.current?.abort();
    ttsEngine.stop();
    ttsEngine.resetTurnMetrics();
    ttsEngine.unlockAudio();
    refreshVoices();

    const collectedResults: Array<SentenceSpeechResult | null> = VOICE_TEST_SENTENCES.map(() => null);
    let latestReport: ActiveVoiceReport | null = null;

    setVoiceTestStatus({
      running: true,
      currentIndex: 0,
      completed: 0,
      total: VOICE_TEST_SENTENCES.length,
      results: [...collectedResults],
      lastReport: null,
      error: null,
    });

    VOICE_TEST_SENTENCES.forEach((sentence, idx) => {
      const sentenceLang = idx === 3 ? 'en-US' : 'ar-EG';
      ttsEngine.enqueueSentence({
        text: sentence,
        language: sentenceLang,
        voice: cfg.voice,
        voiceMode: cfg.voiceMode,
        offlineMode: cfg.offlineMode,
        useLocalOnnxArabic: cfg.useLocalOnnxArabic,
        voiceGenderPref: cfg.voiceGenderPref,
        browserVoiceURI: cfg.browserVoiceURI,
        expression: idx === 1 ? 'happy' : 'normal',
        preferBrowserTts: cfg.preferBrowserTts,
        onStart: (engine) => {
          if (myTurn !== turnSeqRef.current) return;
          setActiveTtsEngine(engine);
          setPhase('speaking');
          setVoiceTestStatus((prev) => ({
            ...prev,
            running: true,
            currentIndex: idx,
            completed: idx,
          }));
        },
        onVoiceReport: (report) => {
          if (myTurn !== turnSeqRef.current) return;
          latestReport = report;
          setActiveVoiceReport(report);
          setVoiceTestStatus((prev) => ({
            ...prev,
            lastReport: report,
          }));
        },
        onSentenceResult: (res) => {
          if (myTurn !== turnSeqRef.current) return;
          collectedResults[idx] = res;
          setVoiceTestStatus((prev) => ({
            ...prev,
            results: [...collectedResults],
            completed: collectedResults.filter(Boolean).length,
          }));
        },
        onLevel: (level) => {
          if (myTurn === turnSeqRef.current) setAudioLevel(level);
        },
        onFallbackStateChange: (cooldown) => {
          const info = ttsEngine.getNeuralCooldownInfo();
          setNeuralCooldownInfo(info);
          setNeuralCooldownActive(cooldown);
        },
        onFallbackNotice: (reason) => {
          if (myTurn === turnSeqRef.current) setNoticeBanner(reason);
        },
        onEnd: () => {
          if (myTurn !== turnSeqRef.current) return;
          setAudioLevel(0);
          setActiveTtsEngine(null);
          const info = ttsEngine.getNeuralCooldownInfo();
          setNeuralCooldownInfo(info);
          setNeuralCooldownActive(info.active);
          const spokenCount = collectedResults.filter((r) => r?.status === 'spoken').length;
          const blockedCount = collectedResults.filter((r) => r?.status === 'blocked').length;
          setVoiceTestStatus({
            running: false,
            currentIndex: -1,
            completed: collectedResults.filter(Boolean).length,
            total: VOICE_TEST_SENTENCES.length,
            results: [...collectedResults],
            lastReport: latestReport,
            error:
              spokenCount === 0 && blockedCount === 0
                ? cfg.language === 'ar-EG'
                  ? 'مفيش محرك صوت اشتغل فعلياً على الجهاز ده.'
                  : 'No speech engine actually started on this device.'
                : null,
          });
          void refreshHealth();
          const running = voiceRef.current?.isActive() ?? false;
          setPhase((prev) => {
            if (prev === 'thinking') return prev;
            if (micMuted) return 'muted';
            return running && !listeningPaused ? 'listening' : 'idle';
          });
        },
      });
    });
  }, [listeningPaused, micMuted, refreshVoices, refreshHealth]);

  const replayMessage = useCallback(
    async (
      text: string,
      msgExpression: Expression,
      messageId?: string,
      opts?: { forceRetry?: boolean }
    ) => {
      const cfg = settingsRef.current;
      const myTurn = ++turnSeqRef.current;
      chatAbortRef.current?.abort();
      ttsEngine.stop();
      ttsEngine.resetTurnMetrics();
      ttsEngine.unlockAudio();
      setAudioLevel(0);
      setActiveTtsEngine(null);
      setNoticeBanner(null);

      // Split the full reply into the same sentences used during streaming so cached sentences play instantaneously!
      const chunker = new SentenceChunker();
      const parts = [...chunker.push(text), ...chunker.flush()].filter((s) => s.trim().length > 0);
      const sentences = parts.length > 0 ? parts : [text];
      const dailyExhausted = ttsEngine.isDailyQuotaExhausted();
      const cacheOnly = dailyExhausted;
      const forceRetry = !dailyExhausted && opts?.forceRetry === true;

      for (let i = 0; i < sentences.length; i++) {
        ttsEngine.enqueueSentence({
          text: sentences[i],
          language: cfg.language,
          voice: cfg.voice,
          voiceMode: cfg.voiceMode,
          offlineMode: cfg.offlineMode,
          useLocalOnnxArabic: cfg.useLocalOnnxArabic,
          voiceGenderPref: cfg.voiceGenderPref,
          characterState: expressionToCharacterState(msgExpression),
          browserVoiceURI: cfg.browserVoiceURI,
          expression: msgExpression,
          preferBrowserTts: cfg.preferBrowserTts,
          forceRetry,
          cacheOnly,
          onStart: (engine) => {
            if (myTurn !== turnSeqRef.current) return;
            setActiveTtsEngine(engine);
            setPhase('speaking');
            if (messageId) {
              setMessages((prev) =>
                prev.map((m) => (m.id === messageId ? { ...m, ttsEngine: engine } : m))
              );
            }
          },
          onVoiceReport: (report) => {
            if (myTurn === turnSeqRef.current) setActiveVoiceReport(report);
          },
          onLevel: (level) => {
            if (myTurn === turnSeqRef.current) setAudioLevel(level);
          },
          onFallbackStateChange: (cooldown) => {
            setNeuralCooldownInfo(ttsEngine.getNeuralCooldownInfo());
            setNeuralCooldownActive(cooldown);
          },
          onFallbackNotice: (reason) => {
            if (myTurn === turnSeqRef.current) setNoticeBanner(reason);
          },
          onEnd: () => {
            if (myTurn !== turnSeqRef.current) return;
            setAudioLevel(0);
            setActiveTtsEngine(null);
            const info = ttsEngine.getNeuralCooldownInfo();
            setNeuralCooldownInfo(info);
            setNeuralCooldownActive(info.active);
            void refreshHealth();
            const running = voiceRef.current?.isActive() ?? false;
            setPhase((prev) => {
              if (prev === 'thinking') return prev;
              if (micMuted) return 'muted';
              return running && !listeningPaused ? 'listening' : 'idle';
            });
          },
        });
      }
    },
    [listeningPaused, micMuted, refreshHealth]
  );

  const handleTestSelectedVoice = useCallback(() => {
    const cfg = settingsRef.current;
    const sample =
      cfg.language === 'ar-EG'
        ? 'أهلاً بيك! أنا هيماز، وده اختبار سريع للصوت النشط دلوقتي.'
        : 'Hi there! I am HIMAZZ, and this is a quick test of the selected voice.';
    void replayMessage(sample, 'happy', undefined, { forceRetry: false });
  }, [replayMessage]);

  const submitUserMessage = useCallback(
    async (rawText: string, opts?: { isRetry?: boolean }) => {
      const validation = sanitizeUserMessage(rawText);
      if (!validation.ok) {
        setErrorBanner(validation.error);
        return;
      }

      // Guard duplicate identical submissions while in-flight or fired within 1200ms
      const nowMs = Date.now();
      if (
        !opts?.isRetry &&
        lastSubmitRef.current.text === validation.value &&
        (isSendingRef.current || nowMs - lastSubmitRef.current.at < 1200)
      ) {
        return;
      }
      lastSubmitRef.current = { text: validation.value, at: nowMs };

      // Cancel any scheduled rAF streaming flush from the previous turn
      if (streamRafRef.current !== null) {
        window.cancelAnimationFrame(streamRafRef.current);
        streamRafRef.current = null;
      }
      pendingStreamTextRef.current = null;

      // Preserve any partially generated text from an interrupted previous turn
      const interruptedPartial = activePartialRef.current;
      activePartialRef.current = null;
      if (interruptedPartial && interruptedPartial.text.trim()) {
        const savedPartialMsg: ChatMessage = {
          id: interruptedPartial.id,
          role: 'assistant',
          text: interruptedPartial.text.trim(),
          expression: interruptedPartial.expression,
          timestamp: Date.now(),
        };
        messagesRef.current = [...messagesRef.current, savedPartialMsg];
        setMessages((prev) =>
          prev.some((m) => m.id === savedPartialMsg.id) ? prev : [...prev, savedPartialMsg]
        );
      }

      // Support rapid consecutive turns: immediately cancel previous stream & speech queue
      const myTurn = ++turnSeqRef.current;
      chatAbortRef.current?.abort();
      ttsEngine.stop();
      ttsEngine.resetTurnMetrics();
      setAudioLevel(0);
      setActiveTtsEngine(null);
      setErrorBanner(null);
      setFailedPrompt(null);
      setStreamingReply('');

      const turnStartedAt = performance.now();
      let historyForApi = [...messagesRef.current];
      if (opts?.isRetry) {
        // Strip trailing partial assistant reply (if saved) AND matching trailing user prompt to avoid duplicates
        while (historyForApi.length > 0 && historyForApi[historyForApi.length - 1].role === 'assistant') {
          historyForApi.pop();
        }
        if (
          historyForApi.length > 0 &&
          historyForApi[historyForApi.length - 1].role === 'user' &&
          historyForApi[historyForApi.length - 1].text === validation.value
        ) {
          historyForApi.pop();
        }
      }
      const assistantId = `a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

      if (!opts?.isRetry) {
        const userMsg: ChatMessage = {
          id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: 'user',
          text: validation.value,
          timestamp: Date.now(),
        };
        setMessages((prev) => [...prev, userMsg]);
      }
      setInterimText('');
      setPreviewState(null);
      registerActivity();

      // Instant local direct character commands OR identity/time/date queries (<2ms, zero API latency!)
      const directCmd = matchDirectCharacterCommand(validation.value);
      const localQuery = directCmd ? null : matchFastLocalQuery(validation.value);
      const instantMatch = directCmd ?? localQuery;
      if (instantMatch) {
        const cfg = settingsRef.current;
        const replyText = cfg.language === 'ar-EG' ? instantMatch.replyAr : instantMatch.replyEn;
        const replyExpr = characterStateToExpression(instantMatch.state);
        setExpression(replyExpr);
        setPhase('idle');
        setIsSending(false);
        triggerReaction(instantMatch.state, instantMatch.durationMs);
        setMessages((prev) => [
          ...prev,
          {
            id: assistantId,
            role: 'assistant',
            text: replyText,
            expression: replyExpr,
            timestamp: Date.now(),
          },
        ]);
        const localElapsedMs = Math.round(performance.now() - turnStartedAt);
        setDiagnostics(
          recordPerformance({
            timestamp: Date.now(),
            complexity: 'simple',
            model: 'local-instant',
            historyTurnsSent: 0,
            aiFirstTokenMs: localElapsedMs,
            firstVisibleTextMs: localElapsedMs,
            aiTotalMs: localElapsedMs,
            ttsFirstAudioMs: null,
            speechStartupMs: null,
            ttsEngine: null,
            replyChars: replyText.length,
            queuedSentences: cfg.autoSpeak ? 1 : 0,
          })
        );
        if (cfg.autoSpeak) {
          ttsEngine.enqueueSentence({
            text: replyText,
            language: cfg.language,
            voice: cfg.voice,
            voiceMode: cfg.voiceMode,
            offlineMode: cfg.offlineMode,
            useLocalOnnxArabic: cfg.useLocalOnnxArabic,
            voiceGenderPref: cfg.voiceGenderPref,
            characterState: instantMatch.state,
            browserVoiceURI: cfg.browserVoiceURI,
            expression: replyExpr,
            preferBrowserTts: cfg.preferBrowserTts,
            onStart: (engine) => {
              if (myTurn !== turnSeqRef.current) return;
              setActiveTtsEngine(engine);
              setPhase('speaking');
            },
            onVoiceReport: (report) => {
              if (myTurn === turnSeqRef.current) setActiveVoiceReport(report);
            },
            onLevel: (level) => {
              if (myTurn === turnSeqRef.current) setAudioLevel(level);
            },
            onFallbackNotice: (reason) => {
              if (myTurn === turnSeqRef.current) setNoticeBanner(reason);
            },
            onEnd: () => {
              if (myTurn !== turnSeqRef.current) return;
              setAudioLevel(0);
              setActiveTtsEngine(null);
              const running = voiceRef.current?.isActive() ?? false;
              setPhase(micMuted ? 'muted' : running && !listeningPaused ? 'listening' : 'idle');
            },
          });
        }
        return;
      }

      // Honest Offline Mode fallback (never claims cloud AI replied)
      const isOfflineNow =
        settingsRef.current.offlineMode ||
        (typeof navigator !== 'undefined' && navigator.onLine === false);
      if (isOfflineNow) {
        const cfg = settingsRef.current;
        const offlineReply =
          cfg.language === 'ar-EG'
            ? 'وضع أوفلاين شغال دلوقتي — مش قادر أستخدم الذكاء السحابي بدون إنترنت. تقدر تجرب أوامر مباشرة زي "اضحك"، "ابتسم"، "اتفاجئ"، أو "نام"، وتفك وضع أوفلاين من الإعدادات لما ترجع أونلاين.'
            : 'Offline Mode is active — I cannot reach cloud AI without a connection. You can still use instant local commands like "laugh", "smile", "be surprised", or "sleep", and turn Offline Mode off in Settings when online.';
        setIsSending(false);
        setExpression('confused');
        setPhase('idle');
        setMessages((prev) => [
          ...prev,
          {
            id: assistantId,
            role: 'assistant',
            text: offlineReply,
            expression: 'confused',
            timestamp: Date.now(),
          },
        ]);
        if (cfg.autoSpeak) {
          void replayMessage(offlineReply, 'confused', assistantId, { forceRetry: false });
        }
        return;
      }

      const userReaction = detectTextReaction(validation.value);
      if (userReaction && userReaction.confidence >= 0.62) {
        triggerReaction(userReaction.state, userReaction.state === 'LAUGHING' ? 3800 : 2800);
      }
      setIsSending(true);
      setPhase('thinking');
      setExpression('thinking');

      const controller = new AbortController();
      chatAbortRef.current = controller;

      const chunker = new SentenceChunker();
      let liveExpression: Expression = 'normal';
      let queuedSentences = 0;
      let turnTtsFirstAudioMs: number | null = null;
      let turnSpeechStartupMs: number | null = null;
      let turnTtsEngine: TtsEngine | null = null;
      let aiFirstTokenMs: number | null = null;
      let firstVisibleTextMs: number | null = null;
      let turnComplexity: PerformanceMetrics['complexity'] = 'simple';
      let turnModel = 'gemini-3.5-flash-lite';
      let turnHistoryCount = Math.min(10, historyForApi.length);
      activePartialRef.current = { id: assistantId, text: '', expression: 'normal' };

      const enqueueChunk = (sentence: string) => {
        if (!settingsRef.current.autoSpeak || myTurn !== turnSeqRef.current) return;
        queuedSentences++;
        ttsEngine.enqueueSentence({
          text: sentence,
          language: settingsRef.current.language,
          voice: settingsRef.current.voice,
          voiceMode: settingsRef.current.voiceMode,
          offlineMode: settingsRef.current.offlineMode,
          useLocalOnnxArabic: settingsRef.current.useLocalOnnxArabic,
          voiceGenderPref: settingsRef.current.voiceGenderPref,
          characterState: expressionToCharacterState(liveExpression),
          browserVoiceURI: settingsRef.current.browserVoiceURI,
          expression: liveExpression,
          preferBrowserTts: settingsRef.current.preferBrowserTts,
          onStart: (engine) => {
            if (myTurn !== turnSeqRef.current) return;
            turnTtsEngine = engine;
            setActiveTtsEngine(engine);
            setPhase('speaking');
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, ttsEngine: engine } : m))
            );
          },
          onVoiceReport: (report) => {
            if (myTurn !== turnSeqRef.current) return;
            setActiveVoiceReport(report);
          },
          onFirstAudio: (engine, ttsMs) => {
            if (myTurn !== turnSeqRef.current) return;
            turnTtsEngine = engine;
            turnTtsFirstAudioMs = ttsMs;
            turnSpeechStartupMs = Math.round(performance.now() - turnStartedAt);
          },
          onLevel: (level) => {
            if (myTurn === turnSeqRef.current) setAudioLevel(level);
          },
          onFallbackStateChange: (cooldown) => {
            setNeuralCooldownInfo(ttsEngine.getNeuralCooldownInfo());
            setNeuralCooldownActive(cooldown);
          },
          onFallbackNotice: (reason) => {
            if (myTurn === turnSeqRef.current) setNoticeBanner(reason);
          },
          onEnd: () => {
            if (myTurn !== turnSeqRef.current) return;
            setAudioLevel(0);
            setActiveTtsEngine(null);
            const running = voiceRef.current?.isActive() ?? false;
            setPhase((prev) => {
              if (prev === 'thinking') return prev;
              if (micMuted) return 'muted';
              return running && !listeningPaused ? 'listening' : 'idle';
            });
          },
        });
      };

      try {
        const result = await streamChatMessage(
          {
            message: validation.value,
            history: historyForApi,
            language: settingsRef.current.language,
            signal: controller.signal,
          },
          {
            onMeta: (meta) => {
              if (myTurn !== turnSeqRef.current) return;
              turnComplexity = meta.complexity;
              turnModel = meta.model;
              turnHistoryCount = meta.historyTurnsSent;
              if (meta.isBackup) {
                setNoticeBanner(
                  settingsRef.current.language === 'ar-EG'
                    ? `تم التحويل تلقائياً للموديل الاحتياطي (${meta.model}).`
                    : `Automatically switched to backup AI (${meta.model}).`
                );
              }
            },
            onExpression: (expr) => {
              if (myTurn !== turnSeqRef.current) return;
              liveExpression = expr;
              if (activePartialRef.current?.id === assistantId) {
                activePartialRef.current.expression = expr;
              }
              setExpression(expr);
            },
            onDelta: (chunk, accumulated, firstMs) => {
              if (myTurn !== turnSeqRef.current) return;
              if (activePartialRef.current?.id === assistantId) {
                activePartialRef.current.text = accumulated;
              }
              if (aiFirstTokenMs === null) {
                aiFirstTokenMs = firstMs;
                // Render the very first token immediately (no rAF delay) for instant perceived speed!
                setStreamingReply(accumulated);
                window.requestAnimationFrame(() => {
                  if (myTurn === turnSeqRef.current && firstVisibleTextMs === null) {
                    firstVisibleTextMs = Math.round(performance.now() - turnStartedAt);
                  }
                });
              } else {
                // Coalesce subsequent deltas at ~16ms (one paint frame) to prevent excessive re-renders.
                pendingStreamTextRef.current = accumulated;
                if (streamRafRef.current === null) {
                  streamRafRef.current = window.requestAnimationFrame(() => {
                    streamRafRef.current = null;
                    if (myTurn !== turnSeqRef.current) return;
                    if (pendingStreamTextRef.current !== null) {
                      setStreamingReply(pendingStreamTextRef.current);
                      pendingStreamTextRef.current = null;
                    }
                  });
                }
              }
              // Push every streaming chunk straight into Arabic/English sentence detector → TTS queue (non-blocking)!
              const sentences = chunker.push(chunk);
              for (const s of sentences) {
                enqueueChunk(s);
              }
            },
          }
        );

        if (myTurn !== turnSeqRef.current) return;

        if (streamRafRef.current !== null) {
          window.cancelAnimationFrame(streamRafRef.current);
          streamRafRef.current = null;
        }
        pendingStreamTextRef.current = null;
        activePartialRef.current = null;

        // Flush any remaining trailing sentence right away
        for (const tailSentence of chunker.flush()) {
          enqueueChunk(tailSentence);
        }

        const assistantMsg: ChatMessage = {
          id: assistantId,
          role: 'assistant',
          text: result.reply,
          expression: result.expression,
          timestamp: Date.now(),
          ttsEngine: turnTtsEngine ?? undefined,
        };

        setMessages((prev) => [...prev, assistantMsg]);
        setStreamingReply('');
        setExpression(result.expression);
        setIsSending(false);

        const replyReaction = detectTextReaction(result.reply);
        if (replyReaction && replyReaction.confidence >= 0.62) {
          triggerReaction(replyReaction.state, replyReaction.state === 'LAUGHING' ? 4200 : 3200);
        } else if (result.expression === 'happy' || result.expression === 'excited' || result.expression === 'confused' || result.expression === 'sad') {
          triggerReaction(expressionToCharacterState(result.expression), 3200);
        }

        if (!settingsRef.current.autoSpeak && !ttsEngine.isSpeaking()) {
          const running = voiceRef.current?.isActive() ?? false;
          setPhase(running && !listeningPaused && !micMuted ? 'listening' : 'idle');
        }

        // Record real measured metrics (updates again shortly once TTS finishes starting if still pending)
        const snapshot = (overrideStartup?: number | null, overrideTts?: number | null) => ({
          timestamp: Date.now(),
          complexity: result.complexity ?? turnComplexity,
          model: result.model ?? turnModel,
          historyTurnsSent: result.historyTurnsSent ?? turnHistoryCount,
          aiFirstTokenMs: result.aiFirstTokenMs ?? aiFirstTokenMs,
          firstVisibleTextMs: firstVisibleTextMs ?? result.aiFirstTokenMs ?? aiFirstTokenMs,
          aiTotalMs: result.aiTotalMs,
          charsPerSec: result.charsPerSec ?? null,
          approxTokensPerSec: result.approxTokensPerSec ?? null,
          ttsFirstAudioMs: overrideTts ?? turnTtsFirstAudioMs,
          speechStartupMs: overrideStartup ?? turnSpeechStartupMs,
          ttsEngine: turnTtsEngine,
          replyChars: result.reply.length,
          queuedSentences,
        });
        setDiagnostics(recordPerformance(snapshot()));

        if (settingsRef.current.autoSpeak && turnSpeechStartupMs === null) {
          window.setTimeout(() => {
            if (myTurn === turnSeqRef.current && turnSpeechStartupMs !== null) {
              setDiagnostics((prev) => {
                if (prev.length === 0) return prev;
                const updated = [...prev];
                updated[0] = {
                  ...updated[0],
                  ttsFirstAudioMs: turnTtsFirstAudioMs,
                  speechStartupMs: turnSpeechStartupMs,
                  ttsEngine: turnTtsEngine,
                };
                return updated;
              });
            }
          }, 1200);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        if (myTurn !== turnSeqRef.current) return;
        if (streamRafRef.current !== null) {
          window.cancelAnimationFrame(streamRafRef.current);
          streamRafRef.current = null;
        }
        pendingStreamTextRef.current = null;

        // Preserve any partially streamed assistant reply so text is NEVER lost on error/timeout
        const recoveredPartial = (
          (err instanceof ChatStreamError ? err.partialText : '') ||
          (activePartialRef.current?.id === assistantId ? activePartialRef.current.text : '')
        ).trim();
        activePartialRef.current = null;
        if (recoveredPartial) {
          setMessages((prev) =>
            prev.some((m) => m.id === assistantId)
              ? prev
              : [
                  ...prev,
                  {
                    id: assistantId,
                    role: 'assistant',
                    text: recoveredPartial,
                    expression: liveExpression,
                    timestamp: Date.now(),
                    ttsEngine: turnTtsEngine ?? undefined,
                  },
                ]
          );
        }

        const message =
          err instanceof Error
            ? err.message
            : settingsRef.current.language === 'ar-EG'
              ? 'حصل خطأ أثناء الاتصال بـ HIMAZZ.'
              : 'An error occurred while contacting HIMAZZ.';
        setIsSending(false);
        setStreamingReply('');
        setExpression('sad');
        setPhase('error');
        setErrorBanner(message);
        setFailedPrompt(validation.value);
        if (err instanceof ChatStreamError && err.fallbackStatus) {
          setHealth((prev) => (prev ? { ...prev, fallbackStatus: err.fallbackStatus } : prev));
        }
        setDiagnostics(
          recordPerformance({
            timestamp: Date.now(),
            complexity: turnComplexity,
            model: turnModel,
            historyTurnsSent: turnHistoryCount,
            aiFirstTokenMs,
            firstVisibleTextMs,
            aiTotalMs: Math.round(performance.now() - turnStartedAt),
            ttsFirstAudioMs: turnTtsFirstAudioMs,
            speechStartupMs: turnSpeechStartupMs,
            ttsEngine: turnTtsEngine,
            replyChars: recoveredPartial.length,
            queuedSentences,
            error: message,
          })
        );
      } finally {
        if (chatAbortRef.current === controller) {
          chatAbortRef.current = null;
        }
      }
    },
    [listeningPaused, micMuted]
  );

  // Initialize voice engine once
  useEffect(() => {
    const engine = new HimazzVoiceEngine(
      {
        onInterim: (text) => setInterimText(text),
        onFinal: (text) => {
          void submitUserMessage(text);
        },
        onMicLevel: (level) => setMicLevel(level),
        onListeningChange: (active) => {
          setMicActive(active);
          if (active) registerActivity();
          if (!ttsEngine.isSpeaking() && !isSendingRef.current) {
            setPhase((prev) => {
              if (active) return 'listening';
              if (prev === 'error') return prev;
              return prev === 'muted' ? 'muted' : 'idle';
            });
          }
        },
        onSpeechActivity: (speakingNow) => {
          if (speakingNow) registerActivity();
        },
        onLaughterDetected: (confidence) => {
          if (confidence >= 0.42 && !isSendingRef.current && !ttsEngine.isSpeaking()) {
            registerActivity();
            triggerReaction('LAUGHING', 3800);
          }
        },
        onFatalRecoveryFailure: (msg) => {
          setMicActive(false);
          setSessionActive(false);
          setPhase('idle');
          setErrorBanner(msg);
        },
        onError: (msg) => {
          setErrorBanner(msg);
        },
      },
      {
        language: settings.language,
        continuous: settings.continuousListening,
        vadSensitivity: settings.vadSensitivity,
        getIsAssistantSpeaking: () => ttsEngine.isSpeaking(),
        bargeInEnabled: () => settingsRef.current.bargeInEnabled,
        onBargeIn: () => {
          ttsEngine.stop();
          setAudioLevel(0);
          setActiveTtsEngine(null);
          setPhase('listening');
        },
      }
    );
    voiceRef.current = engine;
    return () => {
      engine.stop();
      ttsEngine.stop();
      chatAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    voiceRef.current?.updateOptions({
      language: settings.language,
      continuous: settings.continuousListening,
      vadSensitivity: settings.vadSensitivity,
    });
  }, [settings.language, settings.continuousListening, settings.vadSensitivity]);

  const handleActivate = async () => {
    setErrorBanner(null);
    ttsEngine.unlockAudio();
    setSessionActive(true);
    setMicMuted(false);
    setListeningPaused(false);
    voiceRef.current?.setMuted(false);
    voiceRef.current?.setPaused(false);
    const ok = await voiceRef.current?.start();
    if (ok) {
      setExpression('happy');
      if (messages.length === 0) {
        const welcome = isArabic
          ? 'أهلاً بيك! أنا HIMAZZ، المساعد الذكي بتاعك. عملني إبراهيم محمد. اتكلم براحتك وأنا سامعك!'
          : 'Welcome! I am HIMAZZ, your smart AI assistant created by Ibrahim Mohamed. Go ahead, I am listening!';
        setMessages([
          {
            id: `welcome-${Date.now()}`,
            role: 'assistant',
            text: welcome,
            expression: 'happy',
            timestamp: Date.now(),
          },
        ]);
        if (settings.autoSpeak) {
          void replayMessage(welcome, 'happy');
        }
      }
    }
  };

  const handleToggleMute = () => {
    const nextMuted = !micMuted;
    setMicMuted(nextMuted);
    voiceRef.current?.setMuted(nextMuted);
    if (nextMuted) {
      setPhase('muted');
    } else if (!listeningPaused && !ttsEngine.isSpeaking() && !isSending) {
      setPhase(voiceRef.current?.isActive() ? 'listening' : 'idle');
    }
  };

  const handleTogglePause = () => {
    const nextPaused = !listeningPaused;
    setListeningPaused(nextPaused);
    voiceRef.current?.setPaused(nextPaused);
    if (nextPaused) {
      setPhase('idle');
    } else if (!micMuted && !ttsEngine.isSpeaking() && !isSending) {
      setPhase(voiceRef.current?.isActive() ? 'listening' : 'idle');
    }
  };

  const handleFaceTap = () => {
    if (!sessionActive) {
      void handleActivate();
      return;
    }
    if (ttsEngine.isSpeaking()) {
      handleStopSpeaking();
      return;
    }
    if (micMuted) {
      handleToggleMute();
      return;
    }
    handleTogglePause();
  };

  const handleTextSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = inputText;
    if (!text.trim()) return;
    ttsEngine.unlockAudio();
    setInputText('');
    void submitUserMessage(text);
  };

  const handleClearConversation = () => {
    turnSeqRef.current++;
    chatAbortRef.current?.abort();
    if (streamRafRef.current !== null) {
      window.cancelAnimationFrame(streamRafRef.current);
      streamRafRef.current = null;
    }
    pendingStreamTextRef.current = null;
    activePartialRef.current = null;
    ttsEngine.stop();
    clearStoredMessages();
    setIsSending(false);
    setFailedPrompt(null);
    setAudioLevel(0);
    setActiveTtsEngine(null);
    setMessages([]);
    setStreamingReply('');
    setExpression('normal');
    setPhase(micActive && !micMuted && !listeningPaused ? 'listening' : 'idle');
    setErrorBanner(null);
  };

  const latestAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  const latestUser = [...messages].reverse().find((m) => m.role === 'user');

  // Centralized single-source-of-truth priority state controller
  const effectiveCharacterState: CharacterState =
    previewState ??
    resolveCharacterState({
      isListening: micActive && !micMuted && !listeningPaused && phase !== 'speaking' && phase !== 'thinking',
      isSpeaking: phase === 'speaking',
      isThinking: phase === 'thinking',
      isError: phase === 'error',
      reactionState,
      isWakingUp,
      inactivityState,
    });
  const activePose = CHARACTER_POSES[effectiveCharacterState];

  const statusText = (() => {
    if (previewState) return isArabic ? activePose.labelAr : activePose.labelEn;
    if (effectiveCharacterState === 'LAUGHING') return isArabic ? 'بيضحك معاك!' : 'Laughing!';
    if (effectiveCharacterState === 'SURPRISED') return isArabic ? 'متفاجئ!' : 'Surprised!';
    if (effectiveCharacterState === 'WAKING_UP') return isArabic ? 'بيصحى...' : 'Waking up...';
    if (effectiveCharacterState === 'YAWNING') return isArabic ? 'بيتثاءب...' : 'Yawning...';
    if (effectiveCharacterState === 'SLEEPING') return isArabic ? 'نايم... المس الشاشة عشان يصحى' : 'Sleeping... tap to wake';
    if (effectiveCharacterState === 'BORED') return isArabic ? 'زهقان شوية...' : 'Getting bored...';
    if (phase === 'thinking') {
      return streamingReply
        ? isArabic
          ? 'بيكتب الرد...'
          : 'Responding...'
        : isArabic
          ? 'بيفكر...'
          : 'Thinking...';
    }
    if (phase === 'speaking') {
      const reportVoice =
        activeVoiceReport &&
        activeVoiceReport.engine !== 'none' &&
        activeVoiceReport.voiceName &&
        activeVoiceReport.voiceName !== 'none'
          ? activeVoiceReport.voiceName
          : '';
      const engineLabel =
        activeTtsEngine === 'local-onnx-kareem'
          ? isArabic
            ? 'صوت محلي مؤرشف (Kareem ar-JO)'
            : 'Archived Kareem (ar-JO)'
          : activeTtsEngine === 'gemini-stream' || activeTtsEngine === 'gemini-neural'
            ? isArabic
              ? reportVoice
                ? `صوت عصبي · ${reportVoice}`
                : 'صوت عصبي'
              : reportVoice
                ? `Neural · ${reportVoice}`
                : 'Neural voice'
            : activeTtsEngine === 'gemini-cache'
              ? isArabic
                ? 'صوت فوري'
                : 'Instant voice'
              : activeTtsEngine === 'browser-fallback'
                ? isArabic
                  ? reportVoice
                    ? `صوت المتصفح · ${reportVoice}`
                    : 'صوت المتصفح'
                  : reportVoice
                    ? `Browser · ${reportVoice}`
                    : 'Browser voice'
                : '';
      return isArabic
        ? `بيتكلم${engineLabel ? ` · ${engineLabel}` : ''}`
        : `Speaking${engineLabel ? ` · ${engineLabel}` : ''}`;
    }
    if (phase === 'muted') return isArabic ? 'المايك مكتوم' : 'Microphone muted';
    if (phase === 'error') return isArabic ? 'حصل تنبيه' : 'Needs attention';
    if (micActive && !listeningPaused && !micMuted) {
      return isArabic ? 'سامعك دلوقتي...' : 'Listening now...';
    }
    if (sessionActive && listeningPaused) {
      return isArabic ? 'الاستماع موقوف مؤقتاً' : 'Listening paused';
    }
    return isArabic ? 'جاهز للمحادثة' : 'Ready to chat';
  })();

  return (
    <div
      className="min-h-[100dvh] h-[100dvh] text-white flex flex-col overflow-hidden relative"
      style={{
        background:
          'radial-gradient(ellipse 85% 60% at 50% 34%, #091428 0%, #030712 52%, #000000 100%)',
      }}
    >
      <OfflineIndicator isArabic={isArabic} />

      {/* Compact single-row OLED Header */}
      <header className="relative z-20 flex items-center justify-between px-4 sm:px-6 h-14 pt-safe shrink-0">
        <span className="font-display text-lg font-bold tracking-wider text-white whitespace-nowrap shrink-0">
          HIMAZZ
        </span>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setDrawer('expressions')}
            aria-label={isArabic ? 'التعبيرات' : 'Expressions'}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-slate-300 hover:text-cyan-300 hover:bg-white/[0.06] transition"
          >
            <Smile className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={() => setDrawer('history')}
            aria-label={isArabic ? 'سجل المحادثة' : 'History'}
            className="relative min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-slate-300 hover:text-cyan-300 hover:bg-white/[0.06] transition"
          >
            <History className="w-5 h-5" />
            {messages.length > 0 && <span className="sr-only">{messages.length}</span>}
          </button>
          <button
            type="button"
            onClick={() => setDrawer('settings')}
            aria-label={isArabic ? 'الإعدادات' : 'Settings'}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-slate-300 hover:text-cyan-300 hover:bg-white/[0.06] transition"
          >
            <Settings className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* Persistent Living Character Stage — always visible even as messages appear */}
      <main className="flex-1 flex flex-col items-center justify-between px-4 sm:px-6 pb-3 overflow-hidden min-h-0">
        <div className="flex flex-col items-center justify-center w-full max-w-2xl shrink-0 pt-1">
          <OledFace
            expression={expression}
            characterState={effectiveCharacterState}
            laughVariant={laughVariant}
            phase={phase}
            audioLevel={audioLevel}
            micLevel={micLevel}
            onTap={() => {
              registerActivity();
              if (inactivityState !== 'IDLE') return;
              handleFaceTap();
            }}
            ariaLabel={
              !sessionActive
                ? isArabic
                  ? 'اضغط لتشغيل HIMAZZ'
                  : 'Tap to start HIMAZZ'
                : isArabic
                  ? 'اضغط لإيقاف أو استئناف الصوت'
                  : 'Tap to toggle speaking or listening'
            }
          />

          <div className="mt-1 flex items-center justify-center gap-2 text-xs sm:text-sm text-slate-300">
            <span
              className={
                effectiveCharacterState === 'LISTENING'
                  ? 'text-cyan-300 font-medium'
                  : effectiveCharacterState === 'SPEAKING' || effectiveCharacterState === 'LAUGHING'
                    ? 'text-purple-300 font-medium'
                    : effectiveCharacterState === 'THINKING'
                      ? 'text-cyan-200 font-medium'
                      : effectiveCharacterState === 'ERROR'
                        ? 'text-rose-300 font-medium'
                        : 'text-slate-300'
              }
            >
              {statusText}
            </span>
            <span aria-hidden="true" className="text-slate-600">
              ·
            </span>
            <span className="text-slate-400">
              {isArabic ? activePose.labelAr : activePose.labelEn}
            </span>
          </div>
          {idleComment &&
            (effectiveCharacterState === 'BORED' ||
              effectiveCharacterState === 'YAWNING' ||
              effectiveCharacterState === 'SLEEPING') &&
            !interimText &&
            !streamingReply && (
              <p className="mt-1 text-[11px] text-cyan-200/75 text-center px-3 transition-opacity">
                {idleComment}
              </p>
            )}
        </div>

        {/* Independently scrollable conversation area keeps the character face persistently on screen */}
        <div className="flex-1 w-full max-w-xl flex flex-col items-center justify-start overflow-y-auto min-h-0 py-2">

          {interimText && (
            <p className="mt-3 max-w-lg text-center text-sm text-cyan-200/90 leading-relaxed px-2">
              {interimText}
            </p>
          )}

          {errorBanner && (
            <div
              role="alert"
              className="mt-3 w-full max-w-lg flex flex-col gap-2 rounded-xl border border-rose-500/35 bg-rose-950/35 px-3.5 py-2.5 text-xs text-rose-200 leading-relaxed"
            >
              <div className="flex items-start justify-between gap-2">
                <span>{errorBanner}</span>
                <button
                  type="button"
                  onClick={() => {
                    setErrorBanner(null);
                    setFailedPrompt(null);
                  }}
                  aria-label={isArabic ? 'إغلاق التنبيه' : 'Dismiss'}
                  className="shrink-0 text-rose-300 hover:text-white p-0.5"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              {failedPrompt && (
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => void submitUserMessage(failedPrompt, { isRetry: true })}
                    className="min-h-[34px] px-3 rounded-lg bg-white/10 text-white text-xs font-medium hover:bg-white/20 transition whitespace-nowrap"
                  >
                    {isArabic ? 'إعادة المحاولة' : 'Retry'}
                  </button>
                </div>
              )}
            </div>
          )}

          {noticeBanner && !errorBanner && (
            <p role="status" className="mt-2.5 max-w-lg text-center text-[11px] text-slate-400 px-2">
              {noticeBanner}
            </p>
          )}

          {/* Immediate live-streaming reply, subtle thinking dots, OR latest saved reply */}
          {!interimText && (streamingReply || isSending || latestAssistant || latestUser) && (
            <div className="mt-4 w-full max-w-xl max-h-[24dvh] overflow-y-auto px-2 text-center space-y-1.5">
              {streamingReply ? (
                <div className="space-y-1">
                  <SafeMarkdown
                    content={streamingReply}
                    className="text-sm sm:text-[15px] text-slate-100 leading-relaxed"
                  />
                  <span
                    aria-hidden="true"
                    className="inline-block h-3.5 w-1 rounded-full bg-cyan-300/80 animate-pulse align-middle"
                  />
                </div>
              ) : isSending ? (
                <div
                  role="status"
                  aria-label={isArabic ? 'جارٍ التفكير' : 'Thinking'}
                  className="inline-flex items-center justify-center gap-1.5 py-2 text-xs text-cyan-200/85"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-cyan-400 animate-bounce [animation-delay:-0.2s]" />
                  <span className="h-1.5 w-1.5 rounded-full bg-cyan-400 animate-bounce [animation-delay:-0.1s]" />
                  <span className="h-1.5 w-1.5 rounded-full bg-cyan-400 animate-bounce" />
                </div>
              ) : (
                <>
                  {latestUser && !latestAssistant && (
                    <p className="text-sm text-slate-400">{latestUser.text}</p>
                  )}
                  {latestAssistant && (
                    <div className="space-y-1.5">
                      <SafeMarkdown
                        content={latestAssistant.text}
                        className="text-sm sm:text-[15px] text-slate-100 leading-relaxed"
                      />
                      <div className="flex items-center justify-center gap-3 pt-1">
                        <button
                          type="button"
                          onClick={() =>
                            replayMessage(
                              latestAssistant.text,
                              latestAssistant.expression ?? 'normal',
                              latestAssistant.id,
                              { forceRetry: true }
                            )
                          }
                          className="min-h-[36px] inline-flex items-center gap-1.5 px-2.5 rounded-lg text-xs text-slate-400 hover:text-cyan-300 transition"
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                          <span>{isArabic ? 'اسمع الرد تاني' : 'Replay'}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        <div className="w-full max-w-xl flex flex-col items-center gap-3 shrink-0">
          {!sessionActive ? (
            <div className="flex flex-col items-center gap-2 w-full">
              <button
                type="button"
                onClick={handleActivate}
                className="min-h-[52px] min-w-[210px] px-7 rounded-2xl bg-cyan-400 text-black font-bold text-base tracking-tight hover:bg-cyan-300 active:scale-[0.98] transition flex items-center justify-center gap-2.5 whitespace-nowrap"
              >
                <Mic className="w-5 h-5 shrink-0" />
                <span>{isArabic ? 'شغّل HIMAZZ' : 'Start HIMAZZ'}</span>
              </button>
              <p className="text-[11px] text-slate-500 text-center">
                {isArabic
                  ? 'أنا HIMAZZ، المساعد الذكي بتاعك. عملني إبراهيم محمد.'
                  : 'I am HIMAZZ, your smart AI assistant. Created by Ibrahim Mohamed.'}
              </p>
            </div>
          ) : (
            <div className="flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={handleToggleMute}
                aria-label={micMuted ? (isArabic ? 'تشغيل المايك' : 'Unmute mic') : isArabic ? 'كتم المايك' : 'Mute mic'}
                className={`min-h-[48px] min-w-[48px] px-4 rounded-2xl flex items-center justify-center gap-2 text-xs font-semibold transition border whitespace-nowrap ${
                  micMuted
                    ? 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                    : 'border-white/15 bg-white/[0.06] text-white hover:bg-white/[0.1]'
                }`}
              >
                {micMuted ? <MicOff className="w-4 h-4 shrink-0" /> : <Mic className="w-4 h-4 shrink-0 text-cyan-400" />}
                <span>{micMuted ? (isArabic ? 'مكتوم' : 'Muted') : isArabic ? 'المايك شغال' : 'Mic On'}</span>
              </button>

              <button
                type="button"
                onClick={handleTogglePause}
                aria-label={listeningPaused ? (isArabic ? 'استئناف الاستماع' : 'Resume') : isArabic ? 'إيقاف مؤقت' : 'Pause'}
                className={`min-h-[48px] min-w-[48px] px-4 rounded-2xl flex items-center justify-center gap-2 text-xs font-semibold transition border whitespace-nowrap ${
                  listeningPaused
                    ? 'border-cyan-400/50 bg-cyan-400/15 text-cyan-200'
                    : 'border-white/15 bg-white/[0.06] text-white hover:bg-white/[0.1]'
                }`}
              >
                {listeningPaused ? <Play className="w-4 h-4 shrink-0" /> : <Pause className="w-4 h-4 shrink-0" />}
                <span>{listeningPaused ? (isArabic ? 'استئناف' : 'Resume') : isArabic ? 'إيقاف مؤقت' : 'Pause'}</span>
              </button>

              {phase === 'speaking' && (
                <button
                  type="button"
                  onClick={handleStopSpeaking}
                  aria-label={isArabic ? 'إيقاف الكلام' : 'Stop speaking'}
                  className="min-h-[48px] min-w-[48px] px-4 rounded-2xl border border-purple-400/45 bg-purple-500/20 text-purple-100 flex items-center justify-center gap-2 text-xs font-semibold hover:bg-purple-500/30 transition whitespace-nowrap"
                >
                  <Square className="w-3.5 h-3.5 fill-current shrink-0" />
                  <span>{isArabic ? 'اسكت' : 'Stop'}</span>
                </button>
              )}
            </div>
          )}

          <form onSubmit={handleTextSubmit} className="w-full flex items-center gap-2 pb-safe">
            <input
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              maxLength={2000}
              placeholder={isArabic ? 'أو اكتب رسالتك هنا...' : 'Or type a message here...'}
              aria-label={isArabic ? 'رسالة نصية' : 'Text message'}
              className="flex-1 min-h-[46px] rounded-2xl bg-[#0a0d13] border border-white/12 px-4 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-cyan-400/60 focus:ring-1 focus:ring-cyan-400/40 transition"
            />
            <button
              type="submit"
              disabled={!inputText.trim()}
              aria-label={isArabic ? 'إرسال' : 'Send'}
              className="min-h-[46px] min-w-[46px] rounded-2xl bg-white/10 text-cyan-300 flex items-center justify-center hover:bg-cyan-400 hover:text-black disabled:opacity-35 disabled:hover:bg-white/10 disabled:hover:text-cyan-300 transition shrink-0"
            >
              <Send className={`w-4 h-4 ${isArabic ? 'rotate-180' : ''}`} />
            </button>
          </form>
        </div>
      </main>

      <HistoryDrawer
        open={drawer === 'history'}
        messages={messages}
        isArabic={isArabic}
        onClose={() => setDrawer('none')}
        onClear={handleClearConversation}
        onReplay={(msg) =>
          void replayMessage(msg.text, msg.expression ?? 'normal', msg.id, { forceRetry: true })
        }
      />

      <ExpressionsDrawer
        open={drawer === 'expressions'}
        activeExpression={expression}
        activeCharacterState={effectiveCharacterState}
        isArabic={isArabic}
        onSelect={(expr) => {
          registerActivity();
          setPreviewState(null);
          setExpression(expr);
          triggerReaction(expressionToCharacterState(expr), 3500);
          setDrawer('none');
        }}
        onSelectState={(stateId) => {
          registerActivity();
          if (stateId === 'LAUGHING') {
            setLaughVariant((prev) => pickNextLaughVariant(prev));
          }
          setExpression(characterStateToExpression(stateId));
          setPreviewState(stateId);
          if (previewTimerRef.current) window.clearTimeout(previewTimerRef.current);
          previewTimerRef.current = window.setTimeout(() => {
            setPreviewState(null);
          }, stateId === 'SLEEPING' ? 8000 : 4500);
          setDrawer('none');
        }}
        onClose={() => setDrawer('none')}
      />

      <SettingsDrawer
        open={drawer === 'settings'}
        settings={settings}
        health={health}
        healthError={healthError}
        speechSupported={speechSupported}
        browserSpeechAvailable={ttsEngine.isBrowserSpeechAvailable()}
        neuralCooldownActive={neuralCooldownActive}
        neuralCooldownInfo={neuralCooldownInfo}
        arabicVoices={arabicVoices}
        allVoicesCount={allVoicesCount}
        activeVoiceReport={activeVoiceReport}
        localVoiceStatus={localVoiceStatus}
        voiceTestStatus={voiceTestStatus}
        diagnostics={diagnostics}
        onRefreshHealth={() => {
          const info = ttsEngine.getNeuralCooldownInfo();
          setNeuralCooldownInfo(info);
          setNeuralCooldownActive(info.active);
          void refreshHealth();
        }}
        onRefreshVoices={refreshVoices}
        onPreloadLocalVoice={() => void localArabicTts.ensureLoaded()}
        onTestSelectedVoice={handleTestSelectedVoice}
        onRunVoiceTest={handleRunVoiceTest}
        onStopVoiceTest={handleStopVoiceTest}
        onChange={setSettings}
        onClose={() => setDrawer('none')}
      />
    </div>
  );
}
