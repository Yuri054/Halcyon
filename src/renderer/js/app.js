// Application shell: sections, input routing, chrome (hints, context, clock),
// launching, and persistence of the navigation position.
import { h, icon, flash } from './core/dom.js';
import * as focus from './core/focus.js';
import * as input from './core/input.js';
import { sfx, setEnabled as setSounds, setPack } from './core/sfx.js';
import { api, state, game as findGame, isPlaying, fmt, X360_OPTIONS, x360Option, x360Background } from './core/state.js';
import { menu } from './ui/dialog.js';
import { app, wait } from './core/bus.js';
import { setBackdrop, artImg, fallbackArt } from './ui/art.js';
import { toast } from './ui/toast.js';
import { patchProgress } from './ui/tile.js';
import { createStore } from './views/store.js';
import { createMedia } from './views/media.js';
import { nowPlaying, onNowPlaying, stopBackground } from './media/player.js';
import { openDownloads } from './ui/downloads.js';
import { openStorage } from './ui/storage.js';
import { openAchievements, gamerscore } from './ui/achievements.js';
import { createIntro } from './ui/intro.js';
import { openGuide, closeGuide, isOpen as guideOpen } from './ui/guide.js';
import { createHome } from './views/home.js';
import { createGames } from './views/games.js';
import { createCollections } from './views/collections.js';
import { createSystems } from './views/systems.js';
import { createSettings } from './views/settings.js';
import { createSocial } from './views/social.js';
import { createApps } from './views/apps.js';
import { openFriends, startFriendNotices } from './ui/friends.js';
import { askStartScreen } from './ui/startscreen.js';

const $ = (id) => document.getElementById(id);
// The tabs along the top. Store and collections are switched off (their pages still exist,
// nothing links to them); systems lives under settings as its second sub-tab.
const ORDER = ['home', 'social', 'games', 'tv', 'music', 'apps', 'settings'];
// Systems (emulators and ROM folders) is reached from Settings › Library; it has no sub-tab.
const SUBTABS = {};
const TAB_OF = { systems: 'settings' };
const tabOf = (section) => TAB_OF[section] || section;
const subGroup = (section) => SUBTABS[tabOf(section)] || null;
const views = {};
// Switching sections faster than this is ignored, so the transition (and its sound) can land.
const SECTION_COOLDOWN_MS = 500;
let lastSectionAt = 0;
const sectionCoolingDown = () => performance.now() - lastSectionAt < SECTION_COOLDOWN_MS;
const lastKey = {};
let saveTimer = null;

// ------------------------------------------------------------------ chrome

function renderHints() {
  const layer = focus.top();
  const target = layer.current;
  let hints = [];
  if (layer.hints) hints = layer.hints(target) || [];
  if (layer === focus.base()) {
    const inTabs = target && $('tabs').contains(target);
    hints = inTabs ? [{ a: 'accept', label: 'Enter' }] : (views[state.section].hints(target) || []);
    hints = [...hints, subGroup(state.section) && !hints.some((x) => x.a === 'lt') && { a: 'lt', b: 'rt', label: subGroup(state.section).map((x) => x[1]).join(' / ') }, { a: 'lb', b: 'rb', label: 'Section' }, state.section === 'home' ? { a: 'back', label: 'Guide' } : { a: 'back', label: 'Back' }].filter(Boolean);
    // 360 theme option: only the face buttons (A, X, Y), as the console showed on its pages.
    if (document.body.dataset.theme === 'x360' && x360Option('fewHints')) hints = hints.filter((x) => ['accept', 'x', 'y'].includes(x.a) && !x.b);
  }
  $('hints').replaceChildren(...hints.map((hint) => h('div', { class: 'hint' },
    h('span', { class: `glyph glyph--${hint.a}` }, input.glyph(hint.a)),
    hint.b && h('span', { class: `glyph glyph--${hint.b}` }, input.glyph(hint.b)),
    h('span', { class: 'hint__label' }, hint.label))));
  $('lbGlyph').textContent = input.glyph('lb');
  $('rbGlyph').textContent = input.glyph('rb');
}

function renderContext() {
  const baseLayer = focus.base();
  const target = baseLayer.current;
  const inTabs = target && $('tabs').contains(target);
  const view = views[state.section];
  const ctx = inTabs ? null : view.context(target);
  const box = $('context');
  if (!ctx) { box.replaceChildren(); }
  else {
    box.replaceChildren(
      h('div', { class: 'context__title' }, ctx.favorite && icon('starFill', 'context__fav'), ctx.title),
      h('div', { class: 'context__meta' }, ctx.meta.filter(Boolean).map((m) => (typeof m === 'string'
        ? h('span', null, m)
        : h('span', { class: 'context__warn' }, icon('warn'), m.warn)))));
  }
  setBackdrop(view.backdrop(inTabs ? null : target));
}

function refreshChrome() {
  renderHints();
  renderContext();
}

function tickClock() {
  const now = new Date();
  $('clock').textContent = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  $('date').textContent = now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  $('saverClock').textContent = $('clock').textContent;
  $('saverDate').textContent = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
}

let batteries = [];

function renderPads() {
  const box = $('pads');
  box.replaceChildren(...(state.pads.length
    ? state.pads.slice(0, 4).map((p, i) => h('span', { class: 'pad', title: p.name }, icon('pad'), h('b', null, String(i + 1))))
    : [h('span', { class: 'pad pad--none', title: 'No controller connected' }, icon('pad'))]),
  // Wireless pads that report a charge to the kernel.
  ...batteries.slice(0, 4).map((b) => h('span', { class: `battery${b.percent <= 15 && !b.charging ? ' battery--low' : ''}`, title: b.name },
    h('span', { class: 'battery__cell' }, h('i', { style: { width: `${Math.max(8, b.percent)}%` } })),
    `${b.percent}%`)));
}

function onBatteries(list) {
  for (const b of list) {
    const was = batteries.find((o) => o.id === b.id);
    if (b.percent <= 15 && !b.charging && (!was || was.percent > 15)) toast(`${b.name} is at ${b.percent}%`, { type: 'pad', title: 'Controller battery low' });
  }
  batteries = list;
  renderPads();
}

