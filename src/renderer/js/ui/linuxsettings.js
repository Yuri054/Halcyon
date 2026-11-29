// A game's Linux settings: which Proton runs it (Steam games), GameMode, MangoHud, Gamescope,
// a frame-rate limit and any other launch options. Each change is saved at once — to Steam for
// Steam games (so Steam shows the same), to Halcyon for the rest — and the line Steam will use
// is shown at the foot.
import { api, game as findGame } from '../core/state.js';
import { menu } from './dialog.js';
import { keyboard } from './osk.js';
import { toast } from './toast.js';

const RES = [[0, 0, 'Game’s own'], [1280, 720, '1280 × 720'], [1600, 900, '1600 × 900'], [1920, 1080, '1920 × 1080'], [2560, 1440, '2560 × 1440'], [3840, 2160, '3840 × 2160']];
const FPS = [0, 30, 40, 45, 60, 72, 90, 120, 144];

export async function openLinuxSettings(id, panel) {
  const g = findGame(id);
  if (!g) return;
  let info = await api.linux.get(id).catch((err) => ({ ok: false, error: err.message }));
  if (!info?.ok) { toast(info?.error || 'Couldn’t read this game’s settings.', { type: 'error', title: 'Linux settings', ms: 6000 }); return; }
  const steam = info.kind === 'steam';
  let s = info.settings;
  let selected = null;

  const save = async (patch) => {
    const r = await api.linux.set(id, patch).catch((err) => ({ ok: false, error: err.message }));
    if (!r?.ok) { toast(r?.error || 'Couldn’t save that.', { type: 'error', title: 'Linux settings' }); return false; }
    if (steam && typeof r.launchOptions === 'string') info.launchOptions = r.launchOptions;
    if (steam && typeof r.tool === 'string') info.tool = r.tool || null;
    return true;
  };
  const missing = (key, what) => (info.available[key] ? null : `Not installed${what ? `: ${what}` : ''}`);
  const toolName = () => {
    if (!info.tool) return info.toolNow ? `Steam’s choice (${info.toolNow})` : 'Steam’s choice';
    return info.protons.find((p) => p.name === info.tool)?.display || info.tool;
  };

  for (;;) {
    const gs = s.gamescope;
    const pick = await panel.ask({
      title: 'Linux settings', subtitle: g.name, selected,
      items: [
        steam && { heading: 'Steam Play' },
        steam && { label: 'Compatibility tool', value: 'tool', iconName: 'layers', hint: toolName(), verb: 'Choose', sub: 'Which Proton (or none) runs this game' },
        { heading: 'Performance' },
        { label: 'GameMode', value: 'gamemode', iconName: 'spark', checked: Boolean(s.gamemode), sub: missing('gamemode', 'install gamemode') || 'Asks the system for full CPU speed while you play', disabled: !info.available.gamemode && !s.gamemode },
        { label: 'Frame rate limit', value: 'fps', iconName: 'clock', hint: s.fps ? `${s.fps} fps` : 'Off', verb: 'Choose', sub: 'For DirectX games under Proton, and with MangoHud on' },
        { label: 'MangoHud overlay', value: 'mangohud', iconName: 'chip', checked: Boolean(s.mangohud), sub: missing('mangohud', steam ? 'add the MangoHud Vulkan layer from Flathub' : 'install mangohud') || 'Frame rate, temperatures and load over the game', disabled: !info.available.mangohud && !s.mangohud },
        { heading: 'Gamescope' },
        { label: 'Run in Gamescope', value: 'gamescope', iconName: 'screen', checked: Boolean(gs), sub: missing('gamescope', 'install gamescope') || 'Valve’s game window: fixed resolution, upscaling, no window trouble', disabled: !info.available.gamescope && !gs },
        gs && { label: 'Gamescope resolution', value: 'gsres', iconName: 'screen', hint: gs.w ? `${gs.w} × ${gs.h}` : 'Game’s own', verb: 'Choose' },
        gs && { label: 'Gamescope fullscreen', value: 'gsfull', iconName: 'screen', checked: Boolean(gs.fullscreen) },
        steam && { heading: 'Launch options' },
        steam && { label: 'Other launch options', value: 'other', iconName: 'pencil', verb: 'Edit', sub: [s.before, s.after].filter(Boolean).join('  ·  ') || 'None', hint: '' },
        steam && { label: 'Steam will run', value: 'noop', disabled: true, sub: info.launchOptions || '(the game as it is)' },
        steam && (s.gamemode || s.mangohud || gs || s.fps || s.before || s.after || info.tool) && { label: 'Reset to Steam’s defaults', value: 'reset', iconName: 'refresh', danger: true },
      ].filter(Boolean),
    });
    if (pick == null) return;
    selected = pick;
    if (pick === 'gamemode' || pick === 'mangohud') { s = { ...s, [pick]: !s[pick] }; await save({ settings: s }); }
    if (pick === 'gamescope') { s = { ...s, gamescope: s.gamescope ? null : { w: 0, h: 0, fullscreen: true } }; await save({ settings: s }); }
    if (pick === 'gsfull') { s = { ...s, gamescope: { ...s.gamescope, fullscreen: !s.gamescope.fullscreen } }; await save({ settings: s }); }
    if (pick === 'gsres') {
      const now = `${s.gamescope.w}x${s.gamescope.h}`;
      const r = await menu({ title: 'Gamescope resolution', subtitle: g.name, selected: now, items: RES.map(([w, h, label]) => ({ label, value: `${w}x${h}`, checked: `${w}x${h}` === now })) });
      if (r) { const [w, h] = r.split('x').map(Number); s = { ...s, gamescope: { ...s.gamescope, w, h } }; await save({ settings: s }); }
    }
    if (pick === 'fps') {
      const r = await menu({ title: 'Frame rate limit', subtitle: g.name, selected: String(s.fps || 0), items: FPS.map((n) => ({ label: n ? `${n} fps` : 'Off', value: String(n), checked: (s.fps || 0) === n })) });
      if (r != null) { s = { ...s, fps: Number(r) }; await save({ settings: s }); }
    }
    if (pick === 'other') {
      const typed = await keyboard({ title: 'Other launch options', value: [s.before, s.before || s.after ? '%command%' : '', s.after].filter(Boolean).join(' '), placeholder: 'e.g. PROTON_LOG=1 %command% -dx11' });
      if (typed != null) {
        const [before, after] = typed.includes('%command%') ? typed.split('%command%') : ['', typed];
        s = { ...s, before: before.trim(), after: after.trim() };
        await save({ settings: s });
      }
    }
    if (pick === 'tool') {
      const now = info.tool || '';
      const r = await menu({
        title: 'Compatibility tool', subtitle: g.name, selected: now,
        items: [
          { label: 'Steam’s choice', value: '', sub: 'Native Linux version, or Proton when there isn’t one', checked: !now },
          ...info.protons.map((p) => ({ label: p.display, value: p.name, checked: p.name === now, sub: p.custom ? 'Added by hand' : p.installed ? null : 'Steam downloads it the first time' })),
        ],
      });
      if (r != null && r !== now) await save({ tool: r });
    }
    if (pick === 'reset') {
      s = { gamemode: false, mangohud: false, gamescope: null, fps: 0, before: '', after: '' };
      await save({ settings: s, tool: '' });
    }
  }
}
