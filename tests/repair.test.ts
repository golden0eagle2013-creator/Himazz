import assert from 'node:assert/strict';
import test from 'node:test';
import {
  matchDirectCharacterCommand,
  pickIdleComment,
} from '../src/lib/character';
import { SentenceChunker } from '../src/lib/sentenceQueue';
import {
  getArabicVoiceOptions,
  selectBestArabicVoice,
  selectBestEnglishVoice,
} from '../src/lib/speechPrep';
import { DEFAULT_SETTINGS, loadSettings } from '../src/lib/storage';
import { HimazzTtsEngine } from '../src/lib/tts';

test('DEFAULT_SETTINGS prefers local-first mode with Kareem archived (disabled), male Puck default, and offlineMode disabled', () => {
  assert.equal(DEFAULT_SETTINGS.voiceMode, 'local-first');
  assert.equal(DEFAULT_SETTINGS.preferBrowserTts, true);
  assert.equal(DEFAULT_SETTINGS.useLocalOnnxArabic, false);
  assert.equal(DEFAULT_SETTINGS.voice, 'Puck');
  assert.equal(DEFAULT_SETTINGS.voiceGenderPref, 'male');
  assert.equal(DEFAULT_SETTINGS.offlineMode, false);
});

test('loadSettings migrates legacy saved settings off automatic Kareem activation with backward compatibility', () => {
  const originalWindow = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = {
    localStorage: {
      getItem: () =>
        JSON.stringify({ language: 'ar-EG', autoSpeak: false, useLocalOnnxArabic: true }),
      setItem: () => undefined,
      removeItem: () => undefined,
    },
  };
  try {
    const loaded = loadSettings();
    assert.equal(loaded.voiceMode, 'local-first');
    assert.equal(loaded.useLocalOnnxArabic, false);
    assert.equal(loaded.voiceGenderPref, 'male');
    assert.equal(loaded.offlineMode, false);
    assert.equal(loaded.voice, 'Puck');
    assert.equal(loaded.autoSpeak, false);
  } finally {
    (globalThis as Record<string, unknown>).window = originalWindow;
  }
});

test('selectBestArabicVoice defaults to genuine ar-EG female voice and blocks non-Arabic en-US', () => {
  const voices = [
    { voiceURI: 'david', name: 'Microsoft David - English (United States)', lang: 'en-US', localService: true },
    { voiceURI: 'shakir', name: 'Microsoft Shakir Online - Arabic (Egypt)', lang: 'ar-EG', localService: false },
    { voiceURI: 'salma', name: 'Microsoft Salma Online - Arabic (Egypt)', lang: 'ar-EG', localService: false },
    { voiceURI: 'hamed', name: 'Microsoft Hamed - Arabic (Saudi Arabia)', lang: 'ar-SA', localService: true },
  ];

  const chosenFemale = selectBestArabicVoice(voices, 'auto', 'female');
  assert.ok(chosenFemale);
  assert.equal(chosenFemale.voiceURI, 'salma');
  assert.equal(chosenFemale.isGenuineEgyptian, true);

  const chosenMale = selectBestArabicVoice(voices, 'auto', 'male');
  assert.ok(chosenMale);
  assert.equal(chosenMale.voiceURI, 'shakir');

  const rejectedEnglish = selectBestArabicVoice(voices, 'david', 'female');
  assert.ok(rejectedEnglish);
  assert.notEqual(rejectedEnglish.voiceURI, 'david');
  assert.equal(rejectedEnglish.isArabic, true);

  const onlyEnglish = [voices[0]];
  assert.equal(selectBestArabicVoice(onlyEnglish, 'auto', 'female'), null);

  const sorted = getArabicVoiceOptions(voices, 'female');
  assert.equal(sorted[0].voiceURI, 'salma');
  assert.equal(sorted[2].isGenuineEgyptian, false);
});

test('selectBestEnglishVoice prefers soft female voice by default', () => {
  const voices = [
    { voiceURI: 'david', name: 'Microsoft David - English (United States)', lang: 'en-US', localService: true },
    { voiceURI: 'aria', name: 'Microsoft Aria Natural - English (United States)', lang: 'en-US', localService: false },
  ];
  const chosen = selectBestEnglishVoice(voices, 'female');
  assert.ok(chosen);
  assert.equal(chosen.voiceURI, 'aria');
});

test('SentenceChunker coalesces short Arabic greetings into smoother natural chunks', () => {
  const chunker = new SentenceChunker();
  const c1 = chunker.push('أهلاً بيك! ');
  assert.equal(c1.length, 0, 'Short greeting should wait to coalesce with next sentence');
  const c2 = chunker.push('إزيك عامل إيه النهاردة؟ كله تمام معاك.');
  assert.ok(c2.length >= 1);
  assert.ok(c2[0].includes('أهلاً بيك!'));
  const tail = chunker.flush();
  assert.equal(tail.length, 1);
  assert.ok(tail[0].includes('كله تمام معاك.'));
});

