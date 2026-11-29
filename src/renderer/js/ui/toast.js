// Pop-up notifications: a pill that blooms open from its icon, then tucks away.
import { h, icon } from '../core/dom.js';
import { sfx } from '../core/sfx.js';

const queue = [];
let showing = false;

/** picture: an image to show in the orb instead of an icon (a friend's avatar, say). */
export function toast(message, { type = 'info', title = null, iconName = null, picture = null, ms = 3600, sound = null } = {}) {
  queue.push({ message, type, title, iconName, picture, ms, sound });
  if (!showing) next();
}

function next() {
  const item = queue.shift();
  if (!item) { showing = false; return; }
  showing = true;
  const el = h('div', { class: `toast toast--${item.type}` },
    h('div', { class: `toast__orb${item.picture ? ' toast__orb--pic' : ''}` }, icon(item.iconName || (item.type === 'error' ? 'warn' : item.type === 'pad' ? 'pad' : 'check')),
      item.picture && h('img', { class: 'toast__pic', src: item.picture, alt: '', onerror: (e) => e.target.remove() })),
    h('div', { class: 'toast__text' },
      item.title && h('div', { class: 'toast__title' }, item.title),
      h('div', { class: 'toast__msg' }, item.message)));
  document.getElementById('toasts').append(el);
  if (item.type === 'error') sfx.error(); else if (item.sound && sfx[item.sound]) sfx[item.sound](); else sfx.toast();
  setTimeout(() => {
    el.classList.add('is-leaving');
    setTimeout(() => { el.remove(); next(); }, 420);
  }, item.ms + (item.type === 'error' ? 2200 : 0));
}
