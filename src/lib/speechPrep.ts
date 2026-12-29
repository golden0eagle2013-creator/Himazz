import { stripControlChars } from './sanitize';

export interface VoiceInfo {
  voiceURI: string;
  name: string;
  lang: string; // normalized BCP-47 e.g. 'ar-EG', 'ar-SA', 'en-US'
  localService: boolean;
  isArabic: boolean;
  isEnglish: boolean;
  isGenuineEgyptian: boolean;
  genderHint: 'male' | 'female' | 'unknown';
  dialectLabelAr: string;
  dialectLabelEn: string;
}

export type SpokenLanguageType = 'ar' | 'en' | 'mixed';

export interface ActiveVoiceReport {
  engine: 'local-onnx-kareem' | 'gemini-stream' | 'gemini-neural' | 'gemini-cache' | 'browser-fallback' | 'none';
  activeOrigin?: 'local' | 'cloud' | 'none';
  voiceName: string;
  language: string;
  isGenuineEgyptian: boolean | null;
  dialectNoteAr: string;
  dialectNoteEn: string;
  spokenType?: SpokenLanguageType;
  status?: 'spoken' | 'blocked' | 'unavailable';
  blockedReason?: string;
}

export interface SpeechSegment {
  text: string;
  lang: 'ar-EG' | 'en-US';
}

export const VOICE_TEST_SENTENCES: readonly string[] = [
  'أهلاً بيك، أنا هيمـاز، المساعد الذكي بتاعك.',
  'إزيك؟ عامل إيه النهارده؟',
  'الماء بيتكوّن من الهيدروجين والأكسجين.',
  'The second law of Newton explains the relationship between force and acceleration.',
] as const;

const DIALECT_LABELS: Record<string, { ar: string; en: string }> = {
  'ar-eg': { ar: 'مصري (ar-EG)', en: 'Egyptian Arabic (ar-EG)' },
  'ar-sa': { ar: 'سعودي / خليجي (ar-SA)', en: 'Saudi Arabic (ar-SA)' },
  'ar-ae': { ar: 'إماراتي (ar-AE)', en: 'Emirati Arabic (ar-AE)' },
  'ar-kw': { ar: 'كويتي (ar-KW)', en: 'Kuwaiti Arabic (ar-KW)' },
  'ar-qa': { ar: 'قطري (ar-QA)', en: 'Qatari Arabic (ar-QA)' },
  'ar-bh': { ar: 'بحريني (ar-BH)', en: 'Bahraini Arabic (ar-BH)' },
  'ar-om': { ar: 'عُماني (ar-OM)', en: 'Omani Arabic (ar-OM)' },
  'ar-jo': { ar: 'أردني (ar-JO)', en: 'Jordanian Arabic (ar-JO)' },
  'ar-lb': { ar: 'لبناني (ar-LB)', en: 'Lebanese Arabic (ar-LB)' },
  'ar-sy': { ar: 'سوري (ar-SY)', en: 'Syrian Arabic (ar-SY)' },
  'ar-iq': { ar: 'عراقي (ar-IQ)', en: 'Iraqi Arabic (ar-IQ)' },
  'ar-ma': { ar: 'مغربي (ar-MA)', en: 'Moroccan Arabic (ar-MA)' },
  'ar-dz': { ar: 'جزائري (ar-DZ)', en: 'Algerian Arabic (ar-DZ)' },
  'ar-tn': { ar: 'تونسي (ar-TN)', en: 'Tunisian Arabic (ar-TN)' },
  'ar-ly': { ar: 'ليبي (ar-LY)', en: 'Libyan Arabic (ar-LY)' },
  'ar-sd': { ar: 'سوداني (ar-SD)', en: 'Sudanese Arabic (ar-SD)' },
  'ar-xa': { ar: 'فصحى قياسية (ar-XA)', en: 'Modern Standard Arabic (ar-XA)' },
  'ar-001': { ar: 'فصحى قياسية (ar-001)', en: 'Modern Standard Arabic (ar-001)' },
  ar: { ar: 'عربي عام (غير محدد كمصري)', en: 'Generic Arabic (not labeled Egyptian)' },
};

const MALE_HINTS_RE = /\b(male|man|boy|shakir|salman|hamed|naayf|tarik|tariq|maged|majed|omar|ramy|rami|youssef|ahmad|ahmed|hamza|bassel|moaz|karim|fahed|laith|tamer|hassan|mahmoud|mostafa|mustafa|ali|yehia|mohammed|muhammad|amr|amro|khaled|sherif|walid|waleed|david|mark|george|daniel|guy|ryan|andrew|brian|christopher|eric|egm)\b|ar-eg-x-egd/i;
const FEMALE_HINTS_RE = /\b(female|woman|girl|salma|zariyah|fatima|laila|layla|amina|sana|amal|rania|noura|mariam|miriam|mona|dina|yasmine|yasmin|nadia|hoda|farah|marwa|hana|heba|rana|sara|samantha|zira|aria|jenny|sonia|libby|emma|ava|maya|olivia|egf)\b|ar-eg-x-egc|ar-xa-x-arc/i;

