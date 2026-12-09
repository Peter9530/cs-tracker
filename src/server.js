import path from 'node:path';
import express from 'express';
import { ROOT, config, demoImportDirs, faceitConfigured, steamWebApiConfigured } from './config.js';
import { addShareCode, getJson, mySteamId, openDb } from './db.js';
import {
  allMatches,
  eloHistory,
  mapBreakdown,
  matchDetail,
  myMatches,
  parseFilters,
  recentLog,
  shareCodeCounts,
  summary,
} from './queries.js';
import { GcClient } from './steam/gc.js';
import { isShareCode } from './steam/sharecode.js';
import { runSync, syncState } from './sync.js';

const db = openDb();
const app = express();
app.use(express.json({ limit: '10kb' }));

app.get('/api/status', (_req, res) => {
  const state = syncState();
  res.json({
    sources: {
      faceitApi: faceitConfigured(),
      steamSession: GcClient.hasSession(config.steam.refreshTokenPath),
      steamWebApi: steamWebApiConfigured(),
      demoFolders: demoImportDirs(),
    },
    me: { steamId: mySteamId(db), faceit: getJson(db, 'faceit.player') },
    shareCodes: shareCodeCounts(db),
    matchCount: db.prepare('SELECT COUNT(*) AS n FROM matches').get().n,
    sync: {
      running: state.running,
      startedAt: state.startedAt,
      last: state.last ?? getJson(db, 'sync.last'),
      intervalMinutes: config.syncIntervalMinutes,
    },
    log: recentLog(db),
  });
});

app.get('/api/summary', (req, res) => res.json(summary(db, parseFilters(req.query))));
app.get('/api/trend', (req, res) => res.json(myMatches(db, parseFilters(req.query)).reverse()));
app.get('/api/maps', (req, res) => res.json(mapBreakdown(db, parseFilters(req.query))));
app.get('/api/matches', (req, res) => res.json(allMatches(db, parseFilters(req.query))));
app.get('/api/matches/:id', (req, res) => {
  const detail = matchDetail(db, req.params.id);
  if (!detail) return res.status(404).json({ error: 'match not found' });
  res.json(detail);
});
app.get('/api/elo', (_req, res) => res.json(eloHistory(db)));

app.post('/api/sync', (_req, res) => {
  const alreadyRunning = syncState().running;
  runSync(db).catch(() => {}); // errors are logged per source
  res.status(202).json({ started: !alreadyRunning });
});

// Queue a matchmaking share code (e.g. copied from CS2's "Your Matches" tab) to be fetched.
app.post('/api/sharecodes', (req, res) => {
  const code = String(req.body?.code ?? '').trim();
  if (!isShareCode(code)) return res.status(400).json({ error: 'That is not a match share code (CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx)' });
  addShareCode(db, code);
  runSync(db).catch(() => {});
  res.status(202).json({ queued: code });
});

app.use(express.static(path.join(ROOT, 'public')));

app.listen(config.port, config.host, () => {
  console.log(`CS tracker running at http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`);
  if (!GcClient.hasSession(config.steam.refreshTokenPath)) {
    console.log('Tip: run "npm run steam:login" once to sync your matchmaking matches automatically (see README.md).');
  }
});

if (config.syncIntervalMinutes > 0) {
  const tick = () => runSync(db).catch(() => {});
  setTimeout(tick, 2_000);
  setInterval(tick, config.syncIntervalMinutes * 60_000);
}
