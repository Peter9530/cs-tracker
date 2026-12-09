import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { analyzeDemo } from '../src/demo/analyze.js';
import { openDb, saveMatch } from '../src/db.js';
import { normalizeFaceitMatch } from '../src/faceit.js';
import { findSameMatch } from '../src/imports.js';
import { matchFromDemo, matchFromGcScoreboard } from '../src/matchmaking.js';
import { mapBreakdown, matchDetail, summary } from '../src/queries.js';
import { rating1 } from '../src/stats.js';
import { decodeShareCode, isShareCode } from '../src/steam/sharecode.js';
import { accountIdToSteam64 } from '../src/steam/webapi.js';

const require = createRequire(import.meta.url);

test('share code decodes to the documented match/outcome/token', () => {
  const code = 'CSGO-vGqmL-vb2x2-nTQtU-e9dco-qWHzN';
  assert.deepEqual(decodeShareCode(code), { matchId: '3354591898827227340', outcomeId: '3354598500191961136', token: 7780 });
});

test('share code decoder agrees with the decoder the GC library uses', () => {
  const { ShareCode } = require('globaloffensive-sharecode');
  for (const code of ['CSGO-GADqf-jjyJ8-cSP2r-smZRo-TO2xK', 'CSGO-L9WRE-3kVGJ-zuc35-amsy4-RcsCH']) {
    const ref = new ShareCode(code).decode();
    const ours = decodeShareCode(code);
    assert.equal(ours.matchId, ref.matchId);
    assert.equal(ours.outcomeId, ref.outcomeId);
    assert.equal(String(ours.token), String(ref.token));
  }
  assert.equal(isShareCode('CSGO-abc'), false);
  assert.throws(() => decodeShareCode('nope'));
});

test('account id converts to steam64', () => {
  assert.equal(accountIdToSteam64(1), '76561197960265729');
});

test('rating 1.0 follows the published formula', () => {
  // 100 rounds at the HLTV averages: KPR .679, survival .317, all kills singles except what RMK needs.
  assert.equal(rating1({ kills: 0, deaths: 100, rounds: 100, k2: 0, k3: 0, k4: 0, k5: 0 }), round2(0.7 * 0 / 2.7));
  const r = rating1({ kills: 20, deaths: 15, rounds: 24, k2: 3, k3: 1, k4: 0, k5: 0 });
  // kill 20/24/.679=1.2273, surv 9/24/.317=1.183, rmk (11+12+9)/24/1.277=1.0441 -> (1.2273+.8281+1.0441)/2.7
  assert.equal(r, 1.15);
  assert.equal(rating1({ kills: 10, deaths: 10, rounds: 0 }), null);
});
const round2 = (v) => Math.round(v * 100) / 100;

const faceitItem = {
  match_id: '1-abc',
  started_at: 1_700_000_000,
  competition_name: '5v5 RANKED',
  faceit_url: 'https://www.faceit.com/{lang}/cs2/room/1-abc',
  teams: {
    faction1: { players: [{ player_id: 'me', game_player_id: '76561198000000001' }] },
    faction2: { players: [{ player_id: 'opp', game_player_id: '76561198000000002' }] },
  },
};
const faceitStats = {
  rounds: [
    {
      round_stats: { Map: 'de_mirage', Rounds: '24', Score: '11 / 13', Winner: 't2' },
      teams: [
        {
          team_id: 't1',
          team_stats: { 'Final Score': '11', 'Team Win': '0' },
          players: [
            {
              player_id: 'me',
              nickname: 'Me',
              player_stats: { Kills: '22', Deaths: '18', Assists: '4', Headshots: '11', MVPs: '3', ADR: '91.5', 'Double Kills': '4', 'Triple Kills': '1', 'Quadro Kills': '0', 'Penta Kills': '0' },
            },
          ],
        },
        {
          team_id: 't2',
          team_stats: { 'Final Score': '13', 'Team Win': '1' },
          players: [{ player_id: 'opp', nickname: 'Opp', player_stats: { Kills: '18', Deaths: '22', Assists: '2', Headshots: '9', MVPs: '5', ADR: '80' } }],
        },
      ],
    },
  ],
};