let loadedPack = null;
/** Load (or drop) the chosen sound pack; returns once its sounds are ready. */
async function applySoundPack() {
  const id = state.lib.settings.soundPack || '';
  const boot = state.lib.settings.bootSound || null;
  const want = `${id}|${boot || ''}`;
  if (want === loadedPack) return;
  loadedPack = want;
  if (!id) { await setPack(null); return; }
  const res = await api.sounds.load(id, { boot }).catch(() => null);
  if (loadedPack !== want) return;
  if (res && res.ok) await setPack(res.sounds);
  else { await setPack(null); toast(res?.error || 'The sound pack could not be loaded.', { type: 'error', title: 'Sound pack' }); }
}

function applySettings() {
  const s = state.lib.settings;
  applySoundPack();
  document.body.dataset.accent = s.accent || 'emerald';
  document.body.dataset.theme = s.theme || 'x360';
  // The 360 theme's options are classes on <body> (x360-glow, x360-names, ...).
  for (const [key] of X360_OPTIONS) document.body.classList.toggle(`x360-${key}`, x360Option(key));
  document.body.dataset.xbg = x360Background();
  document.body.classList.toggle('hide-gamerscore', document.body.dataset.theme === 'x360' && !x360Option('gamerscore'));
  setSounds(s.sounds !== false);
  renderProfile();
  placeSections();
}

/** The 360's profile corner: Steam picture, name, and a "score" of games and hours. */
function renderProfile() {
  let el = document.getElementById('profile');
  const p = state.lib.steamProfile;
  if (!el) {
    el = h('div', { id: 'profile', class: 'profile' });
    document.querySelector('#top .status')?.prepend(el);
    // Clicking your picture shows your gamer card.
    el.addEventListener('click', () => import('./ui/gamercard.js').then((m) => m.openMyCard()));
  }
  if (!p) { el.hidden = true; return; }
  el.hidden = false;
  const games = state.lib.games.filter((g) => g.installed && !g.shadowedBy && g.source !== 'app').length;
  const hours = Math.round(state.lib.games.reduce((n, g) => n + (g.playtimeMin || 0), 0) / 60);
  // The score: achievements unlocked (like a Gamerscore), else hours played.
  const unlocked = gamerscore();
  // The score in parts: the main number, the G, and the extra (hours or games), so the theme
  // can show just "name / 23,266 G" beside the picture, as the console did.
  el.replaceChildren(
    h('div', { class: 'profile__pic' }, p.avatar ? h('img', { src: p.avatar, alt: '' }) : icon('user')),
    h('div', { class: 'profile__text' }, h('div', { class: 'profile__name' }, p.name || 'Player'),
      h('div', { class: 'profile__score' }, h('b', null, 'G'),
        h('span', { class: 'profile__gs' }, unlocked ? unlocked.toLocaleString() : `${hours.toLocaleString()} h`),
        h('span', { class: 'profile__extra' }, unlocked ? ` · ${hours.toLocaleString()} h` : ` · ${games} games`))));
}

// ---------------------------------------------------------------- sections

function go(section, { filter, enter = false, focusKey = null, quiet = false } = {}) {
  const changed = section !== state.section;
  // Leaving games, or opening it without asking for a filter, puts the saved filter back.
  if (!filter && views.games.restoreFilter && (state.section === 'games' || section === 'games') && views.games.restoreFilter() && section === 'games' && !changed) views.games.render();
  if (filter && views.games.setFilter) views.games.setFilter(filter);

  if (changed) {
    const subs = subGroup(section);
    const dir = tabOf(section) === tabOf(state.section) && subs
      ? (subs.findIndex((x) => x[0] === section) > subs.findIndex((x) => x[0] === state.section) ? 'right' : 'left')
      : ORDER.indexOf(tabOf(section)) > ORDER.indexOf(tabOf(state.section)) ? 'right' : 'left';
    const leaving = views[state.section]?.el;
    if (!stripOn()) for (const v of Object.values(views)) v.el.hidden = v.id !== section;
    if (!filter && !focusKey && views[section].reset) views[section].reset();
    state.section = section;
    lastSectionAt = performance.now();
    views[section].render();
    if (stripOn()) placeStrip({ dir: leaving ? dir : null }); else slideSections(leaving, views[section].el, dir);
    for (const tab of $('tabs').children) tab.classList.toggle('is-active', tab.dataset.section === tabOf(section));
    api.ui.set({ section });
    if (!quiet) sfx.section(dir);
  } else if (filter) {
    views[section].render();
  }

  const baseLayer = focus.base();
  if (enter || focusKey) {
    const view = views[section];
    const target = focus.byKey(view.el, focusKey || lastKey[section]) || view.defaultFocus();
    if (!focus.focus(target, { layer: baseLayer, scroll: 'instant' })) {
      focus.focus($('tabs').querySelector('.is-active'), { layer: baseLayer });
    }
  }
  refreshChrome();
}

/**
 * Moving between sections: the one you're leaving slides off one side while the next slides in
 * from the other, as one strip, the way the 360's dashboard did, rather than the new one popping
 * in on its own.
 */
let sliding = null;
function slideSections(from, to, dir) {
  if (sliding) sliding.finish();
  if (!from || from === to) return;
  from.hidden = false;
  // A full screen across, fading as it goes, so nothing is left on screen to vanish.
  const dist = window.innerWidth * (dir === 'right' ? 1 : -1);
  const faint = 0;
  const timing = { duration: 380, easing: 'cubic-bezier(.22,.75,.25,1)' };
  from.classList.add('is-leaving-view');
  from.inert = true;
  document.body.classList.add('is-sliding');
  const out = from.animate([
    { transform: 'translateX(0)', opacity: 1 },
    { transform: `translateX(${-dist}px)`, opacity: faint },
  ], { ...timing, fill: 'forwards' });
  const into = to.animate([
    { transform: `translateX(${dist}px)`, opacity: faint },
    { transform: 'translateX(0)', opacity: 1 },
  ], timing);
  const done = () => {
    if (sliding !== run) return;
    sliding = null;
    out.cancel();
    from.classList.remove('is-leaving-view');
    from.inert = false;
    document.body.classList.remove('is-sliding');
    if (state.section !== Object.keys(views).find((k) => views[k].el === from)) from.hidden = true;
  };
  const run = { finish() { into.finish(); done(); } };
  sliding = run;
  out.finished.then(done, done);
}

