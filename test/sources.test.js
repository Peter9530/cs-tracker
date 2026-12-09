import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { DEMO_FILE_RE, ensurePlainDemo } from '../src/demo/decompress.js';
import { demoIdFor, sourceForDemo } from '../src/imports.js';
import { parseLibraryFolders } from '../src/steam/paths.js';

test('Steam libraryfolders.vdf paths are extracted with Windows separators intact', () => {
  // Real libraryfolders.vdf files escape backslashes as \\ (String.raw keeps them doubled here).
  const vdf = String.raw`"libraryfolders"
{
	"0"
	{
		"path"		"C:\\Program Files (x86)\\Steam"
		"apps" { "730" "123" }
	}
	"1"
	{
		"path"		"D:\\SteamLibrary"
	}
}`;
  assert.deepEqual(parseLibraryFolders(vdf), [String.raw`C:\Program Files (x86)\Steam`, String.raw`D:\SteamLibrary`]);
});

test('CS2 "Your Matches" downloads reuse the Game Coordinator match id', () => {
  assert.equal(demoIdFor('/x/match730_003712345678901234567_0123456789_189.dem'), 'mm:3712345678901234567');
  assert.equal(demoIdFor('/x/my-scrim.dem', () => 'abc'), 'demo:abc');
});

test('imported demo source is inferred from the server', () => {
  assert.equal(sourceForDemo({ serverName: 'Valve Counter-Strike 2 eu_west Server' }, 'demo:1'), 'mm');
  assert.equal(sourceForDemo({ serverName: 'FACEIT.com register to play here' }, 'demo:1'), 'faceit');
  assert.equal(sourceForDemo({ serverName: 'My community server' }, 'demo:1'), 'demo');
  assert.equal(sourceForDemo({ serverName: '' }, 'mm:5'), 'mm');
});

test('demo file pattern accepts plain and compressed demos only', () => {
  for (const f of ['a.dem', 'b.DEM', 'c.dem.gz', 'd.dem.bz2', 'e.dem.zst']) assert.ok(DEMO_FILE_RE.test(f), f);
  for (const f of ['a.dem.info', 'b.txt', 'c.zip']) assert.ok(!DEMO_FILE_RE.test(f), f);
});

test('gzipped demos are decompressed to a temporary copy; plain demos are used in place', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-tracker-test-'));
  try {
    const payload = Buffer.from('PBDEMS2\0'.repeat(1000));
    const gz = path.join(dir, 'x.dem.gz');
    fs.writeFileSync(gz, zlib.gzipSync(payload));
    const out = await ensurePlainDemo(gz, path.join(dir, 'tmp.dem'));
    assert.equal(out.temporary, true);
    assert.deepEqual(fs.readFileSync(out.path), payload);

    const plain = path.join(dir, 'y.dem');
    fs.writeFileSync(plain, payload);
    assert.deepEqual(await ensurePlainDemo(plain, path.join(dir, 'unused.dem')), { path: plain, temporary: false });

    const broken = path.join(dir, 'z.dem.gz');
    fs.writeFileSync(broken, 'not gzip');
    await assert.rejects(ensurePlainDemo(broken, path.join(dir, 'tmp2.dem')), /could not decompress/);
    assert.equal(fs.existsSync(path.join(dir, 'tmp2.dem')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
