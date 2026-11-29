// A game's card (Classic games view, A on a game): a centred box with the game's cover and what
// there is to know about it beside the things to do with it, Play first. Like the 360's game
// details: Play, Achievements, and the rest a press away.
import { h, icon } from '../core/dom.js';
import { api, state, game as findGame, fmt, isPlaying } from '../core/state.js';
import { app } from '../core/bus.js';
import { openPanel } from './dialog.js';
import { artImg, fallbackArt } from './art.js';
import { openGameAchievements, openRetroAchievements, retroFor, gameScore } from './achievements.js';
import { gameMenu } from './gamemenu.js';
import { openLinuxSettings } from './linuxsettings.js';
import { cardPending, cardIn } from './card.js';

/** The facts block at the top of the card. */
function facts(g) {
  const sums = g.source === 'steam' ? (state.lib.achievements || {})[g.id.slice(6)] : null;
  const retro = retroFor(g) ? (state.lib.retroGames || {})[retroFor(g)] : null;
  const rows = [
    ['Platform', g.platform || 'PC'],
    ['Last played', g.lastPlayed ? fmt.ago(g.lastPlayed).replace(/^Played /, '') : 'Never'],
    ['Time played', fmt.playtime(g.playtimeMin) || 'None yet'],
    g.installed ? ['Size', fmt.size(g.sizeBytes) || '—'] : ['Status', 'Not installed'],
    sums?.total ? ['Achievements', `${sums.unlocked} of ${sums.total}  ·  ${gameScore(sums)} / 1000 G`] : null,
    retro?.total ? ['RetroAchievements', `${retro.unlocked} of ${retro.total}`] : null,
  ].filter(Boolean);
  return h('div', { class: 'gcard__info' },
    h('div', { class: 'gcard__cover' }, fallbackArt(g), artImg(g.art.cover, 'gcard__img', { lazy: false })),
    h('div', { class: 'gcard__facts' },
      ...rows.map(([k, v]) => h('div', { class: 'gcard__fact' }, h('span', null, k), h('b', null, v)))));
}

export async function openGameCard(id) {
  const panel = openPanel();
  panel.el.classList.add('layer--gamecard');
  cardPending(panel.el);
  let first = true;
  let selected = 'play';
  for (;;) {
    const g = findGame(id);
    if (!g) break;
    const playing = isPlaying(g.id);
    const asking = panel.ask({
      title: g.name,
      selected,
      items: [
        { card: facts(g), key: 'info' },
        { label: playing ? 'Resume' : g.installed ? 'Play' : 'Install', value: 'play', key: 'play', iconName: g.installed ? 'play' : 'download', verb: playing ? 'Resume' : g.installed ? 'Play' : 'Install' },
        g.source === 'steam' && { label: 'Achievements', value: 'achievements', key: 'achievements', iconName: 'trophy', verb: 'Open' },
        retroFor(g) && { label: 'RetroAchievements', value: 'retro', key: 'retro', iconName: 'trophy', verb: 'Open' },
        { label: g.favorite ? 'Remove from favorites' : 'Add to favorites', value: 'fav', key: 'fav', iconName: 'star' },
        g.source !== 'app' && { label: 'Linux settings', value: 'linux', key: 'linux', iconName: 'gear', verb: 'Open', sub: g.source === 'steam' ? 'Proton, GameMode, MangoHud, Gamescope, frame limit' : 'GameMode, MangoHud, Gamescope, frame limit' },
        { label: 'More options', value: 'more', key: 'more', iconName: 'list', verb: 'Open', sub: 'Artwork, collections, rename, hide and more' },
      ].filter(Boolean),
    });
    if (first) { first = false; cardIn(panel.el, panel.el.querySelector('.panel')); }
    const pick = await asking;
    if (pick == null) break;
    selected = pick;
    if (pick === 'play') { await panel.close(); app.launch(g.id); return; }
    if (pick === 'achievements') await openGameAchievements(g.id.slice(6), panel);
    if (pick === 'retro') await openRetroAchievements(retroFor(g), panel);
    if (pick === 'linux') await openLinuxSettings(g.id, panel);
    if (pick === 'fav') await api.game.patch(g.id, { favorite: !g.favorite });
    if (pick === 'more') { await panel.close(); await gameMenu(g.id); return; }
    panel.el.classList.remove('layer--achlist');
    panel.el.querySelector('.xhead')?.remove();
  }
  await panel.close();
}
void icon;