// ---- the 360's strip of sections: the section you're on, with the ones either side of it
// showing faintly at the screen's edges (the end of the one before at the left, the start of the
// one after at the right). Changing section slides the whole strip along.
const PEEK_FADE = 0.35;
const stripOn = () => document.body.dataset.theme === 'x360';
let stripRun = 0;

/** The page margin, in pixels (the theme's --gutter). */
function gutterPx() {
  const v = getComputedStyle(document.body).getPropertyValue('--gutter').trim() || getComputedStyle(document.documentElement).getPropertyValue('--gutter').trim();
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return (parseFloat(v) || 7) * (v.endsWith('px') ? 1 : rem);
}

/**
 * Where a view's tiles start and end across the screen (ignoring where the view is slid to),
 * counting only tiles wholly inside [lo, hi], so a peek shows whole tiles, never a sliver of one.
 */
function contentSpan(view, lo, hi) {
  const vr = view.el.getBoundingClientRect();
  let l = Infinity;
  let r = -Infinity;
  for (const t of view.el.querySelectorAll('.tile, .social__pic')) {
    const b = t.getBoundingClientRect();
    if (!b.width) continue;
    const x0 = b.left - vr.left;
    const x1 = b.right - vr.left;
    if (x0 < lo - 2 || x1 > hi + 2) continue;
    l = Math.min(l, x0);
    r = Math.max(r, x1);
  }
  return l === Infinity ? { l: lo, r: hi } : { l, r };
}

/** Put the sections in place: slid along (dir given) or straight there. */
function placeStrip({ dir = null } = {}) {
  const run = ++stripRun;
  const cur = views[state.section];
  if (!cur) return;
  const at = ORDER.indexOf(tabOf(state.section));
  const prev = at > 0 ? views[ORDER[at - 1]] : null;
  const next = at >= 0 && at < ORDER.length - 1 ? views[ORDER[at + 1]] : null;
  const W = window.innerWidth;

  // Where everything is right now (part-way through a slide, if one is running).
  const now = new Map();
  for (const v of Object.values(views)) {
    if (v.el.hidden) continue;
    const cs = getComputedStyle(v.el);
    now.set(v.el, { x: new DOMMatrix(cs.transform === 'none' ? undefined : cs.transform).m41, o: Number(cs.opacity) });
    for (const a of v.el.getAnimations()) a.cancel();
    v.el.style.transform = `translateX(${now.get(v.el).x}px)`;
    v.el.style.opacity = String(now.get(v.el).o);
  }

  cur.el.hidden = false;
  cur.el.inert = false;
  cur.el.classList.remove('is-peek', 'is-peek-left', 'is-peek-right');
  for (const v of [prev, next]) {
    if (!v) continue;
    if (v.el.hidden) { v.el.hidden = false; v.render(); }
    v.el.inert = true;
    v.el.classList.add('is-peek');
    v.el.classList.toggle('is-peek-left', v === prev);
    v.el.classList.toggle('is-peek-right', v === next);
  }
  // Every page is cut off cleanly at its margins where a neighbour shows, so a wide page (games'
  // rows of covers) stops at the same line on both sides instead of running under the next one.
  // The neighbours sit in the space outside those margins, showing only whole tiles.
  const g = gutterPx();
  const cutL = g - 14;
  const cutR = W - g + 14;
  const edges = (v) => {
    const i = ORDER.indexOf(tabOf(v.id));
    return { l: i > 0 ? cutL : 0, r: i < ORDER.length - 1 ? cutR : W };
  };
  for (const v of [prev, cur, next]) {
    if (!v) continue;
    const e = edges(v);
    v.el.style.clipPath = `inset(-50% ${W - e.r}px -50% ${e.l}px)`;
    v.el.dataset.cutL = e.l;
    v.el.dataset.cutR = e.r;
    hidePartTiles(v.el);
  }
  const want = new Map([[cur.el, { x: 0, o: 1 }]]);
  // A neighbour is cut exactly at its last whole tile, so nothing else of it (a toolbar, a
  // title) pokes out past them.
  if (prev) {
    const e = edges(prev);
    const span = contentSpan(prev, e.l, e.r);
    prev.el.style.clipPath = `inset(-50% ${W - span.r}px -50% ${e.l}px)`;
    want.set(prev.el, { x: Math.round(g * 0.6 - span.r), o: PEEK_FADE });
  }
  if (next) {
    const e = edges(next);
    const span = contentSpan(next, e.l, e.r);
    next.el.style.clipPath = `inset(-50% ${W - e.r}px -50% ${span.l}px)`;
    want.set(next.el, { x: Math.round(W - g * 0.6 - span.l), o: PEEK_FADE });
  }

  const timing = { duration: 420, easing: 'cubic-bezier(.22,.75,.25,1)', fill: 'forwards' };
  const settle = (el, to) => { el.style.transform = `translateX(${to.x}px)`; el.style.opacity = String(to.o); };
  const away = dir === 'right' ? -1 : 1;
  for (const [el, from] of now) {
    if (want.has(el)) continue;
    // Off the strip: slides on out of sight and goes.
    const end = () => { if (run === stripRun) { el.hidden = true; el.inert = false; el.classList.remove('is-peek', 'is-peek-left', 'is-peek-right'); el.style.transform = ''; el.style.opacity = ''; el.style.clipPath = ''; delete el.dataset.cutL; delete el.dataset.cutR; } };
    if (!dir) { end(); continue; }
    el.inert = true;
    el.animate([{ transform: `translateX(${from.x}px)`, opacity: from.o }, { transform: `translateX(${from.x + away * W * 0.5}px)`, opacity: 0 }], timing).finished.then(end, () => {});
  }
  for (const [el, to] of want) {
    const from = now.get(el) || { x: to.x - away * W * 0.35, o: 0 };   // new to the strip: comes in from beyond the edge
    if (!dir) { settle(el, to); continue; }
    const a = el.animate([{ transform: `translateX(${from.x}px)`, opacity: from.o }, { transform: `translateX(${to.x}px)`, opacity: to.o }], timing);
    a.finished.then(() => { settle(el, to); a.cancel(); if (run === stripRun && el === cur.el) requestAnimationFrame(() => { if (run === stripRun) placeStrip(); }); }, () => {});
  }
}

