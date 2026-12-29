import { Play, RefreshCw, Square, Trash2, Volume2, X } from 'lucide-react';
import React from 'react';
import type { HealthResponse } from '../lib/ai';
import {
  CHARACTER_POSES,
  CHARACTER_STATES,
  type CharacterState,
  characterStateToExpression,
} from '../lib/character';
import { computeAverage, type PerformanceMetrics } from '../lib/diagnostics';
import { EXPRESSION_CONFIG, EXPRESSIONS, type Expression } from '../lib/face';
import { type ActiveVoiceReport, VOICE_TEST_SENTENCES, type VoiceInfo } from '../lib/speechPrep';
import type { LocalArabicVoiceStatus } from '../lib/localArabicTts';
import type { ChatMessage, UserSettings, VoiceGenderPref, VoiceMode, VoiceName } from '../lib/storage';
import type { NeuralCooldownInfo, SentenceSpeechResult } from '../lib/tts';
import { OledFace } from './OledFace';
import { PWAInstallButton } from './PWAInstallButton';
import { SafeMarkdown } from './SafeMarkdown';

export type ActiveDrawer = 'none' | 'history' | 'expressions' | 'settings';

const VOICE_OPTIONS: Array<{ id: VoiceName; labelAr: string; labelEn: string }> = [
  { id: 'Kore', labelAr: 'Kore — دافئ وناعم (الافتراضي)', labelEn: 'Kore — Warm & gentle (Default)' },
  { id: 'Zephyr', labelAr: 'Zephyr — مشرق وشبابي لطيف', labelEn: 'Zephyr — Bright & youthful' },
  { id: 'Puck', labelAr: 'Puck — ودود وحيوي', labelEn: 'Puck — Friendly & lively' },
  { id: 'Charon', labelAr: 'Charon — هادئ وواثق', labelEn: 'Charon — Calm & confident' },
  { id: 'Fenrir', labelAr: 'Fenrir — حماسي وقوي', labelEn: 'Fenrir — Energetic & bold' },
];

interface DrawerShellProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}

const DrawerShell: React.FC<DrawerShellProps> = ({ open, title, onClose, children, footer }) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end sm:items-stretch items-end">
      <div
        className="absolute inset-0 bg-black/75 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="relative z-10 w-full sm:w-[400px] sm:max-w-[92vw] max-h-[86dvh] sm:max-h-full sm:h-full bg-[#07090d] border-t sm:border-t-0 sm:border-s border-white/10 rounded-t-3xl sm:rounded-none flex flex-col sheet-slide-up sm:drawer-slide-start"
      >
        <div className="sm:hidden w-10 h-1 rounded-full bg-white/20 mx-auto mt-3 shrink-0" />
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/10 shrink-0">
          <h2 className="text-base font-semibold text-white">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-slate-300 hover:text-white hover:bg-white/10 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">{children}</div>
        {footer && (
          <div className="px-5 py-4 border-t border-white/10 bg-[#07090d] shrink-0 pb-safe">
            {footer}
          </div>
        )}
      </aside>
    </div>
  );
};

interface HistoryDrawerProps {
  open: boolean;
  messages: ChatMessage[];
  isArabic: boolean;
  onClose: () => void;
  onClear: () => void;
  onReplay: (msg: ChatMessage) => void;
}

