export type Expression =
  | 'normal'
  | 'happy'
  | 'sad'
  | 'excited'
  | 'confused'
  | 'thinking'
  | 'tired';

export const EXPRESSIONS: readonly Expression[] = [
  'normal',
  'happy',
  'sad',
  'excited',
  'confused',
  'thinking',
  'tired',
] as const;

export interface ExpressionMeta {
  id: Expression;
  labelAr: string;
  labelEn: string;
  descriptionAr: string;
  descriptionEn: string;
  primaryColor: string;
  secondaryColor: string;
  glowOpacity: number;
  gazeX: number;
  gazeY: number;
  eyeTiltDeg: number;
  eyeScaleX: number;
  eyeScaleY: number;
  leftEyeYOffset: number;
  rightEyeYOffset: number;
  leftEyeScaleY: number;
  rightEyeScaleY: number;
  leftEyeTiltDeg: number;
  rightEyeTiltDeg: number;
  /** SVG path for mouth in a 320x240 viewBox centered at (160, 166) */
  mouthBasePath: string;
  mouthStrokeWidth: number;
  /** Optional pupil highlight shape */
  showSparkles?: boolean;
  showThoughtDots?: boolean;
  showSweatOrZzz?: boolean;
  showQuestionMark?: boolean;
  eyeMaskMode: 'pill' | 'happy-arc' | 'sad-droop' | 'excited-star' | 'confused' | 'thinking' | 'tired-slit';
}

export const EXPRESSION_CONFIG: Record<Expression, ExpressionMeta> = {
  normal: {
    id: 'normal',
    labelAr: 'طبيعي',
    labelEn: 'Normal',
    descriptionAr: 'هادئ ومركز ومستعد يسمعك.',
    descriptionEn: 'Calm, focused, and ready to listen.',
    primaryColor: '#00E5FF',
    secondaryColor: '#A855F7',
    glowOpacity: 0.48,
    gazeX: 0,
    gazeY: 0,
    eyeTiltDeg: 0,
    eyeScaleX: 1,
    eyeScaleY: 1,
    leftEyeYOffset: 0,
    rightEyeYOffset: 0,
    leftEyeScaleY: 1,
    rightEyeScaleY: 1,
    leftEyeTiltDeg: 0,
    rightEyeTiltDeg: 0,
    mouthBasePath: 'M 134 170 Q 160 182 186 170',
    mouthStrokeWidth: 7,
    eyeMaskMode: 'pill',
  },
  happy: {
    id: 'happy',
    labelAr: 'سعيد',
    labelEn: 'Happy',
    descriptionAr: 'مبسوط ومبتسم بحرارة وتفاعل.',
    descriptionEn: 'Warm, cheerful, and smiling.',
    primaryColor: '#00E5FF',
    secondaryColor: '#22D3EE',
    glowOpacity: 0.65,
    gazeX: 0,
    gazeY: -4,
    eyeTiltDeg: 0,
    eyeScaleX: 1.06,
    eyeScaleY: 0.92,
    leftEyeYOffset: -3,
    rightEyeYOffset: -3,
    leftEyeScaleY: 1,
    rightEyeScaleY: 1,
    leftEyeTiltDeg: 0,
    rightEyeTiltDeg: 0,
    mouthBasePath: 'M 122 164 Q 160 198 198 164',
    mouthStrokeWidth: 8,
    eyeMaskMode: 'happy-arc',
  },
  sad: {
    id: 'sad',
    labelAr: 'حزين',
    labelEn: 'Sad',
    descriptionAr: 'متعاطف وهادي لما الكلام فيه زعل.',
    descriptionEn: 'Empathetic, gentle, and subdued.',
    primaryColor: '#38BDF8',
    secondaryColor: '#A855F7',
    glowOpacity: 0.34,
    gazeX: 0,
    gazeY: 6,
    eyeTiltDeg: 0,
    eyeScaleX: 0.95,
    eyeScaleY: 0.85,
    leftEyeYOffset: 4,
    rightEyeYOffset: 4,
    leftEyeScaleY: 0.86,
    rightEyeScaleY: 0.86,
    leftEyeTiltDeg: -14,
    rightEyeTiltDeg: 14,
    mouthBasePath: 'M 134 182 Q 160 158 186 182',
    mouthStrokeWidth: 6.5,
    eyeMaskMode: 'sad-droop',
  },
  excited: {
    id: 'excited',
    labelAr: 'متحمس',
    labelEn: 'Excited',
    descriptionAr: 'طاقة عالية وحماس للفكرة أو النجاح!',
    descriptionEn: 'High energy and bright enthusiasm!',
    primaryColor: '#00E5FF',
    secondaryColor: '#C084FC',
    glowOpacity: 0.82,
    gazeX: 0,
    gazeY: -6,
    eyeTiltDeg: 0,
    eyeScaleX: 1.12,
    eyeScaleY: 1.12,
    leftEyeYOffset: -5,
    rightEyeYOffset: -5,
    leftEyeScaleY: 1.12,
    rightEyeScaleY: 1.12,
    leftEyeTiltDeg: 0,
    rightEyeTiltDeg: 0,
    mouthBasePath: 'M 120 162 Q 160 202 200 162',
    mouthStrokeWidth: 8.5,
    showSparkles: true,
    eyeMaskMode: 'excited-star',
  },
  confused: {
    id: 'confused',
    labelAr: 'متحير',
    labelEn: 'Confused',
    descriptionAr: 'بيستوضح أو محتاج تفاصيل أكتر.',
    descriptionEn: 'Curious and asking for clarity.',
    primaryColor: '#00E5FF',
    secondaryColor: '#A855F7',
    glowOpacity: 0.52,
    gazeX: 5,
    gazeY: -2,
    eyeTiltDeg: 0,
    eyeScaleX: 1,
    eyeScaleY: 1,
    leftEyeYOffset: -7,
    rightEyeYOffset: 4,
    leftEyeScaleY: 1.08,
    rightEyeScaleY: 0.72,
    leftEyeTiltDeg: 9,
    rightEyeTiltDeg: -10,
    mouthBasePath: 'M 134 174 Q 147 166 160 174 Q 173 182 186 172',
    mouthStrokeWidth: 6.5,
    showQuestionMark: true,
    eyeMaskMode: 'confused',
  },
  thinking: {
    id: 'thinking',
    labelAr: 'بيفكر',
    labelEn: 'Thinking',
    descriptionAr: 'بيحلل السؤال وبيجهزلك أحسن إجابة.',
    descriptionEn: 'Analyzing your question carefully.',
    primaryColor: '#A855F7',
    secondaryColor: '#00E5FF',
    glowOpacity: 0.62,
    gazeX: 9,
    gazeY: -9,
    eyeTiltDeg: 0,
    eyeScaleX: 0.94,
    eyeScaleY: 0.88,
    leftEyeYOffset: -3,
    rightEyeYOffset: -5,
    leftEyeScaleY: 0.82,
    rightEyeScaleY: 0.96,
    leftEyeTiltDeg: -4,
    rightEyeTiltDeg: 4,
    mouthBasePath: 'M 142 173 Q 160 171 178 175',
    mouthStrokeWidth: 6.5,
    showThoughtDots: true,
    eyeMaskMode: 'thinking',
  },
  tired: {
    id: 'tired',
    labelAr: 'تعبان',
    labelEn: 'Tired',
    descriptionAr: 'نعسان أو واطي الطاقة وهادي جداً.',
    descriptionEn: 'Low energy, drowsy, and winding down.',
    primaryColor: '#67E8F9',
    secondaryColor: '#9333EA',
    glowOpacity: 0.28,
    gazeX: 0,
    gazeY: 5,
    eyeTiltDeg: 0,
    eyeScaleX: 1.04,
    eyeScaleY: 0.36,
    leftEyeYOffset: 6,
    rightEyeYOffset: 6,
    leftEyeScaleY: 0.38,
    rightEyeScaleY: 0.38,
    leftEyeTiltDeg: -5,
    rightEyeTiltDeg: 5,
    mouthBasePath: 'M 144 176 Q 160 172 176 176',
    mouthStrokeWidth: 6,
    showSweatOrZzz: true,
    eyeMaskMode: 'tired-slit',
  },
};

