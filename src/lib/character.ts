import type { Expression } from './face';

export type CharacterState =
  | 'IDLE'
  | 'LISTENING'
  | 'THINKING'
  | 'SPEAKING'
  | 'HAPPY'
  | 'LAUGHING'
  | 'SURPRISED'
  | 'CONFUSED'
  | 'SAD'
  | 'BORED'
  | 'YAWNING'
  | 'SLEEPING'
  | 'WAKING_UP'
  | 'ERROR';

export const CHARACTER_STATES: readonly CharacterState[] = [
  'IDLE',
  'LISTENING',
  'THINKING',
  'SPEAKING',
  'HAPPY',
  'LAUGHING',
  'SURPRISED',
  'CONFUSED',
  'SAD',
  'BORED',
  'YAWNING',
  'SLEEPING',
  'WAKING_UP',
  'ERROR',
] as const;

export type LaughVariant = 'giggle' | 'chuckle' | 'belly';

export const LAUGH_VARIANTS: readonly LaughVariant[] = ['giggle', 'chuckle', 'belly'] as const;

export function pickNextLaughVariant(previous: LaughVariant | null, random = Math.random): LaughVariant {
  const pool = previous ? LAUGH_VARIANTS.filter((v) => v !== previous) : [...LAUGH_VARIANTS];
  const idx = Math.floor(random() * pool.length) % pool.length;
  return pool[idx];
}

export interface CharacterPose {
  id: CharacterState;
  labelAr: string;
  labelEn: string;
  primaryColor: string;
  secondaryColor: string;
  glowOpacity: number;
  // Independent eyelids: 0 = open, 1 = fully closed
  leftEyelid: number;
  rightEyelid: number;
  // Eye shape & gaze
  eyeScaleX: number;
  eyeScaleY: number;
  leftEyeScaleY: number;
  rightEyeScaleY: number;
  pupilScale: number;
  gazeX: number;
  gazeY: number;
  eyeTiltLeft: number;
  eyeTiltRight: number;
  eyeMode: 'normal' | 'arc-happy' | 'arc-sleep' | 'wide' | 'squint' | 'slit';
  // Eyebrows
  leftBrowY: number;
  rightBrowY: number;
  leftBrowTilt: number;
  rightBrowTilt: number;
  // Expressive ears
  leftEarTilt: number; // deg (negative tilts outward/left)
  rightEarTilt: number; // deg (positive tilts outward/right)
  leftEarSpread: number; // px outward shift
  rightEarSpread: number; // px outward shift
  earY: number;
  // Head pose
  headTiltDeg: number;
  headOffsetY: number;
  // Mouth baseline geometry (cubic/quad params around 160, 174)
  mouthCornerY: number;
  mouthMidY: number;
  mouthHalfWidth: number;
  mouthOpenHeight: number; // 0 = closed line, > 0 = open cavity
  mouthStrokeWidth: number;
  mouthWave?: boolean;
  // Accent visuals
  accent:
    | 'none'
    | 'wave'
    | 'orbit'
    | 'sparkle'
    | 'question'
    | 'exclamation'
    | 'zzz'
    | 'sigh'
    | 'error'
    | 'wake';
  cheekOpacity: number;
}