/**
 * Tiles that don't fit wholly between a page's edges (a column of covers scrolled half out of
 * sight) fade away rather than show cut in half; they come back as they scroll into view.
 */
function hidePartTiles(el) {
  if (el.hidden || el.dataset.cutL == null) return;
  const vr = el.getBoundingClientRect();
  const lo = Number(el.dataset.cutL) - 2;
  const hi = Number(el.dataset.cutR) + 2;
  // (Classic's cards are left out: they slide, and the view fades the ones that don't fit itself.)
  for (const t of el.querySelectorAll('.tile:not(.nxe__card), .chip')) {
    const b = t.getBoundingClientRect();
    const x0 = b.left - vr.left;
    const x1 = b.right - vr.left;
    t.classList.toggle('is-cut', Boolean(b.width) && (x0 < lo || x1 > hi) && !t.classList.contains('is-focused'));
  }
}
const cutSoon = new Map();
function watchCuts(el) {
  const again = () => {
    if (cutSoon.has(el)) return;
    cutSoon.set(el, requestAnimationFrame(() => {
      cutSoon.delete(el);
      if (!stripOn()) return;
      hidePartTiles(el);
      // A neighbour that redrew (finished loading, say) may now start or end somewhere else:
      // put it back at the edge, unless a slide is under way (that places it when it lands).
      const sliding = document.getAnimations().some((a) => a.playState === 'running' && a.effect?.target?.classList?.contains('view'));
      if (el.classList.contains('is-peek') && !sliding) placeStrip();
    }));
  };
  el.addEventListener('scroll', again, true);
  new MutationObserver(again).observe(el, { childList: true, subtree: true });
}

/** Leaving the 360 theme: every section back to normal, only the current one showing. */
function clearStrip() {
  stripRun++;
  for (const v of Object.values(views)) {
    for (const a of v.el.getAnimations()) a.cancel();
    v.el.style.transform = '';
    v.el.style.opacity = '';
    v.el.style.clipPath = '';
    delete v.el.dataset.cutL;
    delete v.el.dataset.cutR;
    for (const t of v.el.querySelectorAll('.is-cut')) t.classList.remove('is-cut');
    v.el.inert = false;
    v.el.classList.remove('is-peek', 'is-peek-left', 'is-peek-right');
    v.el.hidden = v.id !== state.section;
  }
}
function placeSections() {
  if (!views[state.section]) return;
  if (stripOn()) placeStrip(); else clearStrip();
}
window.addEventListener('resize', () => { if (stripOn()) placeStrip(); });

function buildTabs() {
  const tabs = $('tabs');
  tabs.replaceChildren(...ORDER.map((id) => {
    const tab = h('div', { class: 'tab', 'data-focus': true, 'data-key': `tab:${id}`, 'data-section': id }, views[id].label);
    tab.addEventListener('click', () => go(id, { enter: true }));
    return tab;
  }));
  tabs.addEventListener('nav-focus', (e) => {
    const section = e.target.dataset.section;
    if (section && section !== tabOf(state.section)) go(section);
  });
}

// --------------------------------------------------------------- launching

let launchUi = null;
const LAUNCH_GRACE_MS = 1500;   // how long B can still call off a game that's about to start

function closeLaunchUi() {
  if (!launchUi) return;
  const ui = launchUi;
  launchUi = null;
  clearTimeout(ui.timer);
  if (ui.cancel) ui.cancel();   // still waiting to start: it won't now
  focus.popLayer(ui.layer);
  ui.el.classList.add('is-closing');
  if (ui.dispose) setTimeout(ui.dispose, 500);
  setTimeout(() => ui.el.remove(), 400);
}

/** Not installed yet: hand the request to Steam, which asks where to put the game. */
/**
 * Not installed yet: Halcyon asks where to put it (Steam's library folders, with their free
 * space) and has Steam start the download, without Steam's own install dialog. Without
 * Download controls, Steam is asked the old way and shows its dialog.
 */
async function installGame(g) {
  sfx.open();
  const appid = g.id.startsWith('steam:') ? g.id.slice(6) : null;
  const res = appid ? await api.steam.installFolders().catch(() => null) : null;
  const folders = res?.ok ? res.folders.filter((f) => f.mounted && f.capacity > 0) : [];
  if (folders.length) {
    const size = (n) => (n >= 1024 ** 4 ? `${(n / 1024 ** 4).toFixed(1)} TB` : fmt.size(n) || '0 MB');
    const roomiest = [...folders].sort((a, b) => b.free - a.free)[0];
    const pick = await menu({
      title: `Install ${g.name}`,
      subtitle: 'Where should it go?',
      selected: String((folders.find((f) => f.isDefault && f.free > 0) || roomiest).index),
      items: folders.map((f) => ({
        label: f.label || f.path.replace(/^\/home\/[^/]+/, '~').replace(/\/\.var\/app\/com\.valvesoftware\.Steam\/\.local\/share\/Steam$/, ' (Steam’s own folder)'),
        value: String(f.index), iconName: 'folder', disabled: f.free <= 0,
        sub: `${size(f.free)} free of ${size(f.capacity)}`, hint: f.isDefault ? 'Default' : '',
        meter: f.capacity ? Math.round(((f.capacity - f.free) / f.capacity) * 100) : null,
      })),
    });
    if (pick == null) return;
    const r = await api.steam.install(appid, Number(pick));
    if (!r || !r.ok) {
      toast(r?.full ? `It needs ${size(r.required)}, and that folder has ${size(r.available)}. Pick another one or free some space (Settings › system › Storage).` : r?.error || 'Steam could not start the install.',
        { type: 'error', title: `Couldn’t install ${g.name}` });
      return;
    }
    if (r.steamAsks) toast(r.steamAsks === 'eula' ? 'This game has a licence agreement: accept it in Steam to start the download.' : 'Steam needs something from you to install this game: answer in Steam.', { title: `Installing ${g.name}`, iconName: 'download', ms: 8000 });
    // Straight to the download viewer, on this game (Steam takes a moment to queue it).
    setTimeout(() => openDownloads({ focusApp: appid }), r.steamAsks ? 6000 : 1200);
    return;
  }
  const result = await api.game.launch(g.id);
  if (!result.ok) toast(result.error || 'Steam could not be asked to install this game.', { type: 'error', title: `Couldn’t install ${g.name}` });
  else {
    toast('Confirm the install in Steam, then the download shows here.', { title: `Installing ${g.name}`, iconName: 'download', ms: 6000 });
    if (appid) setTimeout(() => openDownloads({ focusApp: appid }), 8000);
  }
}

