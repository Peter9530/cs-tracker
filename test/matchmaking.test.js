import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchDetail } from '../src/queries.js';
import { openDb } from '../src/db.js';
import { syncMatchmaking } from '../src/matchmaking.js';
import { PlayingElsewhereError } from '../src/steam/gc.js';

const ME = '76561197960265729'; // account id 1
const silent = { info() {}, warn() {}, error() {} };
const cfg = { refreshTokenPath: 'unused', demoCacheDir: '.', keepDemos: false, webApi: false };

// A GC match whose demo has expired (no URL), so the scoreboard fallback is used: no network.
const gcMatch = (matchid, kills) => ({
  matchid,
  matchtime: 1_700_000_000,
  watchablematchinfo: { game_map: 'de_nuke' },
  roundstatsall: [
    {
      reservation: { account_ids: [1, 2, 3, 4] },
      kills,
      deaths: [3, 4, 5, 6],
      assists: [1, 1, 1, 1],
      mvps: [2, 0, 1, 0],
      enemy_headshots: [4, 1, 2, 0],
      team_scores: [9, 5],
    },
  ],
});

function fakeGc({ recent = [], playing = false } = {}) {
  const calls = { closed: 0 };
  return {
    calls,
    create: () => ({
      steamId: ME,
      async connect() {
        if (playing) throw new PlayingElsewhereError('in game');
      },
      async requestRecentMatches() {
        return recent;
      },
      async requestMatch() {
        throw new Error('not used');
      },
      async getNames() {
        return new Map([[ME, 'me']]);
      },
      close() {
        calls.closed++;
      },
    }),
  };
}

test('recent matches from the Game Coordinator are stored once, from my perspective', async () => {
  const db = openDb(':memory:');
  const gc = fakeGc({ recent: [gcMatch('111', [8, 2, 6, 4])] });
  const r1 = await syncMatchmaking(db, cfg, silent, { createGc: gc.create, hasSession: () => true });
  assert.equal(r1.saved, 1);
  assert.equal(gc.calls.closed, 1);

  const { match, teams } = matchDetail(db, 'mm:111');
  assert.equal(match.map, 'de_nuke');
  assert.equal(match.stats_source, 'gc-scoreboard');
  assert.equal(match.result, 'W');
  const me = teams[0].find((p) => p.is_me);
  assert.equal(me.name, 'me');
  assert.equal(me.kills, 8);

  // Second sync: same recent list, nothing new.
  const r2 = await syncMatchmaking(db, cfg, silent, { createGc: gc.create, hasSession: () => true });
  assert.equal(r2.saved, 0);
});

test('sync backs off without error while the account is in a game', async () => {
  const db = openDb(':memory:');
  const gc = fakeGc({ playing: true });
  const r = await syncMatchmaking(db, cfg, silent, { createGc: gc.create, hasSession: () => true });
  assert.deepEqual(r, { deferred: 'in game' });
});

test('without a Steam session the sync reports what is needed instead of failing', async () => {
  const db = openDb(':memory:');
  const r = await syncMatchmaking(db, cfg, silent, { createGc: () => assert.fail('must not connect'), hasSession: () => false });
  assert.match(r.skipped, /steam:login/);
});
