import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, "..", "public", "icons");

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = (CRC_TABLE[(c ^ buf[i]) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, combined, crcBuf]);
}

function renderIconPng(size) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  const radius = Math.max(2, Math.round(size * 0.18));

  const setPixel = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const rowStart = y * stride + 1;
    const idx = rowStart + x * 4;
    raw[idx] = r;
    raw[idx + 1] = g;
    raw[idx + 2] = b;
    raw[idx + 3] = a;
  };

  const inRoundedRect = (x, y, pad) => {
    const min = pad;
    const max = size - 1 - pad;
    if (x < min || x > max || y < min || y > max) return false;
    const r = Math.max(1, radius - pad);
    const cx = x < min + r ? min + r : x > max - r ? max - r : x;
    const cy = y < min + r ? min + r : y > max - r ? max - r : y;
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx + dy * dy <= r * r;
  };

  for (let y = 0; y < size; y += 1) {
    raw[y * stride] = 0;
    for (let x = 0; x < size; x += 1) {
      if (!inRoundedRect(x, y, 0)) {
        setPixel(x, y, 0, 0, 0, 0);
        continue;
      }
      if (!inRoundedRect(x, y, Math.max(1, Math.round(size * 0.06)))) {
        // Border slate-cyan
        setPixel(x, y, 38, 45, 58, 255);
      } else {
        // Dark studio canvas #0c0e12
        setPixel(x, y, 15, 19, 26, 255);
      }
    }
  }

  // Draw crisp geometric bracket + node bar in sky-cyan (#38bdf8) and emerald (#34d399)
  const stroke = Math.max(1, Math.round(size * 0.09));
  const left = Math.round(size * 0.24);
  const right = Math.round(size * 0.76);
  const midY = Math.round(size * 0.5);
  const topY = Math.round(size * 0.26);
  const botY = Math.round(size * 0.74);

  // Left chevron '>'
  for (let y = topY; y <= botY; y += 1) {
    const t = Math.abs(y - midY) / Math.max(1, midY - topY);
    const cx = Math.round(left + (1 - t) * size * 0.2);
    for (let dx = 0; dx < stroke; dx += 1) {
      setPixel(cx + dx, y, 56, 189, 248, 255);
    }
  }

  // Right underscore / bridge bar '_'
  const barYStart = Math.round(size * 0.62);
  const barYEnd = Math.min(size - 2, barYStart + stroke);
  const barXStart = Math.round(size * 0.52);
  for (let y = barYStart; y < barYEnd; y += 1) {
    for (let x = barXStart; x <= right; x += 1) {
      setPixel(x, y, 52, 211, 153, 255);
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
  const compressed = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

mkdirSync(outDir, { recursive: true });
for (const size of [16, 48, 128]) {
  writeFileSync(path.join(outDir, `icon-${size}.png`), renderIconPng(size));
}
console.log("Generated PNG icons in", outDir);
