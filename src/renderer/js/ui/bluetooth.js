// Controllers & Bluetooth: the pads Halcyon knows (connected or not, battery, whether they're
// paired properly) and pairing a new one, in a centred box with a grey panel beside the list,
// like Storage. Pairing looks for devices while the person puts the pad in pairing mode (the
// panel says how for each kind of pad), then pairs, trusts and connects it, and checks it
// bonded: a pad that paired without bonding is refused by Linux as a controller.
import { h, icon } from '../core/dom.js';
import { api, state } from '../core/state.js';
import { app } from '../core/bus.js';
import { openPanel, confirm } from './dialog.js';
import { toast } from './toast.js';
import { cardPending, cardIn } from './card.js';

const HOW = [
  ['PlayStation 4 (DualShock 4)', 'Hold Share and the PS button until the light bar flashes in quick double blinks.'],
  ['PlayStation 5 (DualSense)', 'Hold Create and the PS button until the light around the touchpad flashes.'],
  ['Xbox Wireless Controller', 'Turn it on, then hold the small pair button on top until the Xbox button flashes quickly.'],
  ['Nintendo Switch Pro / Joy-Con', 'Hold the small sync button until the lights run back and forth.'],
  ['8BitDo and others', 'Most have a pair button, or a Start + button combination; check the pad’s manual.'],
];

function stateLine(d) {
  if (d.paired && !d.bonded) return 'Paired, but not properly: needs pairing again';
  if (d.connected) return d.battery != null ? `Connected  ·  ${d.battery}% battery${d.charging ? ', charging' : ''}` : 'Connected';
  if (d.paired) return 'Paired  ·  turn it on to connect';
  return 'Found nearby';
}

/** The grey panel beside the list. */
function infoPane() {
  const el = h('div', { class: 'btview' });
  const fact = (k, v) => h('div', { class: 'btview__fact' }, h('span', null, k), h('b', null, v));
  return {
    el,
    device(d) {
      const warn = d.paired && !d.bonded;
      el.replaceChildren(
        h('div', { class: `btview__icon${d.connected ? ' is-on' : ''}${warn ? ' is-warn' : ''}` }, icon(d.pad ? 'pad' : 'sound')),
        h('div', { class: 'btview__name' }, d.name),
        h('div', { class: 'btview__state' }, stateLine(d)),
        d.battery != null ? h('div', { class: 'btview__bar' }, h('i', { style: { width: `${d.battery}%` } })) : '',
        h('div', { class: 'btview__facts' },
          fact('Address', d.mac),
          fact('Paired', d.paired ? (d.bonded ? 'Yes, with a saved key' : 'Yes, but without a key') : 'No'),
          fact('Reconnects by itself', d.trusted ? 'Yes' : 'No')),
        warn ? h('div', { class: 'btview__tip' }, 'Linux only accepts controllers paired with a saved key. Choose “Pair again” and put the controller in pairing mode.') : '');
    },
    howTo(scanning, found) {
      el.replaceChildren(
        h('div', { class: 'btview__icon is-on' }, icon('pad')),
        h('div', { class: 'btview__name' }, scanning ? 'Looking for controllers…' : 'Pair a controller'),
        h('div', { class: 'btview__state' }, scanning ? (found ? `${found} found so far: pick yours from the list` : 'Put your controller in pairing mode now') : 'Halcyon looks for a minute at a time'),
        h('div', { class: 'btview__how' }, ...HOW.map(([k, v]) => h('div', { class: 'btview__fact' }, h('span', null, k), h('b', null, v)))));
    },
    adapter(a) {
      el.replaceChildren(
        h('div', { class: `btview__icon${a.powered ? ' is-on' : ''}` }, icon('cloud')),
        h('div', { class: 'btview__name' }, 'Bluetooth'),
        h('div', { class: 'btview__state' }, a.present ? (a.powered ? `On  ·  ${a.name}` : 'Off') : a.error || 'Not available'));
    },
  };
}

