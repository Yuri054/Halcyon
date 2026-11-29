// Pop-up notifications: a pill that blooms open from its icon, then tucks away.
import { h, icon } from '../core/dom.js';
import { sfx } from '../core/sfx.js';

const queue = [];
let showing = false;

/** picture: an image to show in the orb instead of an icon (a friend's avatar, say). */
export function toast(message, { type = 'info', title = null, iconName = null, picture = null, ring = 0, ms = 3600, sound = null } = {}) {
  queue.push({ message, type, title, iconName, picture, ring, ms, sound });
  if (!showing) next();
}

/**
 * The 360's ring of light: four quadrants round the guide button, the player's one lit
 * (1 top left, 2 top right, 3 bottom left, 4 bottom right). It sweeps round once, then settles.
 */
export function ringSvg(player) {
  const arc = (a0, a1) => {
    const p = (a, r) => [50 + r * Math.cos(a), 50 + r * Math.sin(a)].map((v) => v.toFixed(2)).join(' ');
    return `M ${p(a0, 44)} A 44 44 0 0 1 ${p(a1, 44)} L ${p(a1, 33)} A 33 33 0 0 0 ${p(a0, 33)} Z`;
  };
  const gap = 0.09;
  // Quadrants by player, as angles (0 = right, clockwise).
  const quads = { 1: [Math.PI, 1.5 * Math.PI], 2: [1.5 * Math.PI, 2 * Math.PI], 4: [0, 0.5 * Math.PI], 3: [0.5 * Math.PI, Math.PI] };
  const parts = [1, 2, 3, 4].map((n) => `<path class="ring__q${n === player ? ' is-on' : ''}" style="--n:${n}" d="${arc(quads[n][0] + gap, quads[n][1] - gap)}"/>`).join('');
  return `<svg viewBox="0 0 100 100" class="ring"><circle cx="50" cy="50" r="27" class="ring__button"/><path class="ring__x" d="M41 41 L59 59 M59 41 L41 59"/>${parts}</svg>`;
}
function ringOrb(player) {
  const el = h('div', { class: 'toast__orb toast__orb--ring' });
  el.innerHTML = ringSvg(player);
  return el;
}

function next() {
  const item = queue.shift();
  if (!item) { showing = false; return; }
  showing = true;
  const el = h('div', { class: `toast toast--${item.type}` },
    item.ring ? ringOrb(item.ring) : h('div', { class: `toast__orb${item.picture ? ' toast__orb--pic' : ''}` }, icon(item.iconName || (item.type === 'error' ? 'warn' : item.type === 'pad' ? 'pad' : 'check')),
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