export const CHARACTER_POSES: Record<CharacterState, CharacterPose> = {
  IDLE: {
    id: 'IDLE',
    labelAr: 'جاهز',
    labelEn: 'Idle',
    primaryColor: '#00E5FF',
    secondaryColor: '#A855F7',
    glowOpacity: 0.45,
    leftEyelid: 0,
    rightEyelid: 0,
    eyeScaleX: 1,
    eyeScaleY: 1,
    leftEyeScaleY: 1,
    rightEyeScaleY: 1,
    pupilScale: 1,
    gazeX: 0,
    gazeY: 0,
    eyeTiltLeft: 0,
    eyeTiltRight: 0,
    eyeMode: 'normal',
    leftBrowY: 0,
    rightBrowY: 0,
    leftBrowTilt: 0,
    rightBrowTilt: 0,
    leftEarTilt: -6,
    rightEarTilt: 6,
    leftEarSpread: 0,
    rightEarSpread: 0,
    earY: 0,
    headTiltDeg: 0,
    headOffsetY: 0,
    mouthCornerY: 173,
    mouthMidY: 184,
    mouthHalfWidth: 24,
    mouthOpenHeight: 0,
    mouthStrokeWidth: 6.5,
    accent: 'none',
    cheekOpacity: 0.08,
  },
  LISTENING: {
    id: 'LISTENING',
    labelAr: 'سامعك',
    labelEn: 'Listening',
    primaryColor: '#00E5FF',
    secondaryColor: '#38BDF8',
    glowOpacity: 0.72,
    leftEyelid: 0,
    rightEyelid: 0,
    eyeScaleX: 1.06,
    eyeScaleY: 1.08,
    leftEyeScaleY: 1.08,
    rightEyeScaleY: 1.08,
    pupilScale: 1.15,
    gazeX: 0,
    gazeY: -2,
    eyeTiltLeft: 0,
    eyeTiltRight: 0,
    eyeMode: 'normal',
    leftBrowY: -6,
    rightBrowY: -6,
    leftBrowTilt: -3,
    rightBrowTilt: 3,
    // Cute outward listening radar tilt!
    leftEarTilt: -26,
    rightEarTilt: 24,
    leftEarSpread: -12,
    rightEarSpread: 12,
    earY: -6,
    headTiltDeg: -6.5,
    headOffsetY: -2,
    mouthCornerY: 174,
    mouthMidY: 180,
    mouthHalfWidth: 18,
    mouthOpenHeight: 0,
    mouthStrokeWidth: 6,
    accent: 'wave',
    cheekOpacity: 0.14,
  },
  THINKING: {
    id: 'THINKING',
    labelAr: 'بيفكر',
    labelEn: 'Thinking',
    primaryColor: '#A855F7',
    secondaryColor: '#00E5FF',
    glowOpacity: 0.62,
    leftEyelid: 0.24,
    rightEyelid: 0.08,
    eyeScaleX: 0.96,
    eyeScaleY: 0.92,
    leftEyeScaleY: 0.88,
    rightEyeScaleY: 1,
    pupilScale: 0.9,
    gazeX: 10,
    gazeY: -9,
    eyeTiltLeft: -3,
    eyeTiltRight: 3,
    eyeMode: 'normal',
    leftBrowY: 2,
    rightBrowY: -8,
    leftBrowTilt: 8,
    rightBrowTilt: -4,
    leftEarTilt: -4,
    rightEarTilt: 14,
    leftEarSpread: -2,
    rightEarSpread: 3,
    earY: 1,
    headTiltDeg: 5,
    headOffsetY: -3,
    mouthCornerY: 176,
    mouthMidY: 174,
    mouthHalfWidth: 16,
    mouthOpenHeight: 0,
    mouthStrokeWidth: 6,
    accent: 'orbit',
    cheekOpacity: 0.05,
  },
  SPEAKING: {
    id: 'SPEAKING',
    labelAr: 'بيتكلم',
    labelEn: 'Speaking',
    primaryColor: '#00E5FF',
    secondaryColor: '#A855F7',
    glowOpacity: 0.68,
    leftEyelid: 0,
    rightEyelid: 0,
    eyeScaleX: 1.03,
    eyeScaleY: 1.02,
    leftEyeScaleY: 1.02,
    rightEyeScaleY: 1.02,
    pupilScale: 1.06,
    gazeX: 0,
    gazeY: -1,
    eyeTiltLeft: 0,
    eyeTiltRight: 0,
    eyeMode: 'normal',
    leftBrowY: -3,
    rightBrowY: -3,
    leftBrowTilt: -2,
    rightBrowTilt: 2,
    leftEarTilt: -10,
    rightEarTilt: 10,
    leftEarSpread: -3,
    rightEarSpread: 3,
    earY: -2,
    headTiltDeg: 1.5,
    headOffsetY: -2,
    mouthCornerY: 172,
    mouthMidY: 186,
    mouthHalfWidth: 24,
    mouthOpenHeight: 16,
    mouthStrokeWidth: 6.5,
    accent: 'none',
    cheekOpacity: 0.16,
  },
  HAPPY: {
    id: 'HAPPY',
    labelAr: 'مبسوط',
    labelEn: 'Happy',
    primaryColor: '#00E5FF',
    secondaryColor: '#22D3EE',
    glowOpacity: 0.72,
    leftEyelid: 0.12,
    rightEyelid: 0.12,
    eyeScaleX: 1.08,
    eyeScaleY: 0.94,
    leftEyeScaleY: 0.96,
    rightEyeScaleY: 0.96,
    pupilScale: 1.08,
    gazeX: 0,
    gazeY: -3,
    eyeTiltLeft: 0,
    eyeTiltRight: 0,
    eyeMode: 'arc-happy',
    leftBrowY: -8,
    rightBrowY: -8,
    leftBrowTilt: -6,
    rightBrowTilt: 6,
    leftEarTilt: -14,
    rightEarTilt: 14,
    leftEarSpread: -6,
    rightEarSpread: 6,
    earY: -5,
    headTiltDeg: -3,
    headOffsetY: -4,
    mouthCornerY: 166,
    mouthMidY: 196,
    mouthHalfWidth: 34,
    mouthOpenHeight: 0,
    mouthStrokeWidth: 7.5,
    accent: 'sparkle',
    cheekOpacity: 0.36,
  },
  LAUGHING: {
    id: 'LAUGHING',
    labelAr: 'بيضحك',
    labelEn: 'Laughing',
    primaryColor: '#00E5FF',
    secondaryColor: '#C084FC',
    glowOpacity: 0.88,
    leftEyelid: 0.2,
    rightEyelid: 0.2,
    eyeScaleX: 1.12,
    eyeScaleY: 0.9,
    leftEyeScaleY: 0.9,
    rightEyeScaleY: 0.9,
    pupilScale: 1,
    gazeX: 0,
    gazeY: -5,
    eyeTiltLeft: -6,
    eyeTiltRight: 6,
    eyeMode: 'arc-happy',
    leftBrowY: -12,
    rightBrowY: -12,
    leftBrowTilt: -9,
    rightBrowTilt: 9,
    leftEarTilt: -22,
    rightEarTilt: 22,
    leftEarSpread: -10,
    rightEarSpread: 10,
    earY: -8,
    headTiltDeg: -5,
    headOffsetY: -7,
    mouthCornerY: 162,
    mouthMidY: 198,
    mouthHalfWidth: 36,
    mouthOpenHeight: 30,
    mouthStrokeWidth: 7.5,
    accent: 'sparkle',
    cheekOpacity: 0.56,
  },
  SURPRISED: {
    id: 'SURPRISED',
    labelAr: 'متفاجئ',
    labelEn: 'Surprised',
    primaryColor: '#00E5FF',
    secondaryColor: '#A855F7',
    glowOpacity: 0.85,
    leftEyelid: 0,
    rightEyelid: 0,
    eyeScaleX: 1.16,
    eyeScaleY: 1.18,
    leftEyeScaleY: 1.18,
    rightEyeScaleY: 1.18,
    pupilScale: 0.72,
    gazeX: 0,
    gazeY: -4,
    eyeTiltLeft: 0,
    eyeTiltRight: 0,
    eyeMode: 'wide',
    leftBrowY: -16,
    rightBrowY: -16,
    leftBrowTilt: -8,
    rightBrowTilt: 8,
    leftEarTilt: -2,
    rightEarTilt: 2,
    leftEarSpread: 0,
    rightEarSpread: 0,
    earY: -14,
    headTiltDeg: 0,
    headOffsetY: -8,
    mouthCornerY: 174,
    mouthMidY: 184,
    mouthHalfWidth: 16,
    mouthOpenHeight: 28,
    mouthStrokeWidth: 6.5,
    accent: 'exclamation',
    cheekOpacity: 0.14,
  },
  CONFUSED: {
    id: 'CONFUSED',
    labelAr: 'متحير',
    labelEn: 'Confused',
    primaryColor: '#00E5FF',
    secondaryColor: '#A855F7',
    glowOpacity: 0.52,
    leftEyelid: 0.04,
    rightEyelid: 0.34,
    eyeScaleX: 1,
    eyeScaleY: 1,
    leftEyeScaleY: 1.1,
    rightEyeScaleY: 0.76,
    pupilScale: 0.95,
    gazeX: 6,
    gazeY: -2,
    eyeTiltLeft: 7,
    eyeTiltRight: -11,
    eyeMode: 'normal',
    leftBrowY: -12,
    rightBrowY: 4,
    leftBrowTilt: -10,
    rightBrowTilt: -14,
    leftEarTilt: -20,
    rightEarTilt: 2,
    leftEarSpread: -6,
    rightEarSpread: -2,
    earY: -2,
    headTiltDeg: 9,
    headOffsetY: 0,
    mouthCornerY: 176,
    mouthMidY: 172,
    mouthHalfWidth: 22,
    mouthOpenHeight: 0,
    mouthStrokeWidth: 6.5,
    mouthWave: true,
    accent: 'question',
    cheekOpacity: 0.04,
  },
  SAD: {
    id: 'SAD',
    labelAr: 'حزين',
    labelEn: 'Sad',
    primaryColor: '#38BDF8',
    secondaryColor: '#A855F7',
    glowOpacity: 0.34,
    leftEyelid: 0.28,
    rightEyelid: 0.28,
    eyeScaleX: 0.94,
    eyeScaleY: 0.86,
    leftEyeScaleY: 0.86,
    rightEyeScaleY: 0.86,
    pupilScale: 0.9,
    gazeX: 0,
    gazeY: 8,
    eyeTiltLeft: -13,
    eyeTiltRight: 13,
    eyeMode: 'normal',
    leftBrowY: -2,
    rightBrowY: -2,
    leftBrowTilt: -18,
    rightBrowTilt: 18,
    leftEarTilt: -38,
    rightEarTilt: 38,
    leftEarSpread: -8,
    rightEarSpread: 8,
    earY: 14,
    headTiltDeg: -4,
    headOffsetY: 9,
    mouthCornerY: 188,
    mouthMidY: 164,
    mouthHalfWidth: 24,
    mouthOpenHeight: 0,
    mouthStrokeWidth: 6,
    accent: 'none',
    cheekOpacity: 0,
  },
  BORED: {
    id: 'BORED',
    labelAr: 'زهقان',
    labelEn: 'Bored',
    primaryColor: '#67E8F9',
    secondaryColor: '#9333EA',
    glowOpacity: 0.3,
    leftEyelid: 0.5,
    rightEyelid: 0.5,
    eyeScaleX: 1.02,
    eyeScaleY: 0.88,
    leftEyeScaleY: 0.88,
    rightEyeScaleY: 0.88,
    pupilScale: 0.86,
    gazeX: 9,
    gazeY: 3,
    eyeTiltLeft: -2,
    eyeTiltRight: 2,
    eyeMode: 'slit',
    leftBrowY: 5,
    rightBrowY: 5,
    leftBrowTilt: 4,
    rightBrowTilt: -4,
    leftEarTilt: -28,
    rightEarTilt: 28,
    leftEarSpread: -6,
    rightEarSpread: 6,
    earY: 8,
    headTiltDeg: 4,
    headOffsetY: 6,
    mouthCornerY: 179,
    mouthMidY: 178,
    mouthHalfWidth: 22,
    mouthOpenHeight: 0,
    mouthStrokeWidth: 5.5,
    accent: 'sigh',
    cheekOpacity: 0,
  },
  YAWNING: {
    id: 'YAWNING',
    labelAr: 'بيتثاءب',
    labelEn: 'Yawning',
    primaryColor: '#67E8F9',
    secondaryColor: '#A855F7',
    glowOpacity: 0.36,
    leftEyelid: 0.78,
    rightEyelid: 0.78,
    eyeScaleX: 1.04,
    eyeScaleY: 0.74,
    leftEyeScaleY: 0.74,
    rightEyeScaleY: 0.74,
    pupilScale: 0.82,
    gazeX: 0,
    gazeY: 4,
    eyeTiltLeft: -8,
    eyeTiltRight: 8,
    eyeMode: 'squint',
    leftBrowY: -9,
    rightBrowY: -9,
    leftBrowTilt: -10,
    rightBrowTilt: 10,
    leftEarTilt: -30,
    rightEarTilt: 30,
    leftEarSpread: -8,
    rightEarSpread: 8,
    earY: 4,
    headTiltDeg: -3,
    headOffsetY: -4,
    mouthCornerY: 176,
    mouthMidY: 186,
    mouthHalfWidth: 22,
    mouthOpenHeight: 40,
    mouthStrokeWidth: 6.5,
    accent: 'sigh',
    cheekOpacity: 0.12,
  },
  SLEEPING: {
    id: 'SLEEPING',
    labelAr: 'نايم',
    labelEn: 'Sleeping',
    primaryColor: '#38BDF8',
    secondaryColor: '#9333EA',
    glowOpacity: 0.22,
    leftEyelid: 0.98,
    rightEyelid: 0.98,
    eyeScaleX: 1.02,
    eyeScaleY: 0.7,
    leftEyeScaleY: 0.7,
    rightEyeScaleY: 0.7,
    pupilScale: 0.7,
    gazeX: 0,
    gazeY: 8,
    eyeTiltLeft: -5,
    eyeTiltRight: 5,
    eyeMode: 'arc-sleep',
    leftBrowY: 7,
    rightBrowY: 7,
    leftBrowTilt: -4,
    rightBrowTilt: 4,
    leftEarTilt: -42,
    rightEarTilt: 42,
    leftEarSpread: -12,
    rightEarSpread: 12,
    earY: 16,
    headTiltDeg: -7,
    headOffsetY: 12,
    mouthCornerY: 178,
    mouthMidY: 180,
    mouthHalfWidth: 13,
    mouthOpenHeight: 6,
    mouthStrokeWidth: 5,
    accent: 'zzz',
    cheekOpacity: 0.08,
  },
  WAKING_UP: {
    id: 'WAKING_UP',
    labelAr: 'بيصحى',
    labelEn: 'Waking Up',
    primaryColor: '#00E5FF',
    secondaryColor: '#C084FC',
    glowOpacity: 0.65,
    leftEyelid: 0.16,
    rightEyelid: 0.16,
    eyeScaleX: 1.08,
    eyeScaleY: 1.12,
    leftEyeScaleY: 1.12,
    rightEyeScaleY: 1.12,
    pupilScale: 1.05,
    gazeX: 0,
    gazeY: -4,
    eyeTiltLeft: 0,
    eyeTiltRight: 0,
    eyeMode: 'wide',
    leftBrowY: -10,
    rightBrowY: -10,
    leftBrowTilt: -6,
    rightBrowTilt: 6,
    leftEarTilt: -6,
    rightEarTilt: 6,
    leftEarSpread: 0,
    rightEarSpread: 0,
    earY: -10,
    headTiltDeg: 0,
    headOffsetY: -9,
    mouthCornerY: 172,
    mouthMidY: 184,
    mouthHalfWidth: 20,
    mouthOpenHeight: 12,
    mouthStrokeWidth: 6.5,
    accent: 'wake',
    cheekOpacity: 0.18,
  },
  ERROR: {
    id: 'ERROR',
    labelAr: 'تنبيه',
    labelEn: 'Error',
    primaryColor: '#F43F5E',
    secondaryColor: '#A855F7',
    glowOpacity: 0.56,
    leftEyelid: 0.18,
    rightEyelid: 0.18,
    eyeScaleX: 0.96,
    eyeScaleY: 0.9,
    leftEyeScaleY: 0.9,
    rightEyeScaleY: 0.9,
    pupilScale: 0.85,
    gazeX: 0,
    gazeY: 2,
    eyeTiltLeft: 8,
    eyeTiltRight: -8,
    eyeMode: 'normal',
    leftBrowY: 2,
    rightBrowY: 2,
    leftBrowTilt: 16,
    rightBrowTilt: -16,
    leftEarTilt: -30,
    rightEarTilt: 30,
    leftEarSpread: -6,
    rightEarSpread: 6,
    earY: 8,
    headTiltDeg: 0,
    headOffsetY: 3,
    mouthCornerY: 184,
    mouthMidY: 170,
    mouthHalfWidth: 22,
    mouthOpenHeight: 0,
    mouthStrokeWidth: 6.5,
    mouthWave: true,
    accent: 'error',
    cheekOpacity: 0,
  },
};

