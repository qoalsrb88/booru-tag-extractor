// 순수 Node.js (외부 패키지 0)로 확장 프로그램 16/48/128 PNG 아이콘을 생성한다.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(__dirname, '../icons');

// CRC32 테이블
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function blendPixel(rgba, size, x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= size || y >= size || a <= 0) return;
  const idx = (y * size + x) * 4;
  const sa = clamp01(a);
  const da = rgba[idx + 3] / 255;
  const outA = sa + da * (1 - sa);
  if (outA <= 0) return;
  rgba[idx] = Math.round((r * sa + rgba[idx] * da * (1 - sa)) / outA);
  rgba[idx + 1] = Math.round((g * sa + rgba[idx + 1] * da * (1 - sa)) / outA);
  rgba[idx + 2] = Math.round((b * sa + rgba[idx + 2] * da * (1 - sa)) / outA);
  rgba[idx + 3] = Math.round(outA * 255);
}

// 둥근 사각형 배지 위에 태그(#/라벨) 아이콘을 렌더링
function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const radius = size * 0.22;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5) / size;
      const ny = (y + 0.5) / size;

      // 둥근 사각형 SDF
      const cx = Math.abs(x + 0.5 - size / 2) - (size / 2 - radius);
      const cy = Math.abs(y + 0.5 - size / 2) - (size / 2 - radius);
      const dist = Math.hypot(Math.max(cx, 0), Math.max(cy, 0)) + Math.min(Math.max(cx, cy), 0) - radius;
      const bgAlpha = clamp01(0.5 - dist);

      if (bgAlpha > 0) {
        // 깊은 인디고 → 슬레이트 블루 그라데이션 (단정하고 선명한 팔레트)
        const t = clamp01((nx * 0.4 + ny * 0.85));
        const r = Math.round(30 + (15 - 30) * t);
        const g = Math.round(64 + (118 - 64) * t);
        const b = Math.round(175 + (168 - 175) * t);
        blendPixel(rgba, size, x, y, r, g, b, bgAlpha);
      }

      // 내부 태그(가격표/라벨) 실루엣: 45도 기울어진 태그 모양
      const ux = nx - 0.5;
      const uy = ny - 0.5;
      const rx = (ux + uy) * Math.SQRT1_2;
      const ry = (-ux + uy) * Math.SQRT1_2;

      // 태그 본체: rx in [-0.27, 0.27], ry in [-0.18, 0.18], 좌측 끝 모서리 컷팅
      const inTag =
        rx >= -0.27 &&
        rx <= 0.27 &&
        Math.abs(ry) <= 0.18 &&
        Math.abs(ry) <= 0.34 + rx;

      if (inTag) {
        // 태그 구멍 (좌상단 쪽)
        const holeDist = Math.hypot(rx + 0.15, ry);
        if (holeDist > 0.055) {
          blendPixel(rgba, size, x, y, 248, 250, 252, 0.96);
        }
      }

      // 우측 하단 작은 스파크(AI 태거 포인트: 따뜻한 앰버)
      const sx = nx - 0.76;
      const sy = ny - 0.25;
      const starDist = Math.abs(sx) + Math.abs(sy);
      if (starDist < 0.115) {
        const sa = clamp01((0.115 - starDist) * size * 0.45);
        blendPixel(rgba, size, x, y, 251, 191, 36, sa);
      }
    }
  }

  return encodePng(size, size, rgba);
}

mkdirSync(OUT_DIR, { recursive: true });
for (const size of [16, 48, 128]) {
  const png = renderIcon(size);
  writeFileSync(resolve(OUT_DIR, `icon-${size}.png`), png);
}
console.log('Generated icons: 16, 48, 128 in', OUT_DIR);
