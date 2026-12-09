// Locate CS2's replay folder (where "Watch → Your Matches → download" saves demos)
// across every Steam library on this machine.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CS2_REPLAYS = ['steamapps', 'common', 'Counter-Strike Global Offensive', 'game', 'csgo', 'replays'];

/** Extract every library "path" from a libraryfolders.vdf file. */
export function parseLibraryFolders(vdf) {
  return [...vdf.matchAll(/"path"\s+"([^"]+)"/g)].map((m) => m[1].replace(/\\\\/g, '\\'));
}

function steamRoots() {
  const roots = [];
  if (process.platform === 'win32') {
    roots.push('C:\\Program Files (x86)\\Steam'); // first, so its proper casing wins over the registry's lowercase copy
    try {
      const out = execFileSync('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const m = out.match(/SteamPath\s+REG_SZ\s+(.+)/);
      if (m) roots.push(m[1].trim());
    } catch {
      /* Steam not installed or registry unavailable */
    }
  } else if (process.platform === 'darwin') {
    roots.push(path.join(os.homedir(), 'Library', 'Application Support', 'Steam'));
  } else {
    roots.push(path.join(os.homedir(), '.steam', 'steam'), path.join(os.homedir(), '.local', 'share', 'Steam'));
  }
  return roots;
}

export function detectCs2ReplayDirs() {
  const libraries = new Set();
  for (const root of steamRoots()) {
    libraries.add(path.resolve(root));
    try {
      const vdf = fs.readFileSync(path.join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8');
      for (const lib of parseLibraryFolders(vdf)) libraries.add(path.resolve(lib));
    } catch {
      /* no library file at this root */
    }
  }
  return [...libraries].map((lib) => path.join(lib, ...CS2_REPLAYS)).filter((dir) => fs.existsSync(dir));
}
