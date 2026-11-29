'use strict';
// Gamer cards: what a profile card shows beyond the name and picture. For you: your Steam
// level, member since, and your latest achievements (from the achievement lists Halcyon keeps).
// For a friend: their level, member since and what they've played lately, from Steam's public
// Web API (their profile has to be visible to friends). Kept for ten minutes.
const fs = require('fs');
const path = require('path');

const BASE = process.env.HALCYON_STEAM_API_URL || 'https://api.steampowered.com';
const TTL = 10 * 60 * 1000;
const cache = new Map();

async function getJson(route, key) {
  try {
    const res = await fetch(`${BASE}${route}`, { headers: { 'x-webapi-key': key }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
}

/** Level, member since, recently played (last two weeks) for one Steam account. */
async function steamFacts(key, steamid) {
  const hit = cache.get(steamid);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  const id = encodeURIComponent(steamid);
  const [level, recent, summary] = await Promise.all([
    getJson(`/IPlayerService/GetSteamLevel/v1/?steamid=${id}`, key),
    getJson(`/IPlayerService/GetRecentlyPlayedGames/v1/?steamid=${id}&count=6`, key),
    getJson(`/ISteamUser/GetPlayerSummaries/v2/?steamids=${id}`, key),
  ]);
  const p = summary && summary.response && summary.response.players && summary.response.players[0];
  const value = {
    level: level && level.response && Number.isFinite(level.response.player_level) ? level.response.player_level : null,
    since: p && p.timecreated ? Number(p.timecreated) : 0,
    country: (p && p.loccountrycode) || '',
    recent: ((recent && recent.response && recent.response.games) || []).map((g) => ({
      appid: String(g.appid), name: g.name || `App ${g.appid}`,
      twoWeeksMin: Number(g.playtime_2weeks) || 0, totalMin: Number(g.playtime_forever) || 0,
      icon: g.img_icon_url ? `https://shared.steamstatic.com/steamcommunity/public/images/apps/${g.appid}/${g.img_icon_url}.jpg` : '',
    })),
    private: !recent || !recent.response || (!recent.response.total_count && !(recent.response.games || []).length && p && p.communityvisibilitystate !== 3),
  };
  cache.set(steamid, { at: Date.now(), value });
  return value;
}

/** Your latest unlocked achievements, newest first, from Halcyon's achievement lists. */
function recentAchievements(dir, nameOf, count = 8) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return []; }
  const out = [];
  for (const f of files) {
    let d;
    try { d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    const appid = f.replace(/\.json$/, '');
    for (const a of d.list || []) if (a.achieved && a.unlockTime) out.push({ appid, game: nameOf(appid), name: a.name, description: a.description, icon: a.icon, when: a.unlockTime, percent: a.percent, share: d.total ? Math.round(1000 / d.total) : 0 });
  }
  return out.sort((x, y) => y.when - x.when).slice(0, count);
}

module.exports = { steamFacts, recentAchievements };
