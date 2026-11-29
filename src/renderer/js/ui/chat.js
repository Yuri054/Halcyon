// Messages and Party, as the 360's Guide had them, on Steam chat: a conversation with a friend
// (their latest messages, Reply with the on-screen keyboard, start a voice chat) and the party
// (the voice chat going on, leave it, or start one with a friend who's online).
import { h } from '../core/dom.js';
import { api, fmt, game as findGame } from '../core/state.js';
import { keyboard } from './osk.js';
import { toast } from './toast.js';
import { friendsNow } from './friends.js';

const avatarOf = (steamid) => friendsNow().friends.find((f) => f.id === steamid)?.avatar || null;
const nameOf = (steamid, fallback) => friendsNow().friends.find((f) => f.id === steamid)?.name || fallback || 'Friend';
/** Steam's chat markup as plain words: invites, pictures and links named, other tags dropped. */
function plain(text, mine) {
  const gameName = (appid) => findGame(`steam:${appid}`)?.name || 'a game';
  return String(text || '')
    .replace(/\[lobbyinvite[^\]]*appid="?(\d+)"?[^\]]*\][\s\S]*?\[\/lobbyinvite\]/gi, (_, a) => `${mine ? 'You invited them' : 'Invited you'} to ${gameName(a)}`)
    .replace(/\[gameinvite[^\]]*appid="?(\d+)"?[^\]]*\][\s\S]*?\[\/gameinvite\]/gi, (_, a) => `${mine ? 'You invited them' : 'Invited you'} to ${gameName(a)}`)
    .replace(/\[img[^\]]*\][\s\S]*?\[\/img\]/gi, '(a picture)')
    .replace(/\[sticker[^\]]*\][\s\S]*?\[\/sticker\]|\[sticker[^\]]*\/?\]/gi, '(a sticker)')
    .replace(/\[emoticon\]([^[]*)\[\/emoticon\]/gi, ':$1:')
    .replace(/\[url=([^\]]+)\][\s\S]*?\[\/url\]/gi, '$1')
    .replace(/\[\/?[a-z]+[^\]]*\]/gi, '')
    .trim() || '(something Steam shows in its own chat)';
}

const when = (sec) => (sec ? fmt.ago(sec).replace(/^Played /, '') : '');

/** The Messages blade's rows. */
export function messageRows(list) {
  if (!list) return [{ label: 'Loading messages…', key: 'mload', disabled: true }];
  if (!list.ok) return [{ label: list.error || 'Messages aren’t available', key: 'mnone', disabled: true, sub: list.needsControls ? 'Turn them on under Settings › Steam' : null }];
  return [
    ...list.chats.slice(0, 7).map((c) => ({
      label: nameOf(c.steamid, c.name), value: `chat:${c.accountid}:${c.steamid}`, key: `chat:${c.accountid}`,
      art: avatarOf(c.steamid) ? [avatarOf(c.steamid)] : null, iconName: 'user', cls: `row--friend${c.unread ? ' row--unread' : ''}`,
      hint: c.unread ? String(c.unread) : when(c.time), verb: 'Open',
    })),
    !list.chats.length && { label: 'No messages yet', key: 'mnone', disabled: true },
  ].filter(Boolean);
}

/** The Party blade's rows. */
export function partyRows(list) {
  if (!list) return [{ label: 'Loading…', key: 'pload', disabled: true }];
  if (!list.ok) return [{ label: list.error || 'Voice chat isn’t available', key: 'pnone', disabled: true }];
  const v = list.voice;
  return [
    v && { label: nameOf(v.steamid, 'Voice chat'), sub: v.micMuted ? 'In a voice chat · your mic is muted' : 'In a voice chat', key: 'pnow', disabled: true, art: avatarOf(v.steamid) ? [avatarOf(v.steamid)] : null, iconName: 'user', cls: 'row--friend' },
    v && { label: 'Leave party', value: `voiceoff:${v.accountid}`, key: 'pleave', iconName: 'exit', danger: true },
    !v && { label: 'Start a party', value: 'party', key: 'pstart', iconName: 'sound', sub: 'A voice chat with a friend who’s online', verb: 'Choose' },
  ].filter(Boolean);
}

/** A conversation: the latest messages, then Reply and Voice chat. Uses the panel it's given. */
export async function openChat(panel, accountid, steamid) {
  let selected = 'reply';
  for (;;) {
    const r = await api.chat.messages(accountid).catch((err) => ({ ok: false, error: err.message }));
    const name = nameOf(steamid);
    if (!r?.ok) { toast(r?.error || 'Couldn’t load the messages.', { type: 'error', title: name }); return; }
    const lines = r.messages.slice(-12);
    const pick = await panel.ask({
      title: name, subtitle: 'Messages', selected,
      items: [
        ...lines.map((m, i) => ({ card: h('div', { class: `chatline${m.mine ? ' is-mine' : ''}` }, h('div', { class: 'chatline__text' }, plain(m.text, m.mine)), h('div', { class: 'chatline__when' }, `${m.mine ? 'You' : name} · ${when(m.time)}`)), key: `m${i}` })),
        !lines.length && { label: 'No messages yet', key: 'none', disabled: true },
        { label: 'Reply', value: 'reply', key: 'reply', iconName: 'pencil', verb: 'Write' },
        { label: 'Voice chat', value: 'voice', key: 'voice', iconName: 'sound', sub: 'Start a party with them', verb: 'Call' },
      ].filter(Boolean),
    });
    if (pick == null) return;
    selected = pick;
    if (pick === 'reply') {
      const text = await keyboard({ title: `Message ${name}`, placeholder: 'Say something' });
      if (text && text.trim()) {
        const s = await api.chat.send(accountid, text).catch((err) => ({ ok: false, error: err.message }));
        if (!s?.ok) toast(s?.error || 'It didn’t send.', { type: 'error', title: name });
        else await new Promise((res) => setTimeout(res, 600));   // let Steam add it to the chat
      }
    }
    if (pick === 'voice') {
      const s = await api.chat.voice(accountid, true).catch((err) => ({ ok: false, error: err.message }));
      if (!s?.ok) toast(s?.error || 'Couldn’t start a voice chat.', { type: 'error', title: name });
      else { toast(s.dryRun ? 'Dry run: no call was made.' : 'Voice chat started', { title: name, iconName: 'sound' }); return; }
    }
  }
}

/** Start a party: pick a friend who's online, then a voice chat with them. */
export async function startParty(panel) {
  const online = friendsNow().friends.filter((f) => f.status !== 'offline');
  const pick = await panel.ask({
    title: 'Start a party', subtitle: 'Voice chat',
    items: online.length ? online.map((f) => ({ label: f.name, value: f.id, art: f.avatar ? [f.avatar] : null, iconName: 'user', cls: 'row--friend', verb: 'Call' }))
      : [{ label: 'No friends online', key: 'none', disabled: true }],
  });
  if (!pick) return;
  const accountid = String(BigInt(pick) - 76561197960265728n);
  const s = await api.chat.voice(accountid, true).catch((err) => ({ ok: false, error: err.message }));
  if (!s?.ok) toast(s?.error || 'Couldn’t start a voice chat.', { type: 'error', title: 'Party' });
  else toast(s.dryRun ? 'Dry run: no call was made.' : 'Voice chat started', { title: online.find((f) => f.id === pick)?.name || 'Party', iconName: 'sound' });
}
