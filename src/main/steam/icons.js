'use strict';
// Game icons from Steam's desktop icons (.ico files holding several sizes, up to 256 px): the
// largest picture in each is saved once as a PNG in Halcyon's icon cache, so it can be shown
// like any other artwork.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

let cacheDir = null;
/** Where extracted icons go (set once at start-up). */
function setIconDir(dir) { cacheDir = dir; }

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The largest picture in an .ico as PNG bytes, or null. */
function largestFromIco(buf) {
  if (buf.length < 6 || buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) return null;
  const count = buf.readUInt16LE(4);
  let best = null;
  for (let n = 0; n < count; n++) {
    const e = 6 + n * 16;
    if (e + 16 > buf.length) break;
    const w = buf[e] || 256;
    const bpp = buf.readUInt16LE(e + 6);
    const size = buf.readUInt32LE(e + 8);
    const at = buf.readUInt32LE(e + 12);
    if (at + size > buf.length) continue;
    if (!best || w > best.w || (w === best.w && bpp > best.bpp)) best = { w, bpp, data: buf.subarray(at, at + size) };
  }
  if (!best) return null;
  if (best.data.subarray(0, 8).equals(PNG_SIG)) return Buffer.from(best.data);
  return dibToPng(best.data);
}

/** A 32-bit icon bitmap (BGRA, bottom-up) as a PNG; other bit depths aren't worth it here. */
function dibToPng(dib) {
  if (dib.length < 40) return null;
  const w = dib.readInt32LE(4);
  const h = dib.readInt32LE(8) / 2;   // the height counts the transparency mask too
  const bpp = dib.readUInt16LE(14);
  if (bpp !== 32 || w <= 0 || h <= 0 || 40 + w * h * 4 > dib.length) return null;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    const src = 40 + (h - 1 - y) * w * 4;
    const dst = y * (w * 4 + 1);
    raw[dst] = 0;
    for (let x = 0; x < w; x++) {
      const s = src + x * 4;
      const d = dst + 1 + x * 4;
      raw[d] = dib[s + 2]; raw[d + 1] = dib[s + 1]; raw[d + 2] = dib[s]; raw[d + 3] = dib[s + 3];
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([PNG_SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c; }
  }
  let c = -1;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return c ^ -1;
}

/** A Steam game's desktop icon as a PNG file (extracted once), or null. */
function iconPng(icoFile, name) {
  if (!cacheDir || !name) return null;
  const out = path.join(cacheDir, `${name}.png`);
  if (fs.existsSync(out)) return out;
  try {
    const png = largestFromIco(fs.readFileSync(icoFile));
    if (!png) return null;
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(out, png);
    return out;
  } catch { return null; }
}

module.exports = { setIconDir, iconPng, largestFromIco };