export interface StateControllerInput {
  isListening: boolean;
  isSpeaking: boolean;
  isThinking: boolean;
  isError: boolean;
  reactionState: CharacterState | null; // LAUGHING / SURPRISED / HAPPY / CONFUSED / SAD
  isWakingUp: boolean;
  inactivityState: 'IDLE' | 'BORED' | 'YAWNING' | 'SLEEPING';
}

/**
 * Centralized state priority controller preventing conflicting animations.
 * Priority:
 * 1. LISTENING
 * 2. SPEAKING
 * 3. THINKING
 * 4. LAUGHING / EMOTIONAL REACTIONS (incl. ERROR when not actively listening/speaking/thinking)
 * 5. WAKING_UP
 * 6. SLEEPING / YAWNING / BORED
 * 7. IDLE
 */
export function resolveCharacterState(input: StateControllerInput): CharacterState {
  if (input.isListening) return 'LISTENING';
  if (input.isSpeaking) return 'SPEAKING';
  if (input.isThinking) return 'THINKING';

  if (input.isError) return 'ERROR';
  if (
    input.reactionState &&
    (input.reactionState === 'LAUGHING' ||
      input.reactionState === 'SURPRISED' ||
      input.reactionState === 'HAPPY' ||
      input.reactionState === 'CONFUSED' ||
      input.reactionState === 'SAD')
  ) {
    return input.reactionState;
  }

  if (input.isWakingUp) return 'WAKING_UP';

  if (
    input.inactivityState === 'SLEEPING' ||
    input.inactivityState === 'YAWNING' ||
    input.inactivityState === 'BORED'
  ) {
    return input.inactivityState;
  }

  return 'IDLE';
}

