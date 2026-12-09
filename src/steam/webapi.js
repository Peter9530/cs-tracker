// Steam Web API calls used by the matchmaking sync.
const API = 'https://api.steampowered.com';

/**
 * Ask Steam for the share code of the match played after `knownCode`.
 * Returns null when there is no newer match yet.
 * Docs: https://developer.valvesoftware.com/wiki/Counter-Strike:_Global_Offensive_Access_Match_History
 */
export async function getNextShareCode({ apiKey, steamId, authCode, knownCode }) {
  const url = new URL(`${API}/ICSGOPlayers_730/GetNextMatchSharingCode/v1`);
  url.search = new URLSearchParams({ key: apiKey, steamid: steamId, steamidkey: authCode, knowncode: knownCode }).toString();

  const res = await fetch(url);
  if (res.status === 202) return null; // "no new matches yet"
  if (res.status === 403) {
    throw new Error('Steam rejected the request (403): check STEAM_API_KEY, STEAM_ID64 and STEAM_AUTH_CODE belong together');
  }
  if (res.status === 412) {
    throw new Error(`Steam rejected share code ${knownCode} (412): it must be one of YOUR matches. Update STEAM_KNOWN_SHARE_CODE`);
  }
  if (res.status === 429) throw new Error('Steam Web API rate limit hit (429); will retry next sync');
  if (!res.ok) throw new Error(`GetNextMatchSharingCode failed: HTTP ${res.status}`);

  const body = await res.json();
  const next = body?.result?.nextcode;
  return next && next !== 'n/a' ? next : null;
}

export const STEAM64_BASE = 76561197960265728n;
export const accountIdToSteam64 = (accountId) => (STEAM64_BASE + BigInt(accountId)).toString();
