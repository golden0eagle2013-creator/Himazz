import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function sdRoundedRect(px: number, py: number, cx: number, cy: number, hw: number, hh: number, r: number): number {
  const dx = Math.abs(px - cx) - (hw - r);
  const dy = Math.abs(py - cy) - (hh - r);
  const out = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return out + inside - r;
}

function sdSmileArc(px: number, py: number, cx: number, cy: number, rx: number, ry: number, halfWidth: number): number {
  // Sample parabola y = cy + ry * (1 - ((x - cx)/rx)^2) for x in [cx - rx, cx + rx]
  let minDist = Infinity;
  const steps = 40;
  for (let i = 0; i <= steps; i++) {
    const t = -1 + (2 * i) / steps;
    const x = cx + t * rx;
    const y = cy + (1 - t * t) * ry;
    const d = Math.hypot(px - x, py - y);
    if (d < minDist) minDist = d;
  }
  return minDist - halfWidth;
}

function renderIcon(size: number, maskable: boolean): Buffer {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const scale = maskable ? 0.68 : 0.86;
  const cx = size / 2;
  const cy = size / 2;

  const eyeOffsetX = size * 0.165 * scale;
  const eyeCenterY = cy - size * 0.055 * scale;
  const eyeHW = size * 0.095 * scale;
  const eyeHH = size * 0.115 * scale;
  const eyeR = size * 0.085 * scale;

  const smileY = cy + size * 0.135 * scale;
  const smileRX = size * 0.135 * scale;
  const smileRY = size * 0.068 * scale;
  const smileW = Math.max(2, size * 0.021 * scale);

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;

      // Ambient OLED radial glow
      const distCenter = Math.hypot(px - cx, py - cy) / (size * 0.48);
      const glowFactor = Math.max(0, 1 - distCenter);
      let r = glowFactor * glowFactor * 10;
      let g = glowFactor * glowFactor * 36;
      let b = glowFactor * glowFactor * 52;

      // Purple outer rim halo
      const rim = Math.exp(-Math.pow((distCenter - 0.55) / 0.28, 2));
      r += rim * 18;
      g += rim * 6;
      b += rim * 30;

      // Geometric eyes
      const dLeft = sdRoundedRect(px, py, cx - eyeOffsetX, eyeCenterY, eyeHW, eyeHH, eyeR);
      const dRight = sdRoundedRect(px, py, cx + eyeOffsetX, eyeCenterY, eyeHW, eyeHH, eyeR);
      const dEyes = Math.min(dLeft, dRight);

      // Soft cyan halo around eyes
      if (dEyes > 0 && dEyes < size * 0.14) {
        const h = Math.exp(-dEyes / (size * 0.032));
        r += h * 18;
        g += h * 135;
        b += h * 185;
      }

      // Crisp eye core with cyan -> purple subtle diagonal tint
      if (dEyes <= 1) {
        const aa = Math.min(1, Math.max(0, 0.5 - dEyes));
        const grad = Math.min(1, Math.max(0, (py - (eyeCenterY - eyeHH)) / (eyeHH * 2.2)));
        const er = 40 + grad * 128; // #28..#A8
        const eg = 232 - grad * 115; // #E8..#73
        const eb = 255;
        r = r * (1 - aa) + er * aa;
        g = g * (1 - aa) + eg * aa;
        b = b * (1 - aa) + eb * aa;
      }

      // Smile arc
      const dMouth = sdSmileArc(px, py, cx, smileY, smileRX, smileRY, smileW);
      if (dMouth > 0 && dMouth < size * 0.1) {
        const h = Math.exp(-dMouth / (size * 0.025));
        r += h * 0;
        g += h * 130;
        b += h * 170;
      }
      if (dMouth <= 1) {
        const aa = Math.min(1, Math.max(0, 0.5 - dMouth));
        r = r * (1 - aa) + 0 * aa;
        g = g * (1 - aa) + 229 * aa;
        b = b * (1 - aa) + 255 * aa;
      }

      const idx = rowStart + 1 + x * 4;
      raw[idx] = Math.min(255, Math.round(r));
      raw[idx + 1] = Math.min(255, Math.round(g));
      raw[idx + 2] = Math.min(255, Math.round(b));
      raw[idx + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const outDir = path.resolve(process.cwd(), 'public');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'pwa-192x192.png'), renderIcon(192, false));
fs.writeFileSync(path.join(outDir, 'pwa-512x512.png'), renderIcon(512, false));
fs.writeFileSync(path.join(outDir, 'pwa-maskable-512x512.png'), renderIcon(512, true));
fs.writeFileSync(path.join(outDir, 'apple-touch-icon.png'), renderIcon(180, false));
console.log('Generated HIMAZZ OLED PWA icons in public/');
