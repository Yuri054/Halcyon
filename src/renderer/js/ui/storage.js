// Storage, like the 360's: a centred box with the drives on the left and, beside them, a grey
// panel showing the selected drive's space as one bar (games, everything else, free) or the
// selected game's picture and facts. A drive opens to its games, largest first (Y sorts them
// by size, name or when last played); A on a game offers Play and Uninstall. Opened from
// Settings and the Guide.
import { h, icon } from '../core/dom.js';
import { api, state, game as findGame, fmt } from '../core/state.js';
import { app } from '../core/bus.js';
import { openPanel } from './dialog.js';
import { toast } from './toast.js';
import { artImg } from './art.js';
import { uninstallGame } from './gamemenu.js';
import { cardPending, cardIn } from './card.js';

const size = (n) => (n >= 1024 ** 4 ? `${(n / 1024 ** 4).toFixed(1)} TB` : fmt.size(n) || '0 B');
const driveName = (d) => (d.mount === '/' ? 'System drive' : d.mount.split('/').filter(Boolean).pop() || d.mount);
const gamesSize = (d) => d.games.reduce((n, g) => n + g.size, 0);
const pct = (n, of) => (of ? Math.max(0, Math.min(100, (n / of) * 100)) : 0);

const SORTS = [
  ['size', 'Largest first', (a, b) => b.size - a.size],
  ['name', 'A – Z', (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })],
  ['played', 'Played longest ago', (a, b) => (a.lastPlayed || 0) - (b.lastPlayed || 0)],
];

/** The grey panel beside the list. */
function infoPane() {
  const el = h('div', { class: 'stview' });
  /** A drive: its name and path, the space bar and what's in it. */
  function drive(d) {
    const games = gamesSize(d);
    const used = d.total ? d.total - d.free : games;
    const other = Math.max(0, used - games);
    el.replaceChildren(
      h('div', { class: 'stview__icon' }, icon('folder')),
      h('div', { class: 'stview__name' }, driveName(d)),
      h('div', { class: 'stview__path' }, d.mount),
      d.total ? h('div', { class: 'stview__bar' },
        h('i', { class: 'is-games', style: { width: `${pct(games, d.total)}%` } }),
        h('i', { class: 'is-other', style: { width: `${pct(other, d.total)}%` } })) : '',
      h('div', { class: 'stview__legend' },
        h('div', null, h('span', { class: 'stview__dot is-games' }), 'Games', h('b', null, size(games))),
        d.total ? h('div', null, h('span', { class: 'stview__dot is-other' }), 'Everything else', h('b', null, size(other))) : '',
        d.total ? h('div', null, h('span', { class: 'stview__dot is-free' }), 'Free space', h('b', null, size(d.free))) : ''),
      h('div', { class: 'stview__facts' },
        d.total ? fact('Capacity', size(d.total)) : '',
        fact('Games here', String(d.games.length)),
        d.games[0] ? fact('Largest', `${d.games[0].name} · ${size(d.games[0].size)}`) : ''));
  }
  /** A game: its picture, size and share of the drive, when it was last played. */
  function game(g, d) {
    const lib = findGame(g.id);
    const urls = lib ? [...lib.art.hero, ...lib.art.cover] : [];
    el.replaceChildren(
      h('div', { class: 'stview__art' }, icon('pad', 'stview__articon'), urls.length ? artImg(urls, 'stview__img', { lazy: false }) || '' : ''),
      h('div', { class: 'stview__name' }, g.name),
      h('div', { class: 'stview__path' }, g.platform || ''),
      d.total ? h('div', { class: 'stview__bar' }, h('i', { class: 'is-games', style: { width: `${Math.max(0.6, pct(g.size, d.total))}%` } })) : '',
      h('div', { class: 'stview__facts' },
        fact('Size', g.size ? size(g.size) : 'Not measured'),
        d.total && g.size ? fact('Of this drive', `${pct(g.size, d.total).toFixed(1)}%`) : '',
        fact('Last played', g.lastPlayed ? fmt.ago(g.lastPlayed).replace(/^Played /, '') : 'Never'),
        lib?.playtimeMin ? fact('Time played', fmt.playtime(lib.playtimeMin)) : '',
        fact('Folder', g.folder)));
  }
  const fact = (k, v) => h('div', { class: 'stview__fact' }, h('span', null, k), h('b', null, v));
  return { el, drive, game };
}