export async function openControllers() {
  const panel = openPanel();
  panel.el.classList.add('layer--bt');
  cardPending(panel.el);
  const info = infoPane();
  panel.el.querySelector('.panel').append(info.el);
  let model = await api.bluetooth.status().catch(() => null);
  let showFor = () => {};
  panel.el.addEventListener('nav-focus', (e) => { const row = e.target.closest?.('.row'); if (row) showFor(row.itemValue); });

  let first = true;
  let selected = null;
  for (;;) {
    const a = model?.adapter || { present: false, error: 'Bluetooth didn’t answer.' };
    const known = (model?.devices || []).filter((d) => d.paired);
    const pads = known.filter((d) => d.pad);
    const others = known.filter((d) => !d.pad);
    const byMac = (v) => (model?.devices || []).find((d) => d.mac === v);
    showFor = (v) => { const d = byMac(v); if (d) info.device(d); else if (v === 'pair') info.howTo(false, 0); else info.adapter(a); };
    // Live: connections and batteries change while the box is open.
    let changed = false;
    const tick = setInterval(async () => {
      const next = await api.bluetooth.status().catch(() => null);
      if (!next || JSON.stringify(next.devices.map((d) => [d.mac, d.connected, d.battery, d.paired, d.bonded])) === JSON.stringify((model?.devices || []).map((d) => [d.mac, d.connected, d.battery, d.paired, d.bonded]))) return;
      model = next; changed = true; panel.cancel();
    }, 3000);
    const row = (d) => ({
      label: d.name, value: d.mac, key: d.mac, iconName: d.pad ? 'pad' : 'sound', verb: 'Options',
      cls: `row--bt${d.connected ? ' is-connected' : ''}${d.paired && !d.bonded ? ' is-warn' : ''}`,
      sub: stateLine(d), hint: d.connected ? (d.battery != null ? `${d.battery}%` : 'On') : '',
    });
    const asking = panel.ask({
      title: 'Controllers',
      selected,
      items: a.present ? [
        { label: 'Pair a new controller', value: 'pair', key: 'pair', iconName: 'plus', verb: 'Start', cls: 'row--btpair' },
        pads.length > 0 && { heading: 'Your controllers' },
        ...pads.map(row),
        !pads.length && { label: 'No controllers paired yet', value: 'none', key: 'none', disabled: true },
        others.length > 0 && { heading: 'Other Bluetooth devices' },
        ...others.map(row),
        { heading: ' ' },
        { label: a.powered ? 'Turn Bluetooth off' : 'Turn Bluetooth on', value: 'power', key: 'power', iconName: 'power', sub: a.powered ? a.name : 'Needed for wireless controllers' },
      ].filter(Boolean) : [{ label: a.error || 'Bluetooth isn’t available', value: 'none', key: 'none', disabled: true }],
    });
    if (first) { first = false; cardIn(panel.el, panel.el.querySelector('.panel')); }
    showFor(selected || (a.present ? 'pair' : null));
    const pick = await asking;
    clearInterval(tick);
    if (changed) { selected = panel.el.querySelector('.row.is-focused')?.itemValue ?? selected; continue; }
    if (pick == null) break;
    selected = pick;
    if (pick === 'pair') { await pairNew(panel, info, (fn) => { showFor = fn; }); }
    else if (pick === 'power') {
      const r = await api.bluetooth.power(!a.powered);
      if (r && r.ok === false) toast(r.error, { type: 'error', title: 'Bluetooth' });
    } else {
      const d = byMac(pick);
      if (d) await deviceMenu(panel, d);
    }
    model = await api.bluetooth.status().catch(() => model);
  }
  await panel.close();
  app.refreshChrome?.();
}

