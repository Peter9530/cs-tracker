import { getKv, ignore, isIgnored, matchExists, recordElo, saveMatch, setKv } from './db.js';

const BASE = 'https://open.faceit.com/data/v4';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class FaceitClient {
  constructor(apiKey) {
    this.apiKey = apiKey;
  }

  /** GET a Data API v4 resource. Returns null on 404; retries 429/5xx with backoff. */
  async get(path, params = {}) {
    const url = new URL(BASE + path);
    for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, String(v));

    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${this.apiKey}`, Accept: 'application/json' } });
      if (res.status === 404) return null;
      if (res.status === 401 || res.status === 403) {
        throw new Error(`FACEIT rejected the API key (HTTP ${res.status}). Check FACEIT_API_KEY is a server-side key.`);
      }
      if (res.status === 429 || res.status >= 500) {
        const retryAfter = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1500 * 2 ** attempt);
        continue;
      }
      if (!res.ok) throw new Error(`FACEIT GET ${path} failed: HTTP ${res.status}`);
      return res.json();
    }
    throw new Error(`FACEIT GET ${path} kept failing (rate limited or server errors)`);
  }
}

const num = (v) => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function playerFromFaceit(p, steamIdByFaceitId) {
  const s = p.player_stats ?? {};
  return {
    faceitId: p.player_id,
    steamId: steamIdByFaceitId.get(p.player_id) ?? null,
    name: p.nickname,
    kills: num(s.Kills),
    deaths: num(s.Deaths),
    assists: num(s.Assists),
    headshots: num(s.Headshots),
    mvps: num(s.MVPs),
    adr: num(s.ADR),
    damage: num(s.Damage),
    k2: num(s['Double Kills']),
    k3: num(s['Triple Kills']),
    k4: num(s['Quadro Kills']),
    k5: num(s['Penta Kills']),
    firstKills: num(s['First Kills']),
  };
}

/**
 * Turn a FACEIT history item + its /matches/{id}/stats body into normalized matches (one per map played).
 * Pure function: exported for tests.
 */
export function normalizeFaceitMatch(item, stats) {
  const steamIdByFaceitId = new Map();
  for (const faction of Object.values(item.teams ?? {})) {
    for (const p of faction.players ?? faction.roster ?? []) {
      if (p.player_id && p.game_player_id) steamIdByFaceitId.set(p.player_id, String(p.game_player_id));
    }
  }

  const maps = stats?.rounds ?? [];
  return maps
    .filter((r) => (r.teams ?? []).length === 2)
    .map((r, i) => {
      const rs = r.round_stats ?? {};
      const scoreParts = String(rs.Score ?? '')
        .split('/')
        .map((x) => num(x.trim()));

      const teams = r.teams.map((t, ti) => ({
        score: num(t.team_stats?.['Final Score']) ?? scoreParts[ti] ?? null,
        players: (t.players ?? []).map((p) => playerFromFaceit(p, steamIdByFaceitId)),
      }));

      let winnerTeam = r.teams.findIndex((t) => rs.Winner && t.team_id === rs.Winner);
      if (winnerTeam === -1) winnerTeam = r.teams.findIndex((t) => t.team_stats?.['Team Win'] === '1');

      const rounds = num(rs.Rounds) ?? ((teams[0].score ?? 0) + (teams[1].score ?? 0) || null);
      const playedAt = item.started_at ?? item.finished_at ?? Math.floor(Date.now() / 1000);

      return {
        id: maps.length > 1 ? `faceit:${item.match_id}:${i + 1}` : `faceit:${item.match_id}`,
        source: 'faceit',
        playedAt,
        map: rs.Map ?? null,
        mode: item.competition_name || item.game_mode || 'FACEIT',
        rounds,
        externalUrl: item.faceit_url ? item.faceit_url.replace('{lang}', 'en') : `https://www.faceit.com/en/cs2/room/${item.match_id}`,
        statsSource: 'faceit-api',
        winnerTeam: winnerTeam === -1 ? null : winnerTeam,
        teams,
      };
    });
}

/** Pull the player's profile, elo and any FACEIT matches we haven't stored yet. */
export async function syncFaceit(db, cfg, log) {
  const client = new FaceitClient(cfg.apiKey);

  const player = await client.get('/players', { nickname: cfg.nickname, game: 'cs2' });
  if (!player) throw new Error(`FACEIT player "${cfg.nickname}" not found (nicknames are case-sensitive)`);
  const cs2 = player.games?.cs2 ?? {};
  const profile = {
    id: player.player_id,
    nickname: player.nickname,
    avatar: player.avatar || null,
    country: player.country || null,
    elo: cs2.faceit_elo ?? null,
    level: cs2.skill_level ?? null,
    steamId: cs2.game_player_id ? String(cs2.game_player_id) : player.steam_id_64 || null,
  };
  setKv(db, 'faceit.player', JSON.stringify(profile));
  recordElo(db, profile.elo, profile.level);

  // Walk history newest-first and stop once a whole page is already stored.
  const fresh = [];
  for (let offset = 0; offset < cfg.maxMatches; offset += 100) {
    const limit = Math.min(100, cfg.maxMatches - offset);
    const page = await client.get(`/players/${profile.id}/history`, { game: 'cs2', offset, limit });
    const items = page?.items ?? [];
    let known = 0;
    for (const it of items) {
      const status = String(it.status ?? 'finished').toLowerCase();
      if (status !== 'finished') continue;
      if (matchExists(db, `faceit:${it.match_id}`, `faceit:${it.match_id}:1`) || isIgnored(db, `faceit:${it.match_id}`)) {
        known++;
        continue;
      }
      fresh.push(it);
    }
    if (items.length < limit || known === items.length) break;
  }

  log.info(`${profile.nickname}: elo ${profile.elo ?? '?'} (level ${profile.level ?? '?'}), ${fresh.length} new match(es)`);

  let saved = 0;
  for (const item of fresh.reverse()) {
    const stats = await client.get(`/matches/${item.match_id}/stats`);
    const matches = normalizeFaceitMatch(item, stats);
    if (matches.length === 0) {
      ignore(db, `faceit:${item.match_id}`, 'no stats (cancelled or abandoned match)');
      continue;
    }
    for (const m of matches) {
      saveMatch(db, m, { faceitId: profile.id, steamId: profile.steamId });
      saved++;
    }
  }
  setKv(db, 'faceit.lastSync', Math.floor(Date.now() / 1000));
  if (saved) log.info(`saved ${saved} FACEIT map(s)`);
  return { saved, elo: profile.elo };
}

export const faceitProfile = (db) => {
  const v = getKv(db, 'faceit.player');
  return v ? JSON.parse(v) : null;
};
