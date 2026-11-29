'use strict';
// Games from other launchers, so everything owned lives in one library:
//   Heroic   — Epic (Legendary), GOG and Amazon (Nile) games, from Heroic's own files.
//   Lutris   — its games database (pga.db).
//   itch.io  — the itch app's database (butler.db).
// Each launcher can be a normal install or a Flatpak. Games are started through their own
// launcher (its link or command), which keeps saves, Wine prefixes and cloud sync in its hands.
// Only installed games are listed; the stores' uninstalled games stay in their own apps.
const fs = require('fs');
const path = require('path');
const { HOME, isDir, mediaUrl } = require('./util');

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };

function sqlite(file) {
  if (!exists(file)) return null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    return new DatabaseSync(file, { readOnly: true });
  } catch { return null; }
}

/** A size as bytes, from a number or text such as "5.2 GB" (GOG writes it that way). */
function bytes(v) {
  if (typeof v === 'number') return v;
  const m = /([\d.]+)\s*([KMGT]?i?B)/i.exec(String(v || ''));
  if (!m) return Number(v) || 0;
  const unit = { B: 0, KB: 1, MB: 2, GB: 3, TB: 4 }[m[2].toUpperCase().replace('IB', 'B')] ?? 0;
  return Math.round(Number(m[1]) * 1024 ** unit);
}

const art = (cover = [], hero = [], header = []) => ({ cover: cover.filter(Boolean), hero: hero.filter(Boolean), logo: [], header: header.filter(Boolean), icon: [] });

// ------------------------------------------------------------------ Heroic

/** Heroic's config folders (normal install, Flatpak) that exist. */
function heroicHomes() {
  return [
    { dir: path.join(HOME, '.config/heroic'), flatpak: false },
    { dir: path.join(HOME, '.var/app/com.heroicgameslauncher.hgl/config/heroic'), flatpak: true },
  ].filter((h) => isDir(h.dir));
}

function heroicGames() {
  const out = [];
  for (const home of heroicHomes()) {
    const cache = path.join(home.dir, 'store_cache');
    // What each store's library says about a game (title, pictures), by its id.
    const meta = new Map();
    for (const [runner, file, key] of [['legendary', 'legendary_library.json', 'library'], ['gog', 'gog_library.json', 'games'], ['nile', 'nile_library.json', 'library']]) {
      const j = readJson(path.join(cache, file));
      for (const g of (j && (j[key] || j.games || j.library)) || []) if (g && g.app_name) meta.set(`${runner}:${g.app_name}`, g);
    }
    const add = (runner, appName, installPath, size) => {
      if (!appName) return;
      const m = meta.get(`${runner}:${appName}`) || {};
      if (m.is_dlc) return;
      out.push({
        id: `heroic:${runner}:${appName}`, source: 'heroic',
        platform: runner === 'legendary' ? 'Epic Games' : runner === 'gog' ? 'GOG' : 'Amazon Games',
        name: m.title || appName,
        art: art([m.art_square, m.art_cover], [m.art_background, m.art_cover], [m.art_cover]),
        sizeBytes: bytes(size), lastPlayed: 0, playtimeMin: 0, status: null, installed: true, download: null,
        detail: installPath || '',
        launch: { type: 'heroic', runner, appName, flatpak: home.flatpak },
      });
    };
    // Epic (Legendary): { appName: { app_name, title, install_path, install_size, is_dlc } }
    const legendary = readJson(path.join(home.dir, 'legendaryConfig/legendary/installed.json')) || {};
    for (const [appName, g] of Object.entries(legendary)) {
      if (g && !g.is_dlc) { if (g.title && !meta.has(`legendary:${appName}`)) meta.set(`legendary:${appName}`, { title: g.title }); add('legendary', appName, g.install_path, g.install_size); }
    }
    // GOG: { installed: [{ appName, install_path, install_size }] }
    const gog = readJson(path.join(home.dir, 'gog_store/installed.json'));
    for (const g of (gog && gog.installed) || []) add('gog', g.appName, g.install_path, g.install_size);
    // Amazon (Nile): [{ id, path, size }]
    const nile = readJson(path.join(home.dir, 'nile_config/nile/installed.json'));
    for (const g of Array.isArray(nile) ? nile : []) add('nile', g.id, g.path, g.size);
  }
  return out;
}

