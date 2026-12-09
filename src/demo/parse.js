// Demo parsing. demoparser2 is a synchronous native addon that can take several
// seconds per demo, so the server calls analyzeDemoFile(), which runs it in a child process.
import { fork } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { SCOREBOARD_PROPS, analyzeDemo } from './analyze.js';

const require = createRequire(import.meta.url);

/** Parse + analyze in the current process (blocking). */
export function parseDemoSync(file) {
  const dp = require('@laihoe/demoparser2');
  const header = dp.parseHeader(file);
  const extra = ['total_rounds_played', 'is_warmup_period'];
  const deaths = dp.parseEvent(file, 'player_death', ['team_num'], extra) ?? [];
  const roundEnds = dp.parseEvent(file, 'round_end', [], extra) ?? [];
  if (roundEnds.length === 0) throw new Error('Demo contains no completed rounds');

  // Sample a few ticks after the final round ends; the latest row per player wins.
  const lastRoundEnd = Math.max(...roundEnds.map((r) => r.tick));
  const ticks = [0, 32, 64, 128, 256].map((o) => lastRoundEnd + o);
  const scoreboard = dp.parseTicks(file, SCOREBOARD_PROPS, ticks) ?? [];

  const playerInfo = dp.parsePlayerInfo(file) ?? [];

  return analyzeDemo({ header, deaths, roundEnds, scoreboard, playerInfo });
}

const WORKER = fileURLToPath(new URL('./worker.js', import.meta.url));

/** Parse + analyze in a child process. */
export function analyzeDemoFile(file, timeoutMs = 5 * 60_000) {
  return new Promise((resolve, reject) => {
    const child = fork(WORKER, [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], execArgv: ['--disable-warning=ExperimentalWarning'] });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Demo parsing timed out'));
    }, timeoutMs);
    let settled = false;
    child.once('message', (msg) => {
      settled = true;
      clearTimeout(timer);
      child.kill();
      if (msg.ok) resolve(msg.result);
      else reject(new Error(msg.error));
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      if (!settled) reject(new Error(`Demo parser exited unexpectedly (code ${code})`));
    });
    child.send({ file });
  });
}