export const INACTIVITY_BORED_MS = 30_000;
export const INACTIVITY_YAWN_START_MS = 60_000;
export const INACTIVITY_SLEEP_MS = 120_000;

export function getInactivityState(
  elapsedMs: number,
  opts: {
    blocked: boolean; // true while mic active, listening, speaking, or thinking
    yawningNow?: boolean;
  }
): 'IDLE' | 'BORED' | 'YAWNING' | 'SLEEPING' {
  if (opts.blocked) return 'IDLE';
  if (elapsedMs >= INACTIVITY_SLEEP_MS) return 'SLEEPING';
  if (elapsedMs >= INACTIVITY_YAWN_START_MS && opts.yawningNow) return 'YAWNING';
  if (elapsedMs >= INACTIVITY_BORED_MS) return 'BORED';
  return 'IDLE';
}

export interface DetectedReaction {
  state: 'LAUGHING' | 'HAPPY' | 'SURPRISED' | 'CONFUSED' | 'SAD';
  confidence: number; // 0..1 honest heuristic confidence (not perfect emotion AI)
  reason: string;
}

const STRONG_LAUGH_RE =
  /(ههه+|هاها+|خههه|😂|🤣|😹|بموت\s*(من\s*)?الضحك|فرطت\s*ضحك|هموت\s*ضحك|ضحكتني|نكتة|مسخرة|hahaha+|hehehe+|lmao|rofl|lmfao|hilarious|crack(?:ed)?\s*me\s*up)/i;