// ------------------------------------------------------------------ Lutris

function lutrisHomes() {
  return [
    { data: path.join(HOME, '.local/share/lutris'), cache: path.join(HOME, '.cache/lutris'), flatpak: false },
    { data: path.join(HOME, '.var/app/net.lutris.Lutris/data/lutris'), cache: path.join(HOME, '.var/app/net.lutris.Lutris/cache/lutris'), flatpak: true },
  ].filter((h) => exists(path.join(h.data, 'pga.db')));
}

function lutrisGames() {
  const out = [];
  for (const home of lutrisHomes()) {
    const db = sqlite(path.join(home.data, 'pga.db'));
    if (!db) continue;
    let rows = [];
    try { rows = db.prepare('SELECT id, name, slug, runner, platform, directory, playtime, lastplayed, service FROM games WHERE installed = 1').all(); } catch { rows = []; }
    db.close();
    for (const r of rows) {
      const pic = (dirs, ext = ['.jpg', '.png']) => {
        for (const d of dirs) for (const e of ext) { const f = path.join(d, `${r.slug}${e}`); if (exists(f)) return mediaUrl(f); }
        return null;
      };
      // Games Lutris installs from Steam are already in the library.
      if (r.runner === 'steam' || r.service === 'steam') continue;
      out.push({
        id: `lutris:${r.id}`, source: 'lutris',
        platform: r.platform ? `Lutris · ${r.platform}` : 'Lutris',
        name: r.name || r.slug,
        art: art([pic([path.join(home.data, 'coverart'), path.join(home.cache, 'coverart')])], [], [pic([path.join(home.data, 'banners'), path.join(home.cache, 'banners')])]),
        sizeBytes: 0, lastPlayed: Number(r.lastplayed) || 0, playtimeMin: Math.round((Number(r.playtime) || 0) * 60),
        status: null, installed: true, download: null, detail: r.directory || '',
        launch: { type: 'lutris', gameId: r.id, flatpak: home.flatpak },
      });
    }
  }
  return out;
}

// ------------------------------------------------------------------ itch.io

function itchHomes() {
  return [
    { dir: path.join(HOME, '.config/itch'), flatpak: false },
    { dir: path.join(HOME, '.var/app/io.itch.itch/config/itch'), flatpak: true },
  ].filter((h) => exists(path.join(h.dir, 'db/butler.db')));
}

function itchGames() {
  const out = [];
  for (const home of itchHomes()) {
    const db = sqlite(path.join(home.dir, 'db/butler.db'));
    if (!db) continue;
    let rows = [];
    try {
      rows = db.prepare(`SELECT caves.id AS cave, caves.installed_size AS size, caves.last_touched_at AS touched, caves.seconds_run AS seconds,
        caves.install_folder_name AS folder, install_locations.path AS root, games.title, games.cover_url, games.still_cover_url, games.classification
        FROM caves JOIN games ON games.id = caves.game_id LEFT JOIN install_locations ON install_locations.id = caves.install_location_id`).all();
    } catch { rows = []; }
    db.close();
    for (const r of rows) {
      if (r.classification && r.classification !== 'game') continue;
      out.push({
        id: `itch:${r.cave}`, source: 'itch', platform: 'itch.io', name: r.title || 'itch.io game',
        art: art([], [], [r.still_cover_url || r.cover_url]),
        sizeBytes: Number(r.size) || 0, lastPlayed: r.touched ? Math.floor(Date.parse(r.touched) / 1000) || 0 : 0,
        playtimeMin: Math.round((Number(r.seconds) || 0) / 60), status: null, installed: true, download: null,
        detail: r.root && r.folder ? path.join(r.root, r.folder) : '',
        launch: { type: 'itch', cave: r.cave, flatpak: home.flatpak },
      });
    }
  }
  return out;
}

// ------------------------------------------------------------------ NeoLauncher
// NeoLauncher (Minecraft Legacy Console Edition ports such as neoLegacy): its installed
// versions, started straight through Wine the way the launcher does it, so the launcher's
// window never shows.

function neoHomes() {
  return [
    { config: path.join(HOME, '.config/com.neolauncher.app/config.json'), data: path.join(HOME, '.local/share/com.neolauncher.app') },
  ].filter((h) => exists(h.config) || isDir(path.join(h.data, 'game')));
}

