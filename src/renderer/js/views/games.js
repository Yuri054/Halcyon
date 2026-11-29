// Games: the full library as a two-row horizontal wall of covers,
// with category chips, sorting and search. The 360 theme shows it like the console's
// "My Games": a title, then Show / Sort / Search buttons instead of the chip row.
import { h, icon, flash } from '../core/dom.js';
import * as focus from '../core/focus.js';
import { sfx } from '../core/sfx.js';
import {
  api, state, SORTS, visibleGames, filterGames, filterLabel, filterParts, toggleFilter, sortGames, search,
  game as findGame, gameContext, fmt, padSupport, isPlaying,
} from '../core/state.js';
import { app } from '../core/bus.js';
import { gameTile, actionTile } from '../ui/tile.js';
import { gameMenu } from '../ui/gamemenu.js';
import { openGameCard } from '../ui/gamecard.js';
import { keyboard } from '../ui/osk.js';
import { menu, openPanel } from '../ui/dialog.js';
import { artImg } from '../ui/art.js';
import { toast } from '../ui/toast.js';

export function createGames() {
  const chips = h('div', { class: 'chips', 'data-scroller': 'x', 'data-focus-group': true, 'data-focus-restore': true });
  const tools = h('div', { class: 'tools', 'data-focus-group': true });
  const grid = h('div', { class: 'wall', 'data-scroller': 'x', 'data-focus-group': true, 'data-focus-restore': true });
  const title = h('div', { class: 'games__title' }, h('span', null, 'my games'), h('small', null, ''));
  // Where you are in the list ("12 / 236"), for the 360 theme's position option.
  const pos = h('div', { class: 'games__pos' });
  // The shelf view's details: the selected game's name and facts under the row of covers.
  const detail = h('div', { class: 'games__detail', hidden: true });
  grid.addEventListener('nav-focus', (e) => {
    const tiles = [...grid.children];
    const tile = e.target.closest('.tile');
    const i = tiles.indexOf(tile);
    pos.textContent = view() === 'classic' ? `${csel + 1} / ${shown.length}` : i >= 0 ? `${i + 1} / ${tiles.length}` : '';
    if (view() === 'shelf') showDetail(tile?.dataset.game);
  });
  function showDetail(id) {
    const g = id && findGame(id);
    if (!g) { detail.replaceChildren(); return; }
    detail.replaceChildren(
      h('div', { class: 'games__detail-name' }, g.name),
      h('div', { class: 'games__detail-meta' }, [g.platform, g.installed ? fmt.ago(g.lastPlayed) : 'Not installed', fmt.playtime(g.playtimeMin), g.installed && fmt.size(g.sizeBytes)].filter(Boolean).join('  ·  ')));
  }

  // How the games are shown: two rows of covers, a shelf of big covers with details, wide
  // tiles, or a list. Remembered; Select (or the View button) switches.
  const VIEWS = [['covers', 'Covers', 'grid'], ['shelf', 'Shelf', 'image'], ['classic', 'Classic', 'layers'], ['list', 'List', 'file']];

  // ---- Classic: the 360's "My Games" (2010 dashboard). A row of white game cards, each the
  // game's cover with its name underneath; the selected card stands forward at the left and
  // shows its achievements. The category's name sits large at the top right (up / down change
  // it). Only a window of cards around the selection is on the page.
  const CARD = 15.2;    // card width, rem
  const CGAP = 1.1;
  let csel = 0;
  let cfirst = 0;       // the first card in view: the row scrolls only when the selection nears an edge
  let lastFirst = null; // where the row was last laid out from
  const cTiles = new Map();   // index -> element
  function classicCard(g, n) {
    const art = h('div', { class: 'nxe__art' }, artImg(g.art.cover, 'nxe__img', { lazy: false }) || '');
    // The card's face is a tile body, so it's highlighted exactly as tiles are on the home screen.
    const t = h('div', { class: `tile nxe__card${g.installed ? '' : ' tile--uninstalled'}`, 'data-key': `g:${g.id}`, 'data-game': g.id },
      h('div', { class: 'tile__body nxe__face' }, art, h('div', { class: 'nxe__name' }, g.name), h('div', { class: 'nxe__ach' }), h('div', { class: 'nxe__rate' })));
    t.dataset.idx = String(n);
    return t;
  }
  /** "0/20 🏆  0/400 G" for the selected card, when the game has achievements. */
  function classicAch(t, g) {
    const box = t.querySelector('.nxe__ach');
    // Not installed (Browse Games): also what Steam's players think of it, on its own line.
    if (!g.installed && g.source === 'steam') classicRating(t.querySelector('.nxe__rate'), g.id.slice(6));
    const sums = g.source === 'steam' ? (state.lib.achievements || {})[g.id.slice(6)] : null;
    if (!sums || !sums.total) { box.replaceChildren(g.installed ? '' : h('span', null, icon('download'), 'Not installed')); return; }
    const pts = Math.round((sums.unlocked / sums.total) * 1000);
    box.replaceChildren(h('span', null, `${sums.unlocked}/${sums.total}`, icon('trophy')), h('span', null, `${pts}/1000`, h('b', null, 'G')));
  }
  // Steam ratings for games not installed, fetched a screenful at a time and remembered.
  const ratings = new Map();   // appid -> { percent, label, total } | null
  let askRatings = null;
  const wantRatings = new Set();
  function showRating(box, r) {
    if (!r || r.percent == null) { box.replaceChildren(h('span', { class: 'nxe__rating is-none' }, r ? r.label : '')); return; }
    const tone = r.percent >= 70 ? 'good' : r.percent >= 40 ? 'mixed' : 'bad';
    box.replaceChildren(h('span', { class: `nxe__rating is-${tone}` }, h('b', null, `${r.percent}%`), r.label));
    box.title = `${r.total.toLocaleString()} Steam reviews`;
  }
  function classicRating(box, appid) {
    box.dataset.rating = appid;
    if (ratings.has(appid)) { showRating(box, ratings.get(appid)); return; }
    box.replaceChildren();
    wantRatings.add(appid);
    if (askRatings) return;
    askRatings = setTimeout(async () => {
      const ids = [...wantRatings];
      wantRatings.clear();
      askRatings = null;
      const res = await api.store.reviews(ids).catch(() => null);
      for (const id of ids) ratings.set(id, res?.ok ? res.data[id] || null : null);
      for (const b of grid.querySelectorAll('.nxe__rate[data-rating]')) if (ratings.has(b.dataset.rating)) showRating(b, ratings.get(b.dataset.rating));
    }, 60);
  }
  function classicRender(keepKey) {
    cTiles.clear();
    lastFirst = null;
    const at = keepKey ? shown.findIndex((g) => `g:${g.id}` === keepKey) : -1;
    csel = at >= 0 ? at : Math.min(csel, Math.max(0, shown.length - 1));
    grid.replaceChildren(h('div', { class: 'nxe' }, h('div', { class: 'nxe__row' })));
    classicLayout(false);
  }
  /** How many whole cards fit across (from the window: the row has no width while hidden). */
  function classicFit() {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const cs = getComputedStyle(grid);
    const across = window.innerWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    const fit = Math.max(1, Math.floor((across + CGAP * rem) / ((CARD + CGAP) * rem)));
    // The row sits in the middle: what's left over either side of the cards that fit.
    const count = Math.min(fit, shown.length);
    return { fit, offset: Math.max(0, (across - (count * (CARD + CGAP) - CGAP) * rem) / 2) };
  }
  function classicLayout(doFocus = true) {
    const row = grid.querySelector('.nxe__row');
    if (!row || !shown.length) return;
    const { fit, offset } = classicFit();
    row.style.marginLeft = `${offset}px`;
    // Keep a card of room either side of the selection where there is one; otherwise the row stays put.
    const margin = fit >= 4 ? 1 : 0;
    if (csel < cfirst + margin) cfirst = csel - margin;
    if (csel > cfirst + fit - 1 - margin) cfirst = csel - fit + 1 + margin;
    cfirst = Math.max(0, Math.min(cfirst, shown.length - fit));
    if (lastFirst == null) lastFirst = cfirst;
    const from = Math.max(0, Math.min(cfirst, lastFirst) - 1);
    const to = Math.min(shown.length - 1, Math.max(cfirst, lastFirst) + fit);
    for (const [n, t] of cTiles) if (n < from || n > to) { t.remove(); cTiles.delete(n); }
    const step = CARD + CGAP;
    for (let n = from; n <= to; n++) {
      let t = cTiles.get(n);
      if (!t) {
        t = classicCard(shown[n], n);
        classicAch(t, shown[n]);
        // A new card starts where it was before this move, so it glides in with the rest.
        t.style.transform = `translateX(${(n - lastFirst) * step}rem)`;
        t.style.opacity = '0';
        cTiles.set(n, t);
        row.append(t);
        void t.offsetWidth;
      }
      const k = n - cfirst;
      t.classList.toggle('is-current', n === csel);
      if (n === csel) t.setAttribute('data-focus', 'true'); else t.removeAttribute('data-focus');
      t.style.transform = `translateX(${k * step}rem)`;
      t.style.opacity = k < 0 || k >= fit ? '0' : '1';
    }
    lastFirst = cfirst;
    classicCentre();
    requestAnimationFrame(classicCentre);
    if (doFocus) focus.focus(cTiles.get(csel), { layer: focus.base(), scroll: false });
  }
  /** Up or down so the row of cards sits in the middle of the screen (not just of the space under the buttons). */
  function classicCentre() {
    const nxe = grid.querySelector('.nxe');
    const row = nxe?.querySelector('.nxe__row');
    if (!row) return;
    const was = Number(nxe.dataset.shift || 0);
    const r = row.getBoundingClientRect();
    if (!r.height) return;   // not on screen yet
    // Never up into the Show / Search / View / Sort buttons.
    const bar = tools.getBoundingClientRect();
    const naturalTop = r.top - was;
    let shift = window.innerHeight / 2 - (naturalTop + r.height / 2);
    if (bar.height) shift = Math.max(shift, bar.bottom + 16 - naturalTop);
    shift = Math.round(shift);
    if (shift === was) return;
    nxe.dataset.shift = String(shift);
    nxe.style.transform = shift ? `translateY(${shift}px)` : '';
  }
  window.addEventListener('resize', () => { if (view() === 'classic') classicCentre(); });
  function classicMove(step) {
    const next = Math.max(0, Math.min(shown.length - 1, csel + step));
    if (next === csel) return false;
    csel = next;
    classicLayout();
    return true;
  }
  const view = () => (VIEWS.some(([v]) => v === state.lib.settings.gamesView) ? state.lib.settings.gamesView : 'covers');
  function listRow(g, i) {
    return h('div', { class: `tile glist__row${g.installed ? '' : ' tile--uninstalled'}`, 'data-focus': true, 'data-key': `g:${g.id}`, 'data-game': g.id, style: { '--i': Math.min(i, 22) } },
      h('div', { class: 'glist__art' }, artImg(g.art.cover, 'glist__img', { lazy: true }) || ''),
      h('div', { class: 'glist__text' }, h('div', { class: 'glist__name' }, g.name),
        h('div', { class: 'glist__meta' }, [g.platform, g.installed ? fmt.ago(g.lastPlayed) : null, fmt.playtime(g.playtimeMin)].filter(Boolean).join('  ·  '))),
      h('div', { class: 'glist__side' }, g.installed ? (fmt.size(g.sizeBytes) || '') : [icon('download'), 'Not installed']));
  }
  function tileFor(g, i) {
    const v = view();
    if (v === 'list') return listRow(g, i);
    return gameTile(g, 'cover', i);
  }
  async function pickView(step = null) {
    let next;
    if (step != null) {
      const i = VIEWS.findIndex(([v]) => v === view());
      next = VIEWS[(i + step + VIEWS.length) % VIEWS.length][0];
    } else {
      next = await menu({ title: 'View', subtitle: 'How the games are shown', selected: view(), items: VIEWS.map(([v, label, iconName]) => ({ label, value: v, iconName, checked: v === view() })) });
      if (!next || next === view()) return;
    }
    const key = focus.base().current?.dataset.key;
    await api.settings.set({ gamesView: next });
    setTimeout(() => {
      const again = focus.byKey(grid, key) || grid.querySelector('[data-focus]');
      if (again) focus.focus(again, { layer: focus.base(), scroll: 'instant' });
    }, 120);
  }
  // 360 option "Games front page": the console's games page first (My Games, Browse Games,
  // Search Games and a big feature); the covers are behind My Games and Browse Games.
  const front = h('div', { class: 'blocks gamesfront', 'data-focus-group': true, 'data-focus-restore': true, hidden: true });
  const el = h('section', { class: 'view view--games' }, h('div', { class: 'toolbar' }, title, chips, pos, tools), grid, detail, front);
  let shown = [];
  let opened = false;   // past the front page, into the covers
  const frontOn = () => document.body.dataset.theme === 'x360' && (state.lib.settings.x360 || {}).gamesFront === true;
  const onFront = () => frontOn() && !opened;

  /** Into the covers from the front page, showing one set of games for this visit. */
  // My Games / Browse Games: the block keeps to installed / not-installed games. Other filters
  // narrow it; nothing swaps it for the other kind.
  let locked = null;   // 'installed' | 'uninstalled' while in one of those blocks
  /** A filter kept inside the block: its installed / not-installed part is always the block's. */
  const withLock = (f) => (locked ? [locked, ...filterParts(f).filter((p) => p !== 'installed' && p !== 'uninstalled')].join('+') : f);
  function openWall(f) {
    opened = true;
    locked = f === 'installed' || f === 'uninstalled' ? f : null;
    if (ownFilter == null) ownFilter = state.filter;
    state.filter = f;
    state.query = '';
    render({ resetScroll: true });
    focusGrid();
    app.refreshChrome();
  }
  function renderFront() {
    const recent = sortGames(visibleGames().filter((g) => g.installed), 'recent');
    const feature = recent.find((g) => g.lastPlayed) || recent[0];
    let i = 0;
    const at = (t, area) => { t.style.gridArea = area; return t; };
    front.replaceChildren(h('div', { class: 'gamesfront__grid' },
      at(actionTile({ key: 'gf:mine', label: 'My Games', iconName: 'pad', tone: 'accent', index: i++, onSelect: () => openWall('installed') }), 'a1'),
      at(actionTile({ key: 'gf:browse', label: 'Browse Games', iconName: 'download', tone: 'accent', index: i++, onSelect: () => openWall('uninstalled') }), 'a2'),
      at(actionTile({ key: 'gf:search', label: 'Search Games', iconName: 'search', tone: 'accent', index: i++, onSelect: () => { opened = true; if (ownFilter == null) ownFilter = state.filter; state.filter = 'all'; render(); doSearch(); } }), 'a3'),
      feature && at(gameTile(feature, 'hero', i++), 'hero')));
  }

  // The filters, grouped: the everyday ones first (also the chip row and LT/RT), then where a
  // game is from, how it does with a controller, and the rest.
  const MAIN = ['installed', 'all', 'uninstalled', 'favorites', 'recent'];
  function groups() {
    const games = visibleGames();
    const has = (fn) => games.some(fn);
    const from = [
      has((g) => g.source === 'steam') && 'steam',
      has((g) => g.source === 'port') && 'ports',
      has((g) => g.source === 'heroic') && 'heroic',
      has((g) => g.source === 'lutris') && 'lutris',
      has((g) => g.source === 'itch') && 'itch',
      has((g) => g.source === 'emulator') && 'emulated',
      ...state.lib.systems.filter((x) => has((g) => g.system === x.id)).map((x) => `sys:${x.id}`),
      has((g) => g.source === 'custom') && 'custom',
    ].filter(Boolean);
    const pad = ['full', 'partial', 'unknown'].filter((p) => has((g) => padSupport(g) === p)).map((p) => `pad:${p}`);
    const more = [
      has((g) => g.download) && 'downloads',
      ...state.lib.collections.map((c) => c.id),
      state.lib.settings.controllerOnly && state.lib.games.some((g) => g.controller === 'none') && 'nopad',
      state.lib.games.some((g) => g.hidden) && 'hidden',
    ].filter(Boolean);
    return [
      { id: '@from', label: 'Where it’s from', iconName: 'layers', list: from },
      { id: '@pad', label: 'Controller support', iconName: 'pad', list: pad },
      { id: '@more', label: 'More', iconName: 'grid', list: more },
    ].filter((gr) => gr.list.length);
  }
  /** The short list: chips and LT / RT. A filter picked from a group joins it while it's on. */
  function filters() {
    const hasUninstalled = visibleGames().some((g) => !g.installed);
    const list = MAIN.filter((f) => hasUninstalled || (f !== 'installed' && f !== 'uninstalled'));
    if (!list.includes(state.filter)) list.push(state.filter);
    return list;
  }

  function chip(key, label, { active, iconName, count, onSelect }) {
    const c = h('div', { class: `chip${active ? ' is-active' : ''}`, 'data-focus': true, 'data-key': key },
      iconName && icon(iconName), h('span', null, label), count != null && h('span', { class: 'chip__count' }, String(count)));
    c.addEventListener('click', onSelect);
    return c;
  }

  function render({ resetScroll = false } = {}) {
    el.classList.toggle('is-front', onFront());
    // Inside My Games (past the front page) in Classic: a page of its own, as on the console.
    el.classList.toggle('is-mygames-classic', frontOn() && opened && view() === 'classic');
    front.hidden = !onFront();
    if (onFront()) { renderFront(); return; }
    const sort = state.lib.settings.sort || 'recent';
    const v = view();
    const keepScroll = v === 'list' ? grid.scrollTop : grid.scrollLeft;
    grid.className = `wall wall--${v}`;
    if (v === 'classic') grid.removeAttribute('data-scroller'); else grid.dataset.scroller = v === 'list' ? 'y' : 'x';
    detail.hidden = v !== 'shelf';

    chips.replaceChildren(...filters().map((f) => chip(`f:${f}`, filterLabel(f), {
      active: f === state.filter,
      count: filterGames(f).length,
      onSelect: () => setFilter(f),
    })), chip('f:@groups', 'More filters', { iconName: 'layers', onSelect: doFilter }));

    title.lastChild.textContent = fmt.count(filterGames(state.filter).length, 'game');
    tools.replaceChildren(
      // 360: what's shown is picked from a menu (the chip row is hidden there).
      Object.assign(chip('t:filter', `Show: ${filterLabel(state.filter)}`, { iconName: 'layers', active: state.filter !== 'all', onSelect: doFilter }), { className: `chip games__filter${state.filter !== 'all' ? ' is-active' : ''}` }),
      chip('t:search', state.query ? `“${state.query}”` : 'Search', { iconName: 'search', active: Boolean(state.query), onSelect: doSearch }),
      chip('t:view', `${document.body.dataset.theme === 'x360' ? 'View: ' : ''}${VIEWS.find(([x]) => x === v)[1]}`, { iconName: VIEWS.find(([x]) => x === v)[2], onSelect: () => pickView() }),
      chip('t:sort', `${document.body.dataset.theme === 'x360' ? 'Sort: ' : ''}${SORTS.find(([id]) => id === sort)?.[1] || 'Sort'}`, { iconName: 'clock', onSelect: doSort }));

    const base = filterGames(state.filter);
    shown = search(filterParts(state.filter).includes('recent') ? base : sortGames(base, sort), state.query);

    if (!shown.length) {
      grid.replaceChildren(h('div', { class: 'empty' },
        icon(state.query ? 'search' : 'grid', 'empty__icon'),
        h('div', { class: 'empty__title' }, state.query ? `Nothing matches “${state.query}”` : `No games in ${filterLabel(state.filter)}`),
        h('div', { class: 'empty__sub' }, state.query ? 'Try a shorter search, or clear it from the Search chip.'
          : filterParts(state.filter).includes('favorites') ? 'Press X on any game to mark it as a favorite.'
            : 'Games appear here automatically once they are installed or added.')));
    } else {
      if (v === 'classic') classicRender(focus.base().current?.dataset.key || null);
      else grid.replaceChildren(...shown.map((g, i) => tileFor(g, i)));
    }
    if (v === 'list') grid.scrollTop = resetScroll ? 0 : keepScroll; else if (v !== 'classic') grid.scrollLeft = resetScroll ? 0 : keepScroll;
  }

  // A filter another page asked for (home's Favorites tile...) is only for this visit: the
  // person's own filter is kept here and comes back when they leave or open games normally.
  let ownFilter = null;
  const keepOwn = () => { ownFilter = null; };

  function setFilter(f) {
    if (f === state.filter) { focusGrid(); return; }
    keepOwn();
    state.filter = f;
    api.ui.set({ filter: f });
    render({ resetScroll: true });
    focus.focusKey(`f:${f}`, { layer: focus.base() });
    flash(el, 'is-swapping');
    app.refreshChrome();
  }

  function focusGrid() {
    const first = grid.querySelector('[data-focus]');
    if (first) focus.focus(first);
  }

  async function doSearch() {
    const q = await keyboard({ title: 'Search your library', value: state.query, placeholder: 'Type a game or platform' });
    if (q == null) return;
    state.query = q.trim();
    render({ resetScroll: true });
    if (shown.length) focusGrid(); else focus.focusKey('t:search');
    app.refreshChrome();
  }

  /** Apply a filter (single or combined), remember it, and redraw. */
  function applyFilter(f, { focusGames = false } = {}) {
    if (locked) f = withLock(f);   // (and it's only for this visit: the saved filter comes back after)
    else { keepOwn(); api.ui.set({ filter: f }); }
    state.filter = f;
    render({ resetScroll: true });
    flash(el, 'is-swapping');
    if (focusGames && shown.length) focusGrid();
    app.refreshChrome();
  }

  /**
   * Show: several filters can be on at once (installed + full controller support). A toggles
   * one and the list updates behind the menu; B closes it. "All games" clears them all.
   */
  async function doFilter() {
    const panel = openPanel();
    let selected = null;
    let inGroup = null;
    for (;;) {
      const on = filterParts(state.filter);
      const row = (f) => ({ label: filterLabel(f), value: f, checked: on.includes(f), verb: on.includes(f) ? 'Turn off' : 'Turn on',
        hint: String(filterGames(withLock(on.includes(f) ? state.filter : toggleFilter(state.filter, f))).length) });
      const gs = groups();
      const group = inGroup && gs.find((g) => g.id === inGroup);
      const pick = await panel.ask(group ? {
        title: group.label, subtitle: `Showing ${fmt.count(filterGames(state.filter).length, 'game')}`, selected,
        items: group.list.map(row),
      } : {
        title: 'Show',
        subtitle: on.length ? `${filterLabel(state.filter)} · ${fmt.count(filterGames(state.filter).length, 'game')}` : 'Pick one or more',
        selected,
        items: [
          { label: locked ? (locked === 'installed' ? 'All my games' : 'All games to download') : 'All games', value: 'all', iconName: 'grid', checked: locked ? on.length <= 1 : !on.length, hint: String(filterGames(withLock('all')).length), sub: (locked ? on.length > 1 : on.length) ? 'Clear the filters' : null },
          ...filters().filter((f) => MAIN.includes(f) && f !== 'all' && !(locked && (f === 'installed' || f === 'uninstalled'))).map(row),
          gs.length > 0 && { heading: ' ' },
          ...gs.map((g) => {
            const mine = on.filter((f) => g.list.includes(f));
            return { label: g.label, value: g.id, iconName: g.iconName, verb: 'Open', checked: mine.length > 0, hint: mine.length ? mine.map(filterLabel).join(', ') : String(g.list.length) };
          }),
        ].filter(Boolean),
      });
      if (pick == null) {
        if (group) { selected = inGroup; inGroup = null; continue; }
        break;
      }
      if (gs.some((g) => g.id === pick)) { inGroup = pick; selected = null; continue; }
      selected = pick;
      applyFilter(toggleFilter(state.filter, pick));
    }
    await panel.close();
    if (shown.length) focusGrid(); else focus.focusKey('t:filter');
    app.refreshChrome();
  }

  async function doSort() {
    const cur = state.lib.settings.sort || 'recent';
    const pick = await menu({
      title: 'Sort games',
      selected: cur,
      items: SORTS.map(([value, label]) => ({ label, value, checked: value === cur })),
    });
    if (pick && pick !== cur) {
      await api.settings.set({ sort: pick });
      grid.scrollLeft = 0;
      focusGrid();
    }
  }

  function cycleFilter(step) {
    if (locked) return;   // a block keeps its games: no flicking to another set
    const list = filters();
    const i = list.indexOf(state.filter);
    const next = list[(i + step + list.length) % list.length];
    state.filter = next;
    api.ui.set({ filter: next });
    render({ resetScroll: true });
    if (shown.length) focusGrid(); else focus.focusKey(`f:${next}`);
    const active = focus.byKey(chips, `f:${next}`);
    if (active) chips.scrollTo({ left: active.offsetLeft - chips.clientWidth / 2 + active.offsetWidth / 2, behavior: 'smooth' });
    app.refreshChrome();
  }

  el.addEventListener('click', (e) => {
    const tile = e.target.closest('[data-game]');
    // Classic: a card further along is brought forward first.
    if (tile && view() === 'classic' && tile.dataset.idx && Number(tile.dataset.idx) !== csel) { csel = Number(tile.dataset.idx); classicLayout(); return; }
    // Classic: A opens the game's card (Play is the first thing on it).
    if (tile && view() === 'classic') { openGameCard(tile.dataset.game); return; }
    if (tile) app.launch(tile.dataset.game);
  });

  return {
    id: 'games',
    label: 'games',
    el,
    render,
    /** Show a filter for this visit only (from another page); the saved filter is left alone. */
    setFilter(f) {
      opened = true;
      locked = null;
      if (ownFilter == null) ownFilter = state.filter;
      state.filter = f;
      state.query = '';
      render({ resetScroll: true });
    },
    /** Back to the person's own filter, if a visit borrowed one. */
    restoreFilter() {
      if (ownFilter == null) return false;
      state.filter = ownFilter;
      ownFilter = null;
      return true;
    },
    /** Coming back to games starts on the front page again (when it's on). */
    reset() { locked = null; if (opened) { opened = false; if (ownFilter != null) { state.filter = ownFilter; ownFilter = null; } } },
    defaultFocus: () => (onFront() ? front.querySelector('[data-focus]') : null) || grid.querySelector('[data-focus]') || focus.byKey(chips, `f:${state.filter}`) || focus.byKey(tools, 't:filter'),
    onAction(action, target, repeat) {
      if (onFront()) {
        if (action === 'start') { focus.byKey(front, 'gf:search')?.click(); return true; }
        if (action === 'y' && target?.dataset.game) { gameMenu(target.dataset.game); return true; }
        return false;
      }
      if (action === 'start') { doSearch(); return true; }
      if (action === 'select') { pickView(1); return true; }
      const inGrid = target && grid.contains(target);
      // Classic: left / right along the covers, up / down through the categories, LT / RT jump.
      if (view() === 'classic' && inGrid) {
        if (action === 'left' || action === 'right') { if (classicMove(action === 'left' ? -1 : 1)) sfx.move(); else if (!repeat) sfx.edge(); return true; }   // the ends of the row stay in games
        if (action === 'lt' || action === 'rt') { if (classicMove(action === 'lt' ? -5 : 5)) sfx.move(); else sfx.edge(); return true; }
        if (!locked && (action === 'down' || (action === 'up' && filters().indexOf(state.filter) > 0))) { csel = 0; cycleFilter(action === 'up' ? -1 : 1); sfx.move(); return true; }
        if (locked && action === 'down') { sfx.edge(); return true; }
      }
      if (action === 'lt' || action === 'rt') {
        if (inGrid) focus.page(view() === 'list' ? (action === 'lt' ? 'up' : 'down') : (action === 'lt' ? 'left' : 'right'), view() === 'list' ? 6 : 5);
        else cycleFilter(action === 'lt' ? -1 : 1);
        return true;
      }
      // Up from the top row of games goes to the Show / Search / View / Sort buttons (or the
      // chips), not past them to the section tabs.
      if (action === 'up' && inGrid) {
        const top = target.getBoundingClientRect().top;
        const above = [...grid.querySelectorAll('[data-focus]')].some((t) => t !== target && t.getBoundingClientRect().bottom <= top + 2);
        if (!above) {
          const bar = focus.byKey(tools, 't:filter')?.offsetParent ? [...tools.querySelectorAll('[data-focus]')] : [...chips.querySelectorAll('[data-focus]'), ...tools.querySelectorAll('[data-focus]')];
          const usable = bar.filter((b) => b.offsetParent);
          const x = target.getBoundingClientRect().left + target.getBoundingClientRect().width / 2;
          const near = usable.sort((a, b) => Math.abs(a.getBoundingClientRect().left + a.getBoundingClientRect().width / 2 - x) - Math.abs(b.getBoundingClientRect().left + b.getBoundingClientRect().width / 2 - x))[0];
          const pick = focus.byKey(tools, 't:filter')?.offsetParent ? focus.byKey(tools, 't:filter') : near;
          if (pick) { focus.focus(pick, { layer: focus.base() }); sfx.move(); return true; }
        }
      }
      const id = target?.dataset.game;
      if (!id) return false;
      if (action === 'y') { gameMenu(id); return true; }
      if (action === 'x') { const g = findGame(id); api.game.patch(id, { favorite: !g.favorite }); return true; }
      return false;
    },
    onBack(target) {
      // From the covers, B goes back to the front page (when it's on).
      if (frontOn() && opened && !state.query) {
        opened = false;
        locked = null;
        if (ownFilter != null) { state.filter = ownFilter; ownFilter = null; }
        render();
        focus.focus(front.querySelector('[data-focus]'), { layer: focus.base() });
        app.refreshChrome();
        return true;
      }
      if (state.query) { state.query = ''; render({ resetScroll: true }); focusGrid(); app.refreshChrome(); return true; }
      if (target && grid.contains(target)) { return focus.focusKey(`f:${state.filter}`) || focus.focusKey('t:filter'); }
      return false;
    },
    hints(target) {
      if (target?.dataset.game) {
        const g = findGame(target.dataset.game);
        return [{ a: 'accept', label: view() === 'classic' ? 'Open' : isPlaying(g?.id) ? 'Resume' : g && !g.installed ? 'Install' : 'Play' }, { a: 'x', label: g?.favorite ? 'Unfavorite' : 'Favorite' }, { a: 'y', label: 'Options' },
          ...(view() === 'classic' ? [{ a: 'up', b: 'down', label: 'Category' }, { a: 'lt', b: 'rt', label: 'Jump' }] : [{ a: 'lt', b: 'rt', label: 'Page' }]), { a: 'start', label: 'Search' }];
      }
      return [{ a: 'accept', label: 'Select' }, { a: 'lt', b: 'rt', label: 'Show' }, { a: 'start', label: 'Search' }];
    },
    context(target) {
      if (target?.dataset.game) return gameContext(findGame(target.dataset.game));
      return { title: filterLabel(state.filter), meta: [fmt.count(shown.length, 'game'), state.query && `matching “${state.query}”`].filter(Boolean) };
    },
    backdrop(target) {
      const g = target?.dataset.game ? findGame(target.dataset.game) : shown[0];
      return g ? g.art.hero : [];
    },
  };
}
