// Turns raw demoparser2 output into a normalized two-team scoreboard.
// Headline numbers (K/D/A, HS, damage, MVPs, score) come from the game's own end-of-match
// scoreboard props so they match what you saw in game; KAST, multi-kills and opening duels
// are derived from player_death events.

const T = 2;
const CT = 3;
const TRADE_WINDOW_SECONDS = 5;

export const SCOREBOARD_PROPS = [
  'kills_total',
  'deaths_total',
  'assists_total',
  'headshot_kills_total',
  'damage_total',
  'mvps',
  'team_num',
  'team_rounds_total',
];

const validSteamId = (id) => typeof id === 'string' && /^\d{17}$/.test(id) && id !== '0';

/**
 * @param {object} input
 * @param {object} input.header       parseHeader() output
 * @param {object[]} input.deaths     parseEvent('player_death', ['team_num'], ['total_rounds_played','is_warmup_period'])
 * @param {object[]} input.roundEnds  parseEvent('round_end', [], ['total_rounds_played','is_warmup_period'])
 * @param {object[]} input.scoreboard parseTicks(SCOREBOARD_PROPS, ticksAtMatchEnd)
 * @param {object[]} [input.playerInfo] parsePlayerInfo() output: controller-level teams, which
 *   survive a disconnect (team_num is a pawn prop and goes null when a player leaves)
 * @param {number} [input.tickRate]
 */
export function analyzeDemo({ header, deaths, roundEnds, scoreboard, playerInfo = [], tickRate = 64 }) {
  const controllerTeam = new Map(playerInfo.map((p) => [String(p.steamid), p.team_number]));

  // ---- rounds actually played (warmup and restarts excluded) ----
  const roundWinners = new Map();
  for (const r of roundEnds) {
    if (r.is_warmup_period) continue;
    if (r.winner !== T && r.winner !== CT) continue;
    if (!roundWinners.has(r.total_rounds_played)) roundWinners.set(r.total_rounds_played, r.winner);
  }
  const roundIndexes = [...roundWinners.keys()].sort((a, b) => a - b);

  // ---- final scoreboard: latest row per player ----
  const final = new Map();
  for (const raw of scoreboard) {
    const row = { ...raw, team_num: raw.team_num ?? controllerTeam.get(raw.steamid) ?? null };
    if (!validSteamId(row.steamid) || (row.team_num !== T && row.team_num !== CT)) continue;
    const prev = final.get(row.steamid);
    if (!prev || row.tick >= prev.tick) final.set(row.steamid, row);
  }
  if (final.size === 0) throw new Error('Demo has no players on T or CT at match end');

  // ---- event-derived stats ----
  const derived = new Map();
  const stat = (id) => {
    if (!derived.has(id)) derived.set(id, { k2: 0, k3: 0, k4: 0, k5: 0, kastRounds: 0, firstKills: 0, firstDeaths: 0 });
    return derived.get(id);
  };

  const deathsByRound = new Map();
  for (const d of deaths) {
    if (d.is_warmup_period || !roundWinners.has(d.total_rounds_played)) continue;
    if (!deathsByRound.has(d.total_rounds_played)) deathsByRound.set(d.total_rounds_played, []);
    deathsByRound.get(d.total_rounds_played).push(d);
  }

  const tradeWindow = TRADE_WINDOW_SECONDS * tickRate;
  for (const roundIdx of roundIndexes) {
    const events = (deathsByRound.get(roundIdx) ?? []).sort((a, b) => a.tick - b.tick);
    const kills = new Map();
    const contributed = new Set(); // got a kill or assist
    const died = new Set();
    const traded = new Set();
    let openingDone = false;

    events.forEach((d, i) => {
      const victim = d.user_steamid;
      const attacker = d.attacker_steamid;
      if (validSteamId(victim)) died.add(victim);

      const enemyKill =
        validSteamId(attacker) && attacker !== victim && d.attacker_team_num != null && d.attacker_team_num !== d.user_team_num;
      if (enemyKill) {
        kills.set(attacker, (kills.get(attacker) ?? 0) + 1);
        contributed.add(attacker);
        if (!openingDone) {
          openingDone = true;
          stat(attacker).firstKills++;
          if (validSteamId(victim)) stat(victim).firstDeaths++;
        }
        // This kill trades any teammate the victim killed within the window.
        for (const prev of events.slice(0, i)) {
          if (prev.attacker_steamid === victim && prev.user_team_num === d.attacker_team_num && d.tick - prev.tick <= tradeWindow) {
            traded.add(prev.user_steamid);
          }
        }
      }
      if (validSteamId(d.assister_steamid) && d.assister_team_num !== d.user_team_num) contributed.add(d.assister_steamid);
    });

    for (const [id, n] of kills) {
      const s = stat(id);
      if (n >= 5) s.k5++;
      else if (n >= 2) s[`k${n}`]++;
    }
    for (const id of final.keys()) {
      if (contributed.has(id) || !died.has(id) || traded.has(id)) stat(id).kastRounds++;
    }
  }

  const rounds = roundIndexes.length;
  const teams = [T, CT].map((side) => {
    const rows = [...final.values()].filter((r) => r.team_num === side);
    const score = rows.reduce((max, r) => Math.max(max, r.team_rounds_total ?? 0), 0);
    return {
      side,
      score: rows.length ? score : null,
      players: rows.map((r) => {
        const d = stat(r.steamid);
        return {
          steamId: r.steamid,
          name: r.name,
          kills: r.kills_total ?? 0,
          deaths: r.deaths_total ?? 0,
          assists: r.assists_total ?? 0,
          headshots: r.headshot_kills_total ?? 0,
          damage: r.damage_total ?? 0,
          mvps: r.mvps ?? 0,
          k2: d.k2,
          k3: d.k3,
          k4: d.k4,
          k5: d.k5,
          kast: rounds ? (100 * d.kastRounds) / rounds : null,
          firstKills: d.firstKills,
          firstDeaths: d.firstDeaths,
        };
      }),
    };
  });

  const scoreSum = (teams[0].score ?? 0) + (teams[1].score ?? 0);
  const maxTeamSize = Math.max(teams[0].players.length, teams[1].players.length);
  return {
    map: header?.map_name ?? null,
    serverName: header?.server_name ?? null,
    rounds: rounds || scoreSum || null,
    teamSize: maxTeamSize,
    teams,
  };
}
