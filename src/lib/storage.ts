import { type Expression, normalizeExpression } from './face';

export type SupportedLanguage = 'ar-EG' | 'en-US';
export type VoiceName = 'Puck' | 'Zephyr' | 'Charon' | 'Kore' | 'Fenrir';
export type VoiceMode = 'local-first' | 'cloud-optional' | 'local-only';
export type VoiceGenderPref = 'female' | 'male' | 'auto';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  expression?: Expression;
  timestamp: number;
  ttsEngine?: 'local-onnx-kareem' | 'gemini-stream' | 'gemini-neural' | 'gemini-cache' | 'browser-fallback';
}

export interface UserSettings {
  language: SupportedLanguage;
  voice: VoiceName;
  voiceMode: VoiceMode;
  offlineMode: boolean;
  useLocalOnnxArabic: boolean;
  voiceGenderPref: VoiceGenderPref;
  browserVoiceURI: string;
  autoSpeak: boolean;
  continuousListening: boolean;
  bargeInEnabled: boolean;
  vadSensitivity: number; // 0.1 to 1.0
  preferBrowserTts: boolean;
  settingsVersion?: number;
}

export const SETTINGS_VERSION = 2;

export const DEFAULT_SETTINGS: UserSettings = {
  language: 'ar-EG',
  voice: 'Puck',
  voiceMode: 'local-first',
  offlineMode: false,
  useLocalOnnxArabic: false,
  voiceGenderPref: 'male',
  browserVoiceURI: 'auto',
  autoSpeak: true,
  continuousListening: true,
  bargeInEnabled: false,
  vadSensitivity: 0.45,
  preferBrowserTts: true,
  settingsVersion: SETTINGS_VERSION,
};

const MESSAGES_KEY = 'himazz_messages_v1';
const SETTINGS_KEY = 'himazz_settings_v1';
const MAX_STORED_MESSAGES = 80;

export function loadMessages(): ChatMessage[] {
  try {
    const raw = window.localStorage.getItem(MESSAGES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (m): m is ChatMessage =>
          m &&
          typeof m.id === 'string' &&
          (m.role === 'user' || m.role === 'assistant') &&
          typeof m.text === 'string' &&
          typeof m.timestamp === 'number'
      )
      .slice(-MAX_STORED_MESSAGES)
      .map((m) => ({
        ...m,
        expression: m.expression ? normalizeExpression(m.expression) : undefined,
      }));
  } catch {
    return [];
  }
}

export function saveMessages(messages: ChatMessage[]): void {
  try {
    window.localStorage.setItem(MESSAGES_KEY, JSON.stringify(messages.slice(-MAX_STORED_MESSAGES)));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export function clearStoredMessages(): void {
  try {
    window.localStorage.removeItem(MESSAGES_KEY);
  } catch {
    // Ignore
  }
}

export function loadSettings(): UserSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<UserSettings>;
    const validVoices: VoiceName[] = ['Puck', 'Zephyr', 'Charon', 'Kore', 'Fenrir'];
    const validModes: VoiceMode[] = ['local-first', 'cloud-optional', 'local-only'];
    const validGenders: VoiceGenderPref[] = ['female', 'male', 'auto'];
    const voiceMode: VoiceMode =
      parsed.voiceMode && validModes.includes(parsed.voiceMode)
        ? parsed.voiceMode
        : DEFAULT_SETTINGS.voiceMode;
    const preferBrowserTts =
      typeof parsed.preferBrowserTts === 'boolean'
        ? parsed.preferBrowserTts
        : voiceMode !== 'cloud-optional';
    const isLegacySchema =
      typeof parsed.settingsVersion !== 'number' || parsed.settingsVersion < SETTINGS_VERSION;
    const useLocalOnnxArabic = isLegacySchema
      ? false
      : typeof parsed.useLocalOnnxArabic === 'boolean'
        ? parsed.useLocalOnnxArabic
        : DEFAULT_SETTINGS.useLocalOnnxArabic;
    return {
      language: parsed.language === 'en-US' ? 'en-US' : 'ar-EG',
      voice: parsed.voice && validVoices.includes(parsed.voice) ? parsed.voice : DEFAULT_SETTINGS.voice,
      voiceMode,
      offlineMode: typeof parsed.offlineMode === 'boolean' ? parsed.offlineMode : false,
      useLocalOnnxArabic,
      voiceGenderPref:
        parsed.voiceGenderPref && validGenders.includes(parsed.voiceGenderPref)
          ? parsed.voiceGenderPref
          : DEFAULT_SETTINGS.voiceGenderPref,
      browserVoiceURI:
        typeof parsed.browserVoiceURI === 'string' && parsed.browserVoiceURI.trim()
          ? parsed.browserVoiceURI.trim()
          : 'auto',
      autoSpeak: typeof parsed.autoSpeak === 'boolean' ? parsed.autoSpeak : true,
      continuousListening: typeof parsed.continuousListening === 'boolean' ? parsed.continuousListening : true,
      bargeInEnabled: typeof parsed.bargeInEnabled === 'boolean' ? parsed.bargeInEnabled : false,
      vadSensitivity:
        typeof parsed.vadSensitivity === 'number' && parsed.vadSensitivity >= 0.1 && parsed.vadSensitivity <= 1
          ? parsed.vadSensitivity
          : 0.45,
      preferBrowserTts,
      settingsVersion: SETTINGS_VERSION,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: UserSettings): void {
  try {
    window.localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ ...settings, settingsVersion: SETTINGS_VERSION })
    );
  } catch {
    // Ignore
  }
}
