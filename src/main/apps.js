'use strict';
// Apps (the apps tab): programs installed on this computer, from their desktop entries
// (system, user and Flatpak). The person picks which ones show; Halcyon starts them like games
// (so the Guide can close them and Halcyon comes back when they exit). Icons come from the
// icon themes the desktop uses.
const fs = require('fs');
const path = require('path');
const { HOME, isDir } = require('./util');

function desktopDirs() {
  const data = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':');
  return [...new Set([path.join(HOME, '.local/share'), path.join(HOME, '.local/share/flatpak/exports/share'), '/var/lib/flatpak/exports/share', ...data])]
    .map((d) => path.join(d, 'applications')).filter(isDir);
}
function iconRoots() {
  const data = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':');
  return [...new Set([path.join(HOME, '.local/share'), path.join(HOME, '.local/share/flatpak/exports/share'), '/var/lib/flatpak/exports/share', ...data])]
    .map((d) => path.join(d, 'icons')).filter(isDir);
}

function parseDesktop(file) {
  const out = {};
  let inMain = false;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (/^\[.*\]$/.test(line.trim())) { inMain = line.trim() === '[Desktop Entry]'; continue; }
    if (!inMain) continue;
    const m = /^([A-Za-z0-9-]+)=(.*)$/.exec(line);
    if (m && !(m[1] in out)) out[m[1]] = m[2];
  }
  return out;
}

const iconCache = new Map();
/** An icon name from a desktop entry as a file: the biggest PNG, else an SVG, from the icon themes. */
function resolveIcon(name) {
  if (!name) return '';
  if (path.isAbsolute(name)) return fs.existsSync(name) ? name : '';
  if (iconCache.has(name)) return iconCache.get(name);
  let best = '';
  let bestSize = -1;
  for (const root of iconRoots()) {
    for (const theme of ['hicolor', 'Pop', 'Adwaita', 'breeze']) {
      const dir = path.join(root, theme);
      let sizes = [];
      try { sizes = fs.readdirSync(dir); } catch { continue; }
      for (const s of sizes) {
        const n = s === 'scalable' ? 1000 : parseInt(s, 10) || 0;
        for (const sub of ['apps', 'applications']) {
          for (const ext of ['.png', '.svg']) {
            const f = path.join(dir, s, sub, name + ext);
            if (n > bestSize && fs.existsSync(f)) { best = f; bestSize = n; }
          }
        }
      }
    }
  }
  if (!best) for (const ext of ['.png', '.svg']) { const f = path.join('/usr/share/pixmaps', name + ext); if (fs.existsSync(f)) { best = f; break; } }
  iconCache.set(name, best);
  return best;
}

const cleanExec = (exec) => exec.replace(/\s+%[fFuUdDnNickvm]/g, '').replace(/\s+--file-forwarding\b/g, '').replace(/\s*@@[a-z]?(?=\s|$)/g, '').replace(/\s+--\s*$/, '').replace(/\s+/g, ' ').trim();

/** Every app with a desktop entry: [{ id, name, comment, command, icon, categories }]. */
function installed() {
  const seen = new Set();
  const out = [];
  for (const dir of desktopDirs()) {
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.desktop')); } catch { continue; }
    for (const f of files) {
      if (seen.has(f)) continue;
      seen.add(f);
      let d;
      try { d = parseDesktop(path.join(dir, f)); } catch { continue; }
      if (d.Type !== 'Application' || d.NoDisplay === 'true' || d.Hidden === 'true' || !d.Exec || d.Terminal === 'true') continue;
      if (/^halcyon$/i.test(d.Name || '')) continue;
      out.push({
        id: f.replace(/\.desktop$/, ''), name: d.Name || f.replace(/\.desktop$/, ''), comment: d.Comment || '',
        command: cleanExec(d.Exec), icon: resolveIcon(d.Icon), categories: (d.Categories || '').split(';').filter(Boolean),
      });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

// Apps worth suggesting first, as on the console's apps page: video, music, streaming, chat, web.
const FAVOURED = /firefox|chrom|brave|vivaldi|discord|vesktop|spotify|moonlight|steamlink|chiaki|greenlight|vlc|mpv|kodi|plex|jellyfin|stremio|freetube|twitch|tidal|youtube|netflix|obs|heroic|lutris|bottles|itch/i;
const suggested = (list) => list.filter((a) => FAVOURED.test(`${a.id} ${a.name}`));

module.exports = { installed, suggested, resolveIcon };
