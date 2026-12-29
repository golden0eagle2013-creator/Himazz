import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as ort from 'onnxruntime-web/wasm';
import { loadEngine } from 'nutuq';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const modelDir = path.join(rootDir, 'public', 'models', 'kareem');
const ortDir = path.join(rootDir, 'public', 'ort');
const outDir = path.join(rootDir, 'tmp-audio-tests');
fs.mkdirSync(outDir, { recursive: true });

// Point ORT WASM runtime to local bundled files
ort.env.wasm.wasmPaths = pathToFileURL(ortDir + path.sep).href;
ort.env.wasm.numThreads = 1;

// Provide minimal file-backed fetch so nutuq reads local bundled files with ZERO internet!
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input) => {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (raw.startsWith('file://')) {
    const filePath = fileURLToPath(raw);
    const bytes = fs.readFileSync(filePath);
    const ext = path.extname(filePath);
    const mime =
      ext === '.wasm'
        ? 'application/wasm'
        : ext === '.json'
          ? 'application/json'
          : 'application/octet-stream';
    return new Response(bytes, { status: 200, headers: { 'Content-Type': mime } });
  }
  return originalFetch(input);
};

function writeWav(filePath, samples, sampleRate) {
  const buffer = Buffer.alloc(44 + samples.length * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + samples.length * 2, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buffer.writeInt16LE(s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), 44 + i * 2);
  }
  fs.writeFileSync(filePath, buffer);
}

const phrases = [
  { id: 'eg_greeting', label: 'Egyptian greeting', text: 'أهلاً بيك! أنا هيماز، المساعد الذكي بتاعك. عملني إبراهيم محمد.' },
  { id: 'eg_casual', label: 'Egyptian colloquial', text: 'إزيك يا صاحبي؟ عامل إيه النهاردة؟ كله تمام معاك؟' },
  { id: 'eg_humor', label: 'Egyptian humor', text: 'ههههه يا راجل دمك خفيف أوي والله! قولي كمان حاجة تضحكنا.' },
  { id: 'eg_science', label: 'Egyptian + science', text: 'الماء بيتكون من الهيدروجين والأكسجين، وقانون نيوتن التاني بيشرح العلاقة بين القوة والتسارع.' },
  { id: 'msa_formal', label: 'MSA formal', text: 'السَّلَامُ عَلَيْكُمْ، كَيْفَ حَالُكَ اليَوْمَ؟ يَسْعِدُنِي مُسَاعَدَتُكَ.' },
];

const memBefore = process.memoryUsage().rss;
const tLoad0 = performance.now();
const tts = await loadEngine('kareem', {
  ort,
  device: 'wasm',
  precision: 'fp16',
  baseUrl: pathToFileURL(modelDir + path.sep).href,
  fetchModel: async (url) => {
    const filePath = fileURLToPath(url);
    const b = fs.readFileSync(filePath);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  },
});
const loadMs = Math.round(performance.now() - tLoad0);
const memAfterLoad = process.memoryUsage().rss;

console.log(JSON.stringify({
  engine: 'nutuq/kareem (ar_JO-kareem-medium fp16)',
  sampleRate: tts.sampleRate,
  loadMs,
  rssBeforeMB: +(memBefore / 1048576).toFixed(1),
  rssAfterLoadMB: +(memAfterLoad / 1048576).toFixed(1),
}));

const results = [];
for (const p of phrases) {
  const t0 = performance.now();
  const res = await tts.synthesize(p.text);
  const synthMs = Math.round(performance.now() - t0);
  const durationSec = res.audio.length / res.sampleRate;
  const rtf = +(synthMs / 1000 / Math.max(0.001, durationSec)).toFixed(3);
  const finite = res.audio.every(Number.isFinite);
  let peak = 0;
  for (let i = 0; i < res.audio.length; i++) peak = Math.max(peak, Math.abs(res.audio[i]));
  const wavPath = path.join(outDir, `${p.id}.wav`);
  writeWav(wavPath, res.audio, res.sampleRate);
  results.push({
    id: p.id,
    label: p.label,
    synthMs,
    durationSec: +durationSec.toFixed(2),
    rtf,
    samples: res.audio.length,
    peak: +peak.toFixed(3),
    finite,
    wordsCount: res.words.length,
    wavBytes: fs.statSync(wavPath).size,
  });
}
const memAfterSynth = process.memoryUsage().rss;
console.log(JSON.stringify({
  rssPeakMB: +(memAfterSynth / 1048576).toFixed(1),
  results,
}, null, 2));
