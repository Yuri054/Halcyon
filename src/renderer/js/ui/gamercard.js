// The gamer card, as on the 360: a box with the picture and name, the gamerscore (or, for a
// friend, what they're doing now), then what's been played lately and, for you, your latest
// achievements. A friend's card offers Compare achievements, Join / Play and Steam's chat and
// profile. Opened from the profile corner, the social page and the friends list.
import { h, icon } from '../core/dom.js';
import { api, state, game as findGame, fmt } from '../core/state.js';
import { app } from '../core/bus.js';
import { openPanel } from './dialog.js';
import { artImg } from './art.js';
import { cardPending, cardIn } from './card.js';
import { gamerscore, achievementTotal } from './achievements.js';
import { friendsNow, friendStatus, friendMenu } from './friends.js';

const since = (sec) => (sec ? new Date(sec * 1000).getFullYear() : null);
const hours = (min) => (min >= 60 ? `${Math.round(min / 6) / 10} hrs` : `${min} min`);

function header(p) {
  return h('div', { class: 'gcard2__head' },
    h('div', { class: 'gcard2__pic' }, p.avatar ? h('img', { src: p.avatar, alt: '' }) : icon('user')),
    h('div', { class: 'gcard2__who' },
      h('div', { class: 'gcard2__name' }, p.name),
      p.score != null ? h('div', { class: 'gcard2__score' }, h('span', null, p.score.toLocaleString()), h('b', null, 'G')) : '',
      p.status ? h('div', { class: `gcard2__status${p.playing ? ' is-playing' : ''}` }, p.status) : '',
      h('div', { class: 'gcard2__facts' }, ...p.facts.filter(Boolean).map(([k, v]) => h('span', null, h('i', null, k), v)))));
}

function gameStrip(games) {
  if (!games.length) return '';
  return h('div', { class: 'gcard2__games' }, ...games.slice(0, 6).map((g) => {
    const mine = g.game || findGame(`steam:${g.appid}`);
    const urls = mine ? [...mine.art.cover, ...mine.art.hero] : [`https://shared.steamstatic.com/store_item_assets/steam/apps/${g.appid}/library_600x900.jpg`, `https://shared.steamstatic.com/store_item_assets/steam/apps/${g.appid}/header.jpg`];
    return h('div', { class: 'gcard2__game' },
      h('div', { class: 'gcard2__cover' }, artImg(urls, 'gcard2__img', { lazy: false }) || ''),
      h('div', { class: 'gcard2__gname' }, g.name),
      h('div', { class: 'gcard2__gmeta' }, g.meta));
  }));
}

function achievementList(list) {
  if (!list.length) return '';
  return h('div', { class: 'gcard2__achs' }, ...list.slice(0, 4).map((a) => h('div', { class: 'gcard2__ach' },
    h('div', { class: 'gcard2__achicon' }, a.icon ? h('img', { src: a.icon, alt: '' }) : icon('trophy')),
    h('div', { class: 'gcard2__achtext' }, h('div', null, a.name), h('small', null, `${a.game}  ·  ${fmt.ago(a.when).replace(/^Played /, '')}`)),
    a.share ? h('div', { class: 'gcard2__achpts' }, String(a.share), h('b', null, 'G')) : '')));
}

/** Your own card. */
export async function openMyCard() {
  const p = state.lib.steamProfile || {};
  const panel = openPanel();
  panel.el.classList.add('layer--gcard');
  cardPending(panel.el);
  const r = await api.card.get().catch(() => null);
  const played = [...state.lib.games].filter((g) => g.source !== 'app' && g.lastPlayed).sort((a, b) => b.lastPlayed - a.lastPlayed).slice(0, 6);
  const totalMin = state.lib.games.reduce((n, g) => n + (g.playtimeMin || 0), 0);
  const body = h('div', { class: 'gcard2' },
    header({
      name: p.name || 'Player', avatar: p.avatar, score: gamerscore(),
      facts: [
        r?.ok && r.level != null && ['Steam level', String(r.level)],
        ['Achievements', achievementTotal().toLocaleString()],
        ['Played', `${Math.round(totalMin / 60).toLocaleString()} hrs`],
        r?.ok && r.since && ['Member since', String(since(r.since))],
      ],
    }),
    h('div', { class: 'gcard2__label' }, 'Recently played'),
    gameStrip(played.map((g) => ({ game: g, appid: g.id.slice(6), name: g.name, meta: fmt.ago(g.lastPlayed).replace(/^Played /, '') }))),
    r?.ok && r.achievements.length ? h('div', { class: 'gcard2__label' }, 'Latest achievements') : '',
    r?.ok ? achievementList(r.achievements) : h('div', { class: 'gcard2__note' }, r?.error || ''));
  const asking = panel.ask({ title: 'Gamer card', items: [
    { card: body, key: 'card' },
    { label: 'Achievements', value: 'ach', key: 'ach', iconName: 'trophy', verb: 'Open', sub: 'Every game’s, and your gamerscore' },
  ], selected: 'ach' });
  cardIn(panel.el, panel.el.querySelector('.panel'));
  const pick = await asking;
  await panel.close();
  if (pick === 'ach') app.achievements?.();
}

/** A friend's card. */
export async function openFriendCard(id) {
  const f = friendsNow().friends.find((x) => x.id === id);
  if (!f) return;
  const panel = openPanel();
  panel.el.classList.add('layer--gcard');
  cardPending(panel.el);
  const r = await api.card.get(id).catch(() => null);
  let first = true;
  for (;;) {
    const body = h('div', { class: 'gcard2' },
      header({
        name: f.name, avatar: f.avatar, status: friendStatus(f), playing: f.status === 'playing',
        facts: [
          r?.ok && r.level != null && ['Steam level', String(r.level)],
          r?.ok && r.since && ['Member since', String(since(r.since))],
          r?.ok && r.country && ['Country', r.country],
        ],
      }),
      h('div', { class: 'gcard2__label' }, 'Played in the last two weeks'),
      r?.ok && r.recent.length ? gameStrip(r.recent.map((g) => ({ ...g, meta: `${hours(g.twoWeeksMin)} lately` })))
        : h('div', { class: 'gcard2__note' }, r?.ok ? (r.private ? 'Their game details are private.' : 'Nothing in the last two weeks.') : r?.error || ''));
    const asking = panel.ask({
      title: 'Gamer card',
      items: [
        { card: body, key: 'card' },
        { label: 'More', value: 'more', key: 'more', iconName: 'list', verb: 'Open', sub: 'Join or play their game, compare achievements, chat, Steam profile' },
      ],
      selected: 'more',
    });
    if (first) { first = false; cardIn(panel.el, panel.el.querySelector('.panel')); }
    const pick = await asking;
    if (pick !== 'more') break;
    const res = await friendMenu(f.id, panel);
    if (res === 'closed') return;
  }
  await panel.close();
}
