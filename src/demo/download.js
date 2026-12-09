import fs from 'node:fs';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import bz2 from 'unbzip2-stream';

export class DemoUnavailableError extends Error {}

/** Download (and bunzip) a Valve replay URL into `dir`. Returns the .dem path. */
export async function downloadDemo(url, dir, baseName) {
  const res = await fetch(url);
  if (res.status === 404 || res.status === 403 || res.status === 410) {
    throw new DemoUnavailableError(`Demo no longer available on Valve's servers (HTTP ${res.status})`);
  }
  if (!res.ok || !res.body) throw new Error(`Demo download failed: HTTP ${res.status}`);

  const dest = path.join(dir, `${baseName}.dem`);
  const part = `${dest}.part`;
  try {
    await pipeline(Readable.fromWeb(res.body), url.endsWith('.bz2') ? bz2() : new PassThrough(), fs.createWriteStream(part));
    fs.renameSync(part, dest);
  } catch (err) {
    fs.rmSync(part, { force: true });
    throw err;
  }
  return dest;
}
