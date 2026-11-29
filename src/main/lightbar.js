'use strict';
// Player light bars on PlayStation controllers: DualShock 4 light bars and DualSense light bar
// plus player dots set to the player's colour, like the 360's ring of light showing which
// player a pad is. Written straight to the pad (hidraw), which the controller udev rules let the
// signed-in user do; over Bluetooth the reports carry a CRC, as the pads require.
const fs = require('fs');
const path = require('path');

// PlayStation's own player colours: 1 blue, 2 red, 3 green, 4 pink.
const COLOURS = [[0, 0, 64], [64, 0, 0], [0, 64, 0], [32, 0, 32]];
// DualSense player dots (five across): 1 centre, 2 inner pair, 3 centre + outer pair, 4 both pairs.
const DS_PLAYER = [0x04, 0x0a, 0x15, 0x1b];

const DS4 = new Set(['05C4', '09CC', '0BA0']);
const DSENSE = new Set(['0CE6', '0DF2']);

/** Sony pads with a hidraw node: [{ node, kind: 'ds4' | 'dualsense', bt, uniq }]. */
function sonyPads() {
  const root = '/sys/class/hidraw';
  let names = [];
  try { names = fs.readdirSync(root); } catch { return []; }
  const out = [];
  for (const n of names) {
    let uevent = '';
    try { uevent = fs.readFileSync(path.join(root, n, 'device/uevent'), 'utf8'); } catch { continue; }
    const id = /HID_ID=([0-9A-F]+):0*([0-9A-F]+):0*([0-9A-F]+)/i.exec(uevent);
    if (!id || id[2].toUpperCase() !== '54C') continue;
    const pid = id[3].toUpperCase().padStart(4, '0');
    const kind = DS4.has(pid) ? 'ds4' : DSENSE.has(pid) ? 'dualsense' : null;
    if (!kind) continue;
    out.push({ node: `/dev/${n}`, kind, bt: id[1] === '0005', uniq: (/HID_UNIQ=(.*)/.exec(uevent) || [])[1] || n });
  }
  return out;
}

let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c; }
  }
  let c = -1;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
/** Bluetooth output reports end with a CRC32 of 0xA2 (the HID "output" header) + the report. */
function withCrc(buf) {
  const crc = crc32(Buffer.concat([Buffer.from([0xa2]), buf.subarray(0, buf.length - 4)]));
  buf.writeUInt32LE(crc, buf.length - 4);
  return buf;
}

let dsSeq = 0;
function report(pad, player) {
  const [r, g, b] = COLOURS[player % 4];
  if (pad.kind === 'ds4') {
    if (!pad.bt) {
      const buf = Buffer.alloc(32);
      buf[0] = 0x05; buf[1] = 0x02;   // light bar only
      buf[6] = r; buf[7] = g; buf[8] = b;
      return buf;
    }
    const buf = Buffer.alloc(78);
    buf[0] = 0x11; buf[1] = 0xc0;     // HID + CRC
    buf[3] = 0x02;                    // light bar only
    buf[8] = r; buf[9] = g; buf[10] = b;
    return withCrc(buf);
  }
  // DualSense: the "common" block (light bar colour and player dots).
  const common = Buffer.alloc(47);
  common[1] = 0x04 | 0x10;            // light bar + player indicator
  common[39] = 0x02;                  // light bar setup: take the colour now
  common[42] = DS_PLAYER[player % 4];
  common[43] = r; common[44] = g; common[45] = b;
  if (!pad.bt) return Buffer.concat([Buffer.from([0x02]), common]);
  const buf = Buffer.alloc(78);
  buf[0] = 0x31; buf[1] = (dsSeq = (dsSeq + 1) & 15) << 4; buf[2] = 0x10;
  common.copy(buf, 3);
  return withCrc(buf);
}

/**
 * Give each connected PlayStation pad its player colour, in the order they connected.
 * Returns [{ kind, player }] for the ones written.
 */
const order = [];   // pad ids (uniq) in the order they were first seen
function apply() {
  if (process.env.HALCYON_DRY_RUN) return [];
  const pads = sonyPads();
  // Keep connection order: new pads go to the end; ones that left free their place.
  for (let i = order.length - 1; i >= 0; i--) if (!pads.some((p) => p.uniq === order[i])) order.splice(i, 1);
  for (const p of pads) if (!order.includes(p.uniq)) order.push(p.uniq);
  const seen = new Set();
  const out = [];
  for (const p of pads) {
    if (seen.has(p.uniq)) continue;   // a pad can have several hidraw nodes; one is enough
    seen.add(p.uniq);
    const player = order.indexOf(p.uniq);
    try {
      const fd = fs.openSync(p.node, 'w');
      try { fs.writeSync(fd, report(p, player)); } finally { fs.closeSync(fd); }
      out.push({ kind: p.kind, player: player + 1 });
    } catch { /* no access to this pad: leave its light as it is */ }
  }
  return out;
}

module.exports = { apply, sonyPads, report, crc32 };
