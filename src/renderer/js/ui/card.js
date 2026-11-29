// The 360's way of opening a box (the Guide, the friends list): a plain white card appears
// first, grows into place, and only then does what's on it fade in. Going from one box to
// another (the Guide's Friends to the full list) keeps the card on screen: the first box's
// contents vanish, the bare card stretches to the next box's size, tipping slightly as it goes,
// and the new contents fade in on it. 360 theme only; elsewhere boxes open as they always have.
import { h } from '../core/dom.js';

const on = () => document.body.dataset.theme === 'x360';
const EASE = 'cubic-bezier(.2,.75,.25,1)';

let handed = null;   // { card, timer } a bare card left on screen for the next box to take over

/** Mark a layer as about to open on a card: it stays hidden until cardIn shows it. */
export function cardPending(layerEl) {
  if (!on()) return;
  layerEl.classList.add('is-carding');
  // The screen behind darkens while the card arrives (already dark when one box hands to another).
  if (!handed) layerEl.querySelector('.layer__scrim')?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 560, easing: 'ease-out' });
}

function place(card, r) {
  Object.assign(card.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
}

/**
 * Leave a bare card where `el` is (the box being left), for the next box to stretch from.
 * If nothing takes it over shortly, it fades away.
 */
export function handCard(el) {
  if (!on() || !el) return;
  dropHanded();
  const card = h('div', { class: 'xcard' });
  place(card, el.getBoundingClientRect());
  document.getElementById('layers').append(card);
  const timer = setTimeout(() => { if (handed?.card === card) { dropHanded(true); } }, 1500);
  handed = { card, timer };
}

function dropHanded(fade = false) {
  if (!handed) return;
  const { card, timer } = handed;
  handed = null;
  clearTimeout(timer);
  if (fade) card.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180 }).finished.then(() => card.remove(), () => card.remove());
  else card.remove();
}

/**
 * Show a layer opened with cardPending: a white card grows into the place of `target` (or
 * stretches there from a card handed over), then the layer's box fades in on it.
 */
export async function cardIn(layerEl, target) {
  if (!layerEl.classList.contains('is-carding')) return;
  const panel = layerEl.querySelector('.panel');
  const r = target.getBoundingClientRect();
  let card;
  let grow;
  if (handed) {
    // From the box before: the same card, stretched to here.
    card = handed.card;
    clearTimeout(handed.timer);
    handed = null;
    const from = card.getBoundingClientRect();
    place(card, r);
    // Pivoting on the middle of its top edge, so the tip leans back evenly (top narrower than
    // the bottom), as on the console.
    card.style.transformOrigin = 'top center';
    const sx = from.width / r.width;
    const sy = from.height / r.height;
    const dx = (from.left + from.width / 2) - (r.left + r.width / 2);
    const dy = from.top - r.top;
    const at = (k) => `perspective(70rem) translate(${dx * (1 - k)}px, ${dy * (1 - k)}px) scale(${sx + (1 - sx) * k}, ${sy + (1 - sy) * k}) rotateX(${k < 1 ? 9 * Math.sin(Math.PI * k) : 0}deg)`;
    grow = card.animate([0, 0.3, 0.55, 0.8, 1].map((k) => ({ transform: at(k), offset: k })), { duration: 400, easing: EASE });
  } else {
    // Out of nowhere: small and faint in the middle, growing to full size.
    card = h('div', { class: 'xcard' });
    card.style.transformOrigin = 'center';
    place(card, r);
    document.getElementById('layers').append(card);
    grow = card.animate([
      { transform: 'scale(0.5)', opacity: 0.2 },
      { transform: 'none', opacity: 1 },
    ], { duration: 260, easing: EASE });
  }
  await grow.finished.catch(() => {});
  await new Promise((done) => setTimeout(done, 90));
  // Then what's on it fades in, and the bare card goes.
  layerEl.classList.replace('is-carding', 'is-carded');
  panel?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: 'ease-out' });
  const fade = card.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 240, easing: 'ease-out', fill: 'forwards' });
  fade.finished.then(() => card.remove(), () => card.remove());
}
