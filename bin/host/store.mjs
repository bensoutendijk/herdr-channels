// What the session host keeps on disk (docs/programmatic-sessions-research.md, "Nothing lost"): one journal of every
// session it runs, written before anything is acknowledged, and where its socket is.
import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

export const hostDir = (dir) => join(dir, 'host');
const journalFile = (dir) => join(hostDir(dir), 'journal.json');
export const logFile = (dir) => join(hostDir(dir), 'host.log');

// A unix socket's path is capped at about 104 characters on macOS: a store deeper than that gets one in /tmp, named by
// the store, for this user.
export function socketPath(dir) {
  const here = join(hostDir(dir), 'host.sock');
  if (Buffer.byteLength(here) <= 100) return here;
  const mark = createHash('sha1').update(dir).digest('hex').slice(0, 10);
  return join(process.platform === 'darwin' ? '/tmp' : tmpdir(), `channels-host-${userInfo().uid}-${mark}.sock`);
}

export function readJournal(dir) {
  let text;
  try { text = readFileSync(journalFile(dir), 'utf8'); } catch (err) { if (err.code === 'ENOENT') return { sessions: {} }; throw err; }
  const j = JSON.parse(text);
  return j && typeof j.sessions === 'object' && j.sessions ? j : { sessions: {} };
}

// Replaced whole, and on the disk before this returns: a message the host has said yes to survives a power cut.
export function writeJournal(dir, journal) {
  mkdirSync(hostDir(dir), { recursive: true, mode: 0o700 });
  const file = journalFile(dir);
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeSync(fd, `${JSON.stringify(journal, null, 1)}\n`);
    fsyncSync(fd);
  } finally { closeSync(fd); }
  renameSync(tmp, file);
}
