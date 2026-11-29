'use strict';
// Per-game Linux settings: the compatibility tool (Proton version) and the usual wrappers —
// GameMode, MangoHud, Gamescope and a frame-rate limit — plus any other launch options.
//
// Steam games keep these in Steam itself (its launch options and Steam Play setting, changed
// through Steam's own controls), so Steam and Halcyon agree. Halcyon's parts of the launch
// options are recognised and rebuilt; anything else the person typed is kept as it is.
// Other games (emulated, ports, other stores, added by hand) get the same wrappers when
// Halcyon starts them; there's no Proton choice for those.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { HOME, which } = require('./util');
const { compatTools } = require('./steam/appinfo');
const vdf = require('./steam/vdf');

const FPS_ENV = ['DXVK_FRAME_RATE', 'VKD3D_FRAME_RATE'];
const OWN_ENV = new Set([...FPS_ENV, 'MANGOHUD', 'MANGOHUD_CONFIG']);

// ------------------------------------------------------------- what's installed

const run = (cmd, args, ms = 8000) => new Promise((resolve) => execFile(cmd, args, { timeout: ms }, (err, out) => resolve(err ? '' : String(out))));

const toolCache = new Map();   // install kind -> { at, value }
/**
 * Where each wrapper lives, for Steam games (inside a Flatpak Steam, if that's the one) and for
 * games Halcyon starts itself: { steam: { gamemode, mangohud, gamescope }, host: { … } } with a
 * command path or null.
 */
async function tools(install) {
  const key = (install && install.kind) || 'none';
  const hit = toolCache.get(key);
  if (hit && Date.now() - hit.at < 60000) return hit.value;
  const host = { gamemode: which('gamemoderun'), mangohud: which('mangohud'), gamescope: which('gamescope') };
  let steam = host;
  if (install && install.kind === 'flatpak') {
    // Inside the Steam Flatpak: its own PATH, plus the Vulkan layer extensions' folders.
    const out = await run('flatpak', ['run', '--command=sh', 'com.valvesoftware.Steam', '-c',
      'for t in gamemoderun mangohud gamescope; do p=$(command -v $t || ls /usr/lib/extensions/vulkan/*/bin/$t 2>/dev/null | head -1); echo "$t=$p"; done'], 20000);
    const get = (t) => ((new RegExp(`^${t}=(.*)$`, 'm').exec(out) || [])[1] || '').trim() || null;
    steam = { gamemode: get('gamemoderun'), mangohud: get('mangohud'), gamescope: get('gamescope') };
  }
  const value = { steam, host };
  toolCache.set(key, { at: Date.now(), value });
  return value;
}

/** Proton versions to choose from: Steam's own (newest first) and any added by hand (GE-Proton…). */
function protonList(install) {
  if (!install) return [];
  // Installed ones have a folder in steamapps/common ("Proton 9.0 (Beta)", "Proton - Experimental").
  let common = [];
  try { common = fs.readdirSync(path.join(install.root, 'steamapps/common')); } catch { common = []; }
  const folder = (display) => {
    const base = display.replace(/-\d+$/, '').replace(/^Proton Experimental$/, 'Proton - Experimental');
    return common.some((f) => f === base || f.startsWith(`${base} `));
  };
  const own = compatTools(path.join(install.root, 'appcache/appinfo.vdf'))
    .filter((t) => /^proton/.test(t.name) && !/^proton_(3|4|5|63|513)/.test(t.name))
    .map((t) => ({ ...t, installed: folder(t.display) }));
  const custom = [];
  const dir = path.join(install.root, 'compatibilitytools.d');
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch { entries = []; }
  for (const e of entries) {
    try {
      const tree = vdf.parse(fs.readFileSync(path.join(dir, e, 'compatibilitytool.vdf'), 'utf8'));
      const ct = vdf.get(tree, 'compatibilitytools', 'compat_tools') || {};
      for (const [name, v] of Object.entries(ct)) custom.push({ name, display: (v && v.display_name) || name, installed: true, custom: true });
    } catch { /* not a tool folder */ }
  }
  return [...custom.sort((a, b) => b.display.localeCompare(a.display, undefined, { numeric: true })), ...own];
}

/** Proton versions forced per game by the person (Steam's CompatToolMapping, priority 250). */
function forcedTools(install) {
  if (!install) return {};
  try {
    const tree = vdf.parse(fs.readFileSync(path.join(install.root, 'config/config.vdf'), 'utf8'));
    const map = vdf.get(tree, 'InstallConfigStore', 'Software', 'Valve', 'Steam', 'CompatToolMapping') || {};
    const out = {};
    for (const [appid, v] of Object.entries(map)) if (v && v.name && String(v.priority) === '250') out[appid] = v.name;
    return out;
  } catch { return {}; }
}

