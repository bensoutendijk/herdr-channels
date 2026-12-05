// A session's folder, as the web app reads it: list a folder, find a file by name, read one. Nothing outside the
// folder is ever answered: every path is resolved with its symlinks and must still be inside.
import { execFile } from 'node:child_process';
import { closeSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const BROWSE = { text: 1024 * 1024, image: 12 * 1024 * 1024, list: 2000, walk: 20_000, found: 60 };
export const IMAGES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const SKIP = new Set(['.git', 'node_modules']);

export class BrowseError extends Error {}
const refuse = (why) => { throw new BrowseError(why); };
const imageType = (path) => IMAGES[/\.[^./]*$/.exec(path)?.[0].toLowerCase()] ?? null;

// `path` (relative to the folder, absolute, or from "~/") as { root, real, rel }, only when it is inside.
export function inside(cwd, path, home = null) {
  let root;
  try { root = realpathSync(cwd); } catch { refuse('This conversation’s folder isn’t there any more.'); }
  let p = `${path ?? ''}`;
  if (p.includes('\0')) refuse('That isn’t a file’s name.');
  if (home && (p === '~' || p.startsWith('~/'))) p = join(home, p.slice(2));
  let real;
  try { real = realpathSync(resolve(root, p)); } catch { return null; }
  if (real !== root && !real.startsWith(root.endsWith(sep) ? root : root + sep)) refuse('That is outside this conversation’s folder, so it isn’t shown here.');
  return { root, real, rel: relative(root, real) };
}

export async function listDir(cwd, dir = '', home = null) {
  const at = inside(cwd, dir, home) ?? refuse('That folder isn’t there any more.');
  let names;
  try { names = await readdir(at.real, { withFileTypes: true }); } catch { refuse('That folder can’t be read.'); }
  const entries = names.filter((e) => e.name !== '.git').map((e) => {
    let isDir = e.isDirectory();
    if (e.isSymbolicLink()) { try { isDir = statSync(join(at.real, e.name)).isDirectory(); } catch { /* points nowhere */ } }
    return { name: e.name, dir: isDir };
  }).sort((a, b) => (Number(b.dir) - Number(a.dir)) || a.name.localeCompare(b.name));
  return { dir: at.rel, entries: entries.slice(0, BROWSE.list), cut: entries.length > BROWSE.list };
}

const gitFiles = (root) => new Promise((done) => {
  execFile('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { maxBuffer: 16 * 1024 * 1024, timeout: 10_000 }, (err, out) => done(err ? null : out.split('\0').filter(Boolean)));
});
// Every file under the folder: what git knows of it, else a walk (which leaves symlinked folders alone).
export async function allFiles(root) {
  const known = await gitFiles(root);
  if (known?.length) return known;
  const out = [];
  const queue = [''];
  while (queue.length && out.length < BROWSE.walk) {
    const dir = queue.shift();
    let names = [];
    try { names = await readdir(join(root, dir), { withFileTypes: true }); } catch { continue; }
    for (const e of names) {
      const path = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIP.has(e.name)) queue.push(path); } else out.push(path);
    }
  }
  return out;
}

// The files whose path has every word of `q`, those whose name has it first, shortest first.
export async function findFiles(cwd, q) {
  const { real: root } = inside(cwd, '') ?? refuse('This conversation’s folder isn’t there any more.');
  const wants = `${q ?? ''}`.toLowerCase().split(/\s+/).filter(Boolean);
  if (!wants.length) return { files: [], cut: false };
  const hits = (await allFiles(root)).filter((p) => wants.every((w) => p.toLowerCase().includes(w)));
  const named = (p) => (p.split('/').pop().toLowerCase().includes(wants[wants.length - 1]) ? 0 : 1);
  hits.sort((a, b) => (named(a) - named(b)) || (a.length - b.length) || a.localeCompare(b));
  return { files: hits.slice(0, BROWSE.found), cut: hits.length > BROWSE.found };
}

// A file as the page shows it. A name that is no path from the folder ("cart.ts" for "src/cart.ts") is looked for:
// the one file that ends with it is opened, several are offered ({ choose }).
export async function readFileAt(cwd, path, home = null) {
  let at = inside(cwd, path, home);
  if (!at) {
    const tail = `${path ?? ''}`.replace(/^(\.\/)+/, '');
    if (tail && !isAbsolute(tail) && !tail.startsWith('~') && !tail.split('/').includes('..')) {
      const root = inside(cwd, '').real;
      const hits = (await allFiles(root)).filter((p) => p === tail || p.endsWith(`/${tail}`));
      if (hits.length > 1) return { choose: hits.slice(0, BROWSE.found) };
      if (hits.length === 1) at = inside(cwd, hits[0]);
    }
    if (!at) refuse(`There’s no ${path} in this conversation’s folder.`);
  }
  const st = statSync(at.real);
  if (st.isDirectory()) return { path: at.rel, folder: true };
  if (!st.isFile()) refuse('That isn’t a file that can be read.');
  const base = { path: at.rel, size: st.size };
  if (imageType(at.real)) return st.size > BROWSE.image ? { ...base, binary: true } : { ...base, image: true };
  const buf = Buffer.alloc(Math.min(st.size, BROWSE.text));
  const fd = openSync(at.real, 'r');
  let n = 0;
  try { n = readSync(fd, buf, 0, buf.length, 0); } finally { closeSync(fd); }
  const body = buf.subarray(0, n);
  if (body.subarray(0, 8000).includes(0)) return { ...base, binary: true };
  return { ...base, text: body.toString('utf8'), cut: st.size > n };
}

// A file to hand over whole (a download): its real path, only when it is inside, and its name.
export function fileAt(cwd, path, home = null) {
  const at = inside(cwd, path, home) ?? refuse('That file isn’t there.');
  if (!statSync(at.real).isFile()) refuse('That isn’t a file that can be downloaded.');
  return { path: at.real, name: basename(at.real) };
}

// A picture's own bytes. Only pictures are ever sent as themselves: anything else (a page, an SVG) could run as part
// of this app.
export function pictureAt(cwd, path, home = null) {
  const at = inside(cwd, path, home) ?? refuse('That file isn’t there.');
  const type = imageType(at.real);
  const st = statSync(at.real);
  if (!type || !st.isFile() || st.size > BROWSE.image) refuse('That isn’t a picture that can be shown.');
  return { type, data: readFileSync(at.real) };
}