const MILD_LAUGH_RE = /(هه|😄|😆|😁|haha|hehe|lol|jk|joke|funny|كوميدي|ظريف|دمك\s*خفيف)/i;
const SURPRISE_RE =
  /(مستحيل|مش\s*معقول|يا\s*نهار|بجد\s*[!؟?]|والله\s*[!؟?]|إيه\s*ده|واو|wow|omg|no\s*way|what\s*the|unbelievable|shocking|seriously\?|😲|😮|🤯|😱)/i;
const HAPPY_RE =
  /(مبسوط|فرحان|حلو\s*أوي|جميل|ممتاز|عظيم|رائع|برافو|شكرا|تسلم|love\s*it|awesome|great|amazing|thanks|happy|yay|❤️|🎉|😊)/i;
const SAD_RE = /(زعلان|حزين|تعبان\s*نفسياً|مضايق|مخنوق|آسف|معليش|sad|sorry|upset|depressed|cry|😢|😭|💔)/i;
const CONFUSED_RE = /(مش\s*فاهم|يعني\s*إيه|ليه\s*كده|مش\s*متأكد|confused|what\s*do\s*you\s*mean|huh\?|🤔|😕)/i;

/**
 * Confidence-aware heuristic text reaction detector for Egyptian Arabic & English.
 * Never claims perfect emotion understanding.
 */
