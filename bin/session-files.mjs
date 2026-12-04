// A session's own files on the computer it runs on, for the web app to use for a task that runs on another computer
// (bin/far.mjs asks, bin/remote.mjs answers there):
//
//   transcript  the transcript's bytes from an offset, gzipped: the app keeps a mirror and asks only for what it lacks.
//   file        one file the session's conversation names (a page it published with the Artifact tool).
//   put         a file the person attached in the app, kept there so the task can read it.
//   shell       a shell command typed in the app ("!git status"), run in the folder the session works in. With `live`
//               it is kept running between calls instead (bin/shell.mjs): started, asked for what it printed since,
//               typed to and stopped, so the app shows it as it prints.
//
// A file is read only when the session's own transcript names it, an attachment's name is one the app made, and
// everything is capped to fit one answer over a transport.
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, normalize } from 'node:path';
import { gzipSync } from 'node:zlib';
import { findTranscript } from './harness/claude.mjs';
import { createShellHost } from './shell.mjs';

export const FILES = { chunk: 2 * 1024 * 1024, answer: 3_400_000, putMax: 2 * 1024 * 1024, fileMax: 16 * 1024 * 1024, keepDays: 30, shellMs: 120_000, shellMax: 30_000 };
const SESSION = /^[0-9a-f-]{8,64}$/i;
const UPLOAD = /^[0-9a-f]{12}-\w[\w.-]{0,119}$/;

export class FilesError extends Error {}
const refuse = (why) => { throw new FilesError(why); };

function transcriptOf(home, id) {
  if (typeof id !== 'string' || !SESSION.test(id)) refuse('That isn’t a session id.');
  return findTranscript(home, id) ?? refuse('That session has no transcript on this computer.');
}

// { from, to, size, gz }: the transcript's bytes [from, to). `from` is the offset asked for, or 0 when the file is
// shorter than that (it was written again: the mirror starts over).
export function transcript(home, { id, from = 0 } = {}) {
  const file = transcriptOf(home, id);
  const size = statSync(file).size;
  let at = Number.isInteger(from) && from >= 0 ? from : 0;
  if (at > size) at = 0;
  const buf = Buffer.alloc(Math.min(FILES.chunk, size - at));
  const fd = openSync(file, 'r');
  let n = 0;
  try { n = buf.length ? readSync(fd, buf, 0, buf.length, at) : 0; } finally { closeSync(fd); }
  return { from: at, to: at + n, size, gz: n ? gzipSync(buf.subarray(0, n)).toString('base64') : '' };
}

// Whether the session's transcript names this path: whole, or as written from a folder the session worked in.
function named(text, path) {
  const esc = (s) => JSON.stringify(s).slice(1, -1);
  if (text.includes(`"${esc(path)}"`)) return true;
  const cwds = new Set([...text.matchAll(/"cwd":"((?:[^"\\]|\\.)*)"/g)].map((m) => { try { return JSON.parse(`"${m[1]}"`); } catch { return null; } }).filter(Boolean));
  for (const cwd of cwds) {
    if (!path.startsWith(`${cwd}/`)) continue;
    const rel = path.slice(cwd.length + 1);
    if (text.includes(`"${esc(rel)}"`) || text.includes(`"./${esc(rel)}"`)) return true;
  }
  return false;
}

// { size, gz } for a file the session's conversation names, or { gone: true } when it isn't there or is too big.
export function file(home, { id, path } = {}) {
  const log = transcriptOf(home, id);
  if (typeof path !== 'string' || !isAbsolute(path) || normalize(path) !== path || path.length > 2000) refuse('path is a whole path, as the session wrote it.');
  if (!named(readFileSync(log, 'utf8'), path)) refuse('That session’s conversation doesn’t name that file.');
  let st;
  try { st = statSync(path); } catch { return { gone: true }; }
  if (!st.isFile() || st.size > FILES.fileMax) return { gone: true };
  const gz = gzipSync(readFileSync(path)).toString('base64');
  return gz.length > FILES.answer ? { gone: true } : { size: st.size, gz };
}

// Keeps an attachment (base64 in `data`) in `dir` under the name the app gave it: { path }. Old ones go.
export function put(dir, { name, data } = {}, { now = Date.now } = {}) {
  if (typeof name !== 'string' || !UPLOAD.test(name)) refuse('That isn’t an attachment’s name.');
  const bytes = typeof data === 'string' ? Buffer.from(data, 'base64') : null;
  if (!bytes?.length) refuse('That file is empty.');
  if (bytes.length > FILES.putMax) refuse('That file is too big: 2 MB at most.');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { for (const f of readdirSync(dir)) { const p = join(dir, f); if (now() - statSync(p).mtimeMs > FILES.keepDays * 86_400_000) rmSync(p, { force: true }); } } catch { /* none yet */ }
  const path = join(dir, name);
  writeFileSync(path, bytes, { mode: 0o600 });
  return { path };
}

// The folder a session works in: the last one its transcript records.
function folderOf(home, id, command) {
  const log = transcriptOf(home, id);
  if (typeof command !== 'string' || !command.trim() || command.length > 20_000) refuse('command is the shell command to run.');
  const text = readFileSync(log, 'utf8');
  const at = text.lastIndexOf('"cwd":"');
  let cwd = null;
  if (at >= 0) { try { cwd = JSON.parse(`"${/^((?:[^"\\]|\\.)*)"/.exec(text.slice(at + 7))[1]}"`); } catch { /* none */ } }
  if (!cwd || !existsSync(cwd)) refuse('The folder that session works in isn’t on this computer any more.');
  return cwd;
}

// { out, err }: what a shell command printed, run in the session's folder. Two minutes at most.
export function shell(home, { id, command } = {}, { ms = FILES.shellMs, max = FILES.shellMax } = {}) {
  const cwd = folderOf(home, id, command);
  return new Promise((done) => {
    const kid = spawn(process.env.SHELL || '/bin/sh', ['-c', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    kid.stdout.on('data', (d) => { if (out.length < max) out += d; });
    kid.stderr.on('data', (d) => { if (err.length < max) err += d; });
    const timer = setTimeout(() => { err += `\nStopped after ${Math.round(ms / 1000)} seconds.`; kid.kill('SIGKILL'); }, ms);
    kid.on('error', (e) => { clearTimeout(timer); done({ out, err: `${err}${e.message}` }); });
    kid.on('close', () => { clearTimeout(timer); done({ out: out.slice(0, max), err: err.slice(0, max) }); });
  });
}

// The live commands one long-running process keeps (`channels worker serve`), each known by the session it was
// started for: { command } → { run }; { run, from, wait } → what it printed since; { run, input }; { run, stop }.
// { gone: true } for a run that isn't here (any more).
export function liveShells(home, { host = createShellHost() } = {}) {
  const startedFor = new Map();
  return async ({ id, live } = {}) => {
    if (typeof live?.command === 'string') {
      const started = await host.call({ command: live.command }, { cwd: folderOf(home, id, live.command) });
      startedFor.set(started.run, id);
      return started;
    }
    if (typeof live?.run !== 'string' || startedFor.get(live.run) !== id) return { gone: true };
    const { command: _, ...rest } = live;
    return host.call(rest);
  };
}
