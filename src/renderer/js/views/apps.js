// Apps: the 2011 dashboard's apps tab. Programs from this computer (and Halcyon's own YouTube)
// as tiles: A starts one (it runs like a game: the Guide can close it, Halcyon comes back after),
// Y moves or removes it, and "Add an app" picks from what's installed (suggestions first).
import { h } from '../core/dom.js';
import * as focus from '../core/focus.js';
import { api, state, appEntries } from '../core/state.js';
import { app } from '../core/bus.js';
import { actionTile, brandTile } from '../ui/tile.js';
import { menu } from '../ui/dialog.js';
import { toast } from '../ui/toast.js';
import { openYouTube } from '../ui/youtube.js';

const mediaUrl = (file) => `media://local/${encodeURIComponent(file)}`;

export function createApps() {
  const scroller = h('div', { class: 'blocks appsview', 'data-scroller': 'x', 'data-focus-group': true, 'data-focus-restore': true });
  const el = h('section', { class: 'view view--apps' }, scroller);

  function appTile(a, i) {
    const t = brandTile({ key: `ap:${a.id}`, label: a.name, logo: a.art.icon[0] || 'img/icon.png', index: i, onSelect: () => app.launch(a.id) });
    t.classList.add('apptile');
    t.dataset.app = a.id;
    t.querySelector('.tile__label')?.classList.remove('tile__label--hidden');
    return t;
  }

  function render() {
    const apps = appEntries();
    let i = 0;
    const tiles = [
      actionTile({ key: 'ap:+', label: 'Add an app', iconName: 'plus', tone: 'accent', index: i++, onSelect: addApp }),
      brandTile({ key: 'ap:youtube', label: 'YouTube', logo: 'img/youtube-2011.svg', index: i++, onSelect: openYouTube }),
      ...apps.map((a) => appTile(a, i++)),
    ];
    scroller.replaceChildren(h('div', { class: 'block block--apps' }, h('div', { class: 'appsgrid' }, ...tiles)));
  }

  async function addApp() {
    const r = await api.apps.installed().catch(() => null);
    if (!r?.ok) { toast('Couldn’t read the installed apps.', { type: 'error', title: 'Apps' }); return; }
    const row = (a) => ({ label: a.name, value: a.id, art: a.icon ? [mediaUrl(a.icon)] : null, iconName: 'grid', cls: 'row--icon', sub: a.comment || null, checked: a.added || null, disabled: a.added });
    const suggested = r.suggested.filter((a) => !a.added);
    const pick = await menu({
      title: 'Add an app', subtitle: 'Programs installed on this computer',
      items: [
        suggested.length > 0 && { heading: 'Suggested' },
        ...suggested.map(row),
        { heading: 'All apps' },
        ...r.all.map(row),
      ].filter(Boolean),
    });
    if (!pick) return;
    const res = await api.apps.add(pick);
    if (res?.ok === false) { toast(res.error, { type: 'error', title: 'Apps' }); return; }
    // Land on the new tile once the library comes back with it.
    setTimeout(() => { const t = focus.byKey(el, `ap:${pick}`); if (t) focus.focus(t, { layer: focus.base() }); }, 400);
  }

  async function options(id) {
    const list = appEntries();
    const at = list.findIndex((a) => a.id === id);
    const a = list[at];
    if (!a) return;
    const pick = await menu({
      title: a.name, subtitle: 'Apps',
      items: [
        { label: 'Open', value: 'open', iconName: 'play' },
        at > 0 && { label: 'Move left', value: 'left', iconName: 'up' },
        at < list.length - 1 && { label: 'Move right', value: 'right', iconName: 'up' },
        { label: 'Remove from apps', value: 'remove', iconName: 'trash', danger: true, sub: 'It stays installed' },
      ].filter(Boolean),
    });
    if (pick === 'open') app.launch(id);
    if (pick === 'left' || pick === 'right') await api.apps.move(id, at + (pick === 'left' ? -1 : 1));
    if (pick === 'remove') await api.apps.remove(id);
  }

  // The tiles follow the library (an app added or removed elsewhere).
  return {
    id: 'apps',
    label: 'apps',
    el,
    render,
    defaultFocus: () => scroller.querySelector('.apptile') || scroller.querySelector('[data-focus]'),
    onAction(action, target) {
      if (action === 'y' && target?.dataset.app) { options(target.dataset.app); return true; }
      return false;
    },
    hints: (target) => (target?.dataset.app ? [{ a: 'accept', label: 'Open' }, { a: 'y', label: 'Options' }] : [{ a: 'accept', label: 'Select' }]),
    context(target) {
      const a = target?.dataset.app && appEntries().find((x) => x.id === target.dataset.app);
      return a ? { title: a.name, meta: ['App'] } : null;
    },
    backdrop: () => [],
  };
}
void state;
