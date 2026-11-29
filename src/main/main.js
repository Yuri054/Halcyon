'use strict';
const { app, BrowserWindow, ipcMain, protocol, net, Menu, shell, screen, powerSaveBlocker } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const { JsonStore, DEFAULTS } = require('./store');
const { Library } = require('./library');
const { Launcher } = require('./launcher');
const { YouTube } = require('./youtube');
const { Friends } = require('./steam/friends');
const files = require('./files');
const system = require('./system');
const installer = require('./emulators/install');
const scraper = require('./scraper');
const steam = require('./steam/steam');
const steamStore = require('./steam/store');
const steamClient = require('./steam/client');
const { PadWatch } = require('./padwatch');
const sounds = require('./sounds');
const diary = require('./log');
const monitorAudio = require('./monitorAudio');
const cosmicWindows = require('./cosmicWindows');
const { Jellyfin } = require('./media/jellyfin');
const { Achievements } = require('./steam/achievements');
const { Retro } = require('./retro');
const { AchievementToasts } = require('./achievementToasts');
const { IMAGE_EXT, VIDEO_EXT, expandHome, isDir } = require('./util');

const windowed = process.argv.includes('--windowed');

// Tests run against a throwaway config folder so they never touch the real one.
if (process.env.HALCYON_CONFIG_DIR) app.setPath('userData', process.env.HALCYON_CONFIG_DIR);
// Game icons taken out of Steam's desktop icons are kept here.
require('./steam/icons').setIconDir(path.join(app.getPath('userData'), 'icons'));