export function normalizeBcp47(lang: string): string {
  const clean = (lang || '').trim().replace(/_/g, '-');
  const parts = clean.split('-').filter(Boolean);
  if (parts.length === 0) return '';
  const base = parts[0].toLowerCase();
  if (parts.length === 1) return base;
  const region = parts[1].length === 2 ? parts[1].toUpperCase() : parts[1];
  return `${base}-${region}`;
}

export function describeVoice(voice: {
  voiceURI: string;
  name: string;
  lang: string;
  localService?: boolean;
}): VoiceInfo {
  const lang = normalizeBcp47(voice.lang);
  const lowerLang = lang.toLowerCase();
  const isArabic = lowerLang === 'ar' || lowerLang.startsWith('ar-');
  const isEnglish = lowerLang === 'en' || lowerLang.startsWith('en-');
  const isGenuineEgyptian = lowerLang === 'ar-eg';

  let genderHint: VoiceInfo['genderHint'] = 'unknown';
  if (MALE_HINTS_RE.test(voice.name) || MALE_HINTS_RE.test(voice.voiceURI)) {
    genderHint = 'male';
  } else if (FEMALE_HINTS_RE.test(voice.name) || FEMALE_HINTS_RE.test(voice.voiceURI)) {
    genderHint = 'female';
  }

  const label = DIALECT_LABELS[lowerLang] ?? {
    ar: isArabic ? `لهجة عربية أخرى (${lang})` : lang,
    en: isArabic ? `Other Arabic (${lang})` : lang,
  };

  return {
    voiceURI: voice.voiceURI,
    name: voice.name,
    lang,
    localService: Boolean(voice.localService),
    isArabic,
    isEnglish,
    isGenuineEgyptian,
    genderHint,
    dialectLabelAr: label.ar,
    dialectLabelEn: label.en,
  };
}

/**
 * Ranks voices strictly preferring genuine Egyptian Arabic (ar-EG) with requested gender (default: soft female)
 * -> any ar-EG -> other Arabic with requested gender -> other Arabic.
 * Never labels a non-ar-EG voice as Egyptian, and never returns non-Arabic voices for Arabic!
 */
export function selectBestArabicVoice(
  rawVoices: ReadonlyArray<{ voiceURI: string; name: string; lang: string; localService?: boolean }>,
  preferredVoiceURI: string = 'auto',
  preferredGender: 'female' | 'male' | 'auto' = 'female'
): VoiceInfo | null {
  const infos = rawVoices.map(describeVoice);
  if (infos.length === 0) return null;

  if (preferredVoiceURI && preferredVoiceURI !== 'auto') {
    // Strictly reject non-Arabic voices (e.g. Microsoft David en-US) for Arabic speech
    const exact = infos.find(
      (v) => v.isArabic && (v.voiceURI === preferredVoiceURI || v.name === preferredVoiceURI)
    );
    if (exact) return exact;
  }

  const pickByPreference = (candidates: VoiceInfo[]): VoiceInfo => {
    if (preferredGender !== 'auto') {
      const gendered = candidates.find((v) => v.genderHint === preferredGender);
      if (gendered) return gendered;
    }
    const natural = candidates.find((v) => /natural|neural|google|online/i.test(v.name));
    if (natural) return natural;
    const localPreferred = candidates.find((v) => v.localService);
    return localPreferred ?? candidates[0];
  };

  const egyptian = infos.filter((v) => v.isGenuineEgyptian);
  if (egyptian.length > 0) {
    return pickByPreference(egyptian);
  }

  const otherArabic = infos.filter((v) => v.isArabic);
  if (otherArabic.length > 0) {
    return pickByPreference(otherArabic);
  }

  return null;
}

export function selectBestEnglishVoice(
  rawVoices: ReadonlyArray<{ voiceURI: string; name: string; lang: string; localService?: boolean }>,
  preferredGender: 'female' | 'male' | 'auto' = 'female'
): VoiceInfo | null {
  const infos = rawVoices.map(describeVoice).filter((v) => v.isEnglish);
  if (infos.length === 0) return null;
  const pick = (pool: VoiceInfo[]): VoiceInfo => {
    if (preferredGender !== 'auto') {
      const gendered = pool.find((v) => v.genderHint === preferredGender);
      if (gendered) return gendered;
    }
    const natural = pool.find((v) => /natural|neural|google us english|aria|jenny|samantha/i.test(v.name));
    return natural ?? pool[0];
  };
  const us = infos.filter((v) => v.lang.toLowerCase() === 'en-us');
  if (us.length > 0) {
    return pick(us);
  }
  return pick(infos);
}

