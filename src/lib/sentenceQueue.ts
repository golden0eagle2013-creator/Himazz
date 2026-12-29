import { stripControlChars } from './sanitize';

export interface SentenceChunkerOptions {
  /** Minimum character count before yielding a finished sentence (coalesces tiny greetings like "أهلاً!") */
  minSentenceChars?: number;
  /** Minimum character count for the very first emitted sentence to start TTS faster */
  firstSentenceMinChars?: number;
  /** Maximum characters before splitting on an Arabic/English comma or whitespace */
  maxClauseChars?: number;
}

const DEFAULT_MIN_CHARS = 24;
const DEFAULT_FIRST_MIN_CHARS = 14;
const DEFAULT_MAX_CLAUSE_CHARS = 64;

// Abbreviations that should not trigger a sentence split
const ABBREV_RE = /(?:^|\s)(?:dr|mr|mrs|ms|prof|sr|jr|vs|etc|e\.g|i\.e|no|fig|د|أ|م|ج)\.\s*$/i;

/**
 * Incrementally extracts complete, speakable Arabic & English sentences from streaming LLM text deltas.
 * Handles Arabic punctuation (؟ ؛ ،), skips code blocks, decimals (3.14), and list markers (1.).
 */
export class SentenceChunker {
  private buffer = '';
  private inCodeBlock = false;
  private emittedCodeNotice = false;
  private emittedCount = 0;
  private readonly minChars: number;
  private readonly firstMinChars: number;
  private readonly maxClauseChars: number;

  constructor(options: SentenceChunkerOptions = {}) {
    this.minChars = options.minSentenceChars ?? DEFAULT_MIN_CHARS;
    this.firstMinChars = options.firstSentenceMinChars ?? DEFAULT_FIRST_MIN_CHARS;
    this.maxClauseChars = options.maxClauseChars ?? DEFAULT_MAX_CLAUSE_CHARS;
  }

  public reset(): void {
    this.buffer = '';
    this.inCodeBlock = false;
    this.emittedCodeNotice = false;
    this.emittedCount = 0;
  }

  public push(delta: string): string[] {
    if (!delta) return [];
    this.buffer += stripControlChars(delta);
    return this.extract(false);
  }

  public flush(): string[] {
    return this.extract(true);
  }

  private cleanForSpeech(raw: string): string {
    return raw
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[#*_~>]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private extract(forceFlush: boolean): string[] {
    const out: string[] = [];

    // Strip fenced code blocks gracefully while speaking a short notice once
    while (true) {
      const fenceIdx = this.buffer.indexOf('```');
      if (fenceIdx === -1) break;

      if (!this.inCodeBlock) {
        const before = this.buffer.slice(0, fenceIdx);
        const cleanedBefore = this.cleanForSpeech(before);
        if (cleanedBefore) {
          out.push(cleanedBefore);
        }
        this.buffer = this.buffer.slice(fenceIdx + 3);
        this.inCodeBlock = true;
        if (!this.emittedCodeNotice) {
          out.push('فيه كود برمجي ظاهر قدامك على الشاشة.');
          this.emittedCodeNotice = true;
        }
      } else {
        this.buffer = this.buffer.slice(fenceIdx + 3);
        this.inCodeBlock = false;
      }
    }

    if (this.inCodeBlock) {
      // Wait for closing fence without speaking raw code
      if (forceFlush) {
        this.buffer = '';
        this.inCodeBlock = false;
      }
      return out;
    }

    let cursor = 0;
    let lastEmitEnd = 0;

    while (cursor < this.buffer.length) {
      const ch = this.buffer[cursor];
      const next = this.buffer[cursor + 1] ?? '';

      const isHardBoundary =
        ch === '؟' ||
        ch === '?' ||
        ch === '!' ||
        ch === '؛' ||
        ch === '۔' ||
        ch === '\n' ||
        (ch === '.' && (next === ' ' || next === '\n' || next === '\r' || (forceFlush && cursor === this.buffer.length - 1)));

      if (isHardBoundary) {
        const candidateRaw = this.buffer.slice(lastEmitEnd, cursor + 1);
        // Skip decimals (e.g. 3.14), numbered lists (e.g. 1.), or abbreviations
        const isDecimal = ch === '.' && cursor > 0 && /\d/.test(this.buffer[cursor - 1]) && /\d/.test(next);
        const isListMarker = ch === '.' && /^\s*\d{1,2}\.$/.test(candidateRaw);
        const isAbbrev = ch === '.' && ABBREV_RE.test(candidateRaw);

        if (!isDecimal && !isListMarker && !isAbbrev) {
          const cleaned = this.cleanForSpeech(candidateRaw);
          const threshold = this.emittedCount === 0 ? this.firstMinChars : this.minChars;
          if (cleaned.length >= threshold) {
            out.push(cleaned);
            this.emittedCount++;
            lastEmitEnd = cursor + 1;
          }
        }
      } else if (cursor - lastEmitEnd >= this.maxClauseChars) {
        // Fallback: split long run-on Arabic/English sentences at comma or space so speech starts quickly
        const isSoftBoundary = ch === '،' || ch === ',' || ch === ':';
        const threshold = this.emittedCount === 0 ? this.firstMinChars : this.minChars;
        if (isSoftBoundary) {
          const cleaned = this.cleanForSpeech(this.buffer.slice(lastEmitEnd, cursor + 1));
          if (cleaned.length >= threshold) {
            out.push(cleaned);
            this.emittedCount++;
            lastEmitEnd = cursor + 1;
          }
        } else if (cursor - lastEmitEnd >= this.maxClauseChars + 18 && ch === ' ') {
          const cleaned = this.cleanForSpeech(this.buffer.slice(lastEmitEnd, cursor));
          if (cleaned.length >= threshold) {
            out.push(cleaned);
            this.emittedCount++;
            lastEmitEnd = cursor + 1;
          }
        }
      }

      cursor++;
    }

    if (lastEmitEnd > 0) {
      this.buffer = this.buffer.slice(lastEmitEnd);
    }

    if (forceFlush) {
      const remaining = this.cleanForSpeech(this.buffer);
      this.buffer = '';
      if (remaining) {
        out.push(remaining);
      }
    }

    return out;
  }
}
