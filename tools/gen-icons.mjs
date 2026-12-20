// Generates the app icons (committed artifacts): a dark rounded square with
// a white node-graph glyph, written as PNG via a minimal encoder, plus the
// Windows .ico and macOS .icns wrappers embedding those PNGs.

import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outDir = join(root, "src-tauri", "icons");
mkdirSync(outDir, { recursive: true });

// ---- PNG encoder (RGBA, filter 0) --------------------------------------

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---- Glyph drawing ------------------------------------------------------

function drawIcon(size) {
  const px = new Uint8Array(size * size * 4);
  const set = (x, y, r, g, b, a) => {
    const i = (y * size + x) * 4;
    px[i] = r;
    px[i + 1] = g;
    px[i + 2] = b;
    px[i + 3] = a;
  };
  const radius = size * 0.18;
  const bg = [24, 30, 43];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // rounded-square background
      const dx = Math.max(radius - x, x - (size - 1 - radius), 0);
      const dy = Math.max(radius - y, y - (size - 1 - radius), 0);
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d <= radius + 0.5) {
        const edge = Math.max(0, Math.min(1, radius + 0.5 - d));
        const alpha = Math.round(255 * edge);
        set(x, y, bg[0], bg[1], bg[2], alpha);
      }
    }
  }
  // white node-graph glyph: three circles + connecting lines
  const c = size * 0.5;
  const s = size / 128;
  const nodes = [
    [c - 24 * s, c - 20 * s, 14 * s],
    [c + 26 * s, c - 12 * s, 11 * s],
    [c - 2 * s, c + 26 * s, 12 * s],
  ];
  const line = (x1, y1, x2, y2, w) => {
    const steps = Math.ceil(Math.hypot(x2 - x1, y2 - y1)) * 2;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = x1 + (x2 - x1) * t;
      const y = y1 + (y2 - y1) * t;
      for (let oy = -w; oy <= w; oy++) {
        for (let ox = -w; ox <= w; ox++) {
          if (ox * ox + oy * oy <= w * w) {
            const px2 = Math.round(x + ox);
            const py2 = Math.round(y + oy);
            if (px2 >= 0 && py2 >= 0 && px2 < size && py2 < size) {
              set(px2, py2, 240, 244, 250, 255);
            }
          }
        }
      }
    }
  };
  line(nodes[0][0], nodes[0][1], nodes[1][0], nodes[1][1], Math.max(1, Math.round(3 * s)));
  line(nodes[1][0], nodes[1][1], nodes[2][0], nodes[2][1], Math.max(1, Math.round(3 * s)));
  line(nodes[2][0], nodes[2][1], nodes[0][0], nodes[0][1], Math.max(1, Math.round(3 * s)));
  for (const [nx, ny, nr] of nodes) {
    const r = Math.ceil(nr);
    for (let oy = -r; oy <= r; oy++) {
      for (let ox = -r; ox <= r; ox++) {
        if (ox * ox + oy * oy <= nr * nr) {
          const px2 = Math.round(nx + ox);
          const py2 = Math.round(ny + oy);
          if (px2 >= 0 && py2 >= 0 && px2 < size && py2 < size) {
            set(px2, py2, 240, 244, 250, 255);
          }
        }
      }
    }
  }
  return encodePng(size, size, Buffer.from(px));
}

const png32 = drawIcon(32);
const png128 = drawIcon(128);
const png256 = drawIcon(256);

writeFileSync(join(outDir, "32x32.png"), png32);
writeFileSync(join(outDir, "128x128.png"), png128);
writeFileSync(join(outDir, "128x128@2x.png"), png256);

// ---- ICO (PNG-embedded entries) ----------------------------------------

function icoEntry(png, size) {
  const header = Buffer.alloc(16);
  header[0] = size === 256 ? 0 : size; // width
  header[1] = size === 256 ? 0 : size; // height
  header[2] = 0; // palette
  header[3] = 0; // reserved
  header.writeUInt16LE(1, 4); // color planes
  header.writeUInt16LE(32, 6); // bits per pixel
  header.writeUInt32LE(png.length, 8);
  header.writeUInt32LE(22 + (size === 256 ? png32.length + png256.length : 0), 12);
  return { header, png, size };
}

{
  const images = [
    icoEntry(png32, 32),
    icoEntry(png256, 256),
  ];
  // fix offsets sequentially
  let offset = 6 + images.length * 16;
  for (const img of images) {
    img.header.writeUInt32LE(offset, 12);
    offset += img.png.length;
  }
  const ico = Buffer.concat([
    Buffer.from([0, 0, 1, 0, images.length, 0]),
    ...images.map((i) => i.header),
    ...images.map((i) => i.png),
  ]);
  writeFileSync(join(outDir, "icon.ico"), ico);
}

// ---- ICNS (PNG-embedded: ic07 128, ic08 256) ----------------------------

{
  const blocks = [];
  for (const [type, png] of [
    ["ic07", png128],
    ["ic08", png256],
  ]) {
    const head = Buffer.from(type, "ascii");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(png.length + 8);
    blocks.push(Buffer.concat([head, len, png]));
  }
  const total = blocks.reduce((n, b) => n + b.length, 0);
  const head = Buffer.concat([Buffer.from("icns", "ascii"), Buffer.alloc(4)]);
  head.writeUInt32BE(total + 8, 4);
  writeFileSync(join(outDir, "icon.icns"), Buffer.concat([head, ...blocks]));
}

console.log("icons written to src-tauri/icons/");