export function getArabicVoiceOptions(
  rawVoices: ReadonlyArray<{ voiceURI: string; name: string; lang: string; localService?: boolean }>,
  preferredGender: 'female' | 'male' | 'auto' = 'female'
): VoiceInfo[] {
  return rawVoices
    .map(describeVoice)
    .filter((v) => v.isArabic)
    .sort((a, b) => {
      // Genuine Egyptian first, then preferred gender, then natural/local preference, then alphabetically
      const score = (v: VoiceInfo) =>
        (v.isGenuineEgyptian ? 100 : 0) +
        (preferredGender !== 'auto' && v.genderHint === preferredGender ? 25 : 0) +
        (/natural|neural|google/i.test(v.name) ? 8 : 0) +
        (v.localService ? 4 : 0);
      const diff = score(b) - score(a);
      return diff !== 0 ? diff : a.name.localeCompare(b.name);
    });
}

// Technical acronyms & terms pronunciation dictionary for natural Arabic TTS
const ARABIC_TECH_PRONUNCIATION: ReadonlyArray<[RegExp, string]> = [
  [/\bHIMAZZ\b/gi, 'هيماز'],
  [/\bAI\b/g, 'إيه آي'],
  [/\bAPI\b/g, 'إيه بي آي'],
  [/\bTTS\b/g, 'تي تي إس'],
  [/\bSTT\b/g, 'إس تي تي'],
  [/\bPWA\b/g, 'بي دبليو إيه'],
  [/\bOLED\b/g, 'أوليد'],
  [/\bHTML\b/g, 'إتش تي إم إل'],
  [/\bCSS\b/g, 'سي إس إس'],
  [/\bJSON\b/g, 'جيسون'],
  [/\bURL\b/g, 'يو آر إل'],
  [/\bUSB\b/g, 'يو إس بي'],
  [/\bPDF\b/g, 'بي دي إف'],
  [/\bCPU\b/g, 'سي بي يو'],
  [/\bGPU\b/g, 'جي بي يو'],
  [/\bRAM\b/g, 'رام'],
  [/\bWi-?Fi\b/gi, 'واي فاي'],
  [/\bBluetooth\b/gi, 'بلوتوث'],
  [/\bJavaScript\b/gi, 'جافاسكريبت'],
  [/\bTypeScript\b/gi, 'تايبسكريبت'],
  [/\bPython\b/gi, 'بايثون'],
  [/\bGoogle\b/gi, 'جوجل'],
  [/\bChrome\b/gi, 'كروم'],
  [/\bAndroid\b/gi, 'أندرويد'],
  [/\bGemini\b/gi, 'جيميني'],
];

// Subtle Egyptian colloquial pronunciation fixes (keeps exact meaning & words!)
const EGYPTIAN_COLLOQUIAL_FIXES: ReadonlyArray<[RegExp, string]> = [
  [/النهارده/g, 'النهاردة'],
  [/إزيك\؟/g, 'إزَّيَّك؟'],
  [/إزيك(?=\s|$|[.,،!])/g, 'إزَّيَّك'],
  [/بيتكوّن/g, 'بِيتكوِّن'],
  [/بتاعك/g, 'بتاعَك'],
  [/بتاعي/g, 'بتاعي'],
  [/أهلاً بيك/g, 'أَهلاً بِيك'],
  [/مفيش/g, 'مافيش'],
  [/دلوقتي/g, 'دِلْوَقْتي'],
  [/خلّينا/g, 'خَلّينا'],
  [/بهدوء/g, 'بِهُدوء'],
];

/**
 * Prepares Arabic, Egyptian colloquial, technical terms, numbers, and symbols for clear natural speech
 * WITHOUT altering or omitting any meaning or sentence.
 */
