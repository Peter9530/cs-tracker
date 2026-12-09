// Demos often arrive compressed: Valve serves .dem.bz2, and FACEIT's "Watch demo" download
// is compressed too (.gz or .zst depending on when it was recorded).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { PassThrough, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import bz2 from 'unbzip2-stream';

const require = createRequire(import.meta.url);

export const DEMO_FILE_RE = /\.dem(\.(gz|bz2|zst))?$/i;

function zstdStream() {
  if (typeof zlib.createZstdDecompress === 'function') return zlib.createZstdDecompress(); // Node >= 22.15
  const { Decompress } = require('fzstd');
  let transform;
  const decoder = new Decompress((chunk) => transform.push(Buffer.from(chunk)));
  transform = new Transform({
    transform(chunk, _enc, done) {
      try {
        decoder.push(chunk);
        done();
      } catch (err) {
        done(err);
      }
    },
    flush(done) {
      try {
        decoder.push(new Uint8Array(0), true);
        done();
      } catch (err) {
        done(err);
      }
    },
  });
  return transform;
}

export function decompressorFor(file) {
  const ext = file.toLowerCase().match(/\.(gz|bz2|zst)$/)?.[1];
  if (ext === 'gz') return zlib.createGunzip();
  if (ext === 'bz2') return bz2();
  if (ext === 'zst') return zstdStream();
  return null;
}

/** Returns a path to a plain .dem: the file itself, or a decompressed copy at `tmpPath`. */
export async function ensurePlainDemo(file, tmpPath) {
  const decompressor = decompressorFor(file);
  if (!decompressor) return { path: file, temporary: false };
  try {
    await pipeline(fs.createReadStream(file), decompressor ?? new PassThrough(), fs.createWriteStream(tmpPath));
  } catch (err) {
    fs.rmSync(tmpPath, { force: true });
    throw new Error(`could not decompress: ${err.message}`);
  }
  return { path: tmpPath, temporary: true };
}