export async function openStorage() {
  const panel = openPanel();
  panel.el.classList.add('layer--storage');
  cardPending(panel.el);
  let drives = [];
  const load = async () => { drives = (await api.storage.info().catch(() => [])) || []; };
  await load();
  if (!drives.length) { await panel.close(); toast('Halcyon found no installed games to measure.', { title: 'Storage' }); return; }
  const info = infoPane();
  panel.el.querySelector('.panel').append(info.el);
  // The panel follows the selection.
  let showFor = () => {};
  panel.el.addEventListener('nav-focus', (e) => { const row = e.target.closest?.('.row'); if (row) showFor(row.itemValue); });

  let first = true;
  let selected = null;
  for (;;) {
    showFor = (v) => { const d = drives.find((x) => x.mount === v); if (d) info.drive(d); };
    const asking = panel.ask({
      title: 'Storage',
      subtitle: `${fmt.count(drives.reduce((n, d) => n + d.games.length, 0), 'game')} on ${fmt.count(drives.length, 'drive')}`,
      selected,
      items: drives.map((d) => ({
        label: driveName(d), value: d.mount, iconName: 'folder', verb: 'Open', cls: 'row--drive',
        sub: d.total ? `${size(d.free)} free of ${size(d.total)}` : d.mount,
        hint: fmt.count(d.games.length, 'game'),
        meter: d.total ? Math.round(pct(d.total - d.free, d.total)) : null,
      })),
    });
    if (first) { first = false; cardIn(panel.el, panel.el.querySelector('.panel')); }
    showFor(selected || drives[0].mount);
    const pick = await asking;
    if (pick == null) break;
    selected = pick;
    const drive = drives.find((d) => d.mount === pick);
    if (drive) {
      await showDrive(panel, drive, info, (fn) => { showFor = fn; });
      await load();
    }
  }
  await panel.close();
}

async function showDrive(panel, drive, info, follow) {
  let selected = null;
  let sort = 0;
  for (;;) {
    const games = [...drive.games].sort(SORTS[sort][2]);
    const biggest = Math.max(1, ...games.map((g) => g.size));
    follow((v) => { const g = games.find((x) => x.id === v); if (g) info.game(g, drive); });
    let sortPressed = false;
    const asking = panel.ask({
      title: driveName(drive),
      subtitle: drive.total ? `${size(drive.free)} free of ${size(drive.total)}` : drive.mount,
      selected,
      items: games.length ? games.map((g) => {
        const lib = findGame(g.id);
        const pic = lib?.art.icon?.length ? lib.art.icon : null;
        return {
          label: g.name, value: g.id, verb: 'Manage', art: pic, iconName: g.source === 'steam' ? 'cloud' : g.source === 'emulator' ? 'chip' : 'pad',
          cls: pic ? 'row--icon row--stgame' : 'row--stgame',
          hint: g.size ? size(g.size) : '—',
          sub: [g.platform, g.lastPlayed ? fmt.ago(g.lastPlayed) : 'Never played'].filter(Boolean).join('  ·  '),
          meter: g.size ? Math.max(2, Math.round((g.size / biggest) * 100)) : null,
        };
      }) : [{ label: 'No games here', value: 'noop', disabled: true }],
      onAction: (action) => { if (action === 'y') { sortPressed = true; panel.cancel(); return true; } return false; },
      hints: [{ a: 'y', label: `Sort: ${SORTS[sort][1]}` }],
    });
    if (!selected && games[0]) info.game(games[0], drive);
    const pick = await asking;
    if (sortPressed) { sort = (sort + 1) % SORTS.length; selected = panel.el.querySelector('.row.is-focused')?.itemValue ?? selected; continue; }
    if (pick == null) return;
    selected = pick;
    const g = findGame(pick);
    if (!g) continue;
    const what = await panel.ask({
      title: g.name, subtitle: [g.platform, g.sizeBytes ? size(g.sizeBytes) : null].filter(Boolean).join('  ·  '),
      items: [
        { label: 'Play', value: 'play', iconName: 'play' },
        g.source === 'steam' && { label: 'Uninstall', value: 'uninstall', iconName: 'trash', danger: true, sub: g.sizeBytes ? `Frees ${size(g.sizeBytes)} on ${driveName(drive)}` : null },
        g.source !== 'steam' && { label: 'Uninstalling isn’t handled by Halcyon for this game', value: 'noop', disabled: true, sub: 'ROMs and added games are your own files' },
      ],
    });
    if (what === 'play') { await panel.close(); app.launch(g.id); return; }
    if (what === 'uninstall' && (await uninstallGame(g))) {
      drive.games = drive.games.filter((x) => x.id !== g.id);
      drive.free += g.sizeBytes || 0;
      selected = null;
    }
  }
}
void state;