function neoGames() {
  const out = [];
  for (const home of neoHomes()) {
    const cfg = readJson(home.config) || {};
    const gameDir = cfg.installDir || path.join(home.data, 'game');
    const versionsDir = path.join(gameDir, 'versions');
    const dirs = [];
    try { for (const v of fs.readdirSync(versionsDir)) dirs.push(path.join(versionsDir, v)); } catch { /* none */ }
    for (const c of cfg.customInstalls || []) if (c && c.path) dirs.push(c.path);
    for (const dir of dirs) {
      const meta = readJson(path.join(dir, '.neolauncher.json')) || {};
      const exe = (meta.build && meta.build.executable) || 'Minecraft.Client.exe';
      if (!exists(path.join(dir, exe))) continue;
      const id = meta.id || path.basename(dir);
      out.push({
        id: `neo:${id}`, source: 'port', platform: 'PC port · NeoLauncher',
        name: id === 'neoLegacy' ? 'Minecraft Legacy (neoLegacy)' : `Minecraft Legacy (${id})`,
        gameTitle: 'Minecraft: Xbox 360 Edition',   // what SteamGridDB has its art under (Legacy Console Edition has none)
        art: art(), sizeBytes: 0, lastPlayed: 0, playtimeMin: 0, status: null, installed: true, download: null,
        detail: meta.releaseTag ? `${dir} · ${meta.releaseTag}` : dir,
        launch: {
          type: 'neolauncher', dir, exe, args: [...((meta.build && meta.build.args) || []), ...String(cfg.extraArgs || '').split(/\s+/).filter(Boolean)],
          wine: cfg.wineCommand || 'wine', prefix: path.join(gameDir, 'wineprefix'), gameDir, version: id,
          username: cfg.username || '', skinModel: cfg.skinModel || 'classic', skin: path.join(home.data, 'skin.png'),
        },
      });
    }
  }
  return out;
}

/** Every installed game from the other launchers, and which launchers were found. */
function scan() {
  const games = [];
  const found = [];
  for (const [name, fn, homes] of [['Heroic', heroicGames, heroicHomes], ['Lutris', lutrisGames, lutrisHomes], ['itch.io', itchGames, itchHomes], ['NeoLauncher', neoGames, neoHomes]]) {
    if (!homes().length) continue;
    found.push(name);
    try { games.push(...fn()); } catch { /* one launcher's files unreadable: skip it */ }
  }
  return { games, found };
}

/** The command that starts one of these games through its launcher. */
function command(launch) {
  if (launch.type === 'neolauncher') {
    // As NeoLauncher runs it: its Wine, its prefix, from the version's folder, with its settings.
    const words = String(launch.wine || 'wine').split(/\s+/).filter(Boolean);
    return {
      argv: [...words, launch.exe, ...(launch.args || [])],
      cwd: launch.dir,
      env: {
        WINEPREFIX: launch.prefix, NEOLAUNCHER_GAME_DIR: launch.gameDir, NEOLAUNCHER_VERSION: launch.version,
        NEOLAUNCHER_USERNAME: launch.username, NEOLAUNCHER_SKIN_PATH: exists(launch.skin) ? launch.skin : '', NEOLAUNCHER_SKIN_MODEL: launch.skinModel,
      },
    };
  }
  if (launch.type === 'heroic') {
    const url = `heroic://launch?appName=${encodeURIComponent(launch.appName)}&runner=${encodeURIComponent(launch.runner)}`;
    return launch.flatpak ? ['flatpak', 'run', 'com.heroicgameslauncher.hgl', '--no-gui', url] : ['xdg-open', url];
  }
  if (launch.type === 'lutris') {
    const url = `lutris:rungameid/${launch.gameId}`;
    return launch.flatpak ? ['flatpak', 'run', 'net.lutris.Lutris', url] : ['lutris', url];
  }
  if (launch.type === 'itch') {
    const url = `itch://caves/${launch.cave}/launch`;
    return launch.flatpak ? ['flatpak', 'run', 'io.itch.itch', url] : ['xdg-open', url];
  }
  return null;
}

module.exports = { scan, command, heroicGames, lutrisGames, itchGames, neoGames };
