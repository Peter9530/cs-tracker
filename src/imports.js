// Demo import: every .dem / .dem.gz / .dem.bz2 / .dem.zst in the inbox, DEMO_IMPORT_DIR and CS2's
// replay folder ("Watch → Your Matches" downloads) is parsed once.
// If the demo is of a match already tracked from FACEIT or the GC scoreboard, the existing
// match is upgraded with the demo's richer stats (KAST, opening duels, multi-kills)
// instead of being stored twice.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { demoImportDirs } from './config.js';
import { ignore, isIgnored, matchExists, mySteamId, saveMatch } from './db.js';
import { DEMO_FILE_RE, ensurePlainDemo } from './demo/decompress.js';
import { analyzeDemoFile } from './demo/parse.js';
import { matchFromDemo, modeFromTeamSize } from './matchmaking.js';

function fingerprint(file) {
  const { size } = fs.statSync(file);
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(Math.min(size, 1 << 20));
    fs.readSync(fd, buf, 0, buf.length, 0);
    return crypto.createHash('sha1').update(String(size)).update(buf).digest('hex').slice(0, 20);
  } finally {
    fs.closeSync(fd);
  }
}

/** Find an already-stored match with the same map, final score and (almost) the same players. */
export function findSameMatch(db, analysis) {
  const steamIds = analysis.teams.flatMap((t) => t.players.map((p) => p.steamId));
  if (!steamIds.length || !analysis.map) return null;
  const [s1, s2] = analysis.teams.map((t) => t.score);
  const placeholders = steamIds.map(() => '?').join(',');
  const row = db
    .prepare(
      `SELECT m.id, m.source, m.played_at, m.mode, m.external_url, m.share_code
         FROM matches m JOIN player_stats ps ON ps.match_id = m.id
        WHERE m.map = ? AND ((m.team_score = ? AND m.opp_score = ?) OR (m.team_score = ? AND m.opp_score = ?))
          AND ps.steam_id IN (${placeholders})
        GROUP BY m.id
       HAVING COUNT(*) >= ?
        ORDER BY m.played_at DESC LIMIT 1`,
    )
    .get(analysis.map, s1, s2, s2, s1, ...steamIds, Math.max(2, steamIds.length - 2));
  return row ?? null;
}

/**
 * Stable id for an imported demo. CS2 names "Your Matches" downloads match730_<matchId>_..., which
 * gives the same mm:<matchId> id the Game Coordinator sync uses, so the two never duplicate.
 */
export function demoIdFor(file, fingerprintFn = fingerprint) {
  const m = path.basename(file).match(/^match730_(\d+)_/i);
  return m ? `mm:${BigInt(m[1])}` : `demo:${fingerprintFn(file)}`;
}

/** Which platform a demo came from, judged by its server name. */
export function sourceForDemo(analysis, id) {
  if (id.startsWith('mm:') || /valve/i.test(analysis.serverName ?? '')) return 'mm';
  if (/faceit/i.test(analysis.serverName ?? '')) return 'faceit';
  return 'demo';
}

const MODE_FOR = { mm: (a) => modeFromTeamSize(a.teamSize), faceit: () => 'FACEIT', demo: () => 'Demo' };

function listDemoFiles(dirs) {
  const files = [];
  for (const dir of dirs) {
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue; // folder missing or unreadable
    }
    for (const name of names) if (DEMO_FILE_RE.test(name)) files.push(path.join(dir, name));
  }
  return files;
}

export async function importDemos(db, cfg, log, dirs = demoImportDirs()) {
  const files = listDemoFiles(dirs);

  const steamId = mySteamId(db);
  let imported = 0;
  let upgraded = 0;
  for (const file of files) {
    const id = demoIdFor(file);
    if (matchExists(db, id) || isIgnored(db, id)) continue;
    let plain;
    try {
      plain = await ensurePlainDemo(file, path.join(cfg.demoCacheDir, `import-${id.replace(/\W/g, '_')}.dem`));
      const analysis = await analyzeDemoFile(plain.path);
      const existing = findSameMatch(db, analysis);
      if (existing) {
        const match = matchFromDemo(analysis, {
          id: existing.id,
          source: existing.source,
          playedAt: existing.played_at,
          mode: existing.mode,
          externalUrl: existing.external_url,
          shareCode: existing.share_code,
        });
        saveMatch(db, match, { steamId });
        if (existing.id !== id) ignore(db, id, `merged into ${existing.id}`);
        upgraded++;
        log.info(`${path.basename(file)}: added demo stats to existing match ${existing.id}`);
        continue;
      }
      const match = matchFromDemo(analysis, {
        id,
        source: sourceForDemo(analysis, id),
        playedAt: fs.statSync(file).mtimeMs / 1000,
        mode: MODE_FOR[sourceForDemo(analysis, id)](analysis),
      });
      saveMatch(db, match, { steamId });
      imported++;
      log.info(`imported ${path.basename(file)} (${match.map} ${match.teams[0].score}:${match.teams[1].score})`);
    } catch (err) {
      ignore(db, id, err.message);
      log.warn(`${path.basename(file)}: could not parse (${err.message})`);
    } finally {
      if (plain?.temporary) fs.rmSync(plain.path, { force: true });
    }
  }
  return { imported, upgraded };
}