test('FACEIT match normalizes with steam ids, scores and winner', () => {
  const [m] = normalizeFaceitMatch(faceitItem, faceitStats);
  assert.equal(m.id, 'faceit:1-abc');
  assert.equal(m.map, 'de_mirage');
  assert.equal(m.rounds, 24);
  assert.equal(m.winnerTeam, 1);
  assert.equal(m.externalUrl, 'https://www.faceit.com/en/cs2/room/1-abc');
  assert.deepEqual(m.teams.map((t) => t.score), [11, 13]);
  assert.equal(m.teams[0].players[0].steamId, '76561198000000001');
  assert.equal(m.teams[0].players[0].adr, 91.5);
  assert.equal(m.teams[0].players[0].k2, 4);
  assert.deepEqual(normalizeFaceitMatch(faceitItem, null), []);
});

// --- demo analysis on a synthetic 3-round 2v2 ---
const A1 = '76561198000000011';
const A2 = '76561198000000012';
const B1 = '76561198000000021';
const B2 = '76561198000000022';
const death = (round, tick, attacker, attackerTeam, victim, victimTeam, extra = {}) => ({
  total_rounds_played: round,
  is_warmup_period: false,
  tick,
  attacker_steamid: attacker,
  attacker_team_num: attackerTeam,
  user_steamid: victim,
  user_team_num: victimTeam,
  assister_steamid: null,
  assister_team_num: null,
  ...extra,
});

function syntheticDemo() {
  return {
    header: { map_name: 'de_inferno', server_name: 'Valve Counter-Strike 2 test' },
    roundEnds: [
      { total_rounds_played: 0, is_warmup_period: true, winner: 2, tick: 50 }, // warmup: ignored
      { total_rounds_played: 0, is_warmup_period: false, winner: 2, tick: 1000 },
      { total_rounds_played: 1, is_warmup_period: false, winner: 3, tick: 2000 },
      { total_rounds_played: 2, is_warmup_period: false, winner: 2, tick: 3000 },
    ],
    deaths: [
      death(0, 40, A1, 2, B1, 3, { is_warmup_period: true }), // warmup: ignored
      // round 0: A1 double kill (opening on B1)
      death(0, 500, A1, 2, B1, 3),
      death(0, 600, A1, 2, B2, 3),
      // round 1: B1 kills A1, A2 trades within 5s (64 tick) -> A1 traded; then B2 kills A2
      death(1, 1500, B1, 3, A1, 2, { assister_steamid: B2, assister_team_num: 3 }),
      death(1, 1600, A2, 2, B1, 3),
      death(1, 1700, B2, 3, A2, 2),
      // round 2: A2 dies to B2 with no trade; nobody else dies
      death(2, 2500, B2, 3, A2, 2),
    ],
    scoreboard: [
      { steamid: A1, name: 'a1', team_num: 2, team_rounds_total: 2, kills_total: 2, deaths_total: 1, assists_total: 0, headshot_kills_total: 1, damage_total: 200, mvps: 1, tick: 3000 },
      { steamid: A2, name: 'a2', team_num: null, team_rounds_total: null, kills_total: 1, deaths_total: 2, assists_total: 0, headshot_kills_total: 0, damage_total: 100, mvps: 0, tick: 3000 }, // disconnected
      { steamid: B1, name: 'b1', team_num: 3, team_rounds_total: 1, kills_total: 1, deaths_total: 2, assists_total: 0, headshot_kills_total: 1, damage_total: 100, mvps: 0, tick: 3000 },
      { steamid: B2, name: 'b2', team_num: 3, team_rounds_total: 1, kills_total: 2, deaths_total: 1, assists_total: 1, headshot_kills_total: 0, damage_total: 180, mvps: 1, tick: 3000 },
      { steamid: '0', name: 'GOTV', team_num: 1, tick: 3000 },
    ],
    playerInfo: [{ steamid: A2, team_number: 2 }],
  };
}

