/// <reference lib="webworker" />
import { KareemEngine, KareemG2P, Tashkeel } from 'nutuq/voices/kareem/web/kareem-engine.js';

interface WorkerLoadMsg {
  type: 'load';
  id: string;
  baseUrl: string;
  ortUrl: string;
  espeakUrl: string;
  espeakWasmUrl: string;
  cacheName: string;
  precision: 'fp16' | 'fp32';
}

interface WorkerSynthMsg {
  type: 'synthesize';
  id: string;
  text: string;
  speed?: number;
  noiseScale?: number;
  noiseW?: number;
}

type IncomingMsg = WorkerLoadMsg | WorkerSynthMsg;

let engine: KareemEngine | null = null;
let loadedSampleRate = 22050;

async function cachedFetchBytes(
  cacheName: string,
  url: string,
  onProgress?: (loaded: number, totalBytes: number) => void
): Promise<ArrayBuffer> {
  let cache: Cache | null = null;
  try {
    cache = await caches.open(cacheName);
  } catch {
    // Private browsing or unavailable Cache Storage
  }

  if (cache) {
    const hit = await cache.match(url);
    if (hit) {
      const buf = await hit.arrayBuffer();
      onProgress?.(buf.byteLength, buf.byteLength);
      return buf;
    }
  }

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`${url}: HTTP ${res.status}`);
  }

  const totalBytes = Number(res.headers.get('content-length')) || 0;
  if (!res.body) {
    const buf = await res.arrayBuffer();
    onProgress?.(buf.byteLength, buf.byteLength);
    if (cache) {
      try {
        await cache.put(url, new Response(buf.slice(0)));
      } catch {
        // Storage quota exceeded
      }
    }
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress?.(loaded, totalBytes);
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  if (cache) {
    try {
      await cache.put(url, new Response(merged.slice().buffer));
    } catch {
      // Storage quota exceeded
    }
  }

  return merged.buffer;
}

async function handleLoad(msg: WorkerLoadMsg) {
  const ortBase = new URL('.', msg.ortUrl).href;
  const ort = await import(/* @vite-ignore */ msg.ortUrl);
  ort.env.wasm.wasmPaths = ortBase;
  const sameOrigin = new URL(ortBase).origin === self.location.origin;
  ort.env.wasm.numThreads =
    self.crossOriginIsolated && sameOrigin ? Math.min(2, navigator.hardwareConcurrency || 1) : 1;

  const getBytes = (url: string, onP?: (info: { loaded: number; totalBytes: number }) => void) =>
    cachedFetchBytes(msg.cacheName, url, (loaded, totalBytes) => {
      onP?.({ loaded, totalBytes });
      self.postMessage({ type: 'progress', file: url.split('/').pop() || 'model', loaded, totalBytes });
    });

  self.postMessage({ type: 'progress', stage: 'tashkeel', loaded: 0, totalBytes: 0 });
  const base = msg.baseUrl.endsWith('/') ? msg.baseUrl : `${msg.baseUrl}/`;
  const tashkeel = await Tashkeel.create(ort, `${base}tashkeel/`, getBytes);

  self.postMessage({ type: 'progress', stage: 'espeak', loaded: 0, totalBytes: 0 });
  const espeakWasm = await cachedFetchBytes(msg.cacheName, msg.espeakWasmUrl);
  const g2p = await KareemG2P.create({
    espeakUrl: msg.espeakUrl,
    tashkeel,
    wasmBinary: espeakWasm,
  });

  const nextEngine = new KareemEngine(ort);
  await nextEngine.load({
    baseUrl: base,
    device: 'wasm',
    precision: msg.precision,
    g2p,
    fetchModel: getBytes,
    onProgress: (p: Record<string, unknown>) => self.postMessage({ type: 'progress', ...p }),
  });

  engine = nextEngine;
  loadedSampleRate = nextEngine.cfg.sample_rate || 22050;
  return {
    sampleRate: loadedSampleRate,
    precision: msg.precision,
    threads: ort.env.wasm.numThreads,
  };
}

self.onmessage = async (event: MessageEvent<IncomingMsg>) => {
  const msg = event.data;
  try {
    if (msg.type === 'load') {
      const info = await handleLoad(msg);
      self.postMessage({ type: 'result', id: msg.id, ...info });
    } else if (msg.type === 'synthesize') {
      if (!engine) {
        throw new Error('Local Arabic voice engine is not loaded yet.');
      }
      const res = await engine.synthesize(msg.text, {
        speed: msg.speed ?? 1.0,
        noiseScale: msg.noiseScale ?? 0.667,
        noiseW: msg.noiseW ?? 0.8,
        tashkeel: true,
        tashkeelFix: true,
        ellipsisPause: true,
        sentenceGap: 0.14,
        normalize: true,
      });
      const audio: Float32Array = res.audio;
      const transferBuf = audio.buffer.slice(
        audio.byteOffset,
        audio.byteOffset + audio.byteLength
      ) as ArrayBuffer;
      self.postMessage(
        {
          type: 'result',
          id: msg.id,
          sampleRate: loadedSampleRate,
          audioBuffer: transferBuf,
          words: res.words || [],
          timings: res.timings || null,
        },
        [transferBuf]
      );
    }
  } catch (err) {
    self.postMessage({
      type: 'error',
      id: msg.id,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