/** Back to a game that is still running: Halcyon steps aside and the game has the screen. */
async function resumeGame(id) {
  const p = state.playing.find((x) => x.id === id) || state.playing[state.playing.length - 1];
  if (!p) return;
  sfx.select();
  await api.game.resume();
}

/** What is running now; the home screen offers to resume it. */
async function refreshPlaying() {
  const st = await api.system.status().catch(() => null);
  const list = (st?.nowPlaying || []).map(({ id, name, quittable }) => ({ id, name, quittable }));
  const changed = JSON.stringify(list) !== JSON.stringify(state.playing);
  state.playing = list;
  if (changed && state.section === 'home' && views.home) {
    const key = focus.base().current?.dataset.key;
    views.home.render();
    const again = focus.byKey(views.home.el, key);
    if (again) focus.focus(again, { layer: focus.base(), scroll: false });
    if (focus.top() === focus.base()) refreshChrome();
  }
}

async function launch(id) {
  const g = findGame(id);
  if (!g || launchUi) return;
  if (isPlaying(id)) { resumeGame(id); return; }
  if (!g.installed) { installGame(g); return; }

  // The launch scene (an intro card, like the ones games open with), or the plain card.
  const intro = state.lib.settings.launchScene !== false ? createIntro(g) : null;
  const status = intro ? intro.status : h('div', { class: 'launch__status' }, 'Starting');
  const el = intro ? intro.el : h('div', { class: 'layer layer--launch' },
    h('div', { class: 'launch__cover' }, fallbackArt(g), artImg(g.art.cover, 'launch__img', { lazy: false })),
    h('div', { class: 'launch__text' },
      status,
      h('div', { class: 'launch__title' }, g.name),
      h('div', { class: 'launch__sub' }, g.platform),
      h('div', { class: 'launch__bar' }, h('i'))));
  $('layers').append(el);
  const layer = focus.pushLayer({
    root: el,
    current: null,
    // Swallow everything while a game is coming up; A skips Steam's shader processing,
    // B returns once the game has been handed over.
    onAction: (action, _target, repeat) => {
      // A moment to change your mind: B before the game is actually started calls it off.
      if (action === 'back' && !repeat && launchUi?.cancel) { sfx.back(); const cancel = launchUi.cancel; closeLaunchUi(); cancel(); return true; }
      if (action === 'accept' && !repeat && launchUi?.shaderAction) { sfx.select(); skipShaders(); return true; }
      if (action === 'back' && !repeat && launchUi?.dismissable) { sfx.back(); closeLaunchUi(); }
      return true;
    },
    hints: () => [
      launchUi?.cancel && { a: 'back', label: 'Cancel' },
      launchUi?.shaderAction && { a: 'accept', label: 'Skip shader processing' },
      launchUi?.dismissable && { a: 'back', label: 'Return to dashboard' },
    ].filter(Boolean),
  });
  const bar = el.querySelector('.launch__bar');
  launchUi = { el, layer, status, bar, id, dispose: intro ? intro.dispose : null, dismissable: false, blurred: false, timer: null, shaderAction: 0, task: null };
  sfx.launch();

  // Started by accident? The game isn't started for a moment, while B can still call it off.
  const ui = launchUi;
  const go = await new Promise((resolve) => {
    ui.cancel = () => resolve(false);
    ui.graceTimer = setTimeout(() => resolve(true), LAUNCH_GRACE_MS);
    refreshChrome();
  });
  clearTimeout(ui.graceTimer);
  ui.cancel = null;
  if (!go || launchUi !== ui) return;
  renderHints();
  stopBackground();   // music playing in the background stops when a game starts

  const [result] = await Promise.all([api.game.launch(id), wait(700)]);
  if (!launchUi) return;
  if (!result.ok) {
    closeLaunchUi();
    toast(result.error || 'The game could not be started.', { type: 'error', title: `Couldn’t start ${g.name}` });
    return;
  }
  input.rumble(160, 0.6);
  // A Steam game is not running yet: Steam still has steps to go (cloud saves, shaders...).
  // Its card says what Steam is doing until the game itself appears.
  if (!launchUi.task) status.textContent = result.followsSteam && !launchUi.started ? 'Starting in Steam' : 'Now playing';
  launchUi.dismissable = true;
  // A game we can follow keeps its card up until it exits; otherwise the card bows out by itself.
  if (!result.tracked) launchUi.timer = setTimeout(closeLaunchUi, 25000);
  renderHints();
}

/** Steam's launch steps, in words, on the launch card. */
const STEAM_TASKS = {
  ProcessingShaderCache: 'Processing Vulkan shaders',
  SynchronizingCloud: 'Syncing cloud saves', SynchronizingControllerConfig: 'Loading controller settings',
  UpdatingDRM: 'Checking the game', CreatingProcess: 'Starting', WaitingGameWindow: 'Waiting for the game window',
  ShowInterstitials: 'Starting', SiteLicenseSeatCheckout: 'Starting', DelayLaunch: 'Starting', Completed: 'Starting',
  ShowEula: 'Accept the agreement in Steam', ShowCDKey: 'Steam is showing a key', ShowLaunchOption: 'Choose a launch option in Steam',
  RunningInstallScript: 'Running first-time setup', VerifyingInstalledFiles: 'Checking files',
  ShadersSkipped: 'Skipped shader processing',
};

