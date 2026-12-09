// CS2 Game Coordinator access. Valve only hands out demo URLs and per-match scoreboards
// through the GC, which needs a logged-in Steam account "playing" CS2 (app 730).
//
// Log in with your OWN account: the GC then returns your last 8 matches with no API keys at all.
// Sessions are kept short (connect, fetch the match list, disconnect) and never take over a
// running game: if your account is already in a game, the sync backs off and retries later.
import fs from 'node:fs';
import readline from 'node:readline/promises';
import SteamUser from 'steam-user';
import GlobalOffensive from 'globaloffensive';
import { decodeShareCode } from './sharecode.js';

const CS2_APP_ID = 730;

export class PlayingElsewhereError extends Error {}

function saveToken(path, token) {
  fs.writeFileSync(path, token, { encoding: 'utf8', mode: 0o600 });
}

/** readline question whose answer isn't echoed. */
async function askHidden(rl, question) {
  const write = rl._writeToOutput?.bind(rl);
  let muted = false;
  if (write) rl._writeToOutput = (s) => (muted ? undefined : write(s));
  const answer = rl.question(question);
  muted = true;
  try {
    return await answer;
  } finally {
    if (write) rl._writeToOutput = write;
    process.stdout.write('\n');
  }
}

/**
 * One-time interactive login. Prompts for the Steam Guard code if needed and stores only a
 * refresh token (valid ~200 days, renewed automatically). Returns the account's SteamID64.
 */
export async function interactiveLogin({ username, password, refreshTokenPath }) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    username ||= (await rl.question('Steam account name: ')).trim();
    password ||= (await askHidden(rl, 'Password (hidden): ')).trim();
    if (!username || !password) throw new Error('Account name and password are required');

    const user = new SteamUser();
    let tokenSaved = false;
    await new Promise((resolve, reject) => {
      user.on('steamGuard', async (domain, callback, lastCodeWrong) => {
        if (lastCodeWrong) console.log('That code was wrong, try again.');
        const where = domain ? `the email sent to ...@${domain}` : 'the Steam mobile app';
        callback((await rl.question(`Steam Guard code from ${where} (or approve the login in the app): `)).trim());
      });
      // Emitted on authentication, before loggedOn.
      user.on('refreshToken', (token) => {
        saveToken(refreshTokenPath, token);
        tokenSaved = true;
      });
      user.once('loggedOn', () => resolve());
      user.once('error', reject);
      user.logOn({ accountName: username, password });
    });
    const steamId = user.steamID.getSteamID64();
    user.logOff();
    if (!tokenSaved) throw new Error('Logged in, but Steam did not issue a refresh token');
    return steamId;
  } finally {
    rl.close();
  }
}

export class GcClient {
  constructor({ refreshTokenPath, log }) {
    this.refreshTokenPath = refreshTokenPath;
    this.log = log;
    this.pending = new Map(); // matchId -> {resolve, reject, timer}
    this.recentWaiter = null;
  }

  static hasSession(refreshTokenPath) {
    return fs.existsSync(refreshTokenPath) && fs.readFileSync(refreshTokenPath, 'utf8').trim().length > 0;
  }

  get steamId() {
    return this.user?.steamID?.getSteamID64() ?? null;
  }