test('demo analysis: rounds, scores, multi-kills, openings, KAST with trades, leaver team', () => {
  const a = analyzeDemo(syntheticDemo());
  assert.equal(a.map, 'de_inferno');
  assert.equal(a.rounds, 3);
  assert.equal(a.teamSize, 2);
  const [t, ct] = a.teams;
  assert.deepEqual([t.score, ct.score], [2, 1]);
  const p = Object.fromEntries([...t.players, ...ct.players].map((x) => [x.name, x]));
  assert.ok(p.a2, 'disconnected player kept via controller team');
  assert.equal(p.a1.k2, 1);
  assert.equal(p.a1.firstKills, 1);
  assert.equal(p.b1.firstDeaths, 1);
  assert.equal(p.b1.firstKills, 1); // round 1 opener
  // a1: r0 kill, r1 died but traded, r2 survived -> 100%
  assert.equal(p.a1.kast, 100);
  // a2: r0 survived, r1 kill, r2 died untraded -> 2/3
  assert.equal(Math.round(p.a2.kast), 67);
  // b2: r0 died (no K/A), r1 assist+kill, r2 kill -> 2/3
  assert.equal(Math.round(p.b2.kast), 67);
});

test('saveMatch puts the tracked player on team 0 and queries aggregate their stats', () => {
  const db = openDb(':memory:');
  const demo = analyzeDemo(syntheticDemo());
  // tracked player is on the second team -> must be swapped to team 0
  saveMatch(db, matchFromDemo(demo, { id: 'mm:1', source: 'mm', playedAt: 100 }), { steamId: B2 });
  const [fm] = normalizeFaceitMatch(faceitItem, faceitStats);
  saveMatch(db, fm, { faceitId: 'me', steamId: '76561198000000001' });

  const d = matchDetail(db, 'mm:1');
  assert.equal(d.match.result, 'L');
  assert.deepEqual([d.match.team_score, d.match.opp_score], [1, 2]);
  assert.ok(d.teams[0].some((pl) => pl.steam_id === B2 && pl.is_me === 1));
  assert.equal(d.match.mode, 'Wingman');

  assert.equal(matchDetail(db, 'faceit:1-abc').match.result, 'L');

  const all = summary(db, { source: 'all', last: -1 });
  assert.equal(all.matches, 2);
  assert.equal(all.losses, 2);
  assert.equal(all.kills, 24);
  assert.equal(all.kd, round2(24 / 19));
  // ADR = (180 + 91.5*24 rounded) / (3 + 24)
  assert.equal(all.adr, Math.round(((180 + 2196) / 27) * 10) / 10);
  assert.equal(summary(db, { source: 'faceit', last: -1 }).matches, 1);
  assert.equal(summary(db, { source: 'all', last: 1 }).matches, 1);
  assert.deepEqual(mapBreakdown(db, { source: 'all', last: -1 }).map((m) => m.map).sort(), ['de_inferno', 'de_mirage']);
});

test('an imported demo of a stored match is detected as the same match', () => {
  const db = openDb(':memory:');
  const demo = analyzeDemo(syntheticDemo());
  saveMatch(db, matchFromDemo(demo, { id: 'mm:1', source: 'mm', playedAt: 100 }), { steamId: A1 });
  assert.equal(findSameMatch(db, demo)?.id, 'mm:1');
  const other = { ...demo, map: 'de_nuke' };
  assert.equal(findSameMatch(db, other), null);
});

test('GC scoreboard fallback splits players into teams in reservation order', () => {
  const m = matchFromGcScoreboard(
    {
      accountIds: [1, 2, 3, 4],
      scoreboard: { kills: [5, 4, 3, 2], deaths: [1, 2, 3, 4], assists: [0, 0, 0, 0], team_scores: [9, 4], mvps: [1, 0, 0, 0] },
    },
    new Map([['76561197960265729', 'one']]),
    { id: 'mm:2', source: 'mm', playedAt: 1 },
  );
  assert.equal(m.statsSource, 'gc-scoreboard');
  assert.equal(m.rounds, 13);
  assert.equal(m.mode, 'Wingman');
  assert.deepEqual(m.teams[0].players.map((p) => p.name), ['one', '76561197960265730']);
  assert.equal(matchFromGcScoreboard({ accountIds: [], scoreboard: {} }, new Map(), {}), null);
});
