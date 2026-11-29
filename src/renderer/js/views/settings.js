// Settings: display, library, Steam and system options as Metro-style cards.
import { h, icon } from '../core/dom.js';
import * as focus from '../core/focus.js';
import { api, state, ACCENTS, THEMES, fmt, noPadGames, X360_OPTIONS, x360Option, X360_BACKGROUNDS, x360Background } from '../core/state.js';
import { app } from '../core/bus.js';
import { browse } from '../ui/browser.js';
import { menu } from '../ui/dialog.js';
import { keyboard } from '../ui/osk.js';
import { toast } from '../ui/toast.js';
import { sfx } from '../core/sfx.js';
import { editCustomGame, addGame, report } from '../ui/gamemenu.js';
import { enableControls, disableControls } from '../ui/downloads.js';
import { actionTile } from '../ui/tile.js';
import { openFriends, onlineFriends } from '../ui/friends.js';
import { openControllers } from '../ui/bluetooth.js';

const KIND = { native: 'Native install', flatpak: 'Flatpak', snap: 'Snap', custom: 'Added folder' };

export function createSettings() {
  const scroller = h('div', { class: 'blocks blocks--cards', 'data-scroller': 'x', 'data-focus-group': true, 'data-focus-restore': true });
  // The 360 theme shows settings like the console: a list on the left (first the categories,
  // then a category's settings) and a "Current Setting" panel on the right.
  // The bar, as on games: a big title and a line under it.
  const xsList = h('div', { class: 'xsettings__list', 'data-scroller': 'y', 'data-focus-group': true, 'data-focus-restore': true });
  const xsHead = h('div', { class: 'xsettings__infohead' });
  const xsValue = h('div', { class: 'xsettings__value' });
  const xsText = h('div', { class: 'xsettings__text' });
  // The 360 settings front page: a grid of big green tiles, as on the console.
  const xsGrid = h('div', { class: 'xsgrid', 'data-focus-group': true, 'data-focus-restore': true });
  const xsBox = h('div', { class: 'xsettings__box' }, xsList, h('div', { class: 'xsettings__info' }, xsHead, xsValue, xsText));
  // No title over the grid or a category's box: the tab name says where you are, as on the console.
  const xs = h('div', { class: 'xsettings', hidden: true }, xsGrid, xsBox);
  const el = h('section', { class: 'view view--settings' }, scroller, xs);
  let openCat = null;
  const CAT_TEXT = {
    system: 'Controllers, the Home button, starting up and system info.',
    display: 'The screen, the theme and its background, colours and animations.',
    audio: 'Interface sounds, sound packs, and which speakers play.',
    library: 'Which games Halcyon finds and shows, and their artwork.',
    steam: 'Steam on this computer, its downloads and Big Picture.',
    accounts: 'Achievements, and the accounts Halcyon signs in to.',
  };

  const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  const CAT_ORDER = ['system', 'display', 'audio', 'library', 'steam', 'accounts'];
  const CAT_LABEL = { system: 'System', display: 'Display', audio: 'Audio', library: 'Library', steam: 'Steam', accounts: 'Accounts' };
  const CAT_ICON = { system: 'x-console', display: 'screen', audio: 'x-speaker', library: 'list', steam: 'cloud', accounts: 'x-people' };
  function showInfo(target) {
    if (!target) return;
    const key = target.dataset.key || '';
    if (key.startsWith('cat:')) {
      const cat = key.slice(4);
      xsHead.textContent = 'Includes';
      xsValue.replaceChildren(...[...(scroller.querySelector(`[data-cat="${cat}"]`)?.querySelectorAll('.row__label') || [])].slice(0, 6).map((l) => h('div', null, l.textContent)));
      xsText.textContent = CAT_TEXT[cat] || '';
      return;
    }
    const sw = target.querySelector('.switch');
    const value = sw ? (sw.classList.contains('is-on') ? 'On' : 'Off') : target.querySelector('.row__hint')?.textContent || '';
    xsHead.textContent = value ? 'Current Setting' : '';
    xsValue.replaceChildren(...(value ? [h('div', null, value)] : []));
    xsText.textContent = help.get(key) || target.querySelector('.row__sub')?.textContent || '';
  }
  xs.addEventListener('nav-focus', (e) => showInfo(e.target.closest('.row') || e.target));
  /** Lay the cards out as the console's settings (360 theme). */
  function consoleLayout() {
    const cards = [...scroller.querySelectorAll('.block--card')];
    for (const c of cards) c.dataset.cat = c.querySelector('.block__title')?.textContent || '';
    scroller.hidden = true;
    xs.hidden = false;
    const front = !openCat || !cards.some((c) => c.dataset.cat === openCat);
    xsGrid.hidden = !front;
    xsBox.hidden = front;
    if (front) {
      openCat = null;
      // The categories, System first as on the console, then Storage and Turn off.
      const order = (cat) => { const i = CAT_ORDER.indexOf(cat); return i < 0 ? CAT_ORDER.length : i; };
      const tiles = cards.map((c) => c.dataset.cat).sort((a, b) => order(a) - order(b)).map((cat, i) => actionTile({
        key: `cat:${cat}`, label: CAT_LABEL[cat] || cap(cat), iconName: CAT_ICON[cat] || 'gear', tone: 'accent', size: 'square', index: i,
        onSelect: () => { openCat = cat; render(); const first = xsList.querySelector('[data-focus]'); if (first) focus.focus(first, { layer: focus.base() }); app.refreshChrome(); },
      }));
      tiles.push(
        actionTile({ key: 'xs:storage', label: 'Storage', iconName: 'folder', tone: 'accent', size: 'square', index: tiles.length, onSelect: () => app.storage() }),
        actionTile({ key: 'xs:power', label: 'Turn Off', iconName: 'power', tone: 'accent', size: 'square', index: tiles.length + 1, onSelect: () => app.guide({ select: 'power:suspend' }) }));
      xsGrid.replaceChildren(...tiles);
      return;
    }
    xsList.replaceChildren(...cards.find((c) => c.dataset.cat === openCat).querySelectorAll('.card > .row, .card > .row-heading'));
    showInfo(focus.base().current && xs.contains(focus.base().current) ? focus.base().current : xsList.querySelector('[data-focus]'));
  }
  let info = null;
  let autostart = false;
  let scrapeStatus = '';
  const help = new Map();

  function row({ key, label, sub, iconName, value, toggle, swatch, danger, onSelect, tip }) {
    if (tip) help.set(key, tip);
    const r = h('div', { class: `row${danger ? ' row--danger' : ''}`, 'data-focus': Boolean(onSelect), 'data-key': key },
      iconName && icon(iconName, 'row__icon row__icon--x'),
      h('div', { class: 'row__text' }, h('div', { class: 'row__label' }, label), sub && h('div', { class: 'row__sub' }, sub)),
      value != null && h('div', { class: 'row__hint' }, value),
      swatch && h('div', { class: 'row__swatch', 'data-accent': swatch }),
      toggle != null && h('div', { class: `switch${toggle ? ' is-on' : ''}` }, h('i')));
    if (onSelect) r.addEventListener('click', onSelect);
    return r;
  }

  /** A small title between groups of rows (in the 360 list too). */
  const heading = (text) => h('div', { class: 'row-heading' }, text);

  const card = (title, rows) => h('div', { class: 'block block--card' },
    h('h3', { class: 'block__title' }, title), h('div', { class: 'card' }, rows.filter(Boolean)));

  const set = (patch) => api.settings.set(patch);

  /** Which monitors' speakers Halcyon switches the sound to while it is on them. */
  // ---- sound: where it plays now, and where it plays on each screen
  let audio = { outputs: [], current: '', screens: [] };
  const refreshAudio = async () => {
    const [o, sc] = await Promise.all([api.audio.outputs().catch(() => null), api.audio.screens().catch(() => null)]);
    audio = { outputs: o?.outputs || [], current: o?.current || '', screens: sc?.screens || [] };
    if (!el.hidden) render();
  };
  const outputName = (id) => audio.outputs.find((o) => o.id === id)?.label || 'Unknown';
  const outputItems = (checked) => audio.outputs.map((o) => ({
    label: o.label, sub: [o.sub, !o.available && 'Nothing plugged in'].filter(Boolean).join(' · '), value: o.id,
    iconName: o.id.startsWith('hdmi:') ? 'tv' : /headphone/i.test(o.label) ? 'music' : 'sound', checked: o.id === checked,
  }));

  /** Settings › Audio › Sound output: send the sound somewhere now. */
  async function pickOutput() {
    await refreshAudio();
    if (!audio.outputs.length) { toast('No sound outputs found.', { title: 'Sound output', type: 'error' }); return; }
    const pick = await menu({ title: 'Sound output', subtitle: 'Where sound plays now', selected: audio.current, items: outputItems(audio.current) });
    if (!pick || pick === audio.current) return;
    await report(api.audio.use(pick));
    await refreshAudio();
  }

  /** Settings › Audio › Sound for each screen: one output per screen, used while Halcyon is on it. */
  async function pickScreenSound() {
    let selected = null;
    for (;;) {
      await refreshAudio();
      const screen = await menu({
        title: 'Sound for each screen', subtitle: 'While Halcyon is on a screen, sound plays here; it goes back when Halcyon leaves or closes', selected,
        items: audio.screens.map((sc) => ({ label: sc.name, value: sc.label, iconName: 'screen', hint: sc.sound ? sc.soundName : 'Don’t change', sub: sc.chosen ? null : 'Automatic', verb: 'Choose' })),
      });
      if (screen == null) return;
      selected = screen;
      const sc = audio.screens.find((x) => x.label === screen);
      const pick = await menu({
        title: sc.name, subtitle: 'Sound while Halcyon is on this screen', selected: sc.chosen || sc.sound || 'keep',
        items: [
          { label: 'Don’t change', sub: 'Leave the sound where it is', value: 'keep', iconName: 'exit', checked: sc.chosen === 'keep' },
          ...outputItems(sc.chosen && sc.chosen !== 'keep' ? sc.chosen : null),
          sc.chosen && { label: 'Automatic', sub: 'A TV gets its own HDMI sound; other screens leave it', value: 'auto', iconName: 'refresh' },
        ].filter(Boolean),
      });
      if (pick == null) continue;
      const map = { ...(state.lib.settings.screenAudio || {}) };
      if (pick === 'auto') delete map[screen]; else map[screen] = pick;
      await set({ screenAudio: map });
    }
  }

  // ---- start-up intro: Halcyon's animation, off, or a video kept in the config folder
  let bootVideos = [];
  const refreshBoot = () => api.boot.list().then((r) => { bootVideos = r?.videos || []; if (!el.hidden) render(); }).catch(() => {});
  const currentIntro = () => state.lib.settings.bootIntro || (state.lib.settings.bootAnimation === false ? 'off' : 'halcyon');
  function bootIntroName() {
    const cur = currentIntro();
    if (cur === 'off') return 'Off';
    if (cur.startsWith('video:')) return bootVideos.find((v) => v.id === cur.slice(6))?.name || 'Video';
    return 'Halcyon';
  }
  async function pickBootIntro() {
    for (;;) {
      await refreshBoot();
      const cur = currentIntro();
      const pick = await menu({
        title: 'Start-up intro', subtitle: 'Plays when Halcyon opens; A, B or Start skips it', selected: cur,
        items: [
          { label: 'Halcyon', sub: 'The Halcyon mark drawing itself', value: 'halcyon', iconName: 'spark', checked: cur === 'halcyon' },
          ...bootVideos.map((v) => ({ label: v.name, sub: 'Video', value: `video:${v.id}`, iconName: 'video', checked: cur === `video:${v.id}` })),
          { label: 'Off', sub: 'Straight to the dashboard', value: 'off', iconName: 'exit', checked: cur === 'off' },
          { label: 'Add a video…', sub: 'A .webm or .mp4; Halcyon keeps a copy in its config folder', value: '+add', iconName: 'plus' },
          bootVideos.length > 0 && { label: 'Remove a video…', value: '+remove', iconName: 'trash', danger: true },
        ].filter(Boolean),
      });
      if (pick == null) return;
      if (pick === '+add') {
        const file = await browse({ mode: 'video', title: 'Choose a boot video', start: '~/Downloads' });
        if (!file) continue;
        const r = await report(api.boot.add(file));
        if (r && r.ok) await set({ bootIntro: `video:${r.id}` });
        continue;
      }
      if (pick === '+remove') {
        const which = await menu({ title: 'Remove a video', items: bootVideos.map((v) => ({ label: v.name, value: v.id, iconName: 'trash', danger: true })) });
        if (which) await report(api.boot.remove(which));
        continue;
      }
      await set({ bootIntro: pick });
      return;
    }
  }

  /** The 360 theme's background. Each choice shows straight away behind the list. */
  async function pickBackground() {
    let selected = x360Background();
    for (;;) {
      const pick = await menu({
        title: 'Background', subtitle: 'Xbox 360 theme', selected,
        items: X360_BACKGROUNDS.map(([key, label, sub]) => ({ label, value: key, sub, checked: key === x360Background(), verb: 'Use' })),
      });
      if (pick == null || pick === x360Background()) return;
      selected = pick;
      await set({ x360Bg: pick });
    }
  }

  /** The 360 theme's options, each a switch. */
  // ---- the 360 theme's options, grouped by where they show
  // The top-right corner is one choice (it used to be three switches that overrode each other).
  const CORNER = [
    ['gamertag', 'Name and gamerscore', 'Your name and gamerscore beside your picture, as on the console. The clock moves to the bottom right.'],
    ['picture', 'Picture only', 'Just your profile picture. No name, gamerscore or clock.'],
    ['everything', 'Everything', 'Picture, name, gamerscore and hours played, controller, battery and the clock.'],
    ['clock', 'Clock and controller only', 'No picture or name: the controller, battery and the clock.'],
  ];
  const cornerNow = () => (!x360Option('profile') ? 'clock' : x360Option('pictureOnly') ? 'picture' : x360Option('gamertag') ? 'gamertag' : 'everything');
  const CORNER_SET = {
    gamertag: { profile: true, gamertag: true, pictureOnly: false },
    picture: { profile: true, pictureOnly: true },
    everything: { profile: true, gamertag: false, pictureOnly: false },
    clock: { profile: false, gamertag: false, pictureOnly: false },
  };
  const setX360 = (patch) => set({ x360: { ...(state.lib.settings.x360 || {}), ...patch } });

  async function pickThemeOptions() {
    let selected = null;
    const toggle = (key, label, sub) => ({ label, sub, value: `t:${key}`, checked: x360Option(key), verb: x360Option(key) ? 'Turn off' : 'Turn on' });
    for (;;) {
      const corner = CORNER.find(([k]) => k === cornerNow());
      const pick = await menu({
        title: 'Theme options', subtitle: 'Xbox 360 theme', selected,
        items: [
          { heading: 'Top of the screen' },
          { label: 'Section names', sub: 'Where home, games, movies & tv… sit', value: 'tabs', hint: x360Option('centerTabs') ? 'Centred' : 'Left', iconName: 'list', verb: 'Change' },
          { label: 'Top-right corner', sub: 'Your picture, name, gamerscore and the clock', value: 'corner', hint: corner[1], iconName: 'user', verb: 'Choose' },
          toggle('gamerscore', 'Show gamerscore', 'Under your name at the top right'),
          { heading: 'Bottom of the screen' },
          { label: 'Button hints', sub: x360Option('fewHints') ? 'Only A, X and Y on the main pages; menus and the player show them all' : 'Every button the page uses', value: 'hints', hint: x360Option('fewHints') ? 'A, X and Y only' : 'All', iconName: 'pad', verb: 'Change' },
          { heading: 'Games' },
          { label: 'Games front page', sub: 'Opens on My Games, Browse Games and Search Games, as on the console; the covers are behind My Games (to play) and Browse Games (to download)', value: 'gamesFront', checked: (state.lib.settings.x360 || {}).gamesFront === true, verb: (state.lib.settings.x360 || {}).gamesFront === true ? 'Turn off' : 'Turn on' },
          { heading: 'Tiles and covers' },
          toggle('glow', 'Lime focus glow', 'The selected tile gets a bright green border and glow and lifts forward'),
          toggle('names', 'Names on every cover', 'A dark name bar along the bottom of each cover, not only the selected one'),
          toggle('roomy', 'Roomier covers', 'A little more space between covers'),
          toggle('scrollCue', 'Position count and edge fade', 'A “12 / 236” count by the games and a soft fade at the right edge'),
          toggle('flat', 'Flat buttons', 'Show, Search, View and Sort as flat dark tiles instead of white ones'),
          { heading: 'Background' },
          toggle('wash', 'Game art wash', 'A faint, blurred wash of the selected game’s art behind the top of the screen'),
        ],
      });
      if (pick == null) return;
      selected = pick;
      if (pick.startsWith('t:')) { const key = pick.slice(2); await setX360({ [key]: !x360Option(key) }); continue; }
      if (pick === 'gamesFront') { await setX360({ gamesFront: (state.lib.settings.x360 || {}).gamesFront !== true }); continue; }
      if (pick === 'tabs') { await setX360({ centerTabs: !x360Option('centerTabs') }); continue; }
      if (pick === 'hints') { await setX360({ fewHints: !x360Option('fewHints') }); continue; }
      if (pick === 'corner') {
        const c = await menu({
          title: 'Top-right corner', subtitle: 'What shows at the top right of the screen', selected: cornerNow(),
          items: CORNER.map(([k, label, sub]) => ({ label, sub, value: k, checked: k === cornerNow() })),
        });
        if (c && c !== cornerNow()) await setX360(CORNER_SET[c]);
      }
    }
  }

  /** RetroAchievements: sign in (username and Web API key), refresh or sign out. */
  async function retroMenu() {
    const ra = state.lib.retro;
    const pick = await menu({
      title: 'RetroAchievements',
      subtitle: ra ? `Signed in as ${ra.user}` : 'Your username and the Web API key from retroachievements.org › Settings',
      items: ra ? [
        { label: 'Refresh now', value: 'sync', iconName: 'refresh', sub: 'Fetch your latest unlocks' },
        { label: 'Sign out', value: 'out', iconName: 'exit', danger: true },
      ] : [
        { label: 'Sign in', value: 'in', iconName: 'login', sub: 'Username, then Web API key' },
      ],
    });
    if (pick === 'in') {
      const user = await keyboard({ title: 'RetroAchievements username', placeholder: 'Username' });
      if (!user || !user.trim()) return;
      const key = await keyboard({ title: 'RetroAchievements Web API key', placeholder: 'From retroachievements.org › Settings › Keys', secret: true });
      if (!key || !key.trim()) return;
      const r = await api.retro.signIn(user, key);
      if (!r.ok) { toast(r.error, { type: 'error', title: 'RetroAchievements' }); return; }
      toast(`Signed in as ${r.user}. Your games are on their way.`, { title: 'RetroAchievements', iconName: 'star' });
    }
    if (pick === 'sync') { const r = await api.retro.sync(); if (r && r.ok === false && r.error) toast(r.error, { type: 'error', title: 'RetroAchievements' }); else toast(`${r?.games ?? 0} games with achievements`, { title: 'RetroAchievements', iconName: 'refresh' }); }
    if (pick === 'out') await api.retro.signOut();
  }

  async function pickMonitor() {
    const list = await api.system.displays().catch(() => []);
    const cur = state.lib.settings.monitor || '';
    const pick = await menu({
      title: 'Monitor',
      subtitle: 'The screen Halcyon (and its Guide over games) fills',
      selected: cur || '@auto',
      items: [
        { label: 'Automatic', value: '@auto', iconName: 'screen', checked: !cur, sub: 'Wherever the desktop opens it' },
        { heading: 'Monitors' },
        ...list.map((d) => ({
          label: d.name, value: d.label, iconName: 'screen', checked: cur === d.label,
          sub: [d.maker, d.port, `${d.width} × ${d.height}`, d.primary && 'primary', d.current && 'Halcyon is here now'].filter(Boolean).join(' · '),
        })),
        cur && !list.some((d) => d.label === cur) && { label: cur.split(' - ')[1] || cur, value: cur, iconName: 'screen', checked: true, sub: 'Not connected right now' },
      ],
    });
    if (pick == null) return;
    await set({ monitor: pick === '@auto' ? '' : pick });
  }

  function render() {
    const s = state.lib.settings;
    const installs = state.lib.steam.installs;
    const hasKey = Boolean(state.lib.scraper?.hasKey);
    const account = state.lib.steamAccount || {};
    const theme = THEMES.find((t) => t[0] === s.theme) || THEMES[0];
    help.clear();

    const x360 = s.theme === 'x360';
    scroller.replaceChildren(
      card('system', [
        heading('Controllers'),
        row({ key: 'pads', label: 'Controllers & Bluetooth', iconName: 'pad', sub: state.pads.length ? state.pads.map((p) => p.name).join(', ') : 'Pair a wireless controller, or plug one in at any time', value: state.pads.length ? `${state.pads.length} connected` : 'None', onSelect: openControllers, tip: 'Pair wireless controllers, see their battery, connect, disconnect or forget them' }),
        row({ key: 'padLights', label: 'Player colours on PlayStation pads', iconName: 'pad', value: state.lib.settings.padLights === false ? 'Off' : 'On', onSelect: async () => { await set({ padLights: state.lib.settings.padLights === false }); if (state.lib.settings.padLights !== false) api.system.padLights().catch(() => {}); }, tip: 'Sets DualShock 4 and DualSense light bars to the player’s colour (1 blue, 2 red, 3 green, 4 pink), like the 360’s ring of light' }),
        row({ key: 'homeButton', label: 'Home button opens the Guide', iconName: 'home', toggle: s.homeButtonGuide !== false,
          sub: s.homeButtonGuide === false ? 'Steam keeps the Home button' : home.steamReleased ? 'Over any game · Steam told to leave it alone' : home.steamConnected === false ? 'Over any game · turn on Steam download controls too' : 'Over any game',
          onSelect: () => set({ homeButtonGuide: s.homeButtonGuide === false }),
          tip: 'Opens Halcyon’s Guide over any game or the desktop. It keeps Steam’s “Guide button focuses Steam” turned off, checking every few seconds and when a controller connects, since Steam sometimes turns it back on. Turning this off hands the Home button back to Steam.' }),
        heading('Startup and Shutdown'),
        row({ key: 'autostart', label: 'Start Halcyon on login', iconName: 'login', toggle: autostart, onSelect: toggleAutostart, tip: 'Boots straight into the dashboard when you sign in to your desktop' }),
        row({ key: 'dim', label: 'Dim the screen when idle', iconName: 'moon', toggle: s.dimWhenIdle !== false, onSelect: () => set({ dimWhenIdle: s.dimWhenIdle === false }), tip: 'After five minutes without input. Any button wakes it. Never while a video or music plays.' }),
        !x360 && row({ key: 'storage', label: 'Storage', iconName: 'folder', sub: 'What your games take up on each drive; uninstall from here', onSelect: () => app.storage() }),
        !x360 && row({ key: 'power', label: 'Power', iconName: 'power', sub: 'Sleep, restart, shut down or exit', danger: true, onSelect: () => app.guide({ select: 'power:suspend' }) }),
        heading('System Info'),
        row({ key: 'about', label: 'Halcyon', iconName: 'info', value: info?.version || '', sub: info ? info.configFile : '', onSelect: () => {}, tip: info ? `Version ${info.version} · Electron ${info.electron}. Settings are kept in ${info.configFile}.` : '' }),
      ]),
      card('display', [
        heading('Screen'),
        row({ key: 'monitor', label: 'Monitor', iconName: 'screen', value: s.monitor ? (s.monitor.split(' - ')[1] || s.monitor) : 'Automatic', onSelect: pickMonitor, tip: 'Which screen Halcyon fills' }),
        row({ key: 'askScreenAtStart', label: 'Ask which screen at start', iconName: 'screen', toggle: s.askScreenAtStart !== false, onSelect: () => set({ askScreenAtStart: s.askScreenAtStart === false }), tip: 'When Halcyon starts with more than one screen connected, it asks where to open (on the screen you started it from), then goes there. Left alone for 10 seconds, it opens on the screen used last time. Off: it opens on the chosen Monitor straight away.' }),
        row({ key: 'fullscreen', label: 'Fullscreen', iconName: 'screen', toggle: s.fullscreen, onSelect: () => set({ fullscreen: !s.fullscreen }), tip: 'F11 also toggles fullscreen' }),
        heading('Theme'),
        row({ key: 'theme', label: 'Theme', iconName: 'layers', value: theme[1],
          onSelect: () => set({ theme: THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length][0] }), tip: `${theme[2]}. Select to switch; the accent color applies to every theme.` }),
        x360 && row({ key: 'x360Bg', label: 'Background', iconName: 'image', value: (X360_BACKGROUNDS.find(([k]) => k === x360Background()) || X360_BACKGROUNDS[0])[1], onSelect: pickBackground, tip: 'The 360 theme’s backdrop: the soft grey glow, the 2011 dashboard’s, or a few others' }),
        x360 && row({ key: 'themeOptions', label: 'Theme options', iconName: 'gear', onSelect: pickThemeOptions, tip: 'The 360 theme’s own touches, grouped by where they show: the section names and top-right corner, the button hints, tiles and covers, and the background' }),
        row({ key: 'accent', label: 'Accent color', iconName: 'palette', value: s.accent[0].toUpperCase() + s.accent.slice(1), swatch: s.accent,
          onSelect: () => set({ accent: ACCENTS[(ACCENTS.indexOf(s.accent) + 1) % ACCENTS.length] }), tip: 'Cycles through the available accent colors' }),
        heading('Animations'),
        row({ key: 'bootIntro', label: 'Start-up intro', iconName: 'spark', value: bootIntroName(), onSelect: pickBootIntro, tip: 'What plays when Halcyon opens: its own animation, nothing, or a boot video you add (A, B or Start skips it)' }),
        row({ key: 'launchScene', label: 'Game start animation', iconName: 'spark', toggle: s.launchScene !== false, onSelect: () => set({ launchScene: s.launchScene === false }), sub: s.launchScene !== false ? 'The Halcyon intro plays while a game starts' : 'Off: a simple loading card', tip: 'Dawn over the sea, a kingfisher, the Halcyon card, then the game’s title until it opens. Off shows the simple loading card.' }),
      ]),
      card('audio', [
        row({ key: 'sounds', label: 'Interface sounds', iconName: 'sound', toggle: s.sounds, onSelect: () => set({ sounds: !s.sounds }), tip: 'The sounds for moving, selecting, menus and notifications' }),
        row({ key: 'soundPack', label: 'Sound pack', iconName: 'music', value: packName(s.soundPack), onSelect: pickSoundPack, tip: 'Steam Deck sound loader packs work as they are. Packs live in your Halcyon config folder under “sounds”.' }),
        bootChoicesNow().length > 1 && row({ key: 'bootSound', label: 'Start-up sound', iconName: 'spark', value: bootSoundName(), onSelect: pickBootSound, tip: 'Which of the sound pack’s start-up sounds plays when Halcyon opens' }),
        row({ key: 'soundOutput', label: 'Sound output', iconName: 'sound', value: audio.current ? outputName(audio.current) : '', onSelect: pickOutput, tip: 'Where sound plays right now: Line Out, headphones, a USB device, or a screen’s HDMI / DisplayPort sound' }),
        row({ key: 'screenAudio', label: 'Sound for each screen', iconName: 'tv', value: `${audio.screens.filter((x) => x.sound).length} of ${audio.screens.length} set`, onSelect: pickScreenSound, tip: 'For each screen, the output sound switches to while Halcyon is on it (one each), or Don’t change. Sound goes back to how it was when Halcyon leaves the screen or closes.' }),
      ]),
      card('library', [
        heading('Games'),
        row({ key: 'rescan', label: 'Rescan library', iconName: 'refresh', value: fmt.count(state.lib.games.filter((g) => g.source !== 'app').length, 'game'), onSelect: () => report(api.library.rescan()), tip: 'Looks again for Steam games, emulated games and PC ports' }),
        row({ key: 'add', label: 'Add a game', iconName: 'plus', sub: 'Any program or command', onSelect: async () => { const id = await addGame(); if (id) app.go('games', { filter: 'all', enter: true, focusKey: `g:${id}` }); }, tip: 'Any program or command, with its own artwork' }),
        row({ key: 'systems', label: 'Emulators and ROM folders', iconName: 'chip', onSelect: () => app.go('systems', { enter: true }), tip: 'Which systems Halcyon finds games for, where their ROMs are, and the emulators that play them' }),
        heading('What’s shown'),
        row({ key: 'controllerOnly', label: 'Hide games without controller support', iconName: 'pad', toggle: s.controllerOnly,
          sub: s.controllerOnly ? `${fmt.count(noPadGames().length, 'game')} hidden` : null,
          onSelect: () => set({ controllerOnly: !s.controllerOnly }),
          tip: 'Uses Steam’s store listing. Change a single game from its options menu; hidden ones are under Collections › No controller.' }),
        row({ key: 'showHidden', label: 'Show hidden games', iconName: 'eyeOff', toggle: s.showHidden, onSelect: () => set({ showHidden: !s.showHidden }), tip: 'Games you hid from their options menu come back into view' }),
        account.hasKey && row({ key: 'steam:uninstalled', label: 'Show games that are not installed', iconName: 'download', toggle: s.showUninstalled !== false, onSelect: () => set({ showUninstalled: s.showUninstalled === false }), tip: 'Steam games you own but haven’t installed, ready to install from Halcyon' }),
        heading('Artwork'),
        row({ key: 'remoteArt', label: 'Use Steam’s artwork server', iconName: 'image', toggle: s.remoteArt, onSelect: () => set({ remoteArt: !s.remoteArt }), tip: 'Fetches Steam covers from Steam’s CDN when they are not cached locally' }),
        row({ key: 'sgdbKey', label: 'SteamGridDB API key', iconName: 'key', value: hasKey ? 'Saved' : 'Not set', onSelect: editKey, tip: 'Free from steamgriddb.com › Preferences › API. Ctrl+V pastes into the keyboard.' }),
        row({ key: 'scrape', label: 'Fetch missing artwork', iconName: 'download', sub: scrapeStatus || (hasKey ? 'Covers and backgrounds from SteamGridDB' : 'Add an API key first'), onSelect: hasKey ? fetchArt : editKey, tip: 'Covers and backgrounds from SteamGridDB for every game that has none' }),
      ]),
      card('steam', [
        heading('Steam on this computer'),
        ...installs.map((inst, i) => row({
          key: `steam:${i}`, label: KIND[inst.kind] || 'Steam', iconName: 'cloud', value: fmt.count(inst.gameCount, 'game'),
          sub: `${fmt.count(inst.gameCount, 'game')} · ${fmt.count(inst.libraries.length, 'library folder')}`,
          onSelect: inst.kind === 'custom' ? () => removeRoot(inst.root) : () => showLibraries(inst),
          tip: inst.root,
        })),
        !installs.length && row({ key: 'steam:none', label: 'Steam not detected', iconName: 'warn', sub: 'Add your Steam folder below if it lives somewhere unusual' }),
        row({ key: 'steam:add', label: 'Add Steam folder', iconName: 'plus', sub: 'A folder that contains “steamapps”', onSelect: addRoot, tip: 'A folder that contains “steamapps”, if Steam lives somewhere unusual' }),
        installs.length > 0 && row({ key: 'steam:key', label: 'Steam Web API key', iconName: 'key', value: account.hasKey ? `${account.owned} owned` : 'Not set', onSelect: editSteamKey,
          tip: 'Lets Halcyon list games you own but have not installed, and show achievements. Free from steamcommunity.com/dev/apikey; keep it private.' }),
        installs.length > 0 && heading('Downloads and launching'),
        installs.length > 0 && row({ key: 'steam:downloads', label: 'Download controls', iconName: 'download', toggle: dl.enabled,
          sub: dl.enabled ? (dl.connected ? 'Connected to Steam' : 'Restart Steam to finish') : 'Pause, resume, reorder and update from Halcyon',
          onSelect: toggleDownloads, tip: 'Uses Steam’s debugging port (the Decky Loader method). While on, any program on this computer can control Steam.' }),
        installs.length > 0 && row({ key: 'steam:queue', label: 'Downloads', iconName: 'download', onSelect: () => app.downloads(), tip: 'What Steam is downloading, in the 360-style download manager' }),
        installs.length > 0 && row({ key: 'steam:shaders', label: 'Skip shader processing', iconName: 'spark', toggle: Boolean(s.steamSkipShaders), onSelect: () => set({ steamSkipShaders: !s.steamSkipShaders }),
          sub: s.steamSkipShaders ? 'Skipped automatically' : 'Press A on the launch screen to skip',
          tip: 'Steam’s “Processing Vulkan shaders” before a game. Skipping starts the game sooner; it may stutter a little at first. Needs download controls.' }),
        installs.length > 0 && heading('Big Picture'),
        installs.length > 0 && row({ key: 'steam:bigpicture', label: 'Big Picture for store and installs', iconName: 'pad', toggle: Boolean(s.steamBigPicture), onSelect: () => set({ steamBigPicture: !s.steamBigPicture }),
          tip: 'Switches Steam to Big Picture when you buy or install a game, so Steam’s own screens work with the controller. Games themselves start without it.' }),
        installs.length > 0 && row({ key: 'steam:bpm', label: 'Open Big Picture', iconName: 'tv', sub: 'Steam’s controller mode; close it again from the Guide', onSelect: () => report(api.steam.openBigPicture()), tip: 'Steam’s controller mode; close it again from the Guide' }),
        installs.length > 0 && row({ key: 'steam:open', label: 'Open Steam', iconName: 'screen', onSelect: () => report(api.steam.open()), tip: 'Steam’s desktop window' }),
      ]),
      card('accounts', [
        heading('Friends'),
        row({ key: 'friends', label: 'Friends', iconName: 'x-people', value: account.hasKey ? `${onlineFriends().length} online` : 'Needs a Steam key', onSelect: () => (account.hasKey ? openFriends() : editSteamKey()), tip: 'Your Steam friends: who’s online and what they’re playing. Join their game, play the same one, or chat in Steam. Needs your Steam Web API key (Settings › Steam).' }),
        row({ key: 'friendNotices', label: 'Friend notifications', iconName: 'x-note', toggle: s.friendNotices !== false, onSelect: () => set({ friendNotices: s.friendNotices === false }), tip: 'A note when a friend comes online or starts playing a game' }),
        heading('Achievements'),
        row({ key: 'retro', label: 'RetroAchievements', iconName: 'trophy', value: state.lib.retro ? state.lib.retro.user : 'Not signed in', onSelect: retroMenu,
          sub: state.lib.retro ? `${Object.keys(state.lib.retroGames || {}).length} games with achievements` : null,
          tip: 'Achievements from retroachievements.org for emulated games. Sign in with your username and the Web API key from your RetroAchievements settings page; the key stays on this computer.' }),
        row({ key: 'achToasts', label: 'Achievement notifications', iconName: 'x-note', toggle: s.achievementToasts !== false, onSelect: () => set({ achievementToasts: s.achievementToasts === false }),
          sub: s.achievementToasts !== false ? 'Shown over your game when you unlock one' : 'Off', tip: 'An Xbox 360-style “Achievement unlocked”, with your sound pack’s achievement sound. Steam ones appear the moment they unlock; RetroAchievements within a minute.' }),
        s.achievementToasts !== false && row({ key: 'achTest', label: 'Try the achievement notification', iconName: 'play', onSelect: () => api.achievements.testToast(), tip: 'Shows one now, as it would look over a game' }),
        heading('YouTube'),
        row({ key: 'youtubeAdblock', label: 'Block YouTube ads', iconName: 'video', toggle: s.youtubeAdblock !== false,
          sub: s.youtubeAdblock !== false ? 'Ads are left out of YouTube TV before it plays them' : 'YouTube TV plays its ads',
          onSelect: () => set({ youtubeAdblock: s.youtubeAdblock === false }),
          tip: 'Halcyon removes the ad bookings from YouTube’s own TV replies, so the TV app never asks for an ad. Takes effect even while YouTube is open.' }),
        row({ key: 'youtubeSignOut', label: 'Sign out of YouTube', iconName: 'exit', danger: true, onSelect: () => report(api.youtube.signOut()), tip: 'Forgets the TV sign-in Halcyon keeps for YouTube' }),
      ]));
    if (document.body.dataset.theme === 'x360') consoleLayout();
    else { xs.hidden = true; scroller.hidden = false; }
  }

  async function editKey() {
    if (state.lib.scraper?.hasKey) {
      const pick = await menu({ title: 'SteamGridDB API key', subtitle: 'A key is saved on this computer.', items: [
        { label: 'Replace key', value: 'replace', iconName: 'key' },
        { label: 'Remove key', value: 'remove', iconName: 'trash', danger: true },
      ] });
      if (pick === 'remove') await report(api.scraper.setKey(''));
      if (pick !== 'replace') return;
    }
    const key = await keyboard({ title: 'SteamGridDB API key — steamgriddb.com › Preferences › API', placeholder: 'Paste with Ctrl+V or type it in' });
    if (!key || !key.trim()) return;
    await report(api.scraper.setKey(key), 'API key checked and saved');
  }

  async function editSteamKey() {
    if (state.lib.steamAccount?.hasKey) {
      const pick = await menu({ title: 'Steam Web API key', subtitle: `A key is saved on this computer. Steam lists ${state.lib.steamAccount.owned} games on your account.`, items: [
        { label: 'Refresh owned games', value: 'refresh', iconName: 'refresh' },
        { label: 'Replace key', value: 'replace', iconName: 'key' },
        { label: 'Remove key', value: 'remove', iconName: 'trash', danger: true, sub: 'Uninstalled games disappear from the library' },
      ] });
      if (pick === 'refresh') await report(api.library.rescan(), 'Library and owned games refreshed');
      if (pick === 'remove') await report(api.steam.setKey(''));
      if (pick !== 'replace') return;
    }
    const key = await keyboard({ title: 'Steam Web API key — steamcommunity.com/dev/apikey', placeholder: 'Paste with Ctrl+V or type it in' });
    if (!key || !key.trim()) return;
    const res = await report(api.steam.setKey(key));
    if (res && res.ok) toast(res.count ? `Steam lists ${res.count} games on your account` : 'Steam accepted the key but listed no games. Is your game details privacy set to public?', { title: 'Steam key saved', iconName: 'key', ms: res.count ? 3600 : 9000 });
  }

  async function fetchArt() {
    if (scrapeStatus) return;
    scrapeStatus = 'Looking…';
    render();
    const res = await report(api.scraper.run());
    scrapeStatus = '';
    render();
    app.refreshChrome();
    if (res && res.ok) {
      toast(res.tried ? `Artwork found for ${res.found} of ${fmt.count(res.tried, 'game')}` : 'Every game already has artwork', { title: 'SteamGridDB', iconName: 'image' });
    }
  }

  let dl = { enabled: false, connected: false };
  let home = {};
  const refreshHome = () => api.home.status().then((st) => { home = st; if (!el.hidden) render(); }).catch(() => {});
  const refreshDl = () => api.downloads.status().then((st) => { dl = st; if (!el.hidden) render(); }).catch(() => {});
  async function toggleDownloads() {
    if (dl.enabled) await disableControls(); else await enableControls();
    await refreshDl();
    app.refreshChrome();
  }

  let packs = [];
  const packName = (id) => (id ? (packs.find((p) => p.id === id)?.name || id) : 'Built-in');
  const refreshPacks = () => api.sounds.list().then((r) => { packs = r.packs || []; if (!el.hidden) render(); }).catch(() => {});

  async function pickSoundPack() {
    await refreshPacks();
    const cur = state.lib.settings.soundPack || '';
    const pick = await menu({
      title: 'Sound pack',
      subtitle: 'Interface sounds for moving, selecting, menus and notifications',
      selected: cur,
      items: [
        { label: 'Built-in', value: '', iconName: 'sound', sub: 'Halcyon’s own soft tones', checked: !cur },
        ...packs.map((p) => ({ label: p.name, value: p.id, iconName: 'sound', sub: [p.author && `by ${p.author}`, `${p.events} sounds`].filter(Boolean).join(' · '), checked: cur === p.id })),
        { label: 'Add a sound pack…', value: '+add', iconName: 'plus', sub: 'A folder of sounds, such as a Steam Deck sound pack' },
      ],
    });
    if (pick == null) return;
    if (pick === '+add') {
      const dir = await browse({ mode: 'dir', title: 'Choose a sound pack folder', start: '~/Downloads' });
      if (!dir) return;
      const res = await report(api.sounds.import(dir));
      if (res && res.ok) { await refreshPacks(); await set({ soundPack: res.id }); toast(`${res.events} sounds ready`, { title: res.name, iconName: 'sound' }); }
      return;
    }
    if (pick !== cur) await set({ soundPack: pick });
  }

  // Start-up sounds the chosen pack offers (when it has more than one).
  const bootChoicesNow = () => packs.find((p) => p.id === state.lib.settings.soundPack)?.bootChoices || [];
  function bootSoundName() {
    const list = bootChoicesNow();
    return (list.find((c) => c.file === state.lib.settings.bootSound) || list[0])?.name || '';
  }
  async function pickBootSound() {
    const list = bootChoicesNow();
    const cur = (list.find((c) => c.file === state.lib.settings.bootSound) || list[0])?.file;
    const pick = await menu({
      title: 'Start-up sound', subtitle: 'Plays when Halcyon opens', selected: cur,
      items: list.map((c) => ({ label: c.name, value: c.file, iconName: 'sound', checked: c.file === cur })),
    });
    if (pick == null || pick === cur) return;
    await set({ bootSound: pick });
    // Let it be heard straight away.
    setTimeout(() => sfx.boot(), 900);
  }

  async function toggleAutostart() {
    const want = !autostart;
    const result = await report(api.system.setAutostart(want), want ? 'Halcyon will start when you log in' : 'Halcyon will no longer start on login');
    if (!result || result.ok !== false) autostart = want;
    render();
    app.refreshChrome();
  }

  async function addRoot() {
    const dir = await browse({ mode: 'dir', title: 'Choose a Steam folder', start: '~' });
    if (dir) await report(api.steam.addRoot(dir));
  }

  async function removeRoot(root) {
    const pick = await menu({ title: 'Added Steam folder', subtitle: root, items: [{ label: 'Remove this folder', value: 'rm', iconName: 'trash', danger: true }] });
    if (pick === 'rm') await report(api.steam.removeRoot(root));
  }

  function showLibraries(inst) {
    return menu({
      title: KIND[inst.kind] || 'Steam',
      subtitle: inst.root,
      items: [{ heading: 'Library folders' }, ...inst.libraries.map((l) => ({ label: l, value: 'noop', iconName: 'folder', disabled: true })),
        { label: 'Open the games view', value: 'ok', iconName: 'grid' }],
    }).then((v) => { if (v === 'ok') app.go('games', { filter: 'steam', enter: true }); });
  }

  api.on('scrape:progress', ({ done, total }) => {
    if (!scrapeStatus) return;
    scrapeStatus = `Checked ${done} of ${total}…`;
    const sub = el.querySelector('[data-key="scrape"] .row__sub');
    if (sub) sub.textContent = scrapeStatus;
  });
  refreshPacks();
  refreshBoot();
  refreshAudio();
  refreshDl();
  refreshHome();
  api.on('library:changed', () => { if (!el.hidden) refreshHome(); });
  api.app.info().then((i) => { info = i; if (!el.hidden) render(); });
  api.system.status().then((st) => { autostart = Boolean(st.autostart); if (!el.hidden) render(); }).catch(() => {});

  /** Open settings on one category, with a row selected (systems comes back to Library this way). */
  app.settingsCategory = (cat, rowKey = null) => {
    app.go('settings', { enter: true });
    if (document.body.dataset.theme !== 'x360') return;
    openCat = cat;
    render();
    const row = (rowKey && focus.byKey(xsList, rowKey)) || xsList.querySelector('[data-focus]');
    if (row) focus.focus(row, { layer: focus.base() });
    app.refreshChrome();
  };

  return {
    id: 'settings',
    label: 'settings',
    el,
    render,
    defaultFocus: () => (xs.hidden ? scroller : openCat ? xsList : xsGrid).querySelector('[data-focus]'),
    onAction: () => false,
    onBack() {
      // In a category (360 layout), B goes back to the list of categories.
      if (!xs.hidden && openCat) {
        const was = openCat;
        openCat = null;
        render();
        const row = focus.byKey(el, `cat:${was}`);
        if (row) focus.focus(row, { layer: focus.base() });
        app.refreshChrome();
        return true;
      }
      return false;
    },
    hints: (target) => [{ a: 'accept', label: target?.querySelector('.switch') ? 'Toggle' : target?.classList.contains('tile') ? 'Open' : 'Select' }],
    context(target) {
      const label = target?.querySelector('.row__label')?.textContent;
      return label ? { title: label, meta: [help.get(target.dataset.key) || target.querySelector('.row__sub')?.textContent].filter(Boolean) } : null;
    },
    backdrop: () => [],
  };
}
