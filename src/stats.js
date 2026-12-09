// HLTV Rating 1.0 (the publicly documented formula). Rating 2.0+ needs data
// (KAST weighting, impact, per-round damage) that FACEIT's API doesn't expose,
// so 1.0 is used everywhere to keep FACEIT and matchmaking numbers comparable.
const AVG_KPR = 0.679;
const AVG_SPR = 0.317;
const AVG_RMK = 1.277;

/**
 * @param {{kills:number, deaths:number, rounds:number, k2?:number|null, k3?:number|null, k4?:number|null, k5?:number|null}} p
 * @returns {number|null}
 */
export function rating1({ kills, deaths, rounds, k2, k3, k4, k5 }) {
  if (!rounds || kills == null || deaths == null) return null;
  const killRating = kills / rounds / AVG_KPR;
  const survivalRating = (rounds - deaths) / rounds / AVG_SPR;

  let multiKillScore;
  if ([k3, k4, k5].every((v) => v != null)) {
    const doubles = k2 ?? 0;
    // kills = 1k + 2*2k + 3*3k + 4*4k + 5*5k, so single-kill rounds fall out exactly when 2k is known.
    const singles = Math.max(0, kills - 2 * doubles - 3 * k3 - 4 * k4 - 5 * k5);
    multiKillScore = singles + 4 * doubles + 9 * k3 + 16 * k4 + 25 * k5;
  } else {
    multiKillScore = kills; // no multi-kill breakdown: treat every kill as a single
  }
  const multiKillRating = multiKillScore / rounds / AVG_RMK;

  return round((killRating + 0.7 * survivalRating + multiKillRating) / 2.7, 2);
}

export function round(v, digits = 1) {
  if (v == null || !Number.isFinite(v)) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}