export function detectTextReaction(rawText: string): DetectedReaction | null {
  const text = rawText.trim();
  if (!text) return null;

  if (STRONG_LAUGH_RE.test(text)) {
    return { state: 'LAUGHING', confidence: 0.84, reason: 'strong_laughter_cue' };
  }
  if (MILD_LAUGH_RE.test(text)) {
    return { state: 'LAUGHING', confidence: 0.62, reason: 'humor_or_laugh_cue' };
  }
  if (SURPRISE_RE.test(text)) {
    return { state: 'SURPRISED', confidence: 0.72, reason: 'surprise_cue' };
  }
  if (CONFUSED_RE.test(text)) {
    return { state: 'CONFUSED', confidence: 0.65, reason: 'confusion_cue' };
  }
  if (SAD_RE.test(text)) {
    return { state: 'SAD', confidence: 0.66, reason: 'sadness_cue' };
  }
  if (HAPPY_RE.test(text)) {
    return { state: 'HAPPY', confidence: 0.68, reason: 'positive_cue' };
  }
  return null;
}

/**
 * Lightweight RMS envelope laughter-pattern heuristic for active microphone audio.
 * Detects repeated short bursts typical of laughter (never replaces real speech recognition).
 */
export class AudioLaughterDetector {
  private burstTimes: number[] = [];
  private inBurst = false;
  private burstStartedAt = 0;
  private lastTriggeredAt = -Infinity;

  public sample(normalizedLevel: number, nowMs: number): { detected: boolean; confidence: number } {
    const highThreshold = 0.42;
    const lowThreshold = 0.18;

    if (!this.inBurst && normalizedLevel >= highThreshold) {
      this.inBurst = true;
      this.burstStartedAt = nowMs;
    } else if (this.inBurst && normalizedLevel <= lowThreshold) {
      const dur = nowMs - this.burstStartedAt;
      this.inBurst = false;
      // Typical laugh syllable burst is ~90ms–420ms
      if (dur >= 90 && dur <= 420) {
        this.burstTimes.push(nowMs);
      }
    }

    // Keep only bursts within the last 1.8 seconds
    this.burstTimes = this.burstTimes.filter((t) => nowMs - t <= 1800);

    // Trigger only on >= 3 rhythmic bursts and outside a 4s cooldown
    if (this.burstTimes.length >= 3 && nowMs - this.lastTriggeredAt > 4000) {
      const count = this.burstTimes.length;
      this.lastTriggeredAt = nowMs;
      this.burstTimes = [];
      const confidence = Math.min(0.74, 0.42 + (count - 3) * 0.1);
      return { detected: true, confidence };
    }

    return { detected: false, confidence: 0 };
  }

  public reset(): void {
    this.burstTimes = [];
    this.inBurst = false;
    this.burstStartedAt = 0;
  }
}

export function expressionToCharacterState(expr: Expression): CharacterState {
  switch (expr) {
    case 'happy':
      return 'HAPPY';
    case 'sad':
      return 'SAD';
    case 'excited':
      return 'SURPRISED';
    case 'confused':
      return 'CONFUSED';
    case 'thinking':
      return 'THINKING';
    case 'tired':
      return 'BORED';
    default:
      return 'IDLE';
  }
}

export function characterStateToExpression(state: CharacterState): Expression {
  switch (state) {
    case 'HAPPY':
    case 'LAUGHING':
      return 'happy';
    case 'SURPRISED':
    case 'WAKING_UP':
      return 'excited';
    case 'SAD':
      return 'sad';
    case 'CONFUSED':
      return 'confused';
    case 'THINKING':
      return 'thinking';
    case 'BORED':
    case 'YAWNING':
    case 'SLEEPING':
      return 'tired';
    default:
      return 'normal';
  }
}