// Interface sounds must play for controller input too, which Chromium does not count as a user gesture.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  // Jellyfin images and streams, fetched here with the session token (which the page never sees).
  { scheme: 'jf', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

if (!app.requestSingleInstanceLock()) {
  console.log('Halcyon is already running — switching to the open window.');
  app.quit();
} else {
  let win = null;
  let store = null;
  let library = null;
  let launcher = null;
  let youtube = null;
  let friends = null;
  // "Which screen?" at start (Settings › Display): true until the person has picked.
  let askingScreen = false;
  let jellyfin = null;
  let achievements = null;
  let retro = null;
  let achievementToasts = null;
  let ready = Promise.resolve();

  const send = (channel, payload) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  };
  const pushLibrary = () => send('library:changed', library.snapshot());
  const notice = (message, opts = {}) => send('app:notice', { message, ...opts });
  let rescanning = false;
  let autoArt = null;   // set up with the IPC: fetch covers for newly found ports and added games
  let autoIcons = null; // likewise: icons for games without a sharp one of their own
  const rescan = async () => {
    rescanning = true;
    try { await library.scan(); } finally { rescanning = false; }
    pushLibrary();
    checkControllers();
    if (autoArt) autoArt();
    if (autoIcons) autoIcons();
  };

  // ---- Steam downloads: follow the manifests while Steam works on them
  function pollDownloads() {
    if (rescanning || !library) return;
    let verdict = 'none';
    try { verdict = library.applyManifests(steam.manifests(store.data.steam.extraRoots)); } catch { return; }
    if (verdict === 'changed') {
      send('steam:downloads', library.raw.steam.games.filter((g) => g.installed !== false).map((g) => ({ id: g.id, download: g.download })));
    } else if (verdict === 'rescan') {
      const busy = new Map(library.raw.steam.games.filter((g) => g.download).map((g) => [g.id, g.name]));
      rescan().then(() => {
        for (const [id, name] of busy) {
          const g = library.get(id);
          if (g && g.installed !== false && !g.download) notice(`${name} is ready to play`, { title: 'Download complete', iconName: 'download' });
        }
      }).catch(() => {});
    }
  }

  /** Refresh the owned-games list when a key is set and the last answer is old (or on demand). */
  async function refreshOwned({ force = false } = {}) {
    const cfg = store.data;
    if (!cfg.secrets.steamKey) return { ok: false };
    if (!force && Date.now() - (cfg.steamOwned.at || 0) < 6 * 3600 * 1000) return { ok: true, fresh: true };
    const result = await library.refreshOwned();
    if (result.ok) { pushLibrary(); checkControllers(); }
    return result;
  }

  // Controller-support lookups run in the background and only when the filter is in use.
  let checkingControllers = false;
  async function checkControllers({ announce = false } = {}) {
    if (checkingControllers || !store.data.settings.controllerOnly) return;
    if (process.env.HALCYON_DRY_RUN && !process.env.HALCYON_STEAM_STORE_URL) return;
    const pending = library.controllerPending().length;
    if (!pending) {
      if (announce) notice(hiddenSummary(), { title: 'Controller filter on', iconName: 'pad' });
      return;
    }
    checkingControllers = true;
    try {
      if (announce) notice(`Asking Steam about ${pending} game${pending === 1 ? '' : 's'}…`, { title: 'Checking controller support', iconName: 'pad' });
      // Steam allows roughly 200 store lookups per five minutes, so a big library is paced.
      const gapMs = pending > 150 ? 1600 : 220;
      let result = { rateLimited: false };
      while (library.controllerPending().length && store.data.settings.controllerOnly) {
        const before = library.controllerPending().length;
        result = await library.refreshControllerSupport(null, { limit: 40, gapMs });
        pushLibrary();
        if (result.rateLimited || library.controllerPending().length >= before) break;
      }
      if (result.rateLimited) notice('Steam asked us to slow down. The rest will be checked on the next rescan.', { title: 'Controller support', type: 'error' });
      else if (announce) notice(hiddenSummary(), { title: 'Controller filter on', iconName: 'pad' });
    } catch (err) {
      if (announce) notice(`Could not reach Steam: ${err.message}`, { title: 'Controller support', type: 'error' });
    } finally {
      checkingControllers = false;
    }
  }
  function hiddenSummary() {
    const n = library.snapshot().games.filter((g) => g.controller === 'none').length;
    return n ? `${n} game${n === 1 ? '' : 's'} without controller support ${n === 1 ? 'is' : 'are'} now hidden` : 'Every game here supports a controller';
  }

  // ---- in-game menu: Home button while a game has the screen
  // Desktops (Wayland ones especially) do not let a background window push itself in
  // front of a game, but a newly opened window is given focus. So the menu is a small
  // window of its own, opened on demand; closing it returns focus to the game.
  let gameMenu = null;   // the Guide window while it is on screen
  let spare = null;      // a loaded, hidden Guide window, so Home can show one instantly
  let lastSummon = 0;

  // ---- which monitor Halcyon uses (Settings › display › Monitor). Monitors are remembered by
  // the name the desktop gives them ("make - model - port"), which survives reboots and
  // rearranging; a monitor that is unplugged leaves Halcyon wherever the desktop puts it.
  function chosenDisplay() {
    const want = store.data.settings.monitor;
    if (!want) return null;
    const all = screen.getAllDisplays();
    const port = want.split(' - ').pop();
    return all.find((d) => d.label === want) || all.find((d) => d.label && d.label.split(' - ').pop() === port) || null;
  }
  /** Window bounds on the chosen monitor (centred, for a window that is not fullscreen). */
  function boundsOn(d, width = 1600, height = 900) {
    const b = d.workArea || d.bounds;
    const w = Math.min(width, b.width); const h = Math.min(height, b.height);
    return { x: b.x + Math.round((b.width - w) / 2), y: b.y + Math.round((b.height - h) / 2), width: w, height: h };
  }
  let moving = false;   // while a window is being carried to another monitor
  // The dashboard window's title, which is how the compositor finds it (a test copy can use
  // another one so it never moves the real Halcyon).
  const DASHBOARD_TITLE = process.env.HALCYON_WINDOW_TITLE || 'Halcyon';
  const GUIDE_TITLE = `${DASHBOARD_TITLE} Guide`;
  const YOUTUBE_TITLE = `${DASHBOARD_TITLE} YouTube`;
  const portOf = (label) => (label || '').split(' - ').pop();
  const displayByPort = (port) => screen.getAllDisplays().find((d) => portOf(d.label) === port) || null;
  /**
   * The monitor the dashboard is really on. Under Wayland an app can't see where its window is
   * (Electron only knows where it asked for it to go), so on COSMIC the compositor is asked.
   */
  async function dashboardDisplay() {
    if (!win || win.isDestroyed()) return null;
    if (cosmicWindows.available()) {
      const outs = await cosmicWindows.windowOutputs(DASHBOARD_TITLE);
      if (outs.length) return displayByPort(outs[0]);
    }
    return screen.getDisplayMatching(win.getBounds());
  }

  /**
   * Where sound goes while Halcyon is on this screen: an output id (see monitorAudio.allOutputs),
   * or null to leave the sound as it was. Chosen per screen in Settings › Audio (screenAudio);
   * a screen not chosen yet follows the older setting (a list of screens that get their own HDMI
   * sound), and otherwise a TV gets its own HDMI sound.
   */
  async function soundFor(label) {
    const chosen = (store.data.settings.screenAudio || {})[label];
    if (chosen === 'keep') return null;
    if (chosen) return chosen;
    const model = (label || '').split(' - ')[1];
    const out = model && (await monitorAudio.outputs()).find((o) => o.monitor.toLowerCase() === model.toLowerCase());
    if (!out) return null;
    const old = store.data.settings.monitorAudio;
    if (Array.isArray(old) ? old.includes(label) : monitorAudio.tvLike(out)) return `hdmi:${out.monitor}`;
    return null;
  }
  /** Sound follows the monitor the dashboard is on (and goes back when it leaves). */
  let audioTimer = null;
  function syncAudio(delay = 800) {
    clearTimeout(audioTimer);
    audioTimer = setTimeout(async () => {
      if (!win || win.isDestroyed() || moving) return;
      const d = await dashboardDisplay();
      const label = d?.label || '';
      const id = await soundFor(label);
      (id ? monitorAudio.useOutput(id) : monitorAudio.restore()).catch((err) => diary.log(`monitor audio: ${err.message}`));
    }, delay);
  }
  /** Move a window to the chosen monitor, coming out of fullscreen and going back in there. */
  async function placeOnMonitor(w) {
    const d = chosenDisplay();
    if (!w || w.isDestroyed()) return;
    if (!d) { syncAudio(); return; }
    // COSMIC: ask the compositor to move the window and fullscreen it on that output.
    if (cosmicWindows.available()) {
      if (moving) return;
      moving = true;
      const full = !windowed && store.data.settings.fullscreen;
      const r = await cosmicWindows.moveWindow(DASHBOARD_TITLE, portOf(d.label), { fullscreen: full });
      diary.log(`monitor: ${d.label} -> ${r.ok ? `on ${r.on.join(', ')}${r.fullscreen ? ', fullscreen' : ''}` : `not moved (${r.error})`}`);
      moving = false;
      if (r.ok) { syncAudio(); return; }
    }
    const on = screen.getDisplayMatching(w.getBounds());
    if (on && on.id === d.id) { syncAudio(); return; }
    diary.log(`monitor: moving the dashboard to ${d.label || d.id}`);
    const wasFull = w.isFullScreen();
    const go = () => {
      w.setBounds(boundsOn(d));
      if (wasFull || (!windowed && store.data.settings.fullscreen)) setTimeout(() => { if (!w.isDestroyed()) w.setFullScreen(true); moving = false; syncAudio(); }, 120);
      else { moving = false; syncAudio(); }
    };
    moving = true;
    if (wasFull) { w.once('leave-full-screen', () => setTimeout(go, 60)); w.setFullScreen(false); } else go();
  }

  function makeGuideWindow(waitForOpen) {
    const there = chosenDisplay();
    const w = new BrowserWindow({
      ...(there ? boundsOn(there) : {}),
      // Mapped at once, already dark: the desktop never shows while the page loads.
      show: !waitForOpen,
      fullscreen: true,
      frame: false,
      // Opaque: a see-through window over a fullscreen game is not composited above it on
      // some desktops (the game is scanned out directly). The page paints the game's own art.
      transparent: false,
      backgroundColor: '#05070a',
      skipTaskbar: true,
      title: GUIDE_TITLE,
      alwaysOnTop: true,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    w.loadFile(path.join(__dirname, '../renderer/gamemenu.html'), waitForOpen ? { query: { wait: '1' } } : undefined);
    w.webContents.once('did-finish-load', () => { w.loaded = true; });
    // A fixed title, so the window can be found on the desktop by it.
    w.on('page-title-updated', (e) => e.preventDefault());
    return w;
  }

  /**
   * COSMIC opens a new window on the screen the pointer is on, which after "Move to another
   * screen" isn't Halcyon's. Put the Guide on Halcyon's screen (fullscreen) as it opens.
   */
  async function placeGuide(w) {
    const d = chosenDisplay();
    if (!d || !cosmicWindows.available()) return;
    const port = portOf(d.label);
    for (let i = 0; i < 10 && !w.isDestroyed(); i++) {
      const on = await cosmicWindows.windowOutputs(GUIDE_TITLE);
      if (on.length) {
        if (on.length === 1 && on[0] === port) return;
        w.placing = true;
        const r = await cosmicWindows.moveWindow(GUIDE_TITLE, port, { fullscreen: true });
        diary.log(`guide-over-game: ${on.join(', ')} -> ${port}:`, r.ok ? 'moved' : r.error);
        setTimeout(() => { if (!w.isDestroyed()) { w.placing = false; w.focus(); } }, 150);
        return;
      }
      await new Promise((res) => setTimeout(res, 50));
    }
  }

  /** Keep a Guide window loaded and hidden while a game runs: shown on Home with no gap. */
  function prewarmGuide() {
    // Disabled: on COSMIC a window shown again later is not brought in front or focused, so
    // the Guide is always a newly opened window (those are). Kept for desktops where it helps.
    if (!process.env.HALCYON_GUIDE_SPARE) return;
    if (spare && !spare.isDestroyed()) return;
    if (store.data.settings.homeButtonGuide === false || !launcher.nowPlaying().length) return;
    spare = makeGuideWindow(true);
    spare.on('closed', function onClosed() { if (spare && spare.isDestroyed()) spare = null; });
    diary.log('guide-over-game: spare ready');
  }
  function dropSpare() {
    if (spare && !spare.isDestroyed()) spare.destroy();
    spare = null;
  }

  let guideClosedAt = 0;
  function closeGameMenu() {
    if (gameMenu) guideClosedAt = Date.now();
    if (gameMenu && !gameMenu.isDestroyed()) gameMenu.destroy();
    gameMenu = null;
    setTimeout(() => prewarmGuide(), 600);
  }

  function summonGameMenu(force = false) {
    if (gameMenu) return { ok: true, open: true };                   // its own Home handler closes it
    if (!force && win && !win.isDestroyed() && win.isFocused()) return { ok: true, alreadyFocused: true }; // the dashboard's guide covers this
    if (Date.now() - lastSummon < 700) return { ok: true };
    lastSummon = Date.now();

    const ready = spare && !spare.isDestroyed() && spare.loaded;
    const menu = ready ? spare : makeGuideWindow(false);
    if (ready) spare = null;
    gameMenu = menu;
    let shownAt = 0;
    const show = () => {
      if (menu.isDestroyed()) return;
      menu.show();
      menu.focus();
      shownAt = Date.now();
      if (ready) menu.webContents.send('guide:open');
      diary.log(`guide-over-game: shown (${ready ? 'ready' : 'fresh'}), focused =`, menu.isFocused());
    };
    if (ready) show(); else { shownAt = Date.now(); menu.focus(); diary.log('guide-over-game: opened (fresh)'); }
    placeGuide(menu).catch(() => {});
    // Never leave an unseen Guide holding Home: if it has not got the screen soon, drop it.
    setTimeout(() => {
      if (!menu.isDestroyed() && gameMenu === menu && !menu.isFocused() && !menu.placing) { diary.log('guide-over-game: never got the screen, closing'); closeGameMenu(); }
    }, 1500);
    menu.on('focus', () => diary.log('guide-over-game: focus'));
    // If the game takes the screen back, close the Guide straight away: left open behind a
    // game it would keep the focus, and the game would stop taking input.
    menu.on('blur', () => {
      diary.log('guide-over-game: blur after', Date.now() - shownAt, 'ms');
      setTimeout(() => { if (!menu.isDestroyed() && !menu.isFocused() && !menu.placing && gameMenu === menu) { diary.log('guide-over-game: lost the screen, closing'); closeGameMenu(); } }, 400);
    });
    menu.on('closed', () => { diary.log('guide-over-game: closed'); if (gameMenu === menu) { gameMenu = null; guideClosedAt = Date.now(); } });
    if (process.env.HALCYON_DEV_MENU_SCRIPT) require('./devscript').run(menu, process.env.HALCYON_DEV_MENU_SCRIPT);
    return { ok: true, opened: true, ready };
  }
  const padWatch = new PadWatch({
    // Steam can switch "Guide button focuses Steam" back on when a controller connects.
    onConnect: () => setTimeout(() => claimHomeButton().catch(() => {}), 2500),
    onPress: () => {
      // The Guide is up: this press is for closing it, which the Guide does itself. Do not
      // open another one a moment later.
      if (gameMenu || Date.now() - guideClosedAt < 900) { diary.log('home button (controller): guide is up, it closes itself'); return; }
      // In a Steam game, Steam's own overlay answers Home too and takes the screen a moment
      // later; opening after it puts Halcyon's Guide on top instead of under it.
      const steamGame = launcher.nowPlaying().some((p) => !p.quittable);
      // Steam acts on Home when it is released; tell it straight away to keep its overlay shut.
      if (steamGame) steamClient.blockOverlayFor(2500).catch(() => {});
      const delay = steamGame ? 350 : 0;
      diary.log('home button (controller):', { steamGame, delay });
      setTimeout(() => { if (Date.now() - guideClosedAt < 900) return; diary.log('summon:', summonGameMenu()); }, delay);
      if (steamGame) setTimeout(() => steamClient.launchHookStatus().then((st) => diary.log('steam overlay watch:', st)).catch(() => {}), 2500);
    },
    onHold: () => {
      if (!launcher.nowPlaying().some((p) => p.quittable)) return;
      launcher.quit().then((result) => {
        if (result.ok) closeGameMenu();
      });
    },
  });
  /**
   * With "Home button opens the Guide" on, the controller's Home button is watched the whole
   * time Halcyon runs, so the Guide comes up over any game (Steam's too) or the desktop.
   * While Halcyon itself is in front, the dashboard reads the button the normal way.
   */
  function syncPadWatch() {
    if (store.data.settings.homeButtonGuide !== false && !process.env.HALCYON_DRY_RUN) padWatch.start(); else padWatch.stop();
  }

  // ---- keep Steam off the Home button while Halcyon runs
  // Steam's "Guide button focuses Steam" pulls Steam to the front on Home. Halcyon turns it
  // off while it runs (through Steam's own settings, so download controls must be on) and
  // turns it back on when it quits.
  // Each change is tracked on its own, so Halcyon only ever hands back what it took.
  let claiming = null;
  /** One check at a time (the 15 s check and a controller connecting can coincide). */
  function claimHomeButton() {
    if (!claiming) claiming = claimHomeButtonNow().finally(() => { claiming = null; });
    return claiming;
  }
  async function claimHomeButtonNow() {
    const d = store.data;
    const want = d.settings.homeButtonGuide !== false;
    if (process.env.HALCYON_DRY_RUN && !process.env.HALCYON_STEAM_CEF_PORT) return { ok: true, dryRun: true };
    let result = { ok: true, unchanged: true };
    // Steam's own setting as it is now (Steam turns it back on now and then, e.g. when a
    // controller reconnects), rather than what Halcyon last set.
    const now = await steamClient.guideFocusesSteam();
    if (want && (now === true || (now === null && !d.steamGuideFocusOff))) {
      result = await steamClient.setGuideFocusesSteam(false);
      if (result.ok) {
        if (now === true && d.steamGuideFocusOff) diary.log('home button: Steam had turned “Guide button focuses Steam” back on; turned it off again');
        d.steamGuideFocusOff = true;
      }
    } else if (want && now === false) {
      d.steamGuideFocusOff = true;
    } else if (!want && d.steamGuideFocusOff) {
      // "Home button opens the Guide" turned off in Halcyon: Steam gets its button back.
      result = await steamClient.setGuideFocusesSteam(true);
      if (result.ok) d.steamGuideFocusOff = false;
    }
    // Steam's in-game overlay must stay on: Steam Input delivers the controller to Steam games
    // through it. (An earlier version turned it off; turn it back on if so.)
    if (d.steamOverlayOff) {
      const back = await steamClient.setInGameOverlay(true);
      if (back.ok) d.steamOverlayOff = false;
    }
    store.save();
    return result;
  }
  async function releaseHomeButton() {
    if (!store) return;
    const d = store.data;
    // "Guide button focuses Steam" stays off when Halcyon closes: turning it back on here would
    // undo the person's own choice in Steam. (Turning off "Home button opens the Guide" in
    // Halcyon's settings is what hands it back.)
    if (d.steamOverlayOff && (await steamClient.setInGameOverlay(true)).ok) d.steamOverlayOff = false;
    store.flush();
  }

  // ---- a starting game opens on Halcyon's screen. COSMIC puts new windows on the screen the
  // pointer is on, which isn't Halcyon's after Halcyon has been moved (until you click there),
  // so for a while after a launch every new window is brought over to Halcyon's screen.
  let following = null;
  // The windows that opened for the game Halcyon started (their COSMIC identifiers), so the
  // Guide's "Move to another screen" can bring the game along.
  const gameWindows = new Set();
  function stopFollowing() { if (following) { following.stop(); following = null; } }
  async function followGameToHalcyon(id) {
    stopFollowing();
    gameWindows.clear();
    if (!cosmicWindows.available() || process.env.HALCYON_DRY_RUN) return;
    // The chosen monitor (Halcyon may still be on its way there); otherwise wherever it is.
    const d = chosenDisplay() || await dashboardDisplay().catch(() => null);
    const port = d && portOf(d.label);
    if (!port) return;
    const steamApp = /^steam:\d+$/.test(String(id)) ? `steam_app_${String(id).slice(6)}` : '';
    following = await cosmicWindows.followNewWindows(port, {
      // Long enough for Steam's shader processing and slow first starts.
      ms: 240000,
      skipTitles: [DASHBOARD_TITLE, 'Halcyon game menu', GUIDE_TITLE, YOUTUBE_TITLE],
      onMove: (m) => diary.log(`game window "${m.title}" moved from ${m.from.join(', ') || '?'} to ${m.to}${m.why === 'went back' ? ' again (it went back)' : ''}${m.ok ? '' : ' (not confirmed)'}`),
      onNew: (w) => { if (w.identifier) gameWindows.add(w.identifier); },
      // Give the game (not Steam's own windows) the keyboard and controller.
      focusIf: (w) => (steamApp ? w.appId === steamApp : !/^(steam|steamwebhelper)$/i.test(w.appId || '')),
      // Steam's own windows that pop up as a game starts. Sign-in and anything else (an error,
      // a cloud-save question) still come over so they can be answered.
      hideIf: (w) => /^(steam|steamwebhelper)$/i.test(w.appId || '') && /^(Steam|Special Offers|Launching\.*|Friends List|What's New|Steam Big Picture Mode)$/i.test((w.title || '').replace('…', '...')),
      log: (line) => diary.log(line),
    });
    diary.log(`launch ${id}: new windows follow Halcyon to ${port}`);
  }

  /**
   * Move Halcyon to another monitor (and make it the chosen one), bringing the running game's
   * windows along: the ones that opened when Halcyon started it, and any Steam game window
   * (COSMIC names those steam_app_<id>).
   */
  /** Which windows belong to the running game: those it opened, and Steam games' windows. */
  function isGameWindow(w) {
    const steamIds = launcher.nowPlaying().map((p) => String(p.id)).filter((id) => /^steam:\d+$/.test(id)).map((id) => `steam_app_${id.slice(6)}`);
    return gameWindows.has(w.identifier) || steamIds.includes(w.appId) || /^steam_app_\d+$/.test(w.appId) || (Boolean(youtube && youtube.open) && w.title === YOUTUBE_TITLE);
  }

  /**
   * Hand the screen back to the game. Closing the Guide lets the desktop pick what comes to
   * the front, and that can be Halcyon (fullscreen on the same screen), hiding the game.
   */
  async function focusGame(delay = 120) {
    if (!launcher.nowPlaying().length || !cosmicWindows.available()) return '';
    await new Promise((r) => setTimeout(r, delay));
    const t = await cosmicWindows.activateWindow(isGameWindow).catch(() => '');
    diary.log('resume: brought to front:', t || 'nothing found');
    return t;
  }

  /**
   * A video file, answering the byte ranges a video element asks for (it won't play without
   * them): 206 with the asked-for slice, or the whole file.
   */
  function videoResponse(file, range) {
    const fs = require('fs');
    const { Readable } = require('stream');
    let size;
    try { size = fs.statSync(file).size; } catch { return new Response('Not found', { status: 404 }); }
    const type = { '.webm': 'video/webm', '.mp4': 'video/mp4', '.mkv': 'video/x-matroska', '.mov': 'video/quicktime', '.ogv': 'video/ogg' }[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const m = /^bytes=(\d*)-(\d*)$/.exec(range || '');
    if (!m) {
      return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' } });
    }
    let start = m[1] === '' ? size - Number(m[2]) : Number(m[1]);
    let end = m[1] !== '' && m[2] !== '' ? Number(m[2]) : size - 1;
    start = Math.max(0, start);
    end = Math.min(size - 1, end);
    if (start > end) return new Response('', { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), {
      status: 206,
      headers: { 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes' },
    });
  }

  // ---- boot intros: videos the person added, kept in <config>/boot
  const bootDir = () => path.join(app.getPath('userData'), 'boot');
  function bootVideos() {
    try {
      return require('fs').readdirSync(bootDir()).filter((f) => VIDEO_EXT.has(path.extname(f).toLowerCase())).sort()
        .map((f) => ({ id: f, name: path.basename(f, path.extname(f)).replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\bSteamos\b/g, 'SteamOS'), url: `media://local/${encodeURIComponent(path.join(bootDir(), f))}` }));
    } catch { return []; }
  }

  async function moveToScreen(label) {
    const d = screen.getAllDisplays().find((x) => x.label === label);
    if (!d) return { ok: false, error: 'That screen isn’t connected.' };
    const port = portOf(d.label);
    const anyGame = launcher.nowPlaying().length > 0;
    store.data.settings.monitor = label;
    store.save();
    pushLibrary();
    // Halcyon first, then the game, so the game ends up in front on the new screen.
    if (win) await placeOnMonitor(win);
    let moved = [];
    if (anyGame && cosmicWindows.available()) {
      moved = await cosmicWindows.moveWindows(isGameWindow, port);
      diary.log('move to screen: game windows', JSON.stringify(moved));
    }
    return { ok: true, game: moved.length, gameMoved: moved.filter((m) => m.ok).length };
  }

  // ---- the Guide (in its own window over a game) asks the dashboard to take over
  let pendingNav = null;
  async function showDashboard(nav) {
    closeGameMenu();
    if (!win || win.isDestroyed()) return { ok: false };
    const how = process.env.HALCYON_DEV_SCRIPT ? 'focused' : await bringToFront({ force: false });
    if (how === 'reopened') pendingNav = nav;      // the new window asks for it once it is up
    else send('dashboard:navigate', nav);
    return { ok: true };
  }

  function registerIpc() {
    const handle = (channel, fn) => ipcMain.handle(channel, async (_e, ...args) => {
      try {
        return await fn(...args);
      } catch (err) {
        console.error(`[ipc] ${channel}:`, err);
        return { ok: false, error: err.message };
      }
    });
    const cfg = () => store.data;

    handle('library:get', async () => { await ready; return library.snapshot(); });
    handle('library:rescan', async () => { await rescan(); refreshOwned({ force: true }).catch(() => {}); return { ok: true }; });

    handle('game:launch', async (id) => {
      diary.log('launch:', id);
      await followGameToHalcyon(id);
      const result = await launcher.launch(id);
      if (!result.ok) stopFollowing();
      diary.log('launch result:', result);
      if (result.ok) {
        pushLibrary();
      }
      return result;
    });
    handle('game:summon', (force) => summonGameMenu(Boolean(force) && Boolean(process.env.HALCYON_DEV_SCRIPT)));
    handle('game:quit', (id) => launcher.quit(id));
    handle('dashboard:show', (nav) => showDashboard(nav || {}));
    handle('app:pendingNav', () => { const nav = pendingNav; pendingNav = null; return nav; });
    handle('home:status', async () => ({ ok: true, enabled: cfg().settings.homeButtonGuide !== false, steamReleased: cfg().steamGuideFocusOff, watching: padWatch.listening, steamConnected: steamClient.enabled(steam.findInstalls(cfg().steam.extraRoots)) && (await steamClient.downloads()).ok }));
    handle('game:resume', () => {
      // From the in-game menu: closing that window hands focus straight back to the game.
      if (gameMenu) { closeGameMenu(); focusGame(); return { ok: true }; }
      // From the dashboard: bring the game in front, with Halcyon staying fullscreen behind it,
      // so the desktop never shows when the game closes. Minimizing is the fallback.
      if (!win || !launcher.nowPlaying().length || process.env.HALCYON_DRY_RUN) return { ok: true };
      return focusGame(0).then((t) => { if (!t && win && !win.isDestroyed()) win.minimize(); return { ok: true }; });
    });
    handle('game:patch', (id, patch) => { library.patchGame(id, patch); pushLibrary(); return { ok: true }; });

    handle('custom:save', (game) => { const id = library.saveCustom(game); pushLibrary(); return { ok: true, id }; });
    handle('custom:remove', (id) => { library.deleteCustom(id); pushLibrary(); return { ok: true }; });

    handle('collections:create', (name) => { const id = library.createCollection(name); pushLibrary(); return { ok: true, id }; });
    handle('collections:rename', (id, name) => { library.renameCollection(id, name); pushLibrary(); return { ok: true }; });
    handle('collections:remove', (id) => { library.deleteCollection(id); pushLibrary(); return { ok: true }; });

    handle('emulators:configure', async (id, patch) => {
      const next = { ...(cfg().emulators[id] || {}), ...patch };
      if (!next.path && !next.args) delete cfg().emulators[id]; else cfg().emulators[id] = next;
      store.save();
      await rescan();
      return { ok: true };
    });
    handle('systems:configure', async (id, patch) => {
      const cur = cfg().systems[id] || { emulator: '', romDirs: [], core: '' };
      cfg().systems[id] = { ...cur, ...patch };
      store.save();
      await rescan();
      return { ok: true };
    });
    handle('emulators:open', (id) => launcher.openEmulator(id));
    handle('emulators:plan', (id) => installer.plan(id));
    handle('emulators:install', async (id, method) => {
      const result = await installer.install(id, method, cfg().installed[id], (p) => send('install:progress', { id, ...p }));
      if (result.ok) {
        if (result.method === 'github') cfg().installed[id] = { file: result.file, tag: result.tag, repo: result.repo };
        store.save();
        await rescan();
      }
      return result;
    });
    handle('emulators:cancelInstall', (id) => installer.cancel(id));
    handle('emulators:openPage', async (id) => {
      const e = library.raw.emu.emulators.find((x) => x.id === id);
      if (!e || !e.page) return { ok: false, error: 'This emulator has no project page on record.' };
      await shell.openExternal(e.page);
      return { ok: true };
    });

    handle('scraper:setKey', async (key) => {
      const clean = String(key || '').trim();
      if (clean) {
        const check = await scraper.testKey(clean);
        if (!check.ok) return check;
      }
      cfg().secrets.sgdbKey = clean;
      store.save();
      pushLibrary();
      return { ok: true };
    });
    let scraping = false;
    // New PC ports and hand-added games get SteamGridDB art by themselves (once each).
    autoArt = async () => {
      const key = cfg().secrets.sgdbKey;
      if (!key || scraping) return;
      const tried = cfg().artTried || (cfg().artTried = []);
      // (Heroic and itch.io give web links for art that the page can't load, so they're fetched here too.)
      const want = library.missingArt().filter((g) => ['port', 'custom', 'heroic', 'lutris', 'itch'].includes(g.source) && g.installed !== false && !tried.includes(g.id));
      if (!want.length) return;
      tried.push(...want.map((g) => g.id));
      store.save();
      scraping = true;
      try {
        const overrides = cfg().games;
        await scraper.scrapeMany(key, want.map((g) => ({ id: g.id, source: g.source, appid: null, name: (overrides[g.id] && overrides[g.id].name) || g.gameTitle || g.name })), path.join(app.getPath('userData'), 'art'), {
          onResult: (game, art) => { library.setScraped(game.id, art); pushLibrary(); },
        });
        diary.log('auto art for', want.map((g) => g.name).join(', '));
      } catch (err) { diary.log('auto art failed:', err.message); } finally { scraping = false; }
    };
    // Icons: installed games without a sharp one of their own (anything but a Steam game with its
    // desktop icon) get one from SteamGridDB, once each, a few seconds apart, in the background.
    let iconing = false;
    autoIcons = async () => {
      const key = cfg().secrets.sgdbKey;
      if (iconing) return;
      const tried = cfg().iconTried || (cfg().iconTried = []);
      const snap = library.snapshot();
      // Games with no icon at all first (ports, emulated, hand-added), then Steam's small-icon ones.
      const want = snap.games.filter((g) => g.installed && !g.hidden && !tried.includes(g.id)
        && !(g.source === 'steam' && /\.png$/i.test(g.art.icon?.[0] || '')) && !(cfg().scraped[g.id] || {}).icon)
        .sort((a, b) => (a.source === 'steam') - (b.source === 'steam'));
      if (!want.length) return;
      iconing = true;
      let found = 0;
      try {
        for (const g of want) {
          tried.push(g.id);
          const o = cfg().games[g.id] || {};
          try {
            const game = { id: g.id, source: g.source, appid: g.source === 'steam' ? g.id.slice(6) : null, name: o.name || g.gameTitle || g.name };
            const artDir = path.join(app.getPath('userData'), 'art');
            // An icon link from the game's source (a port's own icon) is fetched and kept here.
            const link = g.source !== 'steam' && /^https:\/\//.test(g.art.icon?.[0] || '') ? g.art.icon[0] : null;
            if (!link && !key) continue;
            const file = link ? await scraper.saveIcon(link, game, artDir).catch(() => null) || (key ? await scraper.scrapeIcon(key, game, artDir) : null)
              : await scraper.scrapeIcon(key, game, artDir);
            if (file) { library.setScraped(g.id, { icon: file }); found++; }
          } catch (err) { if (err.fatal) break; }
          await new Promise((r) => setTimeout(r, 250));
        }
      } finally {
        iconing = false;
        store.save();
        if (found) pushLibrary();
        diary.log('icons from SteamGridDB:', found, 'of', want.length);
      }
    };
    // "Add a game": installed apps that call themselves games, not already in the library.
    handle('achievements:game', (appid, opts) => achievements.game(appid, opts || {}));
    handle('achievements:totals', () => ({ ok: true, ...achievements.totals() }));
    // A sample notification (Settings › system › Achievement notifications › Try it).
    handle('achievements:testToast', () => { achievementToasts.show({ name: 'Timber!!', points: 7, icon: 'https://cdn.akamai.steamstatic.com/steamcommunity/public/images/apps/105600/0fbb33098c9da39d1d4771d8209afface9c46e81.jpg', rare: false }); return { ok: true }; });
    handle('retro:status', () => ({ ok: true, ...retro.status() }));
    handle('retro:signIn', (user, key) => retro.signIn(user, key));
    handle('retro:signOut', () => retro.signOut());
    handle('retro:sync', () => retro.sync());
    handle('retro:game', (id, opts) => retro.game(id, opts || {}));
    handle('apps:openQuiver', async () => {
      const home = require('./ports').quiverHomes()[0] || path.join(require('os').homedir(), 'AppImages');
      const fs = require('fs');
      const exe = (() => { try { return fs.readdirSync(home).filter((f) => /^quiver.*\.appimage$/i.test(f)).map((f) => path.join(home, f))[0]; } catch { return null; } })();
      if (!exe) return { ok: false, error: 'Quiver Launcher wasn’t found (looked in ~/AppImages).' };
      if (process.env.HALCYON_DRY_RUN) { console.log('[dry-run] would open', exe); return { ok: true }; }
      require('child_process').spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
      return { ok: true };
    });
    handle('apps:games', () => {
      const snap = library.snapshot();
      const known = snap.games.filter((g) => g.source === 'custom').map((g) => g.detail).filter(Boolean);
      const names = (library.raw.ports || []).flatMap((p) => [p.name, (p.platform || '').split(' · ')[0]]);
      return require('./ports').gameApps(known, names);
    });
    // Choosing artwork by hand: what SteamGridDB has for a game, and saving the one picked.
    handle('scraper:candidates', async (id, kind, sgdbId) => {
      const key = cfg().secrets.sgdbKey;
      if (!key) return { ok: false, error: 'Add your SteamGridDB API key under Settings first.' };
      const g = library.get(id);
      if (!g) return { ok: false, error: 'Unknown game.' };
      const o = cfg().games[id] || {};
      try {
        const r = await scraper.candidates(key, { id, source: g.source, appid: g.source === 'steam' ? id.slice(6) : null, name: o.name || g.gameTitle || g.name }, kind, sgdbId || null);
        return { ok: true, ...r };
      } catch (err) { return { ok: false, error: err.message }; }
    });
    handle('scraper:choose', async (id, kind, url) => {
      const g = library.get(id);
      if (!g) return { ok: false, error: 'Unknown game.' };
      try {
        const artDir = path.join(app.getPath('userData'), 'art');
        const file = await scraper.saveChoice(url, { id }, kind, artDir);
        if (kind === 'icon') {
          // A picked icon wins over every other source (Steam's own included): kept as the game's.
          const old = (cfg().games[id] || {}).icon;
          library.patchGame(id, { icon: file });
          if (old && old !== file && old.startsWith(artDir)) require('fs').promises.rm(old, { force: true }).catch(() => {});
          pushLibrary();
          return { ok: true, file };
        }
        const field = kind === 'cover' ? 'cover' : 'background';
        const old = (cfg().scraped[id] || {})[field];
        library.setScraped(id, { [field]: file });
        // The picture picked here wins over one set by hand before.
        if (cfg().games[id] && cfg().games[id][field]) delete cfg().games[id][field];
        store.save();
        if (old && old !== file && old.startsWith(artDir)) require('fs').promises.rm(old, { force: true }).catch(() => {});
        pushLibrary();
        return { ok: true, file };
      } catch (err) { return { ok: false, error: err.message }; }
    });
    handle('scraper:run', async (ids) => {
      const key = cfg().secrets.sgdbKey;
      if (!key) return { ok: false, error: 'Add your SteamGridDB API key under Settings first.' };
      if (scraping) return { ok: false, error: 'Artwork is already being fetched.' };
      const picked = Array.isArray(ids) ? ids.map((id) => library.get(id)).filter(Boolean) : library.missingArt();
      const overrides = cfg().games;
      const games = picked.map((g) => ({ id: g.id, source: g.source, appid: g.source === 'steam' ? g.id.slice(6) : null, name: (overrides[g.id] && overrides[g.id].name) || g.gameTitle || g.name }));
      if (!games.length) return { ok: true, found: 0, tried: 0 };
      scraping = true;
      try {
        return await scraper.scrapeMany(key, games, path.join(app.getPath('userData'), 'art'), {
          onResult: (game, art) => { library.setScraped(game.id, art); pushLibrary(); },
          onProgress: (done, total) => send('scrape:progress', { done, total }),
        });
      } finally {
        scraping = false;
      }
    });
    handle('roms:addRoot', async (dir) => {
      const root = expandHome(dir);
      if (!isDir(root)) return { ok: false, error: 'That folder does not exist.' };
      if (!cfg().romRoots.includes(root)) cfg().romRoots.push(root);
      store.save();
      await rescan();
      return { ok: true };
    });
    handle('roms:removeRoot', async (dir) => {
      cfg().romRoots = cfg().romRoots.filter((r) => r !== dir);
      store.save();
      await rescan();
      return { ok: true };
    });

    handle('steam:open', () => launcher.openSteam());
    handle('steam:action', (action, appid) => launcher.steamAction(action, appid));
    handle('steam:leaveBigPicture', () => launcher.leaveBigPicture());
    // Installing from Halcyon: Steam's library folders, then the install itself (no Steam dialog).
    handle('steam:installFolders', async () => {
      if (!steamClient.enabled(steam.findInstalls(cfg().steam.extraRoots))) return { ok: false, error: 'Download controls are off.' };
      return steamClient.installFolders();
    });
    handle('steam:install', async (appid, folderIndex) => {
      if (process.env.HALCYON_DRY_RUN && !process.env.HALCYON_REAL_STEAM) { console.log('[dry-run] would install', appid, 'to folder', folderIndex); return { ok: true, started: true, dryRun: true }; }
      const r = await steamClient.installApp(appid, folderIndex, { cancel: Boolean(process.env.HALCYON_INSTALL_CHECK_ONLY) });
      diary.log('install', appid, 'folder', folderIndex, '->', JSON.stringify(r));
      if (r.ok && r.started) setTimeout(() => rescan().catch(() => {}), 5000);
      return r;
    });
    handle('steam:uninstall', async (appid) => {
      const r = await launcher.uninstallSteamGame(appid);
      // Steam removes the files and the manifest; pick that up when it's done.
      if (r.ok) for (const ms of [4000, 12000, 30000]) setTimeout(() => rescan().catch(() => {}), ms);
      return r;
    });
    // Per-game Linux settings: Steam games through Steam (launch options, Steam Play tool),
    // other games kept by Halcyon and applied when it starts them.
    const linuxopts = require('./linuxopts');
    handle('linux:get', async (id) => {
      const g = library.get(String(id || ''));
      if (!g) return { ok: false, error: 'Unknown game.' };
      const install = (library.raw.steam.installs || [])[0] || null;
      const t = await linuxopts.tools(install);
      if (g.source === 'steam') {
        const appid = g.id.slice(6);
        if (!steamClient.enabled(library.raw.steam.installs || [])) return { ok: false, needsControls: true, error: 'Changing a Steam game’s settings needs Steam’s controls (Settings › Steam).' };
        const r = await steamClient.appLinux(appid);
        if (!r.ok) return { ok: false, error: r.offline ? 'Steam isn’t answering. Is it running?' : r.error };
        const forced = linuxopts.forcedTools(install)[appid] || null;
        return { ok: true, kind: 'steam', settings: linuxopts.parse(r.launchOptions), launchOptions: r.launchOptions,
          tool: forced, toolNow: r.toolName, protons: linuxopts.protonList(install), available: t.steam };
      }
      const own = (cfg().games[g.id] || {}).linux || {};
      return { ok: true, kind: 'halcyon', settings: { gamemode: false, mangohud: false, gamescope: null, fps: 0, before: '', after: '', ...own }, available: t.host };
    });
    handle('linux:set', async (id, patch) => {
      const g = library.get(String(id || ''));
      if (!g) return { ok: false, error: 'Unknown game.' };
      const install = (library.raw.steam.installs || [])[0] || null;
      if (g.source === 'steam') {
        const appid = g.id.slice(6);
        const t = await linuxopts.tools(install);
        const out = {};
        if (patch && patch.settings) out.launchOptions = linuxopts.compose(patch.settings, t.steam);
        if (patch && typeof patch.tool === 'string') out.tool = patch.tool;
        if (process.env.HALCYON_DRY_RUN) { console.log('[dry-run] would set Steam', appid, JSON.stringify(out)); return { ok: true, dryRun: true, ...out }; }
        const r = await steamClient.setAppLinux(appid, out);
        return r.ok ? { ok: true, ...out } : { ok: false, error: r.error };
      }
      library.patchGame(g.id, { linux: patch && patch.settings ? { gamemode: Boolean(patch.settings.gamemode), mangohud: Boolean(patch.settings.mangohud), gamescope: patch.settings.gamescope || null, fps: Number(patch.settings.fps) || 0 } : null });
      return { ok: true };
    });
    // The apps tab: installed programs (desktop entries) the person has put there.
    const appsList = require('./apps');
    handle('apps:installed', () => {
      const list = appsList.installed();
      const on = new Set((cfg().apps || []).map((a) => a.id));
      const mark = (a) => ({ ...a, id: `app:${a.id}`, added: on.has(`app:${a.id}`) });
      return { ok: true, suggested: appsList.suggested(list).map(mark), all: list.map(mark) };
    });
    handle('apps:add', (desktopId) => {
      const found = appsList.installed().find((a) => `app:${a.id}` === desktopId);
      if (!found) return { ok: false, error: 'That app isn’t installed any more.' };
      const list = cfg().apps || (cfg().apps = []);
      if (!list.some((a) => a.id === desktopId)) list.push({ id: desktopId, name: found.name, command: found.command, icon: found.icon });
      store.save();
      library.snapshot();
      pushLibrary();
      return { ok: true };
    });
    handle('apps:remove', (id) => {
      cfg().apps = (cfg().apps || []).filter((a) => a.id !== id);
      store.save();
      pushLibrary();
      return { ok: true };
    });
    handle('apps:move', (id, to) => {
      const list = cfg().apps || [];
      const at = list.findIndex((a) => a.id === id);
      if (at < 0) return { ok: false };
      const [a] = list.splice(at, 1);
      list.splice(Math.max(0, Math.min(list.length, Number(to) || 0)), 0, a);
      store.save();
      pushLibrary();
      return { ok: true };
    });
    // Bluetooth controllers: what's known, looking for new ones, pairing them properly.
    const bluetooth = require('./bluetooth');
    handle('bt:status', () => bluetooth.status());
    handle('bt:scan', (seconds) => bluetooth.startScan(Number(seconds) || 60));
    handle('bt:stopScan', () => bluetooth.stopScan());
    handle('bt:pair', (mac) => bluetooth.pair(String(mac || '')));
    handle('bt:connect', (mac) => bluetooth.connect(String(mac || '')));
    handle('bt:disconnect', (mac) => bluetooth.disconnect(String(mac || '')));
    handle('bt:forget', (mac) => bluetooth.forget(String(mac || '')));
    handle('bt:power', (on) => bluetooth.power(Boolean(on)));
    app.on('before-quit', () => bluetooth.stopScan());
    // The storage manager: each drive with its free space, and the games on it, largest first.
    handle('storage:info', () => {
      const fs = require('fs');
      const mounts = (() => {
        try {
          return fs.readFileSync('/proc/self/mounts', 'utf8').split('\n').map((l) => l.split(' ')).filter((p) => p[1] && p[0].startsWith('/'))
            .map((p) => p[1].replace(/\\040/g, ' ')).sort((a, b) => b.length - a.length);
        } catch { return ['/']; }
      })();
      const mountOf = (p) => mounts.find((m) => p === m || p.startsWith(m.endsWith('/') ? m : `${m}/`)) || '/';
      const drives = new Map();
      const driveFor = (dir) => {
        const mount = mountOf(dir);
        if (!drives.has(mount)) {
          let total = 0; let free = 0;
          try { const st = fs.statfsSync(mount); total = st.blocks * st.bsize; free = st.bavail * st.bsize; } catch { /* unreadable */ }
          drives.set(mount, { mount, total, free, folders: new Set(), games: [] });
        }
        return drives.get(mount);
      };
      const snap = library.snapshot();
      for (const inst of library.raw.steam.installs || []) {
        for (const lib of inst.libraries || []) driveFor(lib).folders.add(lib);
      }
      for (const g of snap.games) {
        if (!g.installed || !g.detail || !g.detail.startsWith('/')) continue;
        const folder = g.source === 'steam' ? g.detail.split('/steamapps/common')[0] : path.dirname(g.detail);
        const d = driveFor(folder);
        d.folders.add(folder);
        d.games.push({ id: g.id, name: g.name, source: g.source, platform: g.platform, size: g.sizeBytes || 0, folder, lastPlayed: g.lastPlayed || 0 });
      }
      return [...drives.values()].map((d) => ({ ...d, folders: [...d.folders], games: d.games.sort((a, b) => b.size - a.size) }))
        .sort((a, b) => b.games.reduce((n, g) => n + g.size, 0) - a.games.reduce((n, g) => n + g.size, 0));
    });
    // Settings and the Guide: open Steam Big Picture on request (it closes again from the Guide).
    handle('steam:openBigPicture', async () => {
      const done = await launcher.bigPicture(null, { force: true });
      return done ? { ok: true } : { ok: false, error: 'Steam is not installed.' };
    });
    handle('steam:skipShaders', (actionId) => steamClient.skipShaders(actionId));
    handle('steam:hookStatus', () => steamClient.launchHookStatus());
    // ---- download manager (Steam's own download controls; see steam/client.js)
    const installs = () => steam.findInstalls(cfg().steam.extraRoots);
    handle('downloads:status', async () => {
      const on = steamClient.enabled(installs());
      const live = on ? await steamClient.downloads() : { ok: false, offline: true };
      return { ok: true, enabled: on, connected: Boolean(live.ok), error: live.ok ? null : live.error || null, ...(live.ok ? live : {}) };
    });
    handle('downloads:enable', (on) => steamClient.setEnabled(installs(), Boolean(on)));
    handle('downloads:control', async (action, appid, index) => {
      const result = await steamClient.control(action, appid, index);
      if (result.ok) setTimeout(pollDownloads, 800);   // show the change without waiting for the next tick
      return result;
    });
    handle('steam:setKey', async (key) => {
      const clean = String(key || '').trim();
      if (!clean) {
        cfg().secrets.steamKey = '';
        cfg().steamOwned = { at: 0, games: [] };
        store.save();
        library.addUninstalled();
        pushLibrary();
        return { ok: true, count: 0 };
      }
      // The key is only kept if Steam accepts it.
      const result = await library.refreshOwned(clean);
      if (!result.ok) return result;
      cfg().secrets.steamKey = clean;
      store.save();
      pushLibrary();
      checkControllers();
      return result;
    });
    const storeCall = (fn) => async (...args) => {
      try { return { ok: true, data: await fn(...args) }; } catch (err) { return { ok: false, error: err.message }; }
    };
    handle('store:featured', storeCall(() => steamStore.featured()));
    handle('store:search', storeCall((term) => steamStore.search(term)));
    handle('store:details', storeCall((appid) => steamStore.details(String(appid))));
    // Steam review summaries, kept for three days so browsing doesn't ask Steam over and over.
    // Takes a list of appids; answers appid -> { percent, label, total } for those Steam knows.
    handle('store:reviews', storeCall(async (appids) => {
      const box = cfg().reviews || (cfg().reviews = {});
      const fresh = (id) => box[id] && Date.now() - box[id].at < 3 * 24 * 3600 * 1000;
      const want = [...new Set((Array.isArray(appids) ? appids : [appids]).map(String))];
      const missing = want.filter((id) => !fresh(id));
      if (missing.length) {
        const got = await steamStore.reviews(missing);
        for (const [id, data] of Object.entries(got)) box[id] = { at: Date.now(), data };
        store.save();
      }
      return Object.fromEntries(want.filter((id) => box[id]).map((id) => [id, box[id].data]));
    }));
    handle('steam:addRoot', async (dir) => {
      const root = expandHome(dir);
      if (!isDir(path.join(root, 'steamapps'))) return { ok: false, error: 'That folder has no "steamapps" directory, so it is not a Steam library.' };
      if (!cfg().steam.extraRoots.includes(root)) cfg().steam.extraRoots.push(root);
      store.save();
      await rescan();
      return { ok: true };
    });
    handle('steam:removeRoot', async (dir) => {
      cfg().steam.extraRoots = cfg().steam.extraRoots.filter((r) => r !== dir);
      store.save();
      await rescan();
      return { ok: true };
    });

    handle('settings:set', async (patch) => {
      const before = { ...cfg().settings };
      Object.assign(cfg().settings, patch);
      store.save();
      if ('monitor' in patch && patch.monitor !== before.monitor && win) placeOnMonitor(win);
      if ('monitorAudio' in patch || 'screenAudio' in patch) syncAudio(0);
      if ('fullscreen' in patch && win) win.setFullScreen(Boolean(patch.fullscreen));
      if ('remoteArt' in patch && patch.remoteArt !== before.remoteArt) await rescan(); else pushLibrary();
      if (patch.controllerOnly && !before.controllerOnly) checkControllers({ announce: true });
      if ('steamSkipShaders' in patch) steamClient.installLaunchHooks({ skipShaders: patch.steamSkipShaders !== false }).catch(() => {});
      if ('homeButtonGuide' in patch) { syncPadWatch(); const r = await claimHomeButton(); if (!r.ok && patch.homeButtonGuide) notice('Turn on Steam download controls so Halcyon can stop Steam taking the Home button.', { title: 'Home button', type: 'error' }); }
      if ('showUninstalled' in patch && patch.showUninstalled !== before.showUninstalled) { library.addUninstalled(); pushLibrary(); checkControllers(); }
      if ('youtubeAdblock' in patch && youtube) youtube.setAdblock(patch.youtubeAdblock !== false);
      return { ok: true };
    });
    handle('ui:set', (patch) => {
      cfg().ui = { ...cfg().ui, ...patch, focus: { ...cfg().ui.focus, ...(patch.focus || {}) } };
      store.save();
      return { ok: true };
    });

    handle('system:status', async () => ({
      volume: await system.getVolume(),
      batteries: system.batteries(),
      autostart: system.autostartEnabled(),
      nowPlaying: launcher.nowPlaying(),
      bigPictureOpen: launcher.bigPictureOpen,
      gameMenuOpen: Boolean(gameMenu),
      homeButton: padWatch.active ? (padWatch.listening ? 'listening' : 'unavailable') : 'idle',
    }));
    // Monitors with their own speakers (HDMI / DP sound), for Settings › display › Sound.
    // Sound: every output, the one in use, and what each screen uses (Settings › Audio).
    handle('audio:outputs', async () => ({ ok: true, outputs: await monitorAudio.allOutputs(), current: await monitorAudio.currentOutput() }));
    handle('audio:use', (id) => monitorAudio.useOutput(String(id || ''), { keep: true }));
    handle('audio:screens', async () => {
      const outs = await monitorAudio.allOutputs();
      return { ok: true, screens: await Promise.all(screen.getAllDisplays().map(async (d) => {
        const label = d.label || String(d.id);
        const chosen = (store.data.settings.screenAudio || {})[label];
        const id = await soundFor(label);
        return { label, name: (label.split(' - ')[1]) || label, chosen: chosen || null, sound: id, soundName: id ? (outs.find((o) => o.id === id)?.label || id) : null };
      })) };
    });
    // The monitors, for Settings › display › Monitor.
    // Gamer cards: yours (latest achievements, level) and a friend's (level, recently played).
    const gamercard = require('./gamercard');
    handle('card:get', async (steamid) => {
      const acct = achievements.account();
      if (!acct) return { ok: false, error: 'Add your Steam Web API key under Settings › Steam to see gamer cards.' };
      const id = String(steamid || acct.id);
      const nameOf = (appid) => { const g = library.get(`steam:${appid}`); return g ? g.name : ((cfg().steamOwned && cfg().steamOwned.games) || []).find((x) => x.appid === appid)?.name || `App ${appid}`; };
      const facts = await gamercard.steamFacts(acct.key, id);
      const mine = id === acct.id;
      return { ok: true, mine, ...facts, achievements: mine ? gamercard.recentAchievements(path.join(app.getPath('userData'), 'achievements'), nameOf) : [] };
    });
    // Messages and Party (the Guide's blades): Steam's one-to-one chats and voice chat.
    const chatOk = () => steamClient.enabled(library.raw.steam.installs || []);
    const noChat = { ok: false, needsControls: true, error: 'Messages need Steam’s controls (Settings › Steam).' };
    handle('chat:list', () => (chatOk() ? steamClient.chats() : noChat));
    handle('chat:messages', (accountid) => (chatOk() ? steamClient.chatMessages(accountid) : noChat));
    handle('chat:send', (accountid, text) => {
      if (!chatOk()) return noChat;
      if (process.env.HALCYON_DRY_RUN) { console.log('[dry-run] would send a chat message to', accountid); return { ok: true, dryRun: true }; }
      return steamClient.sendChat(accountid, text);
    });
    handle('chat:voice', (accountid, on) => {
      if (!chatOk()) return noChat;
      if (process.env.HALCYON_DRY_RUN) { console.log('[dry-run] would', on ? 'start' : 'end', 'voice chat with', accountid); return { ok: true, dryRun: true }; }
      return steamClient.voice(accountid, Boolean(on));
    });
    handle('friends:list', () => friends.snapshot());
    handle('friends:refresh', () => friends.refresh({ force: true }));
    // Comparing achievements with a friend, using the dashboard's own library and achievements.
    const mineForFriends = {
      owns: (appid) => library.get(`steam:${appid}`) != null,
      summary: (appid) => { const x = (store.data.achievements || {})[String(appid)]; return x && x.total ? { unlocked: x.unlocked, total: x.total } : null; },
      game: (appid) => achievements.game(appid),
    };
    handle('friends:sharedGames', (id) => friends.sharedGames(String(id || ''), mineForFriends));
    handle('friends:compare', (id, appid) => friends.compareGame(String(id || ''), String(appid || ''), (a) => achievements.game(a)));
    // A friend in Steam: join their game, or open their profile or a chat with them.
    handle('friends:open', (kind, id) => {
      id = String(id || '');
      if (!/^\d+$/.test(id)) return { ok: false, error: 'Unknown friend.' };
      const url = kind === 'join' ? friends.joinLink(id) : kind === 'profile' ? `steam://url/SteamIDPage/${id}` : kind === 'chat' ? `steam://friends/message/${id}` : kind === 'steamFriends' ? 'steam://open/friends' : null;
      if (!url) return { ok: false, error: kind === 'join' ? 'Steam doesn’t say how to join this game.' : 'Unknown request.' };
      const install = (library.raw.steam.installs || [])[0];
      const argv = steam.clientCommand(install && install.kind, install && install.root, url);
      if (!argv) return { ok: false, error: 'Steam is not installed.' };
      return launcher.steamUrl(argv);
    });
    handle('boot:list', () => ({ ok: true, videos: bootVideos() }));
    handle('boot:add', (file) => {
      const fs = require('fs');
      const src = String(file || '');
      if (!path.isAbsolute(src) || !VIDEO_EXT.has(path.extname(src).toLowerCase()) || !fs.existsSync(src)) return { ok: false, error: 'Choose a video file (.webm, .mp4, .mkv, .mov).' };
      fs.mkdirSync(bootDir(), { recursive: true });
      const id = path.basename(src);
      fs.copyFileSync(src, path.join(bootDir(), id));
      return { ok: true, id, videos: bootVideos() };
    });
    handle('boot:remove', (id) => {
      const fs = require('fs');
      const f = path.join(bootDir(), path.basename(String(id || '')));
      if (!f.startsWith(bootDir() + path.sep) || !fs.existsSync(f)) return { ok: false, error: 'That video is already gone.' };
      fs.unlinkSync(f);
      if (store.data.settings.bootIntro === `video:${path.basename(f)}`) { store.data.settings.bootIntro = 'halcyon'; store.save(); pushLibrary(); }
      return { ok: true, videos: bootVideos() };
    });
    // The start-up question answered: go to that screen (and make it the monitor), then carry on.
    handle('system:startScreen', async (label) => {
      askingScreen = false;
      if (label) return moveToScreen(String(label));
      if (win) await placeOnMonitor(win);
      return { ok: true };
    });
    handle('system:moveToScreen', (label) => moveToScreen(String(label || '')));
    // While a video plays: keep the desktop's screen blanking and screensaver away.
    let awake = null;
    handle('youtube:open', () => { if (!youtube) return { ok: false, error: 'Not ready yet.' }; return youtube.show(); });
    handle('youtube:signOut', () => youtube.signOut());
    handle('system:keepAwake', (on) => {
      if (on && awake == null) { awake = powerSaveBlocker.start('prevent-display-sleep'); diary.log('keep awake: on (video playing)'); }
      else if (!on && awake != null) { powerSaveBlocker.stop(awake); awake = null; diary.log('keep awake: off'); }
      return { ok: true, on: awake != null };
    });
    handle('system:displays', async () => {
      const here = await dashboardDisplay();
      const primary = screen.getPrimaryDisplay();
      return screen.getAllDisplays().map((d) => {
        const parts = (d.label || '').split(' - ');
        return {
          label: d.label || String(d.id),
          name: parts.length >= 2 ? parts[1] : d.label || `Display ${d.id}`,
          maker: parts.length >= 3 ? parts[0] : '',
          port: parts.length >= 2 ? parts[parts.length - 1] : '',
          width: Math.round(d.bounds.width * d.scaleFactor), height: Math.round(d.bounds.height * d.scaleFactor),
          primary: d.id === primary.id, current: Boolean(here && here.id === d.id),
        };
      });
    });
    handle('system:setVolume', (patch) => system.setVolume(patch || {}));
    handle('system:padLights', () => ({ ok: true, pads: require('./lightbar').apply() }));
    handle('system:power', async (action) => {
      store.flush();
      return system.power(action);
    });
    handle('system:setAutostart', (on) => system.setAutostart(Boolean(on), app.getAppPath()));

    const soundsDir = () => path.join(app.getPath('userData'), 'sounds');
    handle('sounds:list', () => ({ ok: true, packs: sounds.list(soundsDir()), dir: soundsDir() }));
    handle('sounds:load', (id, opts) => sounds.load(soundsDir(), id, opts || {}));
    handle('sounds:import', (dir) => sounds.importPack(soundsDir(), expandHome(String(dir || ''))));

    // ---- Jellyfin
    const jf = (fn) => async (...args) => {
      try { return { ok: true, data: await fn(...args) }; } catch (err) { return { ok: false, auth: Boolean(err.auth), error: err.message }; }
    };
    handle('jellyfin:status', () => ({ ok: true, ...jellyfin.status() }));
    handle('jellyfin:connect', (server, user, password) => jellyfin.connect(server, user, password));
    handle('jellyfin:disconnect', () => jellyfin.disconnect());
    handle('jellyfin:home', jf((kind) => jellyfin.home(kind)));
    handle('jellyfin:library', jf((id, start, genre, sort, unwatched) => jellyfin.library(id, start, genre, sort, unwatched)));
    handle('jellyfin:genres', jf((id) => jellyfin.genres(id)));
    handle('jellyfin:markPlayed', jf((id, played) => jellyfin.markPlayed(id, played)));
    handle('jellyfin:hideFromResume', jf((id) => jellyfin.hideFromResume(id)));
    handle('jellyfin:details', jf((id) => jellyfin.details(id)));
    handle('jellyfin:seasons', jf((id) => jellyfin.seasons(id)));
    handle('jellyfin:episodes', jf((series, season) => jellyfin.episodes(series, season)));
    handle('jellyfin:tracks', jf((id) => jellyfin.tracks(id)));
    handle('jellyfin:lyrics', jf((id) => jellyfin.lyrics(id)));
    handle('jellyfin:artists', jf((id) => jellyfin.artists(id)));
    handle('jellyfin:playlists', jf((kind) => jellyfin.playlists(kind)));
    handle('jellyfin:artistAlbums', jf((id) => jellyfin.artistAlbums(id)));
    handle('jellyfin:artistTracks', jf((id) => jellyfin.artistTracks(id)));
    handle('jellyfin:playlistTracks', jf((id) => jellyfin.playlistTracks(id)));
    handle('jellyfin:search', jf((term) => jellyfin.search(term)));
    handle('jellyfin:playback', jf((id, opts) => jellyfin.playback(id, opts || {})));
    handle('jellyfin:report', (event, p) => jellyfin.report(event, p || {}));

    handle('files:list', (dir, mode) => files.list(dir, mode));

    handle('app:quit', () => { app.quit(); });
    handle('app:setFullscreen', (on) => { if (win) win.setFullScreen(Boolean(on)); });
    handle('app:info', () => ({
      version: app.getVersion(),
      configFile: store.file,
      electron: process.versions.electron,
      skipBoot: (Boolean(process.env.HALCYON_DEV_SCRIPT) && !process.env.HALCYON_BOOT) || reopened,
      askScreen: askingScreen,
    }));
  }

  function createWindow() {
    const fullscreen = !windowed && store.data.settings.fullscreen;
    // Asking which screen at start: open where the shortcut was clicked (COSMIC puts a new window
    // on the pointer's screen), and move once the person has picked.
    const there = askingScreen ? null : chosenDisplay();
    // A test run can ask for its window size (HALCYON_WINDOW_SIZE=1920x1080), e.g. for recording.
    const [askW, askH] = String(process.env.HALCYON_WINDOW_SIZE || '').split('x').map(Number);
    const w = new BrowserWindow({
      width: askW || 1600,
      height: askH || 900,
      ...(there ? boundsOn(there) : {}),
      minWidth: 960,
      minHeight: 540,
      fullscreen,
      show: false,
      backgroundColor: '#05070a',
      autoHideMenuBar: true,
      title: DASHBOARD_TITLE,
      icon: path.join(__dirname, '../renderer/icon.png'),
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    win = w;
    for (const ev of ['focus', 'blur', 'show', 'hide', 'minimize', 'restore', 'enter-full-screen', 'leave-full-screen']) w.on(ev, () => diary.log(`dashboard window: ${ev}`));
    // Every handler checks it still belongs to the current window: a window that has been
    // replaced (see bringToFront) must not touch settings or state on its way out.
    const current = () => win === w;
    w.on('page-title-updated', (e) => { e.preventDefault(); w.setTitle(DASHBOARD_TITLE); });
    // Once the page has its title (that's how the compositor finds the window), go to the chosen monitor.
    w.once('ready-to-show', () => { if (!w.isDestroyed()) { w.show(); setTimeout(() => { if (current() && !askingScreen) placeOnMonitor(w); }, 400); } });
    w.on('focus', () => { if (current()) send('window:focus', true); });
    w.on('blur', () => { if (current()) send('window:focus', false); });
    // The fullscreen setting changes only when you change it (F11 or Settings). The window can
    // drop out of fullscreen on its own (a game going fullscreen over it, the desktop
    // rearranging); it goes back in as soon as Halcyon is in front again.
    w.on('focus', () => { if (current() && !windowed && store.data.settings.fullscreen && !w.isFullScreen()) w.setFullScreen(true); });
    // Pushed out of fullscreen by something else (not F11 or Settings, which change the setting
    // first): go straight back, so the desktop never shows around the dashboard.
    w.on('leave-full-screen', () => { if (current() && !moving && !windowed && store.data.settings.fullscreen) setTimeout(() => { if (!w.isDestroyed() && !w.isMinimized() && store.data.settings.fullscreen && !w.isFullScreen()) w.setFullScreen(true); }, 150); });
    w.on('closed', () => { if (current()) { win = null; closeGameMenu(); dropSpare(); } });
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    w.webContents.on('before-input-event', (e, input) => {
      if (input.type !== 'keyDown') return;
      if (input.key === 'F11') {
        const on = !w.isFullScreen();
        w.setFullScreen(on);
        store.data.settings.fullscreen = on; store.save(); pushLibrary();
        e.preventDefault();
      }
      if (input.key === 'F12' && process.env.HALCYON_DEV) w.webContents.toggleDevTools();
    });
    w.loadFile(path.join(__dirname, '../renderer/index.html'));
    return w;
  }

  /**
   * Put the dashboard in front of whatever is on screen. Desktops (Wayland ones especially)
   * ignore a background window asking for focus, but they do focus a newly opened window.
   * So when asking is not enough, the dashboard is re-opened; it comes back where it was,
   * because the section and focused tile are saved as you move.
   */
  let reopened = false;
  async function bringToFront({ force = false } = {}) {
    if (!win || win.isDestroyed()) return 'none';
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    await new Promise((r) => setTimeout(r, 500));
    if (!win || win.isDestroyed()) return 'none';
    if (win.isFocused() && !force) return 'focused';
    // COSMIC: ask the desktop itself to bring Halcyon forward (it ignores the app's own request).
    if (!force && cosmicWindows.available() && await cosmicWindows.activateWindow((w) => w.title === DASHBOARD_TITLE).catch(() => '')) {
      await new Promise((r) => setTimeout(r, 300));
      if (win && !win.isDestroyed() && win.isFocused()) return 'focused';
    }
    const old = win;
    store.flush();
    reopened = true;                 // the new window skips the start-up animation
    const next = createWindow();
    // The old window stays until the new one is shown and on its screen, so nothing shows between.
    next.once('ready-to-show', () => setTimeout(() => { if (!old.isDestroyed()) old.destroy(); }, 1500));
    return 'reopened';
  }

  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    // The chosen monitor plugged back in (or turned on): go back to it.
    const replace = () => setTimeout(() => { if (win) placeOnMonitor(win); }, 1500);
    screen.on('display-added', replace);
    screen.on('display-removed', replace);

    // media://local/<encoded absolute path> — serves local artwork, images only.
    // jf://image/<itemId>/<Primary|Backdrop|Thumb>?w=<px>  and  jf://stream/<server path>
    protocol.handle('jf', async (request) => {
      try {
        const u = new URL(request.url);
        let target = null;
        if (u.host === 'image') {
          const [, id, type] = u.pathname.split('/');
          if (!/^[0-9a-f-]{32,36}$/i.test(id || '') || !['Primary', 'Backdrop', 'Thumb', 'Logo'].includes(type)) return new Response('Bad request', { status: 400 });
          const w = Math.min(1920, Math.max(64, Number(u.searchParams.get('w')) || 400));
          target = jellyfin.resolve(`/Items/${id}/Images/${type}?fillWidth=${w}&quality=88`);
        } else if (u.host === 'stream') {
          target = jellyfin.resolve(`${u.pathname}${u.search}`);
        }
        if (!target) return new Response('Not connected', { status: 404 });
        const headers = {};
        const range = request.headers.get('range');
        if (range) headers.Range = range;
        return net.fetch(target, { headers });
      } catch {
        return new Response('Bad request', { status: 400 });
      }
    });

    protocol.handle('media', (request) => {
      try {
        const file = decodeURIComponent(new URL(request.url).pathname.slice(1));
        const ext = path.extname(file).toLowerCase();
        // Images from anywhere; videos only from Halcyon's own boot-intro folder.
        const bootVideo = VIDEO_EXT.has(ext) && path.resolve(file).startsWith(bootDir() + path.sep);
        if (!path.isAbsolute(file) || !(IMAGE_EXT.has(ext) || bootVideo)) {
          return new Response('Forbidden', { status: 403 });
        }
        if (bootVideo) return videoResponse(file, request.headers.get('range'));
        return net.fetch(pathToFileURL(file).toString());
      } catch {
        return new Response('Bad request', { status: 400 });
      }
    });

    diary.init(app.getPath('userData'));
    store = new JsonStore(path.join(app.getPath('userData'), 'config.json'), DEFAULTS);
    // Earlier versions saved "not fullscreen" whenever the window merely dropped out of
    // fullscreen; put the setting back on once.
    // Shader processing is skipped automatically unless you turn that off (it used to ask).
    if (!store.data.shaderSkipDefaulted) { store.data.settings.steamSkipShaders = true; store.data.shaderSkipDefaulted = true; store.save(); }
    if (!store.data.fullscreenRepaired) { store.data.settings.fullscreen = true; store.data.fullscreenRepaired = true; store.save(); }
    library = new Library(store);
    jellyfin = new Jellyfin(store);
    achievements = new Achievements(store, library, { dir: path.join(app.getPath('userData'), 'achievements'), onChange: () => pushLibrary() });
    retro = new Retro(store, { dir: path.join(app.getPath('userData'), 'retroachievements'), onChange: () => pushLibrary() });
    achievementToasts = new AchievementToasts({
      store, steamClient, achievements, retro, launcher: null, cacheDir: path.join(app.getPath('userData'), 'achievement-icons'),
      installs: () => steam.findInstalls(store.data.steam.extraRoots),
      displayBounds: async () => { const d = (await dashboardDisplay().catch(() => null)) || screen.getPrimaryDisplay(); return { x: d.bounds.x, y: d.bounds.y }; },
      soundFor: (event) => {
        const id = store.data.settings.soundPack;
        if (!id) return null;
        try { return sounds.resolve(path.join(app.getPath('userData'), 'sounds', id))[event] || null; } catch { return null; }
      },
    });
    launcher = new Launcher(library, (event) => {
      diary.log('launch event:', event);
      if (event.type === 'exited' || event.type === 'failed') { stopFollowing(); if (!launcher.nowPlaying().length) gameWindows.clear(); }
      // New unlocks from the session just ended.
      if (event.type === 'exited' && /^steam:\d+$/.test(event.id || '')) setTimeout(() => achievements && achievements.game(event.id.slice(6), { refresh: true }).catch(() => {}), 8000);
      // After an emulated game, new RetroAchievements unlocks.
      if (event.type === 'exited' && /^emu:/.test(event.id || '')) setTimeout(() => retro && retro.sync().catch(() => {}), 8000);
      send('launch:event', event);
      syncPadWatch();
      if (event.type === 'exited' && !launcher.nowPlaying().some((p) => p.quittable)) closeGameMenu();
      if (event.type === 'started') setTimeout(() => prewarmGuide(), 1500);
      if (event.type === 'exited' && !launcher.nowPlaying().length) setTimeout(dropSpare, 700);
      if (event.type !== 'exited') return;
      // The game is over: put the dashboard back in front, like a console returning home.
      // (Automated runs keep their one window: the test script is attached to it.)
      if (!process.env.HALCYON_DEV_SCRIPT) setTimeout(() => bringToFront().catch(() => {}), 400);
      if (event.source === 'steam') rescan().catch(() => {}); else pushLibrary();
    if (achievementToasts) { achievementToasts.launcher = launcher; if (!process.env.HALCYON_DRY_RUN) achievementToasts.start(); }
    });
    // Steam friends: refreshed every minute; changes reach the dashboard, and a friend coming
    // online or starting a game is announced there (Settings › Accounts).
    friends = new Friends(store, {
      onChange: () => send('friends:changed'),
      onEvent: (ev) => { if (store.data.settings.friendNotices !== false) send('friends:event', ev); },
    });
    if (!process.env.HALCYON_DRY_RUN || process.env.HALCYON_FRIENDS) friends.start();
    youtube = new YouTube({
      launcher,
      title: YOUTUBE_TITLE,
      chosenDisplay: () => chosenDisplay(),
      boundsOn: (d) => boundsOn(d),
      // COSMIC opens it on the pointer's screen: put it on Halcyon's, fullscreen.
      place: async (title) => {
        const d = chosenDisplay();
        if (!d || !cosmicWindows.available()) return;
        const r = await cosmicWindows.moveWindow(title, portOf(d.label), { fullscreen: true });
        diary.log('youtube: placed on', portOf(d.label), r.ok ? 'ok' : r.error);
        await cosmicWindows.activateWindow((w) => w.title === title).catch(() => '');
      },
      onClosed: () => {},
      adblockEnabled: () => store.data.settings.youtubeAdblock !== false,
    });
    registerIpc();

    // Scan while the window is being created so the first paint already has games.
    ready = library.scan();
    askingScreen = store.data.settings.askScreenAtStart !== false && screen.getAllDisplays().length > 1
      && (!process.env.HALCYON_DEV_SCRIPT || Boolean(process.env.HALCYON_ASK_SCREEN));
    createWindow();
    await ready;
    checkControllers();
    if (autoArt) setTimeout(() => autoArt(), 3000);
    if (autoIcons) setTimeout(() => autoIcons(), 8000);
    // Achievement summaries fill in slowly in the background, and again once a day.
    if (!process.env.HALCYON_DRY_RUN) {
      setTimeout(() => achievements.sync().catch(() => {}), 20000);
      setInterval(() => achievements.sync().catch(() => {}), 6 * 3600 * 1000).unref();
      setTimeout(() => retro.sync().catch(() => {}), 30000);
      setInterval(() => retro.sync().catch(() => {}), 3 * 3600 * 1000).unref();
    }
    refreshOwned().catch(() => {});
    syncPadWatch();
    claimHomeButton().catch(() => {});
    const hooks = () => { if (!process.env.HALCYON_DRY_RUN || process.env.HALCYON_STEAM_CEF_PORT) steamClient.installLaunchHooks({ skipShaders: store.data.settings.steamSkipShaders !== false }).catch(() => {}); };
    hooks();
    setInterval(hooks, 20000).unref();   // Steam may start (or restart) after Halcyon
    // Steam may start after Halcyon: try again until it answers.
    // Every 15 s: Steam's real setting, turned off again if Steam has switched it back on.
    setInterval(() => { if (store.data.settings.homeButtonGuide !== false || store.data.steamOverlayOff) claimHomeButton().catch(() => {}); }, 15000).unref();
    setInterval(pollDownloads, Number(process.env.HALCYON_POLL_MS) || 4000).unref();

    let lastBatteries = '';
    const pollBatteries = () => {
      const list = system.batteries();
      const sig = JSON.stringify(list);
      if (sig !== lastBatteries) { lastBatteries = sig; send('system:batteries', list); }
    };
    setInterval(pollBatteries, 30000).unref();

    // Development aid: exercise the re-open path without a game (HALCYON_TEST_REOPEN=<ms>).
    if (process.env.HALCYON_TEST_REOPEN) {
      setTimeout(async () => {
        const before = win.id;
        const how = await bringToFront({ force: true });
        setTimeout(() => {
          console.log(`[reopen] ${how}; window ${before} -> ${win && win.id}; windows open: ${BrowserWindow.getAllWindows().length}; focused: ${win && win.isFocused()}; fullscreen: ${win && win.isFullScreen()}; fullscreen setting: ${store.data.settings.fullscreen}`);
          app.quit();
        }, 2500);
      }, Number(process.env.HALCYON_TEST_REOPEN));
    }

    if (process.env.HALCYON_DEV_SCRIPT) require('./devscript').run(win, process.env.HALCYON_DEV_SCRIPT);
  });

  // Hand Steam its Home button back before going.
  let released = false;
  app.on('before-quit', (e) => {
    padWatch.stop();
    monitorAudio.restoreSync();   // sound back to where it was before Halcyon
    if (store) store.flush();
    if (released || !store || !store.data.steamOverlayOff) return;
    e.preventDefault();
    released = true;
    Promise.race([releaseHomeButton(), new Promise((r) => setTimeout(r, 2500))]).finally(() => app.quit());
  });
  app.on('window-all-closed', () => app.quit());
}
