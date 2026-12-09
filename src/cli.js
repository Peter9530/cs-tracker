import { config, demoImportDirs, faceitConfigured, steamWebApiConfigured } from './config.js';
import { makeLogger, mySteamId, openDb, setKv } from './db.js';
import { importDemos } from './imports.js';
import { shareCodeCounts, summary } from './queries.js';
import { GcClient, interactiveLogin } from './steam/gc.js';
import { runSync } from './sync.js';

const [command] = process.argv.slice(2);

async function main() {
  switch (command) {
    case 'sync': {
      const db = openDb();
      const results = await runSync(db);
      console.log(JSON.stringify(results, null, 2));
      break;
    }
    case 'import-demos': {
      const db = openDb();
      console.log(await importDemos(db, config, makeLogger(db, 'demos')));
      break;
    }
    case 'steam-login': {
      console.log('Log in with your own Steam account. Only a session token is stored (in data/), never your password.');
      const steamId = await interactiveLogin({
        username: config.steam.username,
        password: config.steam.password,
        refreshTokenPath: config.steam.refreshTokenPath,
      });
      setKv(openDb(), 'steam.sessionSteamId', steamId);
      console.log(`Logged in as ${steamId}. Your matchmaking matches will now be fetched on every sync.`);
      break;
    }
    case 'status': {
      const db = openDb();
      console.log({
        faceitApi: faceitConfigured() ? 'configured' : 'not configured (import FACEIT demos instead)',
        steamSession: GcClient.hasSession(config.steam.refreshTokenPath) ? 'saved' : 'none (run npm run steam:login)',
        steamWebApi: steamWebApiConfigured() ? 'configured' : 'not configured (optional)',
        demoFolders: demoImportDirs(),
        steamId: mySteamId(db),
        shareCodes: shareCodeCounts(db),
        allTime: summary(db, { source: 'all', last: -1 }),
      });
      break;
    }
    default:
      console.log('Usage: node src/cli.js <sync | import-demos | steam-login | status>');
      process.exitCode = 1;
  }
}

main().then(
  () => process.exit(),
  (err) => {
    console.error(err.message);
    process.exit(1);
  },
);