// ------------------------------------------------------------- launch options

/** Split a command line into words, keeping quoted parts together. */
function words(line) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(line || '')))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}
const quote = (w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `"${w.replace(/"/g, '\\"')}"`);

/**
 * Read launch options into Halcyon's settings and whatever else is there:
 * { gamemode, mangohud, gamescope: null | { w, h, fullscreen }, fps, before: '…', after: '…' }.
 */
function parse(line) {
  const all = words(line);
  const at = all.indexOf('%command%');
  const pre = at >= 0 ? all.slice(0, at) : [];
  const post = at >= 0 ? all.slice(at + 1) : all;
  const s = { gamemode: false, mangohud: false, gamescope: null, fps: 0, before: [], after: post };
  for (let i = 0; i < pre.length; i++) {
    const w = pre[i];
    const env = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(w);
    if (env && OWN_ENV.has(env[1])) {
      if (FPS_ENV.includes(env[1])) s.fps = Number(env[2]) || s.fps;
      if (env[1] === 'MANGOHUD_CONFIG') { const f = /fps_limit=(\d+)/.exec(env[2]); if (f) s.fps = Number(f[1]); }
      if (env[1] === 'MANGOHUD' && env[2] === '1') s.mangohud = true;
      continue;
    }
    if (/(^|\/)gamemoderun$/.test(w)) { s.gamemode = true; continue; }
    if (/(^|\/)mangohud$/.test(w)) { s.mangohud = true; continue; }
    if (/(^|\/)gamescope$/.test(w)) {
      const g = { w: 0, h: 0, fullscreen: false };
      let j = i + 1;
      for (; j < pre.length && pre[j] !== '--'; j++) {
        if (pre[j] === '-W' || pre[j] === '--output-width') g.w = Number(pre[++j]) || 0;
        else if (pre[j] === '-H' || pre[j] === '--output-height') g.h = Number(pre[++j]) || 0;
        else if (pre[j] === '-f' || pre[j] === '--fullscreen') g.fullscreen = true;
      }
      s.gamescope = g;
      i = j;   // past the "--"
      continue;
    }
    s.before.push(w);
  }
  return { ...s, before: s.before.map(quote).join(' '), after: s.after.map(quote).join(' ') };
}

/** Halcyon's settings and the rest back into one launch-options line ('' when there's nothing). */
function compose(s, paths = {}) {
  const pre = [];
  if (s.fps) { for (const k of FPS_ENV) pre.push(`${k}=${s.fps}`); if (s.mangohud) pre.push(`MANGOHUD_CONFIG=fps_limit=${s.fps}`); }
  if (s.before) pre.push(s.before);
  if (s.gamemode) pre.push(paths.gamemode || 'gamemoderun');
  if (s.mangohud) pre.push(paths.mangohud || 'mangohud');
  if (s.gamescope) {
    const g = s.gamescope;
    pre.push(paths.gamescope || 'gamescope');
    if (g.w && g.h) pre.push('-W', String(g.w), '-H', String(g.h));
    if (g.fullscreen) pre.push('-f');
    pre.push('--');
  }
  if (!pre.length && !s.after) return '';
  return [...pre, '%command%', s.after].filter(Boolean).join(' ');
}

/** The wrapper words to put in front of a command Halcyon starts itself, and its environment. */
function wrap(s, paths) {
  if (!s) return { prefix: [], env: {} };
  const prefix = [];
  const env = {};
  if (s.fps) { for (const k of FPS_ENV) env[k] = String(s.fps); if (s.mangohud) env.MANGOHUD_CONFIG = `fps_limit=${s.fps}`; }
  if (s.gamemode && paths.gamemode) prefix.push(paths.gamemode);
  if (s.mangohud && paths.mangohud) prefix.push(paths.mangohud);
  if (s.gamescope && paths.gamescope) {
    prefix.push(paths.gamescope);
    if (s.gamescope.w && s.gamescope.h) prefix.push('-W', String(s.gamescope.w), '-H', String(s.gamescope.h));
    if (s.gamescope.fullscreen) prefix.push('-f');
    prefix.push('--');
  }
  return { prefix, env };
}

module.exports = { tools, protonList, forcedTools, parse, compose, wrap, words, HOME };
