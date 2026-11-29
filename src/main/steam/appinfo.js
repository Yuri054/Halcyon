'use strict';
// Steam's app-info cache (appcache/appinfo.vdf): a binary file holding every app's details as
// Steam last saw them. Halcyon reads only the icon names from it: "clienticon" names the game's
// desktop icon (steam/games/<name>.ico, sizes up to 256 px) and "icon" its small 32 px picture
// (appcache/librarycache/<appid>/<name>.jpg). Read once per change of the file.
const fs = require('fs');

const MAGIC_28 = 0x07564428;
const MAGIC_29 = 0x07564429;

let cached = { file: '', mtime: 0, icons: new Map() };

/** Map appid -> { clienticon, icon } from one appinfo.vdf; empty if it can't be read. */
function readIcons(file) {
  let st;
  try { st = fs.statSync(file); } catch { return new Map(); }
  if (cached.file === file && cached.mtime === st.mtimeMs) return cached.icons;
  let icons = new Map();
  try { icons = parse(fs.readFileSync(file)); } catch { icons = new Map(); }
  cached = { file, mtime: st.mtimeMs, icons };
  return icons;
}

function parse(buf) {
  const magic = buf.readUInt32LE(0);
  if (magic !== MAGIC_28 && magic !== MAGIC_29) return new Map();
  let pos = 8;
  // Version 29 stores key names once, in a table at the end; keys are indexes into it.
  let strings = null;
  if (magic === MAGIC_29) {
    const tableAt = Number(buf.readBigUInt64LE(8));
    pos = 16;
    strings = [];
    let p = tableAt;
    const count = buf.readUInt32LE(p);
    p += 4;
    for (let n = 0; n < count; n++) {
      const end = buf.indexOf(0, p);
      strings.push(buf.toString('utf8', p, end));
      p = end + 1;
    }
  }
  const out = new Map();
  for (;;) {
    const appid = buf.readUInt32LE(pos);
    if (appid === 0) break;
    const size = buf.readUInt32LE(pos + 4);
    const next = pos + 8 + size;
    // state(4) changed(4) token(8) sha1(20) change number(4) binary sha1(20)
    const start = pos + 8 + 4 + 4 + 8 + 20 + 4 + 20;
    try {
      const common = findCommon(buf, start, next, strings);
      if (common && (common.clienticon || common.icon)) out.set(String(appid), common);
    } catch { /* one damaged entry: skip it */ }
    pos = next;
  }
  return out;
}

/** Walk one entry's binary key/values far enough to read appinfo > common > clienticon / icon. */
function findCommon(buf, start, end, strings) {
  let p = start;
  const key = () => {
    if (strings) { const k = strings[buf.readUInt32LE(p)]; p += 4; return k; }
    const e = buf.indexOf(0, p);
    const k = buf.toString('utf8', p, e);
    p = e + 1;
    return k;
  };
  const str = () => { const e = buf.indexOf(0, p); const s = buf.toString('utf8', p, e); p = e + 1; return s; };
  const found = {};
  // path: the chain of section names we're inside
  const pathNames = [];
  while (p < end) {
    const type = buf[p++];
    if (type === 0x08) {
      if (!pathNames.length) break;
      const left = pathNames.pop();
      if (left === 'common' && pathNames.length === 1) return found;
      continue;
    }
    const name = key();
    switch (type) {
      case 0x00: pathNames.push(name); break;
      case 0x01: {
        const v = str();
        if (pathNames.length === 2 && pathNames[1] === 'common' && (name === 'clienticon' || name === 'icon')) found[name] = v;
        break;
      }
      case 0x02: case 0x03: case 0x04: case 0x06: p += 4; break;
      case 0x07: case 0x0a: p += 8; break;
      case 0x05: { // wide string
        while (p + 1 < end && (buf[p] || buf[p + 1])) p += 2;
        p += 2;
        break;
      }
      default: return found;   // unknown type: stop rather than misread
    }
  }
  return found;
}

module.exports = { readIcons };