function setSteamTask(event) {
  if (!launchUi) return;
  const shaders = event && event.task === 'ProcessingShaderCache';
  launchUi.shaderAction = shaders ? event.actionId : 0;
  launchUi.task = event && event.task ? event.task : null;
  launchUi.el.classList.toggle('is-shaders', Boolean(shaders));
  if (event && !event.task && launchUi.task === null && launchUi.status.textContent.startsWith('Processing')) launchUi.status.textContent = 'Starting in Steam';
  if (event && event.task) {
    launchUi.status.textContent = `${STEAM_TASKS[event.task] || 'Starting in Steam'}${shaders && event.percent != null ? `  ${event.percent}%` : ''}`;
  }
  const fill = launchUi.bar.querySelector('i');
  // While shaders process, the bar shows real progress instead of the sweep.
  launchUi.bar.classList.toggle('is-determinate', Boolean(shaders && event.percent != null));
  fill.style.width = shaders && event.percent != null ? `${event.percent}%` : '';
  renderHints();
}

async function skipShaders() {
  if (!launchUi?.shaderAction) return;
  const res = await api.steam.skipShaders(launchUi.shaderAction);
  if (res && res.ok === false) toast(res.error, { type: 'error', title: 'Couldn’t skip' });
  else if (launchUi) { launchUi.status.textContent = 'Skipping shader processing'; launchUi.shaderAction = 0; renderHints(); }
}

// ------------------------------------------------------------------- guide

function guide(opts) {
  if (guideOpen()) { sfx.guideClose(); closeGuide(); return; }
  if (launchUi && !launchUi.dismissable) return;
  openGuide(opts);
}

function searchGames() {
  go('games', { filter: 'all', enter: true });
  views.games.onAction('start', focus.base().current);
}

// ---------------------------------------------------------- idle dimming

let lastActivity = performance.now();
let dimmed = false;

function setDimmed(on) {
  if (dimmed === on) return;
  dimmed = on;
  document.body.classList.toggle('is-idle', on);
  if (on) tickClock(); else sfx.wake();
}

/** Note that someone is here. Returns true when this input only woke the screen. */
function touch() {
  lastActivity = performance.now();
  if (!dimmed) return false;
  setDimmed(false);
  return true;
}

function checkIdle() {
  if (dimmed || state.lib.settings.dimWhenIdle === false || !input.isLive()) return;
  // Not while a video or music plays (music in the background too).
  if ([...document.querySelectorAll('video')].some((v) => !v.paused && !v.ended)) { lastActivity = performance.now(); return; }
  if (performance.now() - lastActivity >= app.idleMs) setDimmed(true);
}

// -------------------------------------------------------------- start-up

/** Console-style power-on: the mark draws itself, the chime plays, the dashboard opens. */
/** What plays when Halcyon starts: 'halcyon' (its own animation), 'off', or 'video:<file>'. */
function bootIntro() {
  const s = state.lib.settings;
  return s.bootIntro || (s.bootAnimation === false ? 'off' : 'halcyon');
}

/** A boot video (one the person added), fullscreen; any of A, B or Start skips it. */
async function bootVideo(el, url) {
  const video = h('video', { class: 'boot__video', src: url, playsinline: true, preload: 'auto' });
  el.classList.add('boot--video');
  el.append(video);
  let finish;
  const done = new Promise((r) => { finish = r; });
  const layer = focus.pushLayer({
    root: el,
    current: null,
    onAction: (action, _t, repeat) => { if (!repeat && (action === 'accept' || action === 'back' || action === 'start')) finish('skipped'); return true; },
    hints: () => [],
  });
  video.addEventListener('ended', () => finish('ended'));
  video.addEventListener('error', () => finish('error'));
  video.addEventListener('loadedmetadata', () => setTimeout(() => finish('timeout'), (video.duration || 20) * 1000 + 3000));
  setTimeout(() => finish('timeout'), 60000);   // whatever happens, never stuck here
  video.play().catch(() => finish('error'));
  await done;
  video.pause();
  focus.popLayer(layer);
  el.classList.add('is-out');
  flash(views[state.section].el, 'view--from-right');
  setTimeout(() => { el.remove(); document.body.classList.remove('is-booting'); }, 900);
}

async function bootSequence(skip) {
  const el = $('boot');
  const intro = skip ? 'off' : bootIntro();
  if (intro === 'off') { el.remove(); return; }
  if (intro.startsWith('video:')) {
    const r = await api.boot.list().catch(() => null);
    const v = r?.videos?.find((x) => x.id === intro.slice(6));
    if (v) { document.body.classList.add('is-booting'); await bootVideo(el, v.url); return; }
  }
  let finish;
  const done = new Promise((r) => { finish = r; });
  const layer = focus.pushLayer({
    root: el,
    current: null,
    onAction: (action, _t, repeat) => { if (!repeat && (action === 'accept' || action === 'back' || action === 'start')) finish(); return true; },
    hints: () => [],
  });
  document.body.classList.add('is-booting');
  sfx.boot();
  await Promise.race([done, wait(2500)]);
  focus.popLayer(layer);
  el.classList.add('is-out');
  flash(views[state.section].el, 'view--from-right');
  setTimeout(() => { el.remove(); document.body.classList.remove('is-booting'); }, 900);
}

// ------------------------------------------------------------------- input

