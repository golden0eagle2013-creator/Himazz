export type QuestionComplexity = 'simple' | 'educational' | 'complex';

export interface PerformanceMetrics {
  timestamp: number;
  complexity: QuestionComplexity;
  model: string;
  historyTurnsSent: number;
  aiFirstTokenMs: number | null;
  firstVisibleTextMs?: number | null;
  aiTotalMs: number | null;
  charsPerSec?: number | null;
  approxTokensPerSec?: number | null;
  ttsFirstAudioMs: number | null;
  speechStartupMs: number | null;
  ttsEngine:
    | 'local-onnx-kareem'
    | 'gemini-stream'
    | 'gemini-neural'
    | 'gemini-cache'
    | 'browser-fallback'
    | null;
  replyChars: number;
  queuedSentences: number;
  error?: string;
}

const MAX_RECORDS = 20;
const records: PerformanceMetrics[] = [];

export function recordPerformance(metric: PerformanceMetrics): PerformanceMetrics[] {
  records.unshift(metric);
  if (records.length > MAX_RECORDS) {
    records.length = MAX_RECORDS;
  }
  return [...records];
}

export function getPerformanceHistory(): PerformanceMetrics[] {
  return [...records];
}

export function computeAverage(values: Array<number | null>): number | null {
  const valid = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  if (valid.length === 0) return null;
  return Math.round(valid.reduce((a, b) => a + b, 0) / valid.length);
}