export function prepareTextForSpeech(rawText: string, language: 'ar-EG' | 'en-US'): string {
  let text = stripControlChars(rawText)
    // Remove Markdown code blocks cleanly
    .replace(/```[\s\S]*?```/g, language === 'ar-EG' ? ' فيه كود برمجي ظاهر قدامك على الشاشة. ' : ' Code is shown on your screen. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    // Remove Arabic tatweel / kashida (U+0640) which breaks TTS syllables e.g. "هيمـاز" -> "هيماز"
    .replace(/\u0640+/g, '')
    // Clean Markdown formatting chars
    .replace(/[#*_~>]/g, '');

  const hasArabic = /[\u0600-\u06FF]/.test(text);

  if (language === 'ar-EG' || hasArabic) {
    // Normalize Eastern Arabic/Persian digits first so percentage, unit, and math rules match them too
    text = text
      .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
      // Normalize scientific units & symbols to spoken Egyptian Arabic
      .replace(/°\s*C\b/gi, ' درجة مئوية')
      .replace(/km\/h/gi, ' كيلومتر في الساعة')
      .replace(/m\/s²|m\/s\^2/gi, ' متر لكل ثانية مربعة')
      .replace(/(\d+)\s*%/g, '$1 في المية')
      .replace(/\s*=\s*/g, ' بيساوي ')
      .replace(/\s*\+\s*/g, ' زائد ')
      .replace(/\s*×\s*/g, ' في ')
      .replace(/\bH2O\b/g, 'إتش تو أو')
      .replace(/\bCO2\b/g, 'سي أو تو');

    // Only replace English tech terms when the sentence actually contains Arabic
    if (hasArabic) {
      for (const [pattern, replacement] of ARABIC_TECH_PRONUNCIATION) {
        text = text.replace(pattern, replacement);
      }
      for (const [pattern, replacement] of EGYPTIAN_COLLOQUIAL_FIXES) {
        text = text.replace(pattern, replacement);
      }
    }

    // Add light spacing around punctuation so TTS pauses naturally instead of running words together
    text = text
      .replace(/([؟?!؛،,])(?=\S)/g, '$1 ')
      .replace(/\s+([؟?!؛،.,])/g, '$1');
  }

  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Returns true if the text contains any Arabic script characters.
 */
export function containsArabicText(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

/**
 * Classifies whether spoken text is pure Arabic, pure English, or mixed Arabic+English.
 */
export function detectSpokenLanguageType(text: string): SpokenLanguageType {
  const hasAr = /[\u0600-\u06FF]/.test(text);
  const hasEn = /[A-Za-z]/.test(text);
  if (hasAr && hasEn) return 'mixed';
  if (hasAr) return 'ar';
  return 'en';
}

/**
 * Determines whether a sentence is primarily Arabic or English.
 */
export function detectTextLanguage(text: string, fallback: 'ar-EG' | 'en-US'): 'ar-EG' | 'en-US' {
  const arChars = (text.match(/[\u0600-\u06FF]/g) || []).length;
  const enChars = (text.match(/[A-Za-z]/g) || []).length;
  if (enChars >= 3 && arChars === 0) return 'en-US';
  if (arChars >= 2 && enChars === 0) return 'ar-EG';
  if (enChars > arChars * 1.6) return 'en-US';
  if (arChars > 0) return 'ar-EG';
  return fallback;
}

/**
 * Splits mixed Arabic-English sentences into ordered single-language segments so each script
 * is spoken with a matching voice (zero dropped words, natural pronunciation).
 */
export function splitMixedLanguageSegments(
  text: string,
  defaultLang: 'ar-EG' | 'en-US'
): SpeechSegment[] {
  const cleaned = text.trim();
  if (!cleaned) return [];

  const arCount = (cleaned.match(/[\u0600-\u06FF]/g) || []).length;
  const enCount = (cleaned.match(/[A-Za-z]/g) || []).length;

  // Fast path: pure Arabic or pure English
  if (arCount === 0 && enCount > 0) return [{ text: cleaned, lang: 'en-US' }];
  if (enCount === 0 && arCount > 0) return [{ text: cleaned, lang: 'ar-EG' }];
  if (arCount === 0 && enCount === 0) return [{ text: cleaned, lang: defaultLang }];

  // Tokenize keeping whitespace attached cleanly; group contiguous same-script runs
  const words = cleaned.split(/\s+/);
  const segments: SpeechSegment[] = [];

  for (const word of words) {
    const hasAr = /[\u0600-\u06FF]/.test(word);
    const hasEn = /[A-Za-z]/.test(word);
    const segLang: 'ar-EG' | 'en-US' =
      hasEn && !hasAr
        ? 'en-US'
        : hasAr && !hasEn
          ? 'ar-EG'
          : segments.length > 0
            ? segments[segments.length - 1].lang
            : defaultLang;

    const last = segments[segments.length - 1];
    if (last && last.lang === segLang) {
      last.text = `${last.text} ${word}`;
    } else {
      segments.push({ text: word, lang: segLang });
    }
  }

  return segments.filter((s) => s.text.trim().length > 0);
}
