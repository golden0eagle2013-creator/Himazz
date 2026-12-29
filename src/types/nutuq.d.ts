declare module 'nutuq/voices/kareem/web/kareem-engine.js' {
  export interface KareemSynthWord {
    text: string;
    start: number;
    end: number;
  }

  export interface KareemSynthResult {
    audio: Float32Array;
    words?: KareemSynthWord[];
    timings?: Record<string, number> | null;
  }

  export class Tashkeel {
    static create(
      ort: unknown,
      baseUrl: string,
      fetchModel?: (
        url: string,
        onProgress?: (info: { loaded: number; totalBytes: number }) => void
      ) => Promise<ArrayBuffer>
    ): Promise<Tashkeel>;
  }

  export class KareemG2P {
    static create(options: {
      espeakUrl?: string;
      tashkeel?: Tashkeel;
      wasmBinary?: ArrayBuffer;
    }): Promise<KareemG2P>;
  }

  export class KareemEngine {
    cfg: { sample_rate?: number };
    constructor(ort: unknown);
    load(options: {
      baseUrl: string;
      device?: 'wasm' | 'webgpu';
      precision?: 'fp16' | 'fp32';
      g2p?: KareemG2P;
      fetchModel?: (
        url: string,
        onProgress?: (info: { loaded: number; totalBytes: number }) => void
      ) => Promise<ArrayBuffer>;
      onProgress?: (progress: Record<string, unknown>) => void;
    }): Promise<void>;
    synthesize(
      text: string,
      options?: {
        speed?: number;
        noiseScale?: number;
        noiseW?: number;
        tashkeel?: boolean;
        tashkeelFix?: boolean;
        ellipsisPause?: boolean;
        sentenceGap?: number;
        normalize?: boolean;
      }
    ): Promise<KareemSynthResult>;
  }
}