export const HistoryDrawer: React.FC<HistoryDrawerProps> = ({
  open,
  messages,
  isArabic,
  onClose,
  onClear,
  onReplay,
}) => {
  const formatTime = (ts: number) =>
    new Date(ts).toLocaleTimeString(isArabic ? 'ar-EG' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
    });

  return (
    <DrawerShell
      open={open}
      title={isArabic ? 'سجل المحادثة' : 'Conversation History'}
      onClose={onClose}
      footer={
        messages.length > 0 ? (
          <button
            type="button"
            onClick={onClear}
            className="w-full min-h-[44px] flex items-center justify-center gap-2 rounded-xl border border-rose-500/30 text-rose-300 text-sm font-medium hover:bg-rose-500/10 transition"
          >
            <Trash2 className="w-4 h-4 shrink-0" />
            <span>{isArabic ? 'مسح المحادثة' : 'Clear Conversation'}</span>
          </button>
        ) : undefined
      }
    >
      {messages.length === 0 ? (
        <div className="py-12 text-center space-y-2">
          <p className="text-sm text-slate-300">
            {isArabic ? 'مفيش محادثات لسه.' : 'No conversation messages yet.'}
          </p>
          <p className="text-xs text-slate-500">
            {isArabic
              ? 'اضغط "شغّل HIMAZZ" أو اكتب رسالة عشان نبدأ الكلام.'
              : 'Tap "Start HIMAZZ" or type a message to begin.'}
          </p>
        </div>
      ) : (
        <div className="divide-y divide-white/[0.07]">
          {messages.map((msg) => {
            const exprMeta = msg.expression ? EXPRESSION_CONFIG[msg.expression] : null;
            return (
              <div key={msg.id} className="py-3.5 first:pt-0 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className={msg.role === 'user' ? 'text-cyan-300 font-medium' : 'text-purple-300 font-medium'}>
                      {msg.role === 'user'
                        ? isArabic
                          ? 'أنت'
                          : 'You'
                        : 'HIMAZZ'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{formatTime(msg.timestamp)}</span>
                    {exprMeta && msg.role === 'assistant' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{isArabic ? exprMeta.labelAr : exprMeta.labelEn}</span>
                      </>
                    )}
                    {msg.ttsEngine && msg.role === 'assistant' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          {msg.ttsEngine === 'local-onnx-kareem'
                            ? isArabic
                              ? 'محلي أوفلاين (Kareem)'
                              : 'Offline local (Kareem)'
                            : msg.ttsEngine === 'gemini-stream' || msg.ttsEngine === 'gemini-neural'
                              ? isArabic
                                ? 'صوت عصبي'
                                : 'Neural voice'
                              : msg.ttsEngine === 'gemini-cache'
                                ? isArabic
                                  ? 'صوت محفوظ'
                                  : 'Cached voice'
                                : isArabic
                                  ? 'صوت المتصفح'
                                  : 'Browser voice'}
                        </span>
                      </>
                    )}
                  </div>
                  {msg.role === 'assistant' && (
                    <button
                      type="button"
                      onClick={() => onReplay(msg)}
                      aria-label={isArabic ? 'إعادة سماع الرد' : 'Replay reply'}
                      className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-cyan-300 hover:bg-white/5 transition shrink-0"
                    >
                      <Volume2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
                {msg.role === 'assistant' ? (
                  <SafeMarkdown content={msg.text} className="text-sm" />
                ) : (
                  <p className="text-sm text-white leading-relaxed">{msg.text}</p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </DrawerShell>
  );
};

interface ExpressionsDrawerProps {
  open: boolean;
  activeExpression: Expression;
  activeCharacterState?: CharacterState;
  isArabic: boolean;
  onSelect: (expr: Expression) => void;
  onSelectState?: (state: CharacterState) => void;
  onClose: () => void;
}

export const ExpressionsDrawer: React.FC<ExpressionsDrawerProps> = ({
  open,
  activeExpression,
  activeCharacterState,
  isArabic,
  onSelect,
  onSelectState,
  onClose,
}) => {
  return (
    <DrawerShell
      open={open}
      title={isArabic ? 'حالات وتعبيرات HIMAZZ' : 'HIMAZZ Expressions & States'}
      onClose={onClose}
    >
      <p className="text-xs text-slate-400 leading-relaxed">
        {isArabic
          ? 'جرّب الـ 14 حالة حية مباشرة على وجه HIMAZZ، بما فيها الضحك، المفاجأة، الملل، التثاؤب، النوم والاستيقاظ.'
          : 'Preview all 14 living character states directly on HIMAZZ, including laughing, surprise, boredom, yawning, sleep, and waking up.'}
      </p>

      <div className="grid grid-cols-2 gap-2.5">
        {CHARACTER_STATES.map((stateId) => {
          const pose = CHARACTER_POSES[stateId];
          const isSelected = activeCharacterState === stateId;
          return (
            <button
              key={stateId}
              type="button"
              onClick={() => {
                if (onSelectState) {
                  onSelectState(stateId);
                } else {
                  onSelect(characterStateToExpression(stateId));
                }
              }}
              className={`rounded-2xl p-2.5 text-start transition border flex flex-col items-center gap-1.5 min-h-[112px] ${
                isSelected
                  ? 'border-cyan-400/75 bg-cyan-400/[0.08]'
                  : 'border-white/10 bg-white/[0.02] hover:bg-white/[0.06]'
              }`}
            >
              <OledFace
                expression={characterStateToExpression(stateId)}
                characterState={stateId}
                phase={stateId === 'LISTENING' ? 'listening' : stateId === 'SPEAKING' ? 'speaking' : 'idle'}
                audioLevel={stateId === 'SPEAKING' ? 0.5 : 0}
                micLevel={stateId === 'LISTENING' ? 0.45 : 0}
                compact
              />
              <p className="text-xs font-semibold text-white text-center">
                {isArabic ? pose.labelAr : pose.labelEn}
              </p>
            </button>
          );
        })}
      </div>

      <div className="pt-2 border-t border-white/10 space-y-2.5">
        <p className="text-[11px] font-medium text-slate-400">
          {isArabic ? 'التعبيرات السبعة الأساسية المحفوظة مع الرسائل:' : 'Core 7 saved reply expressions:'}
        </p>
        <div className="flex flex-wrap gap-2">
          {EXPRESSIONS.map((id) => {
            const meta = EXPRESSION_CONFIG[id];
            const isSelected = activeExpression === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onSelect(id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium transition border ${
                  isSelected
                    ? 'border-purple-400/70 bg-purple-500/20 text-purple-100'
                    : 'border-white/10 bg-white/[0.03] text-slate-300 hover:bg-white/[0.08]'
                }`}
              >
                {isArabic ? meta.labelAr : meta.labelEn}
              </button>
            );
          })}
        </div>
      </div>
    </DrawerShell>
  );
};

export interface VoiceTestStatus {
  running: boolean;
  currentIndex: number; // -1 when idle, 0..3 while active
  completed: number;
  total: number;
  results: Array<SentenceSpeechResult | null>;
  lastReport: ActiveVoiceReport | null;
  error: string | null;
}

interface SettingsDrawerProps {
  open: boolean;
  settings: UserSettings;
  health: HealthResponse | null;
  healthError: string | null;
  speechSupported: boolean;
  browserSpeechAvailable: boolean;
  neuralCooldownActive: boolean;
  neuralCooldownInfo: NeuralCooldownInfo;
  arabicVoices: VoiceInfo[];
  allVoicesCount: number;
  activeVoiceReport: ActiveVoiceReport | null;
  localVoiceStatus: LocalArabicVoiceStatus;
  voiceTestStatus: VoiceTestStatus;
  diagnostics: PerformanceMetrics[];
  onRefreshHealth: () => void;
  onRefreshVoices: () => void;
  onPreloadLocalVoice: () => void;
  onTestSelectedVoice: () => void;
  onRunVoiceTest: () => void;
  onStopVoiceTest: () => void;
  onChange: (next: UserSettings) => void;
  onClose: () => void;
}

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  open,
  settings,
  health,
  healthError,
  speechSupported,
  browserSpeechAvailable,
  neuralCooldownActive,
  neuralCooldownInfo,
  arabicVoices,
  allVoicesCount,
  activeVoiceReport,
  localVoiceStatus,
  voiceTestStatus,
  diagnostics,
  onRefreshHealth,
  onRefreshVoices,
  onPreloadLocalVoice,
  onTestSelectedVoice,
  onRunVoiceTest,
  onStopVoiceTest,
  onChange,
  onClose,
}) => {
  const isArabic = settings.language === 'ar-EG';
  const hasGenuineEgyptianVoice = arabicVoices.some((v) => v.isGenuineEgyptian);

  const engineDisplayName = (engine: ActiveVoiceReport['engine']) => {
    switch (engine) {
      case 'local-onnx-kareem':
        return isArabic ? 'محلي أوفلاين (Kareem ONNX)' : 'Local Offline (Kareem ONNX)';
      case 'gemini-stream':
      case 'gemini-neural':
        return isArabic ? 'سحابي اختياري (Gemini TTS)' : 'Optional Cloud (Gemini TTS)';
      case 'gemini-cache':
        return isArabic ? 'محفوظ محلياً (ذاكرة الصوت)' : 'Local Audio Cache';
      case 'browser-fallback':
        return isArabic ? 'صوت الجهاز المحلي (بدون حصة)' : 'Local Device Voice (No Quota)';
      default:
        return isArabic ? 'لم يُنطق (محجوب / غير متاح)' : 'Not spoken (Blocked / Unavailable)';
    }
  };

  const originBadge = (report: ActiveVoiceReport) => {
    const origin =
      report.activeOrigin ??
      (report.engine === 'local-onnx-kareem' ||
      report.engine === 'browser-fallback' ||
      report.engine === 'gemini-cache'
        ? 'local'
        : report.engine === 'none'
          ? 'none'
          : 'cloud');
    if (origin === 'local') {
      return {
        label: isArabic ? 'محلي (بدون حصة)' : 'Local (No Quota)',
        cls: 'text-emerald-300 bg-emerald-500/15 border-emerald-400/30',
      };
    }
    if (origin === 'cloud') {
      return {
        label: isArabic ? 'سحابي (اختياري)' : 'Cloud (Optional)',
        cls: 'text-purple-200 bg-purple-500/15 border-purple-400/30',
      };
    }
    return {
      label: isArabic ? 'غير متاح' : 'Unavailable',
      cls: 'text-amber-200 bg-amber-500/15 border-amber-400/30',
    };
  };

  const spokenTypeLabel = (t?: 'ar' | 'en' | 'mixed') => {
    if (t === 'ar') return isArabic ? 'عربي' : 'Arabic';
    if (t === 'en') return isArabic ? 'إنجليزي' : 'English';
    if (t === 'mixed') return isArabic ? 'مختلط (عربي + إنجليزي)' : 'Mixed (AR + EN)';
    return '—';
  };

  const ToggleRow: React.FC<{
    label: string;
    hint: string;
    checked: boolean;
    onToggle: () => void;
  }> = ({ label, hint, checked, onToggle }) => (
    <button
      type="button"
      onClick={onToggle}
      role="switch"
      aria-checked={checked}
      className="w-full flex items-center justify-between gap-4 py-3 text-start"
    >
      <div className="space-y-0.5 min-w-0">
        <p className="text-sm font-medium text-white">{label}</p>
        <p className="text-xs text-slate-400 leading-snug">{hint}</p>
      </div>
      <span
        aria-hidden="true"
        className={`relative w-11 h-6 rounded-full shrink-0 transition-colors ${
          checked ? 'bg-cyan-400' : 'bg-white/15'
        }`}
      >
        <span
          className={`absolute top-0.5 w-5 h-5 rounded-full bg-black transition-all ${
            checked
              ? isArabic
                ? 'start-0.5'
                : 'start-[22px]'
              : isArabic
                ? 'start-[22px]'
                : 'start-0.5'
          }`}
        />
      </span>
    </button>
  );

  return (
    <DrawerShell
      open={open}
      title={isArabic ? 'الإعدادات' : 'Settings'}
      onClose={onClose}
    >
      {/* Language */}
      <section className="space-y-2.5 pb-4 border-b border-white/10">
        <h3 className="text-xs font-semibold text-slate-300">
          {isArabic ? 'لغة التفاعل والتعرف على الصوت' : 'Speech & Interface Language'}
        </h3>
        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-white/[0.05]">
          <button
            type="button"
            onClick={() => onChange({ ...settings, language: 'ar-EG' })}
            className={`min-h-[42px] rounded-lg text-xs font-semibold transition whitespace-nowrap ${
              isArabic ? 'bg-cyan-400 text-black' : 'text-slate-300 hover:text-white'
            }`}
          >
            مصري (ar-EG)
          </button>
          <button
            type="button"
            onClick={() => onChange({ ...settings, language: 'en-US' })}
            className={`min-h-[42px] rounded-lg text-xs font-semibold transition whitespace-nowrap ${
              !isArabic ? 'bg-cyan-400 text-black' : 'text-slate-300 hover:text-white'
            }`}
          >
            English (en-US)
          </button>
        </div>
      </section>

      {/* Archived Optional Offline Backup (Kareem ONNX) */}
      <section className="space-y-2.5 pb-4 border-b border-white/10">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-slate-200">
            {isArabic
              ? 'نسخة احتياطية محلية مؤرشفة (Kareem — معطّلة افتراضياً)'
              : 'Archived Local Backup (Kareem — Disabled by Default)'}
          </h3>
          <span
            className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold whitespace-nowrap ${
              localVoiceStatus.state === 'ready'
                ? 'text-emerald-300 bg-emerald-500/15 border-emerald-400/30'
                : localVoiceStatus.state === 'loading'
                  ? 'text-cyan-200 bg-cyan-500/15 border-cyan-400/30'
                  : localVoiceStatus.state === 'error'
                    ? 'text-rose-300 bg-rose-500/15 border-rose-400/30'
                    : 'text-slate-300 bg-white/[0.06] border-white/15'
            }`}
          >
            {localVoiceStatus.state === 'ready'
              ? isArabic
                ? 'جاهز أوفلاين'
                : 'Ready Offline'
              : localVoiceStatus.state === 'loading'
                ? isArabic
                  ? `جارٍ التحميل ${localVoiceStatus.progressPct}%`
                  : `Loading ${localVoiceStatus.progressPct}%`
                : localVoiceStatus.state === 'error'
                  ? isArabic
                    ? 'خطأ'
                    : 'Error'
                  : isArabic
                    ? 'مؤرشف · غير محمّل'
                    : 'Archived · Not loaded'}
          </span>
        </div>

        <ToggleRow
          label={
            isArabic
              ? 'تفعيل صوت Kareem المؤرشف يدوياً (غير موصى به افتراضياً)'
              : 'Manually enable archived Kareem voice (opt-in only)'
          }
          hint={
            isArabic
              ? 'معطّل افتراضياً ولا يُستخدم تلقائياً. نبرته ثقيلة وأردنية/فصحى (ar-JO) وليست لهجة مصرية إسكندرانية.'
              : 'Disabled by default with zero auto-fallback. Tone is too deep/heavy and Jordanian/MSA (ar-JO), not Egyptian Alexandrian.'
          }
          checked={settings.useLocalOnnxArabic}
          onToggle={() =>
            onChange({ ...settings, useLocalOnnxArabic: !settings.useLocalOnnxArabic })
          }
        />

        <div className="rounded-xl border border-amber-400/20 bg-white/[0.03] p-3 space-y-2 text-[11px]">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono-code text-white truncate">{localVoiceStatus.modelName}</span>
            <span className="shrink-0 text-amber-300 font-semibold">
              {isArabic ? 'ar-JO · ليس مصرياً' : 'ar-JO · Not Egyptian'}
            </span>
          </div>
          <p className="text-slate-400 leading-snug">
            {isArabic
              ? 'محفوظ فقط كخيار أوفلاين يدوي وقت الحاجة. لا يناسب هوية HIMAZZ كصوت مصري إسكندراني شاب وهادئ، ولن يشتغل إلا لو فعّلته بنفسك.'
              : 'Kept only as a manual offline backup. It does not match HIMAZZ’s calm young Egyptian Alexandrian voice and never activates automatically.'}
          </p>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[10px] text-slate-500">
            <span>{localVoiceStatus.modelSizeLabel}</span>
            <span>{localVoiceStatus.license}</span>
          </div>

          {localVoiceStatus.state === 'loading' && (
            <div className="space-y-1 pt-1">
              <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full bg-cyan-400 transition-all duration-200"
                  style={{ width: `${Math.max(4, localVoiceStatus.progressPct)}%` }}
                />
              </div>
              <p className="text-[10px] text-cyan-200/80 font-mono-code">{localVoiceStatus.stage}</p>
            </div>
          )}

          {localVoiceStatus.state === 'error' && localVoiceStatus.error && (
            <p className="text-[11px] text-rose-300 leading-snug">{localVoiceStatus.error}</p>
          )}

          <button
            type="button"
            disabled={localVoiceStatus.state === 'loading' || localVoiceStatus.state === 'ready'}
            onClick={onPreloadLocalVoice}
            className="w-full min-h-[38px] rounded-lg border border-cyan-400/40 bg-cyan-400/12 text-cyan-200 text-xs font-semibold hover:bg-cyan-400/20 disabled:opacity-55 transition"
          >
            {localVoiceStatus.state === 'ready'
              ? isArabic
                ? 'تم التحميل والتخزين للعمل أوفلاين'
                : 'Loaded & cached for offline use'
              : localVoiceStatus.state === 'loading'
                ? isArabic
                  ? `جارٍ تجهيز النموذج (${localVoiceStatus.progressPct}%)...`
                  : `Preparing model (${localVoiceStatus.progressPct}%)...`
                : isArabic
                  ? 'تحميل وتخزين الصوت للعمل أوفلاين'
                  : 'Preload & cache voice for offline'}
          </button>
        </div>
      </section>

      {/* Voice Provider Mode & Offline Mode */}
      <section className="space-y-3 pb-4 border-b border-white/10">
        <div className="space-y-2">
          <h3 className="text-xs font-semibold text-slate-300">
            {isArabic ? 'وضع محرك الصوت (بدون اعتماد على حصة يومية)' : 'Voice Provider Mode'}
          </h3>
          <div className="grid grid-cols-1 gap-1.5">
            {(
              [
                {
                  id: 'local-first' as VoiceMode,
                  titleAr: 'محلي أولاً (الافتراضي — بدون حصة يومية)',
                  titleEn: 'Local First (Default — No Daily Quota)',
                  subAr: 'يستخدم صوت جهازك أولاً، ويلجأ للسحابي اختيارياً فقط لو متاح.',
                  subEn: 'Uses device voice first; optional cloud fallback only when available.',
                },
                {
                  id: 'local-only' as VoiceMode,
                  titleAr: 'محلي فقط (أوفلاين بالكامل)',
                  titleEn: 'Local Only (Strict Offline)',
                  subAr: 'لا يرسل أي طلبات صوت سحابية نهائياً.',
                  subEn: 'Never sends any cloud TTS requests.',
                },
                {
                  id: 'cloud-optional' as VoiceMode,
                  titleAr: 'سحابي اختياري (Gemini) مع تحويل تلقائي',
                  titleEn: 'Cloud Optional (Gemini) + Auto Fallback',
                  subAr: 'يجرب الصوت السحابي ولو الحصة انتهت يحوّل تلقائياً للصوت المحلي.',
                  subEn: 'Tries cloud TTS first and auto-falls back locally on quota/errors.',
                },
              ] as const
            ).map((opt) => {
              const selected = settings.voiceMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    onChange({
                      ...settings,
                      voiceMode: opt.id,
                      preferBrowserTts: opt.id !== 'cloud-optional',
                    })
                  }
                  className={`w-full text-start px-3 py-2.5 rounded-xl border transition ${
                    selected
                      ? 'border-cyan-400/70 bg-cyan-400/12 text-white'
                      : 'border-white/10 bg-white/[0.03] text-slate-300 hover:bg-white/[0.06]'
                  }`}
                >
                  <p className="text-xs font-semibold">
                    {isArabic ? opt.titleAr : opt.titleEn}
                  </p>
                  <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                    {isArabic ? opt.subAr : opt.subEn}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        <ToggleRow
          label={isArabic ? 'وضع أوفلاين (بدون إنترنت)' : 'Offline Mode'}
          hint={
            isArabic
              ? 'يتجاهل كل خدمات الذكاء والصوت السحابية، ويشتغل محلياً فقط بدون أخطاء حصة.'
              : 'Skips all cloud AI and voice calls; runs local commands and local voices only.'
          }
          checked={settings.offlineMode}
          onToggle={() => onChange({ ...settings, offlineMode: !settings.offlineMode })}
        />

        {/* Voice Gender Preference */}
        <div className="space-y-2 pt-2 border-t border-white/[0.06]">
          <h3 className="text-xs font-semibold text-slate-300">
            {isArabic ? 'طابع الصوت المفضّل' : 'Preferred Voice Style'}
          </h3>
          <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-white/[0.05]">
            {(
              [
                { id: 'female' as VoiceGenderPref, ar: 'ناعم أنثوي', en: 'Soft Female' },
                { id: 'male' as VoiceGenderPref, ar: 'رجالي', en: 'Male' },
                { id: 'auto' as VoiceGenderPref, ar: 'تلقائي', en: 'Auto' },
              ] as const
            ).map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => onChange({ ...settings, voiceGenderPref: g.id })}
                className={`min-h-[38px] rounded-lg text-[11px] font-semibold transition whitespace-nowrap ${
                  settings.voiceGenderPref === g.id
                    ? 'bg-cyan-400 text-black'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {isArabic ? g.ar : g.en}
              </button>
            ))}
          </div>
        </div>

        {/* Browser Arabic Voice selection */}
        <div className="space-y-2 pt-2 border-t border-white/[0.06]">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="himazz-browser-voice-select" className="block text-xs font-semibold text-slate-300">
              {isArabic ? 'صوت الجهاز العربي (محلي / بدون حصة)' : 'Local Arabic Device Voice'}
            </label>
            <button
              type="button"
              onClick={onRefreshVoices}
              className="min-h-[32px] flex items-center gap-1 px-2 rounded-lg text-[11px] text-cyan-300 hover:bg-white/5 transition shrink-0"
            >
              <RefreshCw className="w-3 h-3" />
              <span>{isArabic ? 'تحديث' : 'Refresh'}</span>
            </button>
          </div>

          <select
            id="himazz-browser-voice-select"
            value={settings.browserVoiceURI}
            onChange={(e) => onChange({ ...settings, browserVoiceURI: e.target.value })}
            className="w-full min-h-[44px] rounded-xl bg-[#0e131c] border border-white/15 px-3 text-sm text-white focus:outline-none focus:ring-2 focus:ring-cyan-400/60"
          >
            <option value="auto">
              {isArabic
                ? settings.voiceGenderPref === 'female'
                  ? 'تلقائي (يفضّل صوت مصري ar-EG أنثوي ناعم)'
                  : settings.voiceGenderPref === 'male'
                    ? 'تلقائي (يفضّل صوت مصري ar-EG ذكر)'
                    : 'تلقائي (أفضل صوت مصري ar-EG متاح)'
                : `Auto (prefers genuine ar-EG ${settings.voiceGenderPref})`}
            </option>
            {arabicVoices.map((v) => {
              const gender =
                v.genderHint === 'male'
                  ? isArabic
                    ? 'ذكر'
                    : 'male'
                  : v.genderHint === 'female'
                    ? isArabic
                      ? 'أنثى'
                      : 'female'
                    : '';
              const dialect = isArabic ? v.dialectLabelAr : v.dialectLabelEn;
              return (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {`${v.name} — ${dialect}${gender ? ` · ${gender}` : ''}`}
                </option>
              );
            })}
          </select>

          <p className="text-[11px] leading-snug text-slate-400">
            {arabicVoices.length === 0 ? (
              <span className="text-amber-300">
                {isArabic
                  ? `لا يوجد صوت عربي محلي مكتشف على الجهاز حالياً (إجمالي أصوات الجهاز: ${allVoicesCount}). لن يُستخدم صوت إنجليزي (en-US) للجمل العربية. لتشغيل الصوت العربي أوفلاين، ثبّت حزمة اللغة العربية (Speech/TTS) من إعدادات النظام أو أندرويد.`
                  : `No local Arabic voice installed on this device (${allVoicesCount} total voices). English (en-US) voices are blocked for Arabic text. Install an Arabic TTS voice pack in your OS/Android settings for offline Arabic speech.`}
              </span>
            ) : hasGenuineEgyptianVoice ? (
              <span className="text-emerald-300">
                {isArabic
                  ? `متاح صوت مصري حقيقي محلي (ar-EG) من أصل ${arabicVoices.length} أصوات عربية — يعمل بدون حصة يومية.`
                  : `Genuine local Egyptian Arabic (ar-EG) voice detected among ${arabicVoices.length} Arabic voices — zero daily quota.`}
              </span>
            ) : (
              <span className="text-amber-300">
                {isArabic
                  ? `تنبيه صريح: مفيش صوت مصري حقيقي (ar-EG) مثبّت. الأصوات المتاحة لهجات عربية أخرى ولن يتم تسميتها كمصرية.`
                  : `Honest note: No genuine Egyptian Arabic (ar-EG) voice is installed. Other Arabic dialects are labeled truthfully.`}
              </span>
            )}
          </p>
        </div>

        {/* Optional Cloud Voice selection */}
        <div className="space-y-2 pt-2 border-t border-white/[0.06]">
          <label htmlFor="himazz-voice-select" className="block text-xs font-semibold text-slate-300">
            {isArabic ? 'الصوت السحابي الاختياري (Gemini TTS)' : 'Optional Cloud Voice (Gemini TTS)'}
          </label>
          <select
            id="himazz-voice-select"
            value={settings.voice}
            onChange={(e) => onChange({ ...settings, voice: e.target.value as VoiceName })}
            className="w-full min-h-[44px] rounded-xl bg-[#0e131c] border border-white/15 px-3 text-sm text-white focus:outline-none focus:ring-2 focus:ring-cyan-400/60"
          >
            {VOICE_OPTIONS.map((v) => (
              <option key={v.id} value={v.id}>
                {isArabic ? v.labelAr : v.labelEn}
              </option>
            ))}
          </select>
        </div>

        {/* Quick Single-Click Voice Test */}
        <div className="pt-2 border-t border-white/[0.06]">
          <button
            type="button"
            onClick={onTestSelectedVoice}
            className="w-full min-h-[42px] inline-flex items-center justify-center gap-2 rounded-xl bg-cyan-400/15 border border-cyan-400/40 text-cyan-200 text-xs font-semibold hover:bg-cyan-400/25 transition"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>{isArabic ? 'جرّب الصوت المختار' : 'Test Selected Voice'}</span>
          </button>
        </div>

        {/* Exact Active Voice Readout */}
        <div className="space-y-1.5 pt-2 border-t border-white/[0.06] text-xs">
          <div className="flex items-center justify-between gap-2">
            <p className="font-semibold text-slate-300">
              {isArabic ? 'الصوت النشط حالياً' : 'Active Voice Info'}
            </p>
            {activeVoiceReport && (
              <span
                className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold whitespace-nowrap ${
                  originBadge(activeVoiceReport).cls
                }`}
              >
                {originBadge(activeVoiceReport).label}
              </span>
            )}
          </div>
          {activeVoiceReport ? (
            <div className="space-y-1 text-[11px] text-slate-300">
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">{isArabic ? 'المحرك' : 'Engine'}</span>
                <span className="text-cyan-300 font-medium text-end">
                  {engineDisplayName(activeVoiceReport.engine)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">{isArabic ? 'اسم الصوت' : 'Voice Name'}</span>
                <span className="text-white font-mono-code text-end truncate max-w-[62%]">
                  {activeVoiceReport.voiceName}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">{isArabic ? 'اللغة' : 'Language'}</span>
                <span className="text-slate-200 font-mono-code">{activeVoiceReport.language}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">{isArabic ? 'التفاصيل' : 'Details'}</span>
                <span
                  className={
                    activeVoiceReport.isGenuineEgyptian === true
                      ? 'text-emerald-300 text-end'
                      : activeVoiceReport.isGenuineEgyptian === false
                        ? 'text-amber-300 text-end'
                        : 'text-purple-300 text-end'
                  }
                >
                  {isArabic ? activeVoiceReport.dialectNoteAr : activeVoiceReport.dialectNoteEn}
                </span>
              </div>
            </div>
          ) : (
            <p className="text-[11px] text-slate-500">
              {isArabic
                ? 'اضغط "جرّب الصوت المختار" أو شغّل أي رد لعرض اسم الصوت الفعلي وهل هو محلي أم سحابي.'
                : 'Tap "Test Selected Voice" or play a reply to see the exact active voice and whether it is Local or Cloud.'}
            </p>
          )}
        </div>

        {/* Real 4-Sentence Audio Verification Test */}
        <div className="space-y-2 pt-2 border-t border-white/[0.06]">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-slate-300">
              {isArabic ? 'اختبار الصوت الحقيقي (4 جمل)' : 'Real Voice Test (4 Sentences)'}
            </p>
            {voiceTestStatus.running ? (
              <button
                type="button"
                onClick={onStopVoiceTest}
                className="min-h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg bg-purple-500/20 border border-purple-400/40 text-purple-100 text-[11px] font-semibold hover:bg-purple-500/30 transition whitespace-nowrap"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>{isArabic ? 'إيقاف' : 'Stop'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onRunVoiceTest}
                className="min-h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg bg-cyan-400 text-black text-[11px] font-bold hover:bg-cyan-300 transition whitespace-nowrap"
              >
                <Play className="w-3 h-3 fill-current" />
                <span>{isArabic ? 'شغّل الاختبار' : 'Run Test'}</span>
              </button>
            )}
          </div>

          <ol className="space-y-2 text-[11px] leading-snug">
            {VOICE_TEST_SENTENCES.map((sentence, idx) => {
              const isCurrent = voiceTestStatus.running && voiceTestStatus.currentIndex === idx;
              const res = voiceTestStatus.results[idx];
              const isBlocked = res?.status === 'blocked' || res?.status === 'error';
              const isDone = Boolean(res && res.status === 'spoken');
              return (
                <li
                  key={idx}
                  dir={idx === 3 ? 'ltr' : 'rtl'}
                  className={`px-2.5 py-2 rounded-lg border transition space-y-1.5 ${
                    isCurrent
                      ? 'border-cyan-400/60 bg-cyan-400/10 text-white'
                      : isBlocked
                        ? 'border-amber-400/40 bg-amber-950/20 text-amber-100'
                        : isDone
                          ? 'border-white/15 bg-white/[0.03] text-cyan-100'
                          : 'border-white/[0.06] text-slate-400'
                  }`}
                >
                  <p>{sentence}</p>
                  {res && (
                    <div
                      dir={isArabic ? 'rtl' : 'ltr'}
                      className="grid grid-cols-2 gap-x-2 gap-y-0.5 pt-1 border-t border-white/[0.07] text-[10px] text-slate-300"
                    >
                      <span className="text-slate-400">
                        {isArabic ? 'المحرك:' : 'Engine:'}{' '}
                        <span className={isBlocked ? 'text-amber-300' : 'text-cyan-300'}>
                          {engineDisplayName(res.engine)}
                        </span>
                      </span>
                      <span className="text-slate-400">
                        {isArabic ? 'النوع:' : 'Type:'}{' '}
                        <span className="text-purple-300">{spokenTypeLabel(res.spokenType)}</span>
                      </span>
                      <span className="text-slate-400 truncate">
                        {isArabic ? 'الصوت:' : 'Voice:'}{' '}
                        <span className="font-mono-code text-white">{res.voiceName}</span>
                      </span>
                      <span className="text-slate-400">
                        {isArabic ? 'اللغة:' : 'Lang:'}{' '}
                        <span className="font-mono-code text-slate-200">{res.language}</span>
                      </span>
                      <span className="col-span-2 text-slate-400">
                        {isArabic ? 'أول صوت:' : 'First audio:'}{' '}
                        <span className="font-mono-code text-cyan-200">
                          {res.firstAudioMs !== null ? `${res.firstAudioMs} ms` : '—'}
                        </span>
                        {res.model ? (
                          <span className="ms-1.5 font-mono-code text-slate-300">
                            · {res.model}
                          </span>
                        ) : null}
                        {typeof res.bytesReceived === 'number' && res.bytesReceived > 0 ? (
                          <span className="ms-1.5 font-mono-code text-slate-400">
                            · {(res.bytesReceived / 1024).toFixed(1)} KB
                          </span>
                        ) : null}
                        {res.errorCode ? (
                          <span className="ms-1.5 font-mono-code text-amber-300">
                            · {res.errorCode}
                          </span>
                        ) : null}
                        {res.note ? ` · ${res.note}` : ''}
                      </span>
                    </div>
                  )}
                </li>
              );
            })}
          </ol>

          {voiceTestStatus.error && (
            <p className="text-[11px] text-rose-300">{voiceTestStatus.error}</p>
          )}

          {!voiceTestStatus.running && voiceTestStatus.completed > 0 && (
            <p className="text-[11px] text-slate-300">
              {isArabic
                ? `انتهى الاختبار: ${voiceTestStatus.results.filter((r) => r?.status === 'spoken').length} من ${voiceTestStatus.total} جمل تم نطقها${
                    voiceTestStatus.results.some((r) => r?.status === 'blocked')
                      ? ' (تم حجب الجمل العربية من صوت en-US غير المناسب).'
                      : '.'
                  }`
                : `Finished: ${voiceTestStatus.results.filter((r) => r?.status === 'spoken').length}/${voiceTestStatus.total} spoken${
                    voiceTestStatus.results.some((r) => r?.status === 'blocked')
                      ? ' (Arabic sentences blocked from unsuitable en-US voice).'
                      : '.'
                  }`}
            </p>
          )}
        </div>
      </section>

      {/* Voice behavior toggles */}
      <section className="divide-y divide-white/[0.06] pb-2 border-b border-white/10">
        <ToggleRow
          label={isArabic ? 'الرد الصوتي التلقائي' : 'Auto-speak replies'}
          hint={isArabic ? 'نطق إجابات HIMAZZ فور وصولها.' : 'Speak assistant answers aloud automatically.'}
          checked={settings.autoSpeak}
          onToggle={() => onChange({ ...settings, autoSpeak: !settings.autoSpeak })}
        />
        <ToggleRow
          label={isArabic ? 'الاستماع المستمر' : 'Continuous listening'}
          hint={isArabic ? 'إعادة تشغيل المايك تلقائياً بعد كل جملة.' : 'Automatically resume listening after each turn.'}
          checked={settings.continuousListening}
          onToggle={() => onChange({ ...settings, continuousListening: !settings.continuousListening })}
        />
        <ToggleRow
          label={isArabic ? 'مقاطعة HIMAZZ بالكلام' : 'Voice barge-in interrupt'}
          hint={
            isArabic
              ? 'فعّله لو بتستخدم سماعات عشان تقطعه بصوتك وهو بيتكلم.'
              : 'Best with headphones to interrupt speech by talking.'
          }
          checked={settings.bargeInEnabled}
          onToggle={() => onChange({ ...settings, bargeInEnabled: !settings.bargeInEnabled })}
        />
        <ToggleRow
          label={isArabic ? 'تفضيل صوت المتصفح المحلي' : 'Prefer local device speech'}
          hint={isArabic ? 'متزامن مع وضع الصوت بالأعلى لتجنب الحصة اليومية.' : 'Synced with Voice Mode above to avoid daily quotas.'}
          checked={settings.voiceMode !== 'cloud-optional'}
          onToggle={() =>
            onChange({
              ...settings,
              voiceMode: settings.voiceMode === 'cloud-optional' ? 'local-first' : 'cloud-optional',
              preferBrowserTts: settings.voiceMode === 'cloud-optional',
            })
          }
        />
      </section>

      {/* Mic Sensitivity */}
      <section className="space-y-2 pb-4 border-b border-white/10">
        <div className="flex items-center justify-between text-xs">
          <label htmlFor="vad-range" className="font-semibold text-slate-300">
            {isArabic ? 'حساسية اكتشاف الصوت' : 'Mic VAD Sensitivity'}
          </label>
          <span className="text-cyan-300 tabular-nums font-mono-code">
            {Math.round(settings.vadSensitivity * 100)}%
          </span>
        </div>
        <input
          id="vad-range"
          type="range"
          min="0.15"
          max="0.95"
          step="0.05"
          value={settings.vadSensitivity}
          onChange={(e) => onChange({ ...settings, vadSensitivity: Number(e.target.value) })}
          className="w-full accent-cyan-400 cursor-pointer"
        />
      </section>

      {/* Fallback Status Indicator */}
      <section className="space-y-2.5 pb-4 border-b border-white/10">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-300">
            {isArabic ? 'حالة الأنظمة الاحتياطية' : 'Fallback Status'}
          </h3>
          <button
            type="button"
            onClick={onRefreshHealth}
            className="min-h-[36px] flex items-center gap-1.5 px-2.5 rounded-lg text-xs text-cyan-300 hover:bg-white/5 transition"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{isArabic ? 'تحديث' : 'Refresh'}</span>
          </button>
        </div>

        <div className="space-y-3 text-xs text-slate-300">
          {healthError ? (
            <p className="text-rose-300">{healthError}</p>
          ) : (
            (() => {
              const fb = health?.fallbackStatus;
              const formatWait = (sec?: number, known?: boolean, retryAt?: number | null, exhausted?: boolean) => {
                if (known && typeof sec === 'number' && sec > 0) {
                  let dur = `${sec}ث`;
                  if (sec >= 3600) {
                    const h = Math.floor(sec / 3600);
                    const m = Math.floor((sec % 3600) / 60);
                    dur = m > 0 ? `${h}س ${m}د` : `${h}س`;
                  } else if (sec >= 60) {
                    const m = Math.floor(sec / 60);
                    const s = sec % 60;
                    dur = s > 0 ? `${m}د ${s}ث` : `${m}د`;
                  }
                  if (sec > 60 && typeof retryAt === 'number' && retryAt > 0) {
                    try {
                      const timeStr = new Date(retryAt).toLocaleTimeString(isArabic ? 'ar-EG' : 'en-US', {
                        hour: '2-digit',
                        minute: '2-digit',
                      });
                      return `${dur} (${timeStr})`;
                    } catch {
                      return dur;
                    }
                  }
                  return dur;
                }
                if (exhausted) return isArabic ? 'غير محدد من المزود' : 'Reset unknown';
                if (typeof sec === 'number' && sec > 0) return `${sec}ث`;
                return '';
              };
              const statusText = (
                s?: string,
                cooldownSec?: number,
                opts?: { known?: boolean; retryAt?: number | null; exhausted?: boolean }
              ) => {
                if (!s) return isArabic ? 'جاري الفحص...' : 'Checking...';
                if (s === 'ready') return isArabic ? 'جاهز (تم التحقق)' : 'Ready (verified)';
                if (s === 'unverified') return isArabic ? 'غير مُختبَر بعد' : 'Unverified';
                if (s === 'exhausted') {
                  const w = formatWait(cooldownSec, opts?.known, opts?.retryAt, true);
                  return isArabic ? `استُنفدت الحصة (${w})` : `Daily quota exhausted (${w})`;
                }
                if (s === 'cooldown') {
                  const w = formatWait(cooldownSec, opts?.known, opts?.retryAt, false);
                  return isArabic
                    ? `انتظار مؤقت${w ? ` (${w})` : ''}`
                    : `Cooldown${w ? ` (${w})` : ''}`;
                }
                if (s === 'error') return isArabic ? 'خطأ' : 'Error';
                if (s === 'missing_key') return isArabic ? 'مفتاح API ناقص' : 'Key missing';
                if (s === 'not_configured') return isArabic ? 'غير مُعد' : 'Not configured';
                return s;
              };
              const statusColor = (s?: string) => {
                if (s === 'ready') return 'text-cyan-300 font-medium';
                if (s === 'unverified') return 'text-slate-300 font-medium';
                if (s === 'cooldown') return 'text-amber-300 font-medium';
                if (s === 'exhausted' || s === 'error' || s === 'missing_key') return 'text-rose-300 font-medium';
                return 'text-slate-400 font-medium';
              };

              const ttsState =
                fb?.neuralTts.status === 'missing_key'
                  ? 'missing_key'
                  : neuralCooldownInfo.dailyQuotaExhausted || fb?.neuralTts.status === 'exhausted'
                    ? 'exhausted'
                    : neuralCooldownActive || neuralCooldownInfo.active || fb?.neuralTts.status === 'cooldown'
                      ? 'cooldown'
                      : fb?.neuralTts.status;

              const ttsRemaining = neuralCooldownInfo.active
                ? neuralCooldownInfo.remainingSec
                : fb?.neuralTts.cooldownRemainingSec ?? 0;
              const ttsKnown = neuralCooldownInfo.active
                ? neuralCooldownInfo.retryAfterKnown
                : fb?.neuralTts.retryAfterKnown;
              const ttsRetryAt = neuralCooldownInfo.active
                ? neuralCooldownInfo.retryAt
                : fb?.neuralTts.retryAt;

              const ttsReason = neuralCooldownInfo.reason || fb?.neuralTts.reason || null;
              const ttsCode = neuralCooldownInfo.code || fb?.neuralTts.code || null;
              const ttsModels = fb?.neuralTts.models ?? [];
              const extTts = fb?.externalTts;

              return (
                <>
                  {/* Text Chat AI Status — strictly independent from TTS failures */}
                  <div className="space-y-1.5 pb-2 border-b border-white/[0.06]">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                      {isArabic ? 'المحادثة النصية (مستقلة عن الصوت)' : 'Text Chat AI (Independent from Voice)'}
                    </p>
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="text-slate-200">{isArabic ? 'الذكاء الأساسي' : 'Primary AI'}</span>
                        {fb?.primaryAi.model && (
                          <span className="ms-1.5 font-mono-code text-[11px] text-slate-500">
                            {fb.primaryAi.model}
                          </span>
                        )}
                      </div>
                      <span className={`shrink-0 ${statusColor(fb?.primaryAi.status)}`}>
                        {statusText(fb?.primaryAi.status, fb?.primaryAi.cooldownRemainingSec)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="text-slate-200">{isArabic ? 'الذكاء الاحتياطي' : 'Backup AI'}</span>
                        {fb?.backupAi.model && (
                          <span className="ms-1.5 font-mono-code text-[11px] text-slate-500">
                            {fb.backupAi.model}
                          </span>
                        )}
                      </div>
                      <span className={`shrink-0 ${statusColor(fb?.backupAi.status)}`}>
                        {statusText(fb?.backupAi.status, fb?.backupAi.cooldownRemainingSec)}
                      </span>
                    </div>
                  </div>

                  {/* Voice TTS Tiers */}
                  <div className="space-y-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                      {isArabic ? 'محركات الصوت (متعددة المستويات)' : 'Voice Engines (Multi-Tier)'}
                    </p>

                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="text-slate-200">
                          {isArabic
                            ? 'Kareem ONNX (مؤرشف اختياري)'
                            : 'Kareem ONNX (Archived Optional)'}
                        </span>
                        <span className="ms-1.5 font-mono-code text-[10px] text-slate-500">ar-JO</span>
                      </div>
                      <span
                        className={`shrink-0 font-medium ${
                          localVoiceStatus.state === 'ready'
                            ? 'text-emerald-300'
                            : localVoiceStatus.state === 'loading'
                              ? 'text-cyan-300'
                              : localVoiceStatus.state === 'error'
                                ? 'text-rose-300'
                                : 'text-slate-400'
                        }`}
                      >
                        {localVoiceStatus.state === 'ready'
                          ? isArabic
                            ? 'جاهز (بدون حصة)'
                            : 'Ready (no quota)'
                          : localVoiceStatus.state === 'loading'
                            ? `${localVoiceStatus.progressPct}%`
                            : localVoiceStatus.state === 'error'
                              ? isArabic
                                ? 'خطأ'
                                : 'Error'
                              : settings.useLocalOnnxArabic
                                ? isArabic
                                  ? 'عند الطلب'
                                  : 'On demand'
                                : isArabic
                                  ? 'موقوف'
                                  : 'Disabled'}
                      </span>
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="text-slate-200">{isArabic ? 'Gemini Neural TTS' : 'Gemini Neural TTS'}</span>
                        </div>
                        <span className={`shrink-0 text-end ${statusColor(ttsState)}`}>
                          {statusText(ttsState, ttsRemaining, {
                            known: ttsKnown,
                            retryAt: ttsRetryAt,
                            exhausted: ttsState === 'exhausted',
                          })}
                        </span>
                      </div>
                      {(ttsState === 'exhausted' || ttsState === 'cooldown' || ttsState === 'error') && ttsReason && (
                        <p className="text-[11px] text-amber-300/90 leading-snug">
                          {isArabic
                            ? `السبب${ttsCode ? ` (${ttsCode})` : ''}: ${ttsReason}`
                            : `Reason${ttsCode ? ` (${ttsCode})` : ''}: ${ttsReason}`}
                        </p>
                      )}
                      {ttsModels.length > 0 && (
                        <div className="space-y-0.5 ps-2 border-s border-white/10 text-[10px] text-slate-400">
                          {ttsModels.map((m) => (
                            <div key={m.model} className="flex items-center justify-between gap-2">
                              <span className="font-mono-code truncate">{m.model}</span>
                              <span className={`shrink-0 ${statusColor(m.status)}`}>
                                {statusText(m.status, m.cooldownRemainingSec, {
                                  known: m.retryAfterKnown,
                                  retryAt: m.retryAt,
                                  exhausted: m.status === 'exhausted',
                                })}
                                {m.status === 'ready' && m.lastFirstAudioMs !== null
                                  ? ` · ${m.lastFirstAudioMs}ms`
                                  : m.code && m.status !== 'ready'
                                    ? ` · ${m.code}`
                                    : ''}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="text-slate-200">
                            {isArabic ? 'مزود مستقل (OpenAI TTS)' : 'External TTS (OpenAI)'}
                          </span>
                          {extTts?.configured && (
                            <span className="ms-1.5 font-mono-code text-[10px] text-slate-500">
                              {extTts.model}
                            </span>
                          )}
                        </div>
                        <span className={`shrink-0 text-end ${statusColor(extTts?.status ?? 'not_configured')}`}>
                          {statusText(extTts?.status ?? 'not_configured', extTts?.cooldownRemainingSec, {
                            known: extTts?.retryAfterKnown,
                            retryAt: extTts?.retryAt,
                            exhausted: extTts?.status === 'exhausted',
                          })}
                        </span>
                      </div>
                      {extTts?.reason && extTts.status !== 'ready' && (
                        <p className="text-[10px] text-slate-400 leading-snug">{extTts.reason}</p>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-200">{isArabic ? 'نطق المتصفح' : 'Browser Speech'}</span>
                      <span
                        className={
                          !browserSpeechAvailable || arabicVoices.length === 0
                            ? 'text-amber-300 font-medium shrink-0'
                            : 'text-cyan-300 font-medium shrink-0'
                        }
                      >
                        {!browserSpeechAvailable
                          ? isArabic
                            ? 'غير مدعوم'
                            : 'Unavailable'
                          : arabicVoices.length === 0
                            ? isArabic
                              ? 'إنجليزي فقط (محجوب للعربية)'
                              : 'English only (blocked for AR)'
                            : settings.preferBrowserTts || ttsState === 'cooldown' || ttsState === 'exhausted'
                              ? isArabic
                                ? 'نشط الآن'
                                : 'Active fallback'
                              : isArabic
                                ? 'جاهز'
                                : 'Ready'}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
                    <span className="text-slate-400">{isArabic ? 'التعرف على الصوت' : 'Web Speech API'}</span>
                    <span className={speechSupported ? 'text-cyan-300 font-medium' : 'text-amber-300 font-medium'}>
                      {speechSupported
                        ? isArabic
                          ? 'مدعوم'
                          : 'Supported'
                        : isArabic
                          ? 'غير مدعوم بالمتصفح'
                          : 'Not supported'}
                    </span>
                  </div>
                </>
              );
            })()
          )}
        </div>
      </section>

      {/* Real Performance Diagnostics */}
      <section className="space-y-2.5 pb-4 border-b border-white/10">
        <h3 className="text-xs font-semibold text-slate-300">
          {isArabic ? 'قياسات الأداء الفعلية' : 'Measured Performance'}
        </h3>
        {diagnostics.length === 0 ? (
          <p className="text-xs text-slate-500">
            {isArabic
              ? 'ابعت رسالة عشان تظهر سرعة أول حرف وأول صوت فعلياً.'
              : 'Send a message to measure real first-token and speech latency.'}
          </p>
        ) : (
          <div className="space-y-1.5 text-xs text-slate-300 tabular-nums font-mono-code">
            {(() => {
              const latest = diagnostics[0];
              const avgTtft = computeAverage(diagnostics.map((d) => d.aiFirstTokenMs));
              const avgStartup = computeAverage(diagnostics.map((d) => d.speechStartupMs));
              return (
                <>
                  <div className="flex justify-between gap-2">
                    <span className="font-sans text-slate-400">
                      {isArabic ? 'أول حرف (AI TTFT)' : 'AI First Token'}
                    </span>
                    <span className="text-cyan-300">
                      {latest.aiFirstTokenMs !== null ? `${latest.aiFirstTokenMs} ms` : '—'}
                      {avgTtft !== null && diagnostics.length > 1 ? ` (avg ${avgTtft})` : ''}
                    </span>
                  </div>
                  {typeof latest.firstVisibleTextMs === 'number' && (
                    <div className="flex justify-between gap-2">
                      <span className="font-sans text-slate-400">
                        {isArabic ? 'أول نص ظاهر' : 'First Visible'}
                      </span>
                      <span className="text-emerald-300">{latest.firstVisibleTextMs} ms</span>
                    </div>
                  )}
                  <div className="flex justify-between gap-2">
                    <span className="font-sans text-slate-400">
                      {isArabic ? 'إجمالي رد AI' : 'AI Total Time'}
                    </span>
                    <span className="text-slate-200">
                      {latest.aiTotalMs !== null ? `${latest.aiTotalMs} ms` : '—'}
                    </span>
                  </div>
                  {typeof latest.approxTokensPerSec === 'number' && (
                    <div className="flex justify-between gap-2">
                      <span className="font-sans text-slate-400">
                        {isArabic ? 'السرعة التقريبية' : 'Approx Speed'}
                      </span>
                      <span className="text-slate-200">
                        ~{latest.approxTokensPerSec} tok/s
                        {typeof latest.charsPerSec === 'number' ? ` · ${latest.charsPerSec} ch/s` : ''}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between gap-2">
                    <span className="font-sans text-slate-400">
                      {isArabic ? 'أول صوت (TTS)' : 'TTS First Audio'}
                    </span>
                    <span className="text-purple-300">
                      {latest.ttsFirstAudioMs !== null ? `${latest.ttsFirstAudioMs} ms` : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-sans text-slate-400">
                      {isArabic ? 'بدء الكلام الكلي' : 'Speech Startup'}
                    </span>
                    <span className="text-cyan-200">
                      {latest.speechStartupMs !== null ? `${latest.speechStartupMs} ms` : '—'}
                      {avgStartup !== null && diagnostics.length > 1 ? ` (avg ${avgStartup})` : ''}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="font-sans text-slate-400">
                      {isArabic ? 'التصنيف / الجمل' : 'Mode / Sentences'}
                    </span>
                    <span className="text-slate-300">
                      {latest.complexity} · {latest.queuedSentences}
                    </span>
                  </div>
                </>
              );
            })()}
          </div>
        )}
      </section>

      {/* PWA Install */}
      <section className="space-y-2.5 pb-4 border-b border-white/10">
        <h3 className="text-xs font-semibold text-slate-300">
          {isArabic ? 'تثبيت التطبيق' : 'Install App'}
        </h3>
        <PWAInstallButton isArabic={isArabic} />
      </section>

      {/* Permanent Identity */}
      <section className="space-y-1.5 text-xs text-slate-400">
        <p className="text-white font-semibold">HIMAZZ AI</p>
        <p className="leading-relaxed">
          {isArabic
            ? 'أنا HIMAZZ، المساعد الذكي بتاعك. عملني إبراهيم محمد.'
            : 'I am HIMAZZ, your smart AI assistant. Created by Ibrahim Mohamed.'}
        </p>
      </section>
    </DrawerShell>
  );
};
