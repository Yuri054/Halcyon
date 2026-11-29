// Social: the 360 dashboard's social page. On the left, tiles for friends, achievements and Steam's
// own friends and chat; in the middle, your name, gamerscore and picture (the console showed the
// avatar there); on the right, friends who are online now, with what they're playing.
import { h, icon } from '../core/dom.js';
import * as focus from '../core/focus.js';
import { api, state } from '../core/state.js';
import { sfx } from '../core/sfx.js';
import { app } from '../core/bus.js';
import { actionTile } from '../ui/tile.js';
import { toast } from '../ui/toast.js';
import { gamerscore } from '../ui/achievements.js';
import { openFriends, onlineFriends, friendsNow, refreshFriends, onFriends, friendMenu, friendStatus } from '../ui/friends.js';
import { openMyCard, openFriendCard } from '../ui/gamercard.js';

export function createSocial() {
  const scroller = h('div', { class: 'blocks social', 'data-scroller': 'x', 'data-focus-group': true, 'data-focus-restore': true });
  const el = h('section', { class: 'view view--social' }, scroller);

  /** A friend who is online, as a tile: their picture, name and what they're doing. */
  function friendTile(f, index) {
    const t = h('div', { class: `tile tile--wide social__friend social__friend--${f.status}`, 'data-focus': true, 'data-key': `sf:${f.id}`, 'data-friend': f.id, style: { '--i': index } },
      h('div', { class: 'tile__body' },
        f.avatar ? h('img', { class: 'social__friendpic', src: f.avatar, alt: '', draggable: false }) : icon('user', 'social__friendicon'),
        h('div', { class: 'social__friendtext' }, h('div', { class: 'social__friendname' }, f.name), h('div', { class: 'social__friendstatus' }, friendStatus(f)))));
    t.addEventListener('click', () => openFriendCard(f.id));
    return t;
  }

  function render() {
    const signedIn = Boolean(state.lib.steamAccount?.hasKey);
    const online = onlineFriends();
    const p = state.lib.steamProfile;
    const score = gamerscore();
    let i = 0;
    const left = h('div', { class: 'social__tiles' },
      actionTile({ key: 'so:card', label: 'My Gamer Card', iconName: 'user', tone: 'accent', index: i++, onSelect: () => (signedIn ? openMyCard() : toast('Add your Steam Web API key under Settings › Steam to see gamer cards.', { title: 'Gamer card', iconName: 'user', ms: 6000 })) }),
      actionTile({ key: 'so:friends', label: 'Friends', iconName: 'x-people', count: signedIn ? online.length : undefined, tone: 'accent', index: i++,
        onSelect: () => (signedIn ? openFriends() : toast('Add your Steam Web API key under Settings › Steam to see your friends.', { title: 'Friends', iconName: 'user', ms: 6000 })) }),
      actionTile({ key: 'so:achievements', label: 'Achievements', iconName: 'trophy', tone: 'accent', index: i++, onSelect: () => app.achievements?.() }),
      actionTile({ key: 'so:steam', label: 'Steam Friends & Chat', iconName: 'cloud', tone: 'accent', index: i++,
        onSelect: async () => { const r = await api.friends.open('steamFriends', '0').catch((err) => ({ ok: false, error: err.message })); if (r && r.ok === false) toast(r.error, { type: 'error', title: 'Steam' }); } }));
    const me = h('div', { class: 'social__me' },
      h('div', { class: 'social__name' }, p?.name || 'Player'),
      score > 0 && h('div', { class: 'social__score' }, h('span', null, score.toLocaleString()), h('b', null, 'G')),
      h('div', { class: 'social__pic' }, p?.avatar ? h('img', { src: p.avatar, alt: '' }) : icon('user')));
    const right = h('div', { class: 'social__online' },
      h('h3', { class: 'block__title' }, signedIn ? (online.length ? `online now · ${online.length}` : 'no friends online') : 'friends'),
      h('div', { class: 'social__friends' }, ...(signedIn ? online.slice(0, 6).map((f) => friendTile(f, i++)) : [])),
      signedIn && friendsNow().error && h('div', { class: 'social__note' }, friendsNow().error),
      !signedIn && h('div', { class: 'social__note' }, 'Add your Steam Web API key under Settings › Steam to see your friends here.'));
    scroller.replaceChildren(left, me, right);
  }

  // Who's online changes while the page is up: redraw where it is.
  onFriends(() => {
    if (el.hidden) return;
    const key = focus.base().current?.dataset.key;
    render();
    const again = key && focus.byKey(el, key);
    if (again) focus.focus(again, { layer: focus.base(), scroll: false });
  });

  return {
    id: 'social',
    label: 'social',
    el,
    render() { render(); refreshFriends().catch(() => {}); },
    defaultFocus: () => scroller.querySelector('[data-focus]'),
    onAction(action, target) {
      if (action === 'y' && target?.dataset.friend) { friendMenu(target.dataset.friend); return true; }
      // Your name and picture sit between the tiles and your friends, with nothing to stop on, so
      // left and right jump across them to whichever tile on the other side is level with this one.
      const fromTiles = target?.closest('.social__tiles');
      const fromFriend = action === 'left' && target?.dataset.friend && target.offsetLeft <= target.parentElement.firstElementChild.offsetLeft;
      if ((fromTiles && action === 'right') || fromFriend) {
        const pool = [...scroller.querySelectorAll(fromTiles ? '.social__friend' : '.social__tiles [data-focus]')];
        if (!pool.length) return false;   // nothing across the middle: on to the next section
        const y = target.getBoundingClientRect().top + target.offsetHeight / 2;
        const firstCol = fromTiles ? pool.filter((t) => t.offsetLeft === pool[0].offsetLeft) : pool;
        const near = firstCol.reduce((a, b) => (Math.abs(b.getBoundingClientRect().top + b.offsetHeight / 2 - y) < Math.abs(a.getBoundingClientRect().top + a.offsetHeight / 2 - y) ? b : a));
        focus.focus(near, { layer: focus.base() });
        sfx.move();
        return true;
      }
      return false;
    },
    hints: (target) => (target?.dataset.friend ? [{ a: 'accept', label: 'Options' }] : [{ a: 'accept', label: 'Select' }]),
    context(target) {
      if (target?.dataset.friend) {
        const f = friendsNow().friends.find((x) => x.id === target.dataset.friend);
        return f ? { title: f.name, meta: [friendStatus(f)] } : null;
      }
      return null;
    },
    backdrop: () => [],
  };
}

