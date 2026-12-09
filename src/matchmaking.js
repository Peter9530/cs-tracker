// Valve matchmaking (Premier / Competitive / Wingman) sync. No API keys required:
//   1. Short Game Coordinator session on your own Steam account: fetch your recent matches
//      (the GC keeps the last 8) plus any share codes you queued, then disconnect.
//   2. Optional: with a Steam Web API key + match-history code, walk the share-code chain first
//      so no match is missed even if you play more than 8 between syncs.
//   3. Download + parse each demo. If Valve has already deleted it, fall back to the GC scoreboard.
import fs from 'node:fs';
import {
  addShareCode,
  getKv,
  ignore,
  isIgnored,
  markShareCode,
  matchExists,
  mySteamId,
  pendingShareCodes,
  saveMatch,
  setKv,
} from './db.js';
import { DemoUnavailableError, downloadDemo } from './demo/download.js';
import { analyzeDemoFile } from './demo/parse.js';
import { GcClient, PlayingElsewhereError, summarizeGcMatch } from './steam/gc.js';
import { decodeShareCode, isShareCode } from './steam/sharecode.js';
import { accountIdToSteam64, getNextShareCode } from './steam/webapi.js';

const MAX_ATTEMPTS = 3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const modeFromTeamSize = (size) => (size <= 2 ? 'Wingman' : 'Premier / Competitive');

/** Build a normalized match from a parsed demo. */
export function matchFromDemo(analysis, base) {
  return {
    ...base,
    map: analysis.map ?? base.map ?? null,
    mode: base.mode ?? modeFromTeamSize(analysis.teamSize),
    rounds: analysis.rounds,
    statsSource: 'demo',
    teams: analysis.teams.map((t) => ({ score: t.score, players: t.players })),
  };
}

/** Build a normalized match from the GC's own scoreboard (no ADR/KAST/multi-kill detail). */
export function matchFromGcScoreboard(summary, names, base) {
  const sb = summary.scoreboard ?? {};
  const ids = summary.accountIds ?? [];
  if (!ids.length || !sb.kills?.length) return null;

  const half = Math.ceil(ids.length / 2);
  const teams = [
    { score: sb.team_scores?.[0] ?? null, players: [] },
    { score: sb.team_scores?.[1] ?? null, players: [] },
  ];
  ids.forEach((accountId, i) => {
    const steamId = accountIdToSteam64(accountId);
    teams[i < half ? 0 : 1].players.push({
      steamId,
      name: names.get(steamId) ?? steamId,
      kills: sb.kills?.[i] ?? null,
      deaths: sb.deaths?.[i] ?? null,
      assists: sb.assists?.[i] ?? null,
      headshots: sb.enemy_headshots?.[i] ?? null,
      mvps: sb.mvps?.[i] ?? null,
      k3: sb.enemy_3ks?.[i] ?? null,
      k4: sb.enemy_4ks?.[i] ?? null,
      k5: sb.enemy_5ks?.[i] ?? null,
    });
  });
  const rounds = (teams[0].score ?? 0) + (teams[1].score ?? 0) || null;
  return { ...base, mode: base.mode ?? modeFromTeamSize(half), rounds, statsSource: 'gc-scoreboard', teams };
}

async function resolveMatch({ code, summary, names, cfg, log }) {
  const base = {
    id: `mm:${summary.matchId}`,
    source: 'mm',
    playedAt: summary.playedAt,
    shareCode: code ?? null,
    map: summary.map,
  };

  if (summary.demoUrl) {
    let file;
    try {
      log.info(`downloading demo for match ${summary.matchId}`);
      file = await downloadDemo(summary.demoUrl, cfg.demoCacheDir, `mm-${summary.matchId}`);
      return matchFromDemo(await analyzeDemoFile(file), base);
    } catch (err) {
      if (!(err instanceof DemoUnavailableError)) throw err;
      log.warn(`match ${summary.matchId}: ${err.message}; using the GC scoreboard instead`);
    } finally {
      if (file && !cfg.keepDemos) fs.rmSync(file, { force: true });
    }
  }

  const fallback = matchFromGcScoreboard(summary, names, base);
  if (!fallback) throw new Error('No demo available and the Game Coordinator returned no scoreboard');
  return fallback;
}

/** Optional discovery through the Steam Web API share-code chain. */
async function discoverShareCodes(db, cfg, steamId, log) {
  let known = getKv(db, 'steam.lastShareCode');
  if (!known) {
    if (!isShareCode(cfg.knownShareCode)) throw new Error(`STEAM_KNOWN_SHARE_CODE is not a valid share code: "${cfg.knownShareCode}"`);
    known = cfg.knownShareCode;
    addShareCode(db, known);
    setKv(db, 'steam.lastShareCode', known);
  }
  let discovered = 0;
  for (let i = 0; i < 500; i++) {
    const next = await getNextShareCode({ apiKey: cfg.apiKey, steamId, authCode: cfg.authCode, knownCode: known });
    if (!next) break;
    addShareCode(db, next);
    setKv(db, 'steam.lastShareCode', next);
    known = next;
    discovered++;
  }
  if (discovered) log.info(`Steam Web API: found ${discovered} new share code(s)`);
  return discovered;
}