function onAction(action, repeat) {
  if (touch()) return;
  if (action === 'guide') { if (!repeat) guide(); return; }
  const layer = focus.top();
  const target = layer.current;
  if (layer.onAction && layer.onAction(action, target, repeat)) return;

  switch (action) {
    case 'up': case 'down': case 'left': case 'right':
      // Sideways along the section names changes section too: same pace as the bumpers.
      if ((action === 'left' || action === 'right') && target && $('tabs').contains(target) && sectionCoolingDown()) break;
      // 360: sideways on a page stays on the page (past its last tile is the next section),
      // rather than jumping up into the section names.
      if (focus.move(action, { within: stripOn() && (action === 'left' || action === 'right') && layer === focus.base() && views[state.section]?.el.contains(target) ? views[state.section].el : null })) {
        if (!$('tabs').contains(focus.top().current)) sfx.move();   // a section change plays its own sound
      }
      else if (layer === focus.base() && target && views[state.section]?.el.contains(target) && edgeStep(action, repeat)) { /* on to the next section */ }
      else if (!repeat) { sfx.edge(); bump(target, action); }
      break;
    case 'accept':
      if (target && !repeat) { if (target.classList.contains('key')) sfx.typing(); else sfx.select(); target.click(); }
      break;
    case 'back':
      if (!repeat && layer.onBack) layer.onBack(target);
      break;
    default:
  }
}

/**
 * 360: left or right past the last thing on a page goes on to the section beside it (the one
 * showing faintly at that edge), as on the console. Holding the stick stops at the edge rather
 * than running on through the sections. True when it handled the press.
 */
function edgeStep(action, repeat) {
  if (!stripOn() || (action !== 'left' && action !== 'right')) return false;
  const i = ORDER.indexOf(tabOf(state.section)) + (action === 'right' ? 1 : -1);
  if (i < 0 || i >= ORDER.length) return false;
  if (repeat || sectionCoolingDown()) return true;
  go(ORDER[i], { enter: true });
  return true;
}

function bump(el, dir) {
  const body = el?.querySelector('.tile__body') || el;
  if (!body) return;
  body.classList.remove('bump-left', 'bump-right', 'bump-up', 'bump-down');
  void body.offsetWidth;
  body.classList.add(`bump-${dir}`);
}

function baseAction(action, target, repeat) {
  if (action === 'lb' || action === 'rb') {
    if (repeat || sectionCoolingDown()) return true;
    // Past either end the tabs wrap round: settings to home, home to settings.
    const i = (ORDER.indexOf(tabOf(state.section)) + (action === 'rb' ? 1 : -1) + ORDER.length) % ORDER.length;
    go(ORDER[i], { enter: true });
    return true;
  }
  if (target && $('tabs').contains(target)) {
    // Left of the first tab is the last one, and right of the last is the first.
    const tabs = [...$('tabs').children];
    const at = tabs.indexOf(target);
    if ((action === 'left' && at === 0) || (action === 'right' && at === tabs.length - 1)) {
      if (repeat) return true;
      const next = tabs[action === 'left' ? tabs.length - 1 : 0];
      focus.focus(next, { layer: focus.base() });
      sfx.move();
      return true;
    }
    return false;
  }
  if (views[state.section].onAction(action, target, repeat)) return true;
  // LT / RT step through a tab's sub-tabs (settings: general, systems).
  const subs = subGroup(state.section);
  if (subs && (action === 'lt' || action === 'rt')) {
    if (repeat || sectionCoolingDown()) return true;
    const i = subs.findIndex((x) => x[0] === state.section) + (action === 'rt' ? 1 : -1);
    if (i < 0 || i >= subs.length) { sfx.edge(); return true; }
    go(subs[i][0], { enter: true });
    return true;
  }
  return false;
}

function baseBack(target) {
  const view = views[state.section];
  if (view.onBack && view.onBack(target)) { sfx.back(); return; }
  sfx.back();
  if (state.section !== 'home') go('home', { enter: true, quiet: true });
  else guide();
}

// -------------------------------------------------------------------- boot