async function deviceMenu(panel, d) {
  const pick = await panel.ask({
    title: d.name,
    items: [
      d.paired && !d.bonded && { label: 'Pair again', value: 'repair', iconName: 'refresh', sub: 'Put the controller in pairing mode first' },
      d.connected ? { label: 'Disconnect', value: 'disconnect', iconName: 'exit', sub: 'Turns the controller off' }
        : d.paired && { label: 'Connect', value: 'connect', iconName: 'play', sub: 'The controller must be on' },
      d.bonded && { label: 'Pair again', value: 'repair', iconName: 'refresh', sub: 'If it stopped connecting: forget it, then pair it fresh' },
      { label: 'Forget this device', value: 'forget', iconName: 'trash', danger: true },
    ].filter(Boolean),
  });
  if (pick === 'connect') { const r = await api.bluetooth.connect(d.mac); if (!r?.ok) toast(r?.error || 'It didn’t connect.', { type: 'error', title: d.name }); }
  if (pick === 'disconnect') await api.bluetooth.disconnect(d.mac);
  if (pick === 'forget' && await confirm({ title: `Forget ${d.name}?`, subtitle: 'To use it again it will need pairing again.', yes: 'Forget', danger: true })) await api.bluetooth.forget(d.mac);
  if (pick === 'repair') {
    await api.bluetooth.forget(d.mac);
    toast('Now put the controller in pairing mode.', { title: d.name, iconName: 'pad' });
  }
}

/** Look for new devices and pair the one picked. */
async function pairNew(panel, info, follow) {
  const before = new Set(((await api.bluetooth.status().catch(() => null))?.devices || []).filter((d) => d.paired).map((d) => d.mac));
  await api.bluetooth.scan(120);
  let found = [];
  let selected = null;
  try {
    for (;;) {
      follow((v) => { const d = found.find((x) => x.mac === v); if (d) info.device(d); else info.howTo(true, found.length); });
      let changed = false;
      const tick = setInterval(async () => {
        const s = await api.bluetooth.status().catch(() => null);
        const next = (s?.devices || []).filter((d) => !before.has(d.mac) && !d.paired)
          .sort((x, y) => Number(y.pad) - Number(x.pad) || (y.rssi || -999) - (x.rssi || -999));
        if (next.map((d) => d.mac + d.name).join() === found.map((d) => d.mac + d.name).join()) return;
        found = next; changed = true; panel.cancel();
      }, 1500);
      const pads = found.filter((d) => d.pad);
      // (Devices that haven't said their name show only an address: not worth listing.)
      const named = (d) => d.name !== d.mac && !/^([0-9A-F]{2}[-:]){5}[0-9A-F]{2}$/i.test(d.name);
      const rest = found.filter((d) => !d.pad && named(d));
      const asking = panel.ask({
        title: 'Pair a controller',
        selected,
        items: [
          !found.length && { label: 'Looking…', sub: 'Put your controller in pairing mode', value: 'wait', key: 'wait', iconName: 'refresh', disabled: true },
          pads.length > 0 && { heading: 'Controllers found' },
          ...pads.map((d) => ({ label: d.name, value: d.mac, key: d.mac, iconName: 'pad', verb: 'Pair', sub: 'Select to pair it' })),
          rest.length > 0 && { heading: 'Other devices nearby' },
          ...rest.map((d) => ({ label: d.name, value: d.mac, key: d.mac, iconName: 'sound', verb: 'Pair' })),
        ].filter(Boolean),
      });
      info.howTo(true, found.length);
      const pick = await asking;
      clearInterval(tick);
      if (changed) { selected = panel.el.querySelector('.row.is-focused')?.itemValue ?? selected; continue; }
      if (pick == null) return;
      const d = found.find((x) => x.mac === pick);
      if (!d) continue;
      await api.bluetooth.stopScan();
      info.el.replaceChildren(h('div', { class: 'btview__icon is-on' }, icon('pad')), h('div', { class: 'btview__name' }, d.name), h('div', { class: 'btview__state' }, 'Pairing…'));
      panel.el.classList.add('is-busy');
      const r = await api.bluetooth.pair(d.mac);
      panel.el.classList.remove('is-busy');
      if (r?.ok) { toast(r.dryRun ? 'Dry run: nothing was paired.' : 'Paired and connected', { title: d.name, iconName: 'pad', sound: 'download' }); return; }
      toast(r?.error || 'Pairing failed.', { type: 'error', title: d.name, ms: 8000 });
      await api.bluetooth.scan(120);
    }
  } finally {
    await api.bluetooth.stopScan();
  }
}
void state;