export interface DirectCommandMatch {
  state: CharacterState;
  replyAr: string;
  replyEn: string;
  durationMs: number;
}

const DIRECT_COMMANDS: ReadonlyArray<{
  pattern: RegExp;
  state: CharacterState;
  replyAr: string;
  replyEn: string;
  durationMs: number;
}> = [
  {
    pattern: /^\s*(?:اضحك|اضحكي|ضحكني|قول\s*نكتة|laugh|laugh\s*now|tell\s*a\s*joke)\s*[!.؟?]*\s*$/i,
    state: 'LAUGHING',
    replyAr: 'ههههه حاضر! دمك خفيف أوي والله!',
    replyEn: 'Hahaha okay! You always know how to make me laugh!',
    durationMs: 4200,
  },
  {
    pattern: /^\s*(?:ابتسم|ابتسمي|افرح|افرحي|smile|be\s*happy)\s*[!.؟?]*\s*$/i,
    state: 'HAPPY',
    replyAr: 'أهو ابتسمتلك من قلبي! مبسوط إني معاك.',
    replyEn: 'Big smile right here! Happy to hang out with you.',
    durationMs: 3600,
  },
  {
    pattern: /^\s*(?:ازعل|ازعلي|حزين|look\s*sad|be\s*sad|sad\s*face)\s*[!.؟?]*\s*$/i,
    state: 'SAD',
    replyAr: 'آه خلاص زعلت شوية... بس مش هطوّل عليك.',
    replyEn: 'Aww, okay, I will look a little sad for a moment.',
    durationMs: 3800,
  },
  {
    pattern: /^\s*(?:اتفاجئ|اتفاجئي|مصدوم|be\s*surprised|surprise\s*face|act\s*surprised)\s*[!.؟?]*\s*$/i,
    state: 'SURPRISED',
    replyAr: 'إيه ده بجد؟!! فاجئتني فعلاً!',
    replyEn: 'Whoa, wait — really?! You caught me off guard!',
    durationMs: 3600,
  },
  {
    pattern: /^\s*(?:متحير|استغرب|look\s*confused|be\s*confused|confused\s*face)\s*[!.؟?]*\s*$/i,
    state: 'CONFUSED',
    replyAr: 'هممم... لحظة كده مش متأكد فهمت قصدك ولا لأ!',
    replyEn: 'Hmm... wait, now I am honestly a bit puzzled!',
    durationMs: 3800,
  },
  {
    pattern: /^\s*(?:تثاءب|تثاءبي|yawn|do\s*a\s*yawn)\s*[!.؟?]*\s*$/i,
    state: 'YAWNING',
    replyAr: 'هاااه... شوية نعاس كده وخلاص هصحصح.',
    replyEn: 'Yaaawn... okay, that was a good stretch.',
    durationMs: 3800,
  },
  {
    pattern: /^\s*(?:نام|نامي|go\s*to\s*sleep|sleep|nap)\s*[!.؟?]*\s*$/i,
    state: 'SLEEPING',
    replyAr: 'تصبح على خير... لما تحتاجني المسني بس وأنا هصحى.',
    replyEn: 'Going to take a quick nap... tap me whenever you need me.',
    durationMs: 12000,
  },
  {
    pattern: /^\s*(?:اصحى|اصحي|فوق|فوقي|wake\s*up|get\s*up)\s*[!.؟?]*\s*$/i,
    state: 'WAKING_UP',
    replyAr: 'صحيت وفقتلك! أؤمرني يا سيدي.',
    replyEn: 'I am wide awake! What are we doing?',
    durationMs: 3000,
  },
  {
    pattern: /^\s*(?:زهقان|زهقانة|look\s*bored|be\s*bored)\s*[!.؟?]*\s*$/i,
    state: 'BORED',
    replyAr: 'أنا زهقان شوية فعلاً... تيجي نحكي أو نلعب؟',
    replyEn: 'A little bored, yeah... want to chat about something fun?',
    durationMs: 4200,
  },
];

/**
 * Instantly matches short direct character commands locally without waiting for a cloud AI call.
 */
export function matchDirectCharacterCommand(rawText: string): DirectCommandMatch | null {
  const clean = rawText.trim();
  if (!clean || clean.length > 48) return null;
  for (const cmd of DIRECT_COMMANDS) {
    if (cmd.pattern.test(clean)) {
      return {
        state: cmd.state,
        replyAr: cmd.replyAr,
        replyEn: cmd.replyEn,
        durationMs: cmd.durationMs,
      };
    }
  }
  return null;
}

export const HIMAZZ_IDENTITY_AR = 'أنا HIMAZZ، المساعد الذكي بتاعك. عملني إبراهيم محمد.';
export const HIMAZZ_IDENTITY_EN = 'I am HIMAZZ, your smart AI assistant. Ibrahim Mohamed created me.';

