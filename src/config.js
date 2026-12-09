import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectCs2ReplayDirs } from './steam/paths.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

// Empty values (e.g. `DEMO_IMPORT_DIR=` straight from .env.example) count as unset.
const env = (key, fallback = '') => {
  const v = process.env[key]?.trim();
  return v ? v : fallback.trim();
};
const num = (key, fallback) => {
  const v = Number(env(key, String(fallback)));
  return Number.isFinite(v) ? v : fallback;
};

const dataDir = path.resolve(ROOT, env('DATA_DIR', 'data'));

export const config = {
  port: num('PORT', 3000),
  host: env('HOST', '127.0.0.1'),
  syncIntervalMinutes: num('SYNC_INTERVAL_MINUTES', 30),
  dataDir,
  dbPath: path.join(dataDir, 'tracker.db'),
  demoCacheDir: path.join(dataDir, 'demos'),
  // Your own inbox (always) + any extra folders from DEMO_IMPORT_DIR (separate with ;) + CS2's replay folder.
  demoInboxDir: path.join(dataDir, 'demos', 'inbox'),
  extraDemoDirs: env('DEMO_IMPORT_DIR')
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => path.resolve(ROOT, d)),
  autoDetectReplays: env('AUTO_DETECT_CS2_REPLAYS', 'true').toLowerCase() !== 'false',
  keepDemos: env('KEEP_DEMOS', 'false').toLowerCase() === 'true',

  faceit: {
    apiKey: env('FACEIT_API_KEY'),
    nickname: env('FACEIT_NICKNAME'),
    maxMatches: num('FACEIT_MAX_MATCHES', 300),
  },

  steam: {
    apiKey: env('STEAM_API_KEY'),
    steamId: env('STEAM_ID64'),
    authCode: env('STEAM_AUTH_CODE'),
    knownShareCode: env('STEAM_KNOWN_SHARE_CODE'),
    // Account used for the Game Coordinator. Your own account gives automatic "last 8 matches" sync.
    username: env('STEAM_USERNAME', env('STEAM_BOT_USERNAME')),
    password: env('STEAM_PASSWORD', env('STEAM_BOT_PASSWORD')),
    refreshTokenPath: path.join(dataDir, 'steam-refresh-token.txt'),
  },
};

export const faceitConfigured = () => Boolean(config.faceit.apiKey && config.faceit.nickname);
// Optional: with a Steam Web API key + match-history code, every match is discovered via share codes
// (no 8-match limit). Without it, matchmaking sync uses the Game Coordinator's recent-matches list.
export const steamWebApiConfigured = () =>
  Boolean(config.steam.apiKey && config.steam.authCode && config.steam.knownShareCode);

/** Folders scanned for demos on every sync. */
export function demoImportDirs() {
  const dirs = [config.demoInboxDir, ...config.extraDemoDirs];
  if (config.autoDetectReplays) dirs.push(...detectCs2ReplayDirs());
  const unique = new Map();
  for (const d of dirs.map((x) => path.resolve(x))) {
    const key = process.platform === 'win32' ? d.toLowerCase() : d; // Windows paths are case-insensitive
    if (!unique.has(key)) unique.set(key, d);
  }
  return [...unique.values()];
}

for (const dir of [config.dataDir, config.demoCacheDir, config.demoInboxDir]) fs.mkdirSync(dir, { recursive: true });
