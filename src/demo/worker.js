// Child-process entry point for analyzeDemoFile().
import { parseDemoSync } from './parse.js';

process.once('message', ({ file }) => {
  try {
    process.send({ ok: true, result: parseDemoSync(file) });
  } catch (err) {
    process.send({ ok: false, error: err?.message ?? String(err) });
  }
});
