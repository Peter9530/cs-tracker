import { config, faceitConfigured, steamWebApiConfigured } from './config.js';
import { makeLogger, setKv } from './db.js';
import { syncFaceit } from './faceit.js';
import { importDemos } from './imports.js';
import { syncMatchmaking } from './matchmaking.js';

const state = { running: false, startedAt: null, last: null };

export const syncState = () => ({ ...state });

/** Run every configured source once. Concurrent calls share the run already in progress. */
let current = null;
export function runSync(db) {
  if (current) return current;
  current = (async () => {
    state.running = true;
    state.startedAt = Date.now();
    const results = {};

    const step = async (name, enabled, fn) => {
      const log = makeLogger(db, name);
      if (!enabled) {
        results[name] = { skipped: 'not configured' };
        return;
      }
      try {
        results[name] = await fn(log);
      } catch (err) {
        log.error(err.message);
        results[name] = { error: err.message };
      }
    };

    // FACEIT first: it can supply the Steam ID the matchmaking sync needs.
    await step('faceit', faceitConfigured(), (log) => syncFaceit(db, config.faceit, log));
    await step('matchmaking', true, (log) =>
      syncMatchmaking(
        db,
        { ...config.steam, demoCacheDir: config.demoCacheDir, keepDemos: config.keepDemos, webApi: steamWebApiConfigured() },
        log,
      ),
    );
    await step('demos', true, (log) => importDemos(db, config, log));

    state.last = { finishedAt: Date.now(), results };
    setKv(db, 'sync.last', JSON.stringify(state.last));
    return results;
  })().finally(() => {
    state.running = false;
    current = null;
  });
  return current;
}