export interface FastLocalQueryMatch {
  kind: 'identity' | 'time' | 'date';
  state: CharacterState;
  replyAr: string;
  replyEn: string;
  durationMs: number;
}

const IDENTITY_QUERY_RE =
  /^\s*(?:إنت\s*مين|انت\s*مين|مين\s*(?:إنت|انت)|عرفني\s*بنفسك|إيه\s*اسمك|ايه\s*اسمك|اسمك\s*(?:إيه|ايه)|مين\s*(?:عملك|صممك|برمجك|طورك|اخترعك)|who\s*are\s*you|what\s*(?:is|'s)\s*your\s*name|who\s*(?:made|created|built)\s*you)\s*[؟?!.]*\s*$/i;
const TIME_QUERY_RE =
  /^\s*(?:الساعة\s*كام(?:\s*دلوقتي)?|الوقت\s*كام(?:\s*دلوقتي)?|قولي\s*الساعة|what\s*(?:time\s*is\s*it|'s\s*the\s*time)(?:\s*now)?|current\s*time)\s*[؟?!.]*\s*$/i;
const DATE_QUERY_RE =
  /^\s*(?:النهارده\s*(?:يوم\s*)?(?:إيه|ايه)|تاريخ\s*النهارده(?:\s*إيه|\s*ايه)?|إحنا\s*(?:يوم|في\s*تاريخ)\s*(?:إيه|ايه)|what(?:'s|\s+is)\s+(?:today(?:'s)?\s+date|the\s+date|day\s+is\s+it))\s*[؟?!.]*\s*$/i;

/**
 * Resolves exact identity, current time, and today's date locally (<2ms, zero API latency).
 * Preserves the exact permanent HIMAZZ identity text.
 */
export function matchFastLocalQuery(rawText: string, now: Date = new Date()): FastLocalQueryMatch | null {
  const clean = rawText.trim();
  if (!clean || clean.length > 64) return null;

  if (IDENTITY_QUERY_RE.test(clean)) {
    return {
      kind: 'identity',
      state: 'HAPPY',
      replyAr: HIMAZZ_IDENTITY_AR,
      replyEn: HIMAZZ_IDENTITY_EN,
      durationMs: 3200,
    };
  }

  if (TIME_QUERY_RE.test(clean)) {
    const arTime = new Intl.DateTimeFormat('ar-EG', {
      hour: 'numeric',
      minute: '2-digit',
    }).format(now);
    const enTime = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
    }).format(now);
    return {
      kind: 'time',
      state: 'IDLE',
      replyAr: `الساعة دلوقتي ${arTime}.`,
      replyEn: `It is ${enTime} right now.`,
      durationMs: 1800,
    };
  }

  if (DATE_QUERY_RE.test(clean)) {
    const arDate = new Intl.DateTimeFormat('ar-EG', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(now);
    const enDate = new Intl.DateTimeFormat('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(now);
    return {
      kind: 'date',
      state: 'IDLE',
      replyAr: `النهارده ${arDate}.`,
      replyEn: `Today is ${enDate}.`,
      durationMs: 1800,
    };
  }

  return null;
}

const IDLE_COMMENTS: Record<'BORED' | 'YAWNING' | 'SLEEPING', { ar: readonly string[]; en: readonly string[] }> = {
  BORED: {
    ar: [
      'هادئ أوي هنا... تحب نحكي في حاجة؟',
      'لسه مستنيك لو عندك فكرة أو سؤال.',
      'ممكن تجرب تقولي "اضحك" أو "ابتسم".',
    ],
    en: [
      'Pretty quiet in here... want to chat?',
      'Still right here whenever you have a question.',
      'Try saying "laugh" or "smile" if you want.',
    ],
  },
  YAWNING: {
    ar: [
      'هاااه... الجو مريح أوي النهاردة.',
      'شوية وهاخدلي غفوة خفيفة.',
    ],
    en: [
      'Yaaawn... it is cozy and quiet.',
      'Almost time for a quick catnap.',
    ],
  },
  SLEEPING: {
    ar: [
      'نايم دلوقتي... المس الشاشة عشان أصحى.',
      'Zzz... جاهز أصحى أول ما تكلمني.',
    ],
    en: [
      'Taking a quick nap... tap to wake me.',
      'Zzz... ready to wake whenever you talk.',
    ],
  },
};

export function pickIdleComment(
  state: 'BORED' | 'YAWNING' | 'SLEEPING',
  previous: string | null,
  isArabic: boolean,
  random = Math.random
): string {
  const list = isArabic ? IDLE_COMMENTS[state].ar : IDLE_COMMENTS[state].en;
  const pool = previous && list.length > 1 ? list.filter((c) => c !== previous) : [...list];
  const idx = Math.floor(random() * pool.length) % pool.length;
  return pool[idx];
}