export function normalizeExpression(value: unknown): Expression {
  if (typeof value !== 'string') return 'normal';
  const cleaned = value.trim().toLowerCase();
  if ((EXPRESSIONS as readonly string[]).includes(cleaned)) {
    return cleaned as Expression;
  }
  const aliases: Record<string, Expression> = {
    neutral: 'normal',
    calm: 'normal',
    smile: 'happy',
    joy: 'happy',
    cheerful: 'happy',
    sorry: 'sad',
    unhappy: 'sad',
    empathetic: 'sad',
    thrilled: 'excited',
    amazed: 'excited',
    surprised: 'excited',
    laugh: 'happy',
    laughing: 'happy',
    funny: 'happy',
    curious: 'confused',
    puzzled: 'confused',
    unsure: 'confused',
    thoughtful: 'thinking',
    processing: 'thinking',
    focus: 'thinking',
    sleepy: 'tired',
    sleeping: 'tired',
    yawning: 'tired',
    exhausted: 'tired',
    bored: 'tired',
  };
  return aliases[cleaned] ?? 'normal';
}

export function isValidExpression(value: unknown): value is Expression {
  return typeof value === 'string' && (EXPRESSIONS as readonly string[]).includes(value);
}

/**
 * Generates a realistic smooth speaking mouth geometry based on live audio RMS level (0..1).
 */
export function getSpeakingMouthDimensions(audioLevel: number, expression: Expression): {
  width: number;
  height: number;
  radius: number;
  yOffset: number;
} {
  const clamped = Math.max(0, Math.min(1, audioLevel));
  const expressiveBoost = expression === 'excited' || expression === 'happy' ? 1.15 : expression === 'tired' ? 0.72 : 1;
  const width = 34 + clamped * 26 * expressiveBoost;
  const height = 6 + clamped * 32 * expressiveBoost;
  const radius = Math.min(height / 2, 18);
  const yOffset = expression === 'sad' ? 6 : expression === 'happy' || expression === 'excited' ? -1 : 2;
  return { width, height, radius, yOffset };
}