test('matchDirectCharacterCommand handles instant AR & EN commands without API wait', () => {
  assert.equal(matchDirectCharacterCommand('اضحك')?.state, 'LAUGHING');
  assert.equal(matchDirectCharacterCommand('laugh')?.state, 'LAUGHING');
  assert.equal(matchDirectCharacterCommand('ابتسم')?.state, 'HAPPY');
  assert.equal(matchDirectCharacterCommand('smile')?.state, 'HAPPY');
  assert.equal(matchDirectCharacterCommand('look sad')?.state, 'SAD');
  assert.equal(matchDirectCharacterCommand('ازعل')?.state, 'SAD');
  assert.equal(matchDirectCharacterCommand('اتفاجئ')?.state, 'SURPRISED');
  assert.equal(matchDirectCharacterCommand('be surprised')?.state, 'SURPRISED');
  assert.equal(matchDirectCharacterCommand('متحير')?.state, 'CONFUSED');
  assert.equal(matchDirectCharacterCommand('تثاءب')?.state, 'YAWNING');
  assert.equal(matchDirectCharacterCommand('نام')?.state, 'SLEEPING');
  assert.equal(matchDirectCharacterCommand('wake up')?.state, 'WAKING_UP');
  assert.equal(matchDirectCharacterCommand('اصحى')?.state, 'WAKING_UP');
  assert.equal(matchDirectCharacterCommand('زهقان')?.state, 'BORED');
  // Normal long conversational sentence should NOT falsely trigger a direct command
  assert.equal(matchDirectCharacterCommand('ممكن تشرحلي نظرية النسبية ببساطة لو سمحت؟'), null);
});

test('pickIdleComment never repeats the previous comment back-to-back', () => {
  const first = pickIdleComment('BORED', null, true, () => 0);
  const second = pickIdleComment('BORED', first, true, () => 0);
  assert.notEqual(first, second);
  const sleepAr = pickIdleComment('SLEEPING', null, true, () => 0);
  const sleepAr2 = pickIdleComment('SLEEPING', sleepAr, true, () => 0);
  assert.notEqual(sleepAr, sleepAr2);
});

test('HimazzTtsEngine never calls cloud fetch in local-only or offlineMode', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls++;
    throw new Error('Cloud fetch must NOT be called in local-only / offlineMode');
  }) as typeof fetch;

  try {
    const engine = new HimazzTtsEngine();
    let ended = false;
    await new Promise<void>((resolve) => {
      engine.enqueueSentence({
        text: 'أهلاً بيك في وضع أوفلاين.',
        language: 'ar-EG',
        voice: 'Kore',
        voiceMode: 'local-only',
        offlineMode: true,
        voiceGenderPref: 'female',
        expression: 'normal',
        onEnd: () => {
          ended = true;
          resolve();
        },
      });
    });
    assert.equal(ended, true);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('HimazzTtsEngine in local-first mode blocks en-US voice for Arabic and reports origin=none honestly', async () => {
  const originalWindow = (globalThis as Record<string, unknown>).window;
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls++;
    return new Response(JSON.stringify({ error: 'quota', code: 'TTS_DAILY_QUOTA' }), {
      status: 429,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  let spokenUtteranceCount = 0;
  (globalThis as Record<string, unknown>).window = {
    speechSynthesis: {
      getVoices: () => [
        { voiceURI: 'david', name: 'Microsoft David', lang: 'en-US', localService: true },
      ],
      speak: () => {
        spokenUtteranceCount++;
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
      rate = 1;
      pitch = 1;
      voice: unknown = null;
      constructor(t: string) {
        this.text = t;
      }
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  };

  try {
    const engine = new HimazzTtsEngine();
    let reportedOrigin: string | undefined;
    let reportedStatus: string | undefined;
    await new Promise<void>((resolve) => {
      engine.enqueueSentence({
        text: 'إزيك يا صديقي عامل إيه؟',
        language: 'ar-EG',
        voice: 'Kore',
        voiceMode: 'local-first',
        offlineMode: false,
        voiceGenderPref: 'female',
        expression: 'normal',
        onVoiceReport: (r) => {
          reportedOrigin = r.activeOrigin;
          reportedStatus = r.status;
        },
        onEnd: () => resolve(),
      });
    });
    assert.equal(spokenUtteranceCount, 0, 'Must NEVER feed Arabic text to Microsoft David en-US');
    assert.equal(reportedOrigin, 'none');
    assert.equal(reportedStatus, 'blocked');
    assert.ok(fetchCalls <= 1, 'Should fall back immediately on 429 without hammering');
  } finally {
    globalThis.fetch = originalFetch;
    (globalThis as Record<string, unknown>).window = originalWindow;
  }
});