/**
 * @param {object} cfg config.steam + {demoCacheDir, keepDemos, webApi:boolean}
 * @param {object} [deps] injectable for tests
 */
export async function syncMatchmaking(
  db,
  cfg,
  log,
  { createGc = (opts) => new GcClient(opts), hasSession: hasSessionFn = GcClient.hasSession } = {},
) {
  const hasSession = hasSessionFn(cfg.refreshTokenPath);

  if (cfg.webApi) {
    const steamId = mySteamId(db);
    if (!steamId) log.warn('Set STEAM_ID64 to use the Steam Web API share-code discovery');
    else {
      try {
        await discoverShareCodes(db, cfg, steamId, log);
      } catch (err) {
        log.warn(err.message); // the GC recent-matches path below still works
      }
    }
  }

  const pending = pendingShareCodes(db, MAX_ATTEMPTS).filter(({ code }) => {
    const id = `mm:${decodeShareCode(code).matchId}`;
    if (!matchExists(db, id)) return true;
    markShareCode(db, code, 'done', { matchId: id });
    return false;
  });

  if (!hasSession) {
    if (pending.length) log.warn(`${pending.length} matchmaking match(es) waiting: run "npm run steam:login" once so the tracker can fetch them`);
    return { skipped: 'no Steam session (run npm run steam:login)', waiting: pending.length };
  }

  // ---- phase 1: short GC session, collect match info only ----
  const gc = createGc({ refreshTokenPath: cfg.refreshTokenPath, log });
  try {
    await gc.connect();
  } catch (err) {
    if (err instanceof PlayingElsewhereError) {
      log.info('your Steam account is in a game right now; matchmaking sync will retry next time');
      return { deferred: 'in game' };
    }
    throw err;
  }

  const jobs = []; // {code, summary, names}
  try {
    const sessionId = gc.steamId;
    setKv(db, 'steam.sessionSteamId', sessionId);
    const me = cfg.steamId || sessionId;

    if (me === sessionId) {
      const recent = await gc.requestRecentMatches();
      for (const info of recent) {
        const summary = summarizeGcMatch(info);
        const id = `mm:${summary.matchId}`;
        if (matchExists(db, id) || isIgnored(db, id)) continue;
        jobs.push({ code: null, summary });
      }
      log.info(`Game Coordinator: ${recent.length} recent match(es), ${jobs.length} new`);
    } else {
      log.warn('the logged-in Steam account is not STEAM_ID64, so only queued share codes can be fetched');
    }

    for (const { code, attempts } of pending) {
      try {
        const summary = summarizeGcMatch(await gc.requestMatch(code));
        if (!jobs.some((j) => j.summary.matchId === summary.matchId)) jobs.push({ code, summary });
        else jobs.find((j) => j.summary.matchId === summary.matchId).code = code;
      } catch (err) {
        const giveUp = attempts + 1 >= MAX_ATTEMPTS;
        markShareCode(db, code, giveUp ? 'failed' : 'pending', { error: err.message, attempt: true });
        log.warn(`${code}: ${err.message}${giveUp ? ' (giving up)' : ' (will retry)'}`);
      }
      await sleep(1500); // the GC throttles rapid requests
    }

    for (const job of jobs) job.names = await gc.getNames((job.summary.accountIds ?? []).map(accountIdToSteam64));
  } finally {
    gc.close();
  }

  // ---- phase 2: download + parse, disconnected ----
  const steamId = mySteamId(db);
  let saved = 0;
  for (const job of jobs) {
    const id = `mm:${job.summary.matchId}`;
    try {
      const match = await resolveMatch({ ...job, cfg, log });
      const result = saveMatch(db, match, { steamId });
      if (job.code) markShareCode(db, job.code, 'done', { matchId: id });
      saved++;
      log.info(`saved ${match.map ?? 'unknown map'} ${match.teams[0].score}:${match.teams[1].score} ${result ?? ''} (${match.statsSource})`);
    } catch (err) {
      log.warn(`match ${job.summary.matchId}: ${err.message}`);
      if (job.code) markShareCode(db, job.code, 'pending', { error: err.message, attempt: true });
      else ignore(db, id, err.message); // recent-list match we can't use; don't retry forever
    }
  }
  return { saved, queued: pending.length };
}
