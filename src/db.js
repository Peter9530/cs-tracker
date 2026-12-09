import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';
import { rating1, round } from './stats.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS matches (
  id            TEXT PRIMARY KEY,          -- faceit:<id>[:<map#>] | mm:<matchId> | demo:<hash>
  source        TEXT NOT NULL,             -- faceit | mm | demo
  played_at     INTEGER NOT NULL,          -- unix seconds
  map           TEXT,
  mode          TEXT,
  rounds        INTEGER,
  team_score    INTEGER,                   -- tracked player's team (team 0)
  opp_score     INTEGER,
  result        TEXT,                      -- W | L | T, NULL when the tracked player isn't in the match
  external_url  TEXT,
  share_code    TEXT,
  stats_source  TEXT NOT NULL,             -- faceit-api | demo | gc-scoreboard
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS matches_played_at ON matches(played_at DESC);

CREATE TABLE IF NOT EXISTS player_stats (
  match_id      TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  player_key    TEXT NOT NULL,             -- steam64 when known, otherwise faceit id
  steam_id      TEXT,
  faceit_id     TEXT,
  name          TEXT,
  team          INTEGER NOT NULL,          -- 0 = tracked player's team, 1 = opponents
  is_me         INTEGER NOT NULL DEFAULT 0,
  kills         INTEGER, deaths INTEGER, assists INTEGER, headshots INTEGER,
  damage        INTEGER, adr REAL, mvps INTEGER,
  k2 INTEGER, k3 INTEGER, k4 INTEGER, k5 INTEGER,
  kast          REAL,                      -- percent, demo-parsed matches only
  first_kills   INTEGER, first_deaths INTEGER,
  rating        REAL,
  PRIMARY KEY (match_id, player_key)
);
CREATE INDEX IF NOT EXISTS player_stats_me ON player_stats(is_me, match_id);

CREATE TABLE IF NOT EXISTS share_codes (
  code          TEXT PRIMARY KEY,
  match_id      TEXT,
  status        TEXT NOT NULL DEFAULT 'pending',   -- pending | done | failed
  attempts      INTEGER NOT NULL DEFAULT 0,
  error         TEXT,
  discovered_at INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS faceit_elo (
  recorded_at   INTEGER PRIMARY KEY,
  elo           INTEGER,
  level         INTEGER
);

CREATE TABLE IF NOT EXISTS ignored (
  id            TEXT PRIMARY KEY,           -- source-specific id we gave up on (e.g. cancelled FACEIT match)
  reason        TEXT,
  at            INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS sync_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  at            INTEGER NOT NULL,
  source        TEXT NOT NULL,
  level         TEXT NOT NULL,
  message       TEXT NOT NULL
);
`;

const now = () => Math.floor(Date.now() / 1000);

export function openDb(file = config.dbPath) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  return db;
}

export function transaction(db, fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// ---------- kv / log / ignore ----------

export function getKv(db, key) {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key);
  return row ? row.value : null;
}

export function setKv(db, key, value) {
  db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    value == null ? null : String(value),
  );
}

export function getJson(db, key) {
  const v = getKv(db, key);
  return v ? JSON.parse(v) : null;
}

export function makeLogger(db, source) {
  const write = (level, message) => {
    const line = `[${new Date().toISOString()}] [${source}] ${level === 'info' ? '' : level.toUpperCase() + ' '}${message}`;
    (level === 'error' ? console.error : console.log)(line);
    db.prepare('INSERT INTO sync_log (at, source, level, message) VALUES (?, ?, ?, ?)').run(now(), source, level, message);
  };
  return {
    info: (m) => write('info', m),
    warn: (m) => write('warn', m),
    error: (m) => write('error', m),
  };
}

export function isIgnored(db, id) {
  return Boolean(db.prepare('SELECT 1 FROM ignored WHERE id = ?').get(id));
}

export function ignore(db, id, reason) {
  db.prepare('INSERT OR REPLACE INTO ignored (id, reason, at) VALUES (?, ?, ?)').run(id, reason, now());
}

/** The tracked player's Steam ID: STEAM_ID64, else the logged-in Steam session, else the FACEIT-linked account. */
export function mySteamId(db) {
  return config.steam.steamId || getKv(db, 'steam.sessionSteamId') || getJson(db, 'faceit.player')?.steamId || null;
}

// ---------- matches ----------

export function matchExists(db, ...ids) {
  return ids.some((id) => db.prepare('SELECT 1 FROM matches WHERE id = ?').get(id));
}

/**
 * Store a normalized match. Teams are reordered so the tracked player's team is team 0.
 *
 * @param {object} match
 * @param {string} match.id
 * @param {'faceit'|'mm'|'demo'} match.source
 * @param {number} match.playedAt unix seconds
 * @param {string} [match.map]
 * @param {string} [match.mode]
 * @param {number} match.rounds
 * @param {string} [match.externalUrl]
 * @param {string} [match.shareCode]
 * @param {string} match.statsSource
 * @param {{score:number|null, players:object[]}[]} match.teams exactly two teams
 * @param {0|1} [match.winnerTeam] explicit winner, overrides the score comparison
 * @param {{steamId?:string|null, faceitId?:string|null}} me
 */
export function saveMatch(db, match, me) {
  const isMe = (p) => Boolean((me.steamId && p.steamId === me.steamId) || (me.faceitId && p.faceitId === me.faceitId));
  let teams = match.teams;
  const myTeamIdx = teams.findIndex((t) => t.players.some(isMe));
  if (myTeamIdx === 1) teams = [teams[1], teams[0]];

  const [a, b] = teams;
  let result = null;
  if (myTeamIdx !== -1 && a.score != null && b.score != null) {
    result = a.score > b.score ? 'W' : a.score < b.score ? 'L' : 'T';
  }
  if (myTeamIdx !== -1 && match.winnerTeam != null) {
    // An explicit winner (index into match.teams as given) beats the score: FACEIT forfeits / admin decisions.
    result = match.winnerTeam === myTeamIdx ? 'W' : 'L';
  }

  transaction(db, () => {
    db.prepare('DELETE FROM matches WHERE id = ?').run(match.id);
    db.prepare(
      `INSERT INTO matches (id, source, played_at, map, mode, rounds, team_score, opp_score, result, external_url, share_code, stats_source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      match.id,
      match.source,
      Math.floor(match.playedAt),
      match.map ?? null,
      match.mode ?? null,
      match.rounds ?? null,
      a.score ?? null,
      b.score ?? null,
      result,
      match.externalUrl ?? null,
      match.shareCode ?? null,
      match.statsSource,
      now(),
    );

    const insert = db.prepare(
      `INSERT OR REPLACE INTO player_stats
        (match_id, player_key, steam_id, faceit_id, name, team, is_me, kills, deaths, assists, headshots, damage, adr, mvps,
         k2, k3, k4, k5, kast, first_kills, first_deaths, rating)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    teams.forEach((team, teamIdx) => {
      for (const p of team.players) {
        const key = p.steamId || p.faceitId || p.name;
        if (!key) continue;
        const rounds = match.rounds || null;
        const damage = p.damage ?? (p.adr != null && rounds ? Math.round(p.adr * rounds) : null);
        const adr = p.adr ?? (damage != null && rounds ? damage / rounds : null);
        insert.run(
          match.id,
          key,
          p.steamId ?? null,
          p.faceitId ?? null,
          p.name ?? null,
          teamIdx,
          isMe(p) ? 1 : 0,
          p.kills ?? null,
          p.deaths ?? null,
          p.assists ?? null,
          p.headshots ?? null,
          damage,
          round(adr, 1),
          p.mvps ?? null,
          p.k2 ?? null,
          p.k3 ?? null,
          p.k4 ?? null,
          p.k5 ?? null,
          round(p.kast, 1),
          p.firstKills ?? null,
          p.firstDeaths ?? null,
          rating1({ ...p, rounds }),
        );
      }
    });
  });
  return result;
}

// ---------- FACEIT elo ----------

export function recordElo(db, elo, level) {
  if (elo == null) return;
  const last = db.prepare('SELECT elo FROM faceit_elo ORDER BY recorded_at DESC LIMIT 1').get();
  if (last && last.elo === elo) return; // only store changes
  db.prepare('INSERT OR REPLACE INTO faceit_elo (recorded_at, elo, level) VALUES (?, ?, ?)').run(now(), elo, level ?? null);
}

// ---------- share codes ----------

export function addShareCode(db, code) {
  db.prepare(
    `INSERT INTO share_codes (code, status, discovered_at, updated_at) VALUES (?, 'pending', ?, ?) ON CONFLICT(code) DO NOTHING`,
  ).run(code, now(), now());
}

export function pendingShareCodes(db, maxAttempts = 3) {
  return db
    .prepare(`SELECT code, attempts FROM share_codes WHERE status = 'pending' AND attempts < ? ORDER BY discovered_at, rowid`)
    .all(maxAttempts);
}

export function markShareCode(db, code, status, { matchId = null, error = null, attempt = false } = {}) {
  db.prepare(
    `UPDATE share_codes SET status = ?, match_id = COALESCE(?, match_id), error = ?, attempts = attempts + ?, updated_at = ? WHERE code = ?`,
  ).run(status, matchId, error, attempt ? 1 : 0, now(), code);
}
