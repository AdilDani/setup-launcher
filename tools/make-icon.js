'use strict';
/**
 * Generates assets/icon.png: a tiled-window glyph, drawn as raw pixels so the
 * project needs no image dependency. Run with `node tools/make-icon.js`.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = 256;
const BG = [0x20, 0x25, 0x2e, 0xff];
const PANEL = [0x6f, 0x9c, 0xff, 0xff];
const PANEL_DIM = [0x3f, 0x5c, 0xa8, 0xff];

const px = Buffer.alloc(SIZE * SIZE * 4);

function set(x, y, [r, g, b, a]) {
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
  const i = (y * SIZE + x) * 4;
  px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a;
}

function fillRoundRect(x0, y0, w, h, radius, color) {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const dx = Math.max(x0 + radius - x, x - (x0 + w - 1 - radius), 0);
      const dy = Math.max(y0 + radius - y, y - (y0 + h - 1 - radius), 0);
      if (dx * dx + dy * dy <= radius * radius) set(x, y, color);
    }
  }
}

// Background plate, then three panels in a left-half / stacked-right layout.
fillRoundRect(0, 0, SIZE, SIZE, 56, BG);
const M = 46;      // outer margin
const G = 12;      // gap between panels
const innerW = SIZE - M * 2;
const innerH = SIZE - M * 2;
const leftW = Math.round((innerW - G) * 0.56);
const rightW = innerW - G - leftW;
const topH = Math.round((innerH - G) * 0.55);

fillRoundRect(M, M, leftW, innerH, 10, PANEL);
fillRoundRect(M + leftW + G, M, rightW, topH, 10, PANEL_DIM);
fillRoundRect(M + leftW + G, M + topH + G, rightW, innerH - topH - G, 10, PANEL_DIM);

/* ------------------------------------------------------------ PNG output */

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}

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
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return c ^ -1;
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8;    // bit depth
ihdr[9] = 6;    // colour type: RGBA
// 10..12 stay zero: deflate, adaptive filtering, no interlace

// Each scanline is prefixed with its filter byte (0 = none).
const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE);
for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 4 + 1)] = 0;
  px.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
}

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

const out = path.join(__dirname, '..', 'assets', 'icon.png');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, png);
console.log(`wrote ${out} (${png.length} bytes)`);
