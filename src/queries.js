// Read-side queries for the dashboard API. "me" = player_stats.is_me = 1.
import { round } from './stats.js';

const SOURCES = new Set(['all', 'faceit', 'mm', 'demo']);

export function parseFilters(query) {
  const source = SOURCES.has(query.source) ? query.source : 'all';
  const n = Number(query.last);
  const last = Number.isInteger(n) && n > 0 ? Math.min(n, 5000) : -1; // -1 = no limit in SQLite
  return { source, last };
}

// The tracked player's matches (most recent first), restricted by source and count.
const MY_MATCHES = `
  SELECT m.*, ps.kills, ps.deaths, ps.assists, ps.headshots, ps.damage, ps.adr, ps.mvps,
         ps.k2, ps.k3, ps.k4, ps.k5, ps.kast, ps.first_kills, ps.first_deaths, ps.rating, ps.name AS my_name
    FROM matches m JOIN player_stats ps ON ps.match_id = m.id AND ps.is_me = 1
   WHERE (:source = 'all' OR m.source = :source)
   ORDER BY m.played_at DESC
   LIMIT :last`;

export function summary(db, { source, last }) {
  const r = db
    .prepare(
      `WITH mine AS (${MY_MATCHES})
       SELECT COUNT(*) AS matches,
              SUM(result = 'W') AS wins, SUM(result = 'L') AS losses, SUM(result = 'T') AS ties,
              SUM(kills) AS kills, SUM(deaths) AS deaths, SUM(assists) AS assists, SUM(headshots) AS headshots,
              SUM(damage) AS damage, SUM(CASE WHEN damage IS NOT NULL THEN rounds END) AS damage_rounds,
              SUM(rounds) AS rounds, AVG(rating) AS rating, AVG(kast) AS kast, COUNT(kast) AS kast_matches,
              -- FACEIT reports first kills but not first deaths; only pair them where both exist
              SUM(CASE WHEN first_deaths IS NOT NULL THEN first_kills END) AS first_kills, SUM(first_deaths) AS first_deaths
         FROM mine`,
    )
    .get({ source, last });

  const decided = (r.wins ?? 0) + (r.losses ?? 0) + (r.ties ?? 0);
  return {
    matches: r.matches,
    wins: r.wins ?? 0,
    losses: r.losses ?? 0,
    ties: r.ties ?? 0,
    winRate: decided ? round((100 * r.wins) / decided, 1) : null,
    kd: r.deaths ? round(r.kills / r.deaths, 2) : null,
    kpr: r.rounds ? round(r.kills / r.rounds, 2) : null,
    adr: r.damage_rounds ? round(r.damage / r.damage_rounds, 1) : null,
    hsPct: r.kills ? round((100 * r.headshots) / r.kills, 1) : null,
    rating: round(r.rating, 2),
    kast: r.kast_matches ? round(r.kast, 1) : null,
    kastMatches: r.kast_matches,
    kills: r.kills ?? 0,
    deaths: r.deaths ?? 0,
    assists: r.assists ?? 0,
    openingDuelWinRate:
      r.first_kills + r.first_deaths ? round((100 * r.first_kills) / (r.first_kills + r.first_deaths), 1) : null,
  };
}

export function myMatches(db, filters) {
  return db.prepare(MY_MATCHES).all(filters);
}

/** Every stored match (including imported demos the tracked player isn't in). */
export function allMatches(db, { source, last }) {
  return db
    .prepare(
      `SELECT m.*, ps.kills, ps.deaths, ps.assists, ps.headshots, ps.adr, ps.kast, ps.rating
         FROM matches m LEFT JOIN player_stats ps ON ps.match_id = m.id AND ps.is_me = 1
        WHERE (:source = 'all' OR m.source = :source)
        ORDER BY m.played_at DESC LIMIT :last`,
    )
    .all({ source, last });
}

export function mapBreakdown(db, filters) {
  return db
    .prepare(
      `WITH mine AS (${MY_MATCHES})
       SELECT COALESCE(map, 'unknown') AS map, COUNT(*) AS matches,
              SUM(result = 'W') AS wins, SUM(result = 'L') AS losses,
              SUM(kills) AS kills, SUM(deaths) AS deaths,
              SUM(damage) AS damage, SUM(CASE WHEN damage IS NOT NULL THEN rounds END) AS damage_rounds,
              AVG(rating) AS rating
         FROM mine GROUP BY COALESCE(map, 'unknown') ORDER BY matches DESC, map`,
    )
    .all(filters)
    .map((r) => ({
      map: r.map,
      matches: r.matches,
      wins: r.wins,
      losses: r.losses,
      winRate: r.wins + r.losses ? round((100 * r.wins) / (r.wins + r.losses), 1) : null,
      kd: r.deaths ? round(r.kills / r.deaths, 2) : null,
      adr: r.damage_rounds ? round(r.damage / r.damage_rounds, 1) : null,
      rating: round(r.rating, 2),
    }));
}

export function matchDetail(db, id) {
  const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(id);
  if (!match) return null;
  const players = db
    .prepare('SELECT * FROM player_stats WHERE match_id = ? ORDER BY team, rating DESC, kills DESC')
    .all(id);
  return { match, teams: [players.filter((p) => p.team === 0), players.filter((p) => p.team === 1)] };
}

export function eloHistory(db) {
  return db.prepare('SELECT recorded_at, elo, level FROM faceit_elo ORDER BY recorded_at').all();
}

export function recentLog(db, limit = 40) {
  return db.prepare('SELECT at, source, level, message FROM sync_log ORDER BY id DESC LIMIT ?').all(limit);
}

export function shareCodeCounts(db) {
  const rows = db.prepare('SELECT status, COUNT(*) AS n FROM share_codes GROUP BY status').all();
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
}