async function boot() {
  Object.assign(app, { go, edgeStep, launch, resume: resumeGame, refreshChrome, guide, search: searchGames, downloads: openDownloads, storage: openStorage, achievements: openAchievements, friends: openFriends });
  state.lib = await api.library.get();
  applySettings();
  startFriendNotices();

  const media = { tv: createMedia({ id: 'tv', label: 'movies & tv', kind: 'video' }), music: createMedia({ id: 'music', label: 'music', kind: 'music' }) };
  for (const v of [createHome(), createSocial(), createGames(), media.tv, media.music, createApps(), createStore(), createCollections(), createSystems(), createSettings()]) {
    views[v.id] = v;
    v.el.hidden = true;
    watchCuts(v.el);
    $('stage').append(v.el);
    // A tab with sub-tabs gets a row of them at the top of each of its pages.
    const subs = subGroup(v.id);
    if (subs) {
      const bar = h('div', { class: 'subtabs chips', 'data-focus-group': true }, ...subs.map(([id, label]) => {
        const c = h('div', { class: `chip subtab${id === v.id ? ' is-active' : ''}`, 'data-focus': true, 'data-key': `sub:${id}` }, label);
        c.addEventListener('click', () => { if (id !== state.section) go(id, { enter: true }); });
        return c;
      }));
      v.el.prepend(bar);
      v.el.classList.add('view--subtabs');
    }
  }
  buildTabs();

  // Music playing in the background: a note by the clock with the song.
  const np = h('div', { class: 'nowplaying', hidden: true });
  document.querySelector('#top .status').prepend(np);
  onNowPlaying((bg) => {
    np.hidden = !bg;
    if (bg) np.replaceChildren(icon(bg.paused() ? 'pause' : 'music'), h('span', null, bg.title), bg.artist && h('small', null, bg.artist));
  });
  setInterval(() => { const bg = nowPlaying(); if (bg && np.firstChild) np.firstChild.replaceWith(icon(bg.paused() ? 'pause' : 'music')); }, 1500);

  const baseLayer = focus.pushLayer({
    root: $('app'),
    current: null,
    onAction: baseAction,
    onBack: baseBack,
    fallback: () => views[state.section].defaultFocus(),
  });

  focus.setOnChange((el, layer) => {
    if (layer === baseLayer && el && el.dataset.key && !$('tabs').contains(el)) {
      lastKey[state.section] = el.dataset.key;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => api.ui.set({ focus: { [state.section]: el.dataset.key } }), 600);
    }
    refreshChrome();
  });

  Object.assign(lastKey, state.lib.ui.focus || {});
  state.filter = state.lib.ui.filter || 'installed';   // the games filter as it was last left (installed games at first)
  // Halcyon always opens on home, whatever tab it was left on.
  const start = 'home';
  delete lastKey.home;   // and at the start of it
  state.section = null;
  go(start, { enter: true, quiet: true });

  api.on('library:changed', (lib) => {
    state.lib = lib;
    applySettings();
    const key = baseLayer.current?.dataset.key;
    const inTabs = baseLayer.current && $('tabs').contains(baseLayer.current);
    views[state.section].render();
    if (!inTabs) {
      const again = focus.byKey(views[state.section].el, key) || views[state.section].defaultFocus();
      baseLayer.current = null;
      focus.focus(again, { layer: baseLayer, scroll: false });
    }
    if (focus.top() === baseLayer) refreshChrome(); else renderContext();
  });

  refreshPlaying();
  api.on('launch:event', (event) => {
    if (['started', 'exited', 'detached', 'failed'].includes(event.type)) setTimeout(refreshPlaying, 300);
    if (event.type === 'failed') {
      closeLaunchUi();
      toast(event.error, { type: 'error', title: 'Launch failed' });
    } else if (event.type === 'started') {
      if (launchUi?.id === event.id) {
        clearTimeout(launchUi.timer);
        launchUi.started = true;
        setSteamTask(null);
        launchUi.status.textContent = 'Now playing';
      }
    } else if (event.type === 'steamTask') {
      if (launchUi?.id === event.id && !launchUi.started) setSteamTask(event);
    } else if (event.type === 'detached') {
      if (launchUi?.id === event.id) { clearTimeout(launchUi.timer); launchUi.timer = setTimeout(closeLaunchUi, 25000); }
    } else if (event.type === 'exited') {
      closeLaunchUi();
      if (guideOpen()) closeGuide();
      touch();
    }
  });

  // When a game takes focus and later gives it back, drop the "now playing" card.
  api.on('window:focus', (focused) => {
    if (focused) refreshPlaying();
    // Ambient animation rests while a game has the screen.
    document.body.classList.toggle('is-away', !focused);
    if (focused) lastActivity = performance.now();
    if (!launchUi) return;
    if (!focused) launchUi.blurred = true;
    else if (launchUi.blurred && launchUi.dismissable) closeLaunchUi();
  });

  api.on('system:batteries', onBatteries);
  // The Guide over a game handed something to the dashboard.
  const navigate = (nav) => {
    if (!nav) return;
    closeLaunchUi();
    if (guideOpen()) closeGuide();
    if (nav.launch) launch(nav.launch);
    else if (nav.search) searchGames();
    else if (nav.section && views[nav.section]) go(nav.section, { enter: true });
  };
  api.on('dashboard:navigate', navigate);
  api.app.pendingNav().then(navigate).catch(() => {});
  api.on('app:notice', (n) => toast(n.message, { ...n, sound: n.title === 'Download complete' ? 'download' : undefined }));
  // Download ticks arrive every few seconds: patch the tiles in place instead of re-rendering.
  api.on('steam:downloads', (list) => {
    for (const { id, download } of list) {
      const g = findGame(id);
      if (!g || JSON.stringify(g.download) === JSON.stringify(download)) continue;
      g.download = download;
      patchProgress(id, download);
    }
    if (focus.top() === focus.base()) renderContext();
  });
  api.system.status().then((st) => onBatteries(st.batteries || [])).catch(() => {});
  $('orb').addEventListener('click', () => guide());

  input.init({
    onAction,
    onActivity: touch,
    onBackgroundGuide: () => api.game.summon(),
    onMode: renderHints,
    onPads(pads, announce) {
      const before = state.pads;
      state.pads = pads;
      renderPads();
      if (announce) {
        const added = pads.find((p) => !before.some((b) => b.index === p.index));
        const removed = before.find((b) => !pads.some((p) => p.index === b.index));
        // The 360's ring of light: which player this pad is (in the order pads connected).
        if (added) toast(added.name, { type: 'pad', title: `Player ${pads.indexOf(added) + 1}`, ring: pads.indexOf(added) + 1 });
        else if (removed) toast(removed.name, { type: 'pad', title: 'Controller disconnected' });
      }
      if (state.section === 'settings') views.settings.render();
      // PlayStation pads' light bars to their player colours.
      if (state.lib.settings.padLights !== false) setTimeout(() => api.system.padLights().catch(() => {}), announce ? 900 : 0);
    },
  });

  // Mouse support: hover focuses, wheel scrolls horizontal rails.
  document.addEventListener('mouseover', (e) => {
    if (input.getMode() !== 'mouse') return;
    const el = e.target.closest?.('[data-focus]');
    const layer = focus.top();
    if (el && el !== layer.current && layer.root.contains(el) && !$('tabs').contains(el)) focus.focus(el, { scroll: false });
  });
  document.addEventListener('wheel', (e) => {
    const sc = e.target.closest?.('[data-scroller="x"]');
    if (sc && Math.abs(e.deltaY) > Math.abs(e.deltaX)) sc.scrollLeft += e.deltaY;
  }, { passive: true });

  tickClock();
  setInterval(tickClock, 10000);
  setInterval(checkIdle, 2000);
  renderPads();
  const info = await api.app.info().catch(() => ({}));
  await applySoundPack();   // so the start-up sound comes from the pack too
  document.body.classList.add('is-ready');
  // "Where would you like to play?" first, when there's more than one screen (Settings › Display).
  if (info.askScreen) await askStartScreen();
  await bootSequence(info.skipBoot);
}

boot().catch((err) => {
  console.error(err);
  document.body.classList.add('is-ready');
  document.getElementById('boot')?.remove();
  document.getElementById('stage').append(h('div', { class: 'empty' },
    h('div', { class: 'empty__title' }, 'Halcyon could not start'),
    h('div', { class: 'empty__sub' }, String(err.message || err))));
});
