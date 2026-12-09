# CS Tracker

A personal Counter-Strike 2 stats tracker that runs on your own computer. **No API keys needed.**

It collects your matches three ways:

- **Matchmaking, automatically** (Premier, Competitive, Wingman). Sign in once with your Steam account. Each sync then asks Valve's Game Coordinator for your last 8 matches, downloads the demos and parses them.
- **CS2's replay folder.** Any match you download in CS2 under *Watch → Your Matches* is picked up automatically.
- **Demo files you drop in.** For FACEIT, download the demo from the match room and save it into the inbox folder.

Everything is stored in a local SQLite database and shown on a dashboard at http://localhost:3000. The dashboard has:

- rating, K/D, ADR, HS%, KAST and win rate;
- per-map stats and your rating over time;
- a full scoreboard for every match.

## Requirements

- Node.js **22.13 or newer**. The tracker uses Node's built-in SQLite, so there's no database to install.
- Windows, macOS or Linux.

```sh
npm install
npm run steam:login     # once: sign in with your Steam account (optional, see below)
npm start               # dashboard on http://localhost:3000, syncs every 30 min
```

No `.env` file is needed. Copy `.env.example` to `.env` only if you want to change a setting.

## Getting your matches in

### Matchmaking, automatically

```sh
npm run steam:login
```

Sign in with **your own** Steam account. If you use the Steam Guard mobile app, approve the login there or type the code. The password input is hidden. Only a session token is saved, in `data/steam-refresh-token.txt`. It lasts about 200 days and renews itself, and your password is never stored.

On every sync the tracker then:

1. briefly connects as you and tells Steam you're "playing CS2" for a few seconds;
2. asks the Game Coordinator for your recent matches;
3. disconnects;
4. downloads and parses the demos it hasn't seen yet.

**It never interrupts a game.** If you're playing CS2 at that moment, the sync skips matchmaking and tries again next time. During those few seconds, friends may briefly see you as "In-Game: Counter-Strike 2".

**Limits:**
- Valve only keeps your **last 8 matches** in that list. With the server running (it syncs every 30 minutes), you'd have to play more than 8 matches in half an hour to miss one.
- For anything older, paste its share code into the dashboard (*Matches → Add a match by share code*). You can copy share codes in CS2 from *Watch → Your Matches*.
- Valve deletes demos after about a month. If a demo is already gone, the tracker saves Valve's basic scoreboard instead: K/D/A, headshots, MVPs and the score, but no ADR or KAST.

### Matchmaking, manually

In CS2, open *Watch → Your Matches* and click download on a match. The tracker finds CS2's replay folder in every Steam library on your machine and imports new demos from it. Demos downloaded this way are recognized as the same match as the automatic sync, so they never appear twice.

### FACEIT

FACEIT doesn't offer stats without an API key, so FACEIT matches come in as demos:

1. Open the match room on faceit.com and click **Watch demo** to download it.
2. Save the file into `data/demos/inbox`, or into any folder listed in `DEMO_IMPORT_DIR`. You don't need to unpack it: `.dem.gz`, `.dem.zst` and `.dem.bz2` are all fine.

The match is filed under **FACEIT** automatically, based on the demo's server.

### Any other demo

Drop `.dem` files (compressed or not) into `data/demos/inbox` for scrims, community servers or older matches. Each file is imported once.

### Optional: API keys

If you ever get API keys, the tracker uses them as well. See `.env.example`:
- **FACEIT Data API key:** FACEIT matches and Elo sync automatically, with no demo downloads needed.
- **Steam Web API key and match-history code:** removes the 8-match limit for matchmaking.

## Commands

| Command | What it does |
| --- | --- |
| `npm start` | Dashboard and API, plus a background sync every `SYNC_INTERVAL_MINUTES` |
| `npm run steam:login` | One-time Steam sign-in for automatic matchmaking sync |
| `npm run sync` | One sync of everything, then exits |
| `npm run import-demos` | Import new demo files only |
| `npm run status` | Shows what's set up, the demo folders being watched, and your all-time stats |
| `npm test` | Unit tests |

## How the numbers are computed

- **Scoreboard (K/D/A, HS, damage, MVPs, score):** read from the game's own end-of-match scoreboard in the demo, so they match what you saw in game.
- **ADR:** total damage ÷ rounds played.
- **KAST:** the % of rounds with a kill, an assist, survival, or being traded (your killer is killed by a teammate within 5 s).
- **Opening duels:** the first kill of each round.
- **Rating:** the published **HLTV Rating 1.0** formula, built from kills, survival and multi-kills per round. Rating 2.0/3.0 formulas aren't public.

Stats are always from your perspective: your team is shown first, and win rate and per-map numbers only count matches you played in. The tracker knows which player is you from your Steam sign-in, or from `STEAM_ID64` if you set it.

## Project layout

```
src/
  server.js        Express API + static dashboard + background sync timer
  sync.js          runs each source in turn
  matchmaking.js   Game Coordinator recent matches / share codes → demo → match
  imports.js       demo-folder import, source detection, duplicate detection
  faceit.js        optional FACEIT Data API sync (only with a key)
  steam/           Game Coordinator client, share codes, Steam library detection
  demo/            download, decompression, demoparser2 wrapper (child process), analysis
  db.js            SQLite schema and writes; queries.js holds the dashboard reads
public/            dashboard (plain HTML/CSS/JS, no build step)
test/              node:test unit tests
data/              database, Steam session, demos (git-ignored)
```

The server listens on `127.0.0.1` only, so your data and Steam session stay on your computer.