  async connect(timeoutMs = 60_000) {
    const token = fs.readFileSync(this.refreshTokenPath, 'utf8').trim();
    this.user = new SteamUser({ renewRefreshTokens: true });
    this.csgo = new GlobalOffensive(this.user);

    this.user.on('refreshToken', (t) => saveToken(this.refreshTokenPath, t));
    this.csgo.on('matchList', (matches = []) => {
      if (this.recentWaiter) {
        this.recentWaiter(matches);
        return;
      }
      for (const m of matches) {
        const waiter = this.pending.get(String(m.matchid));
        if (!waiter) continue;
        clearTimeout(waiter.timer);
        this.pending.delete(String(m.matchid));
        waiter.resolve(m);
      }
    });

    let connected = false;
    await new Promise((resolve, reject) => {
      const fail = (err) => {
        clearTimeout(timer);
        try {
          this.user.logOff();
        } catch {
          /* not connected */
        }
        reject(err);
      };
      const timer = setTimeout(
        () => fail(new Error('Timed out connecting to the CS2 Game Coordinator; will retry next sync')),
        timeoutMs,
      );
      // Persistent: steam-user emits 'error' for fatal disconnects, and an unhandled 'error' would crash the process.
      this.user.on('error', (err) => {
        if (!connected) {
          const expired = /InvalidPassword|AccessDenied|Expired|Revoked|InvalidSignature/i.test(err.message);
          fail(new Error(`Steam login failed: ${err.message}${expired ? ' — run "npm run steam:login" again' : ''}`));
          return;
        }
        this.log?.warn(`Steam connection lost: ${err.message}`);
        for (const { reject: rejectRequest, timer: t } of this.pending.values()) {
          clearTimeout(t);
          rejectRequest(err);
        }
        this.pending.clear();
      });
      // Never kick a game in progress: if the account is playing elsewhere, back off.
      this.user.on('playingState', (blocked) => {
        if (blocked && !connected) fail(new PlayingElsewhereError('Your Steam account is in a game right now'));
      });
      this.user.once('loggedOn', () => this.user.gamesPlayed([CS2_APP_ID]));
      this.csgo.once('connectedToGC', () => {
        connected = true;
        clearTimeout(timer);
        resolve();
      });
      this.user.logOn({ refreshToken: token });
    });
  }

  /** The logged-in account's recent matches ("Watch → Your Matches", at most 8). */
  requestRecentMatches(timeoutMs = 30_000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.recentWaiter = null;
        reject(new Error('Game Coordinator did not return your recent matches'));
      }, timeoutMs);
      this.recentWaiter = (matches) => {
        clearTimeout(timer);
        this.recentWaiter = null;
        resolve(matches);
      };
      this.csgo.requestRecentGames(this.user.steamID);
    });
  }

  /** Fetch CDataGCCStrike15_v2_MatchInfo for a share code (works for any match, not just your own). */
  requestMatch(shareCode, timeoutMs = 30_000) {
    const { matchId } = decodeShareCode(shareCode);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(matchId);
        reject(new Error('Game Coordinator did not answer (match may be too old or GC is busy)'));
      }, timeoutMs);
      this.pending.set(matchId, { resolve, reject, timer });
      this.csgo.requestGame(shareCode);
    });
  }

  /** steamid64 -> persona name, via the logged-in session (no Web API key needed). */
  async getNames(steamIds) {
    const names = new Map();
    if (!steamIds.length) return names;
    try {
      const { personas } = await this.user.getPersonas(steamIds);
      for (const [id, p] of Object.entries(personas ?? {})) if (p?.player_name) names.set(id, p.player_name);
    } catch {
      /* names are cosmetic */
    }
    return names;
  }

  close() {
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error('GC client closed'));
    }
    this.pending.clear();
    try {
      this.user?.gamesPlayed([]);
      this.user?.logOff();
    } catch {
      /* already disconnected */
    }
  }
}

/** Pull the useful bits out of a GC MatchInfo message. */
export function summarizeGcMatch(info) {
  const all = info.roundstatsall ?? [];
  const last = all.at(-1) ?? info.roundstats_legacy ?? {};
  const accountIds = all.map((r) => r.reservation?.account_ids).find((ids) => ids?.length) ?? [];
  return {
    matchId: String(info.matchid),
    playedAt: info.matchtime || Math.floor(Date.now() / 1000),
    map: info.watchablematchinfo?.game_map || null,
    demoUrl: [...all].reverse().find((r) => r.map)?.map || last.map || null,
    accountIds,
    scoreboard: last,
  };
}
