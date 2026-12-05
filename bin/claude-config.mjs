// What Claude Code shows on screens only its terminal draws (/permissions, /memory, /hooks, /plugin, /add-dir), read
// from the files it keeps them in, for the web app's views (bin/web.mjs). A session reads these files itself, so what
// is changed here is what it finds.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const CONFIG = { fileMax: 200 * 1024, ruleMax: 500, files: 60 };
export class ConfigError extends Error {}
const fail = (msg) => { throw new ConfigError(msg); };

// Where settings are kept for a session in `cwd`, the closest first.
export function settingsFiles(cwd, home, platform = process.platform) {
  const user = join(home, '.claude', 'settings.json');
  const project = join(cwd, '.claude', 'settings.json');
  return [
    { scope: 'local', path: join(cwd, '.claude', 'settings.local.json') },
    // A session in the home folder has one file for both "this folder, shared" and "everywhere".
    ...(project === user ? [] : [{ scope: 'project', path: project }]),
    { scope: 'user', path: user },
    { scope: 'managed', path: platform === 'darwin' ? '/Library/Application Support/ClaudeCode/managed-settings.json' : '/etc/claude-code/managed-settings.json' },
  ];
}

// A settings file as it is: { data } ({} when there is none), or { error } when it can't be read as one.
export function readSettings(path) {
  let text;
  try { text = readFileSync(path, 'utf8'); } catch (err) { return err.code === 'ENOENT' ? { data: {}, there: false } : { error: err.message }; }
  if (!text.trim()) return { data: {}, there: true };
  try {
    const data = JSON.parse(text);
    return data && typeof data === 'object' && !Array.isArray(data) ? { data, there: true } : { error: 'It isn’t a settings object.' };
  } catch { return { error: 'It isn’t valid JSON, so it is left as it is.' }; }
}

const LISTS = ['allow', 'ask', 'deny', 'additionalDirectories'];
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

export function permissions(cwd, home) {
  return settingsFiles(cwd, home).map(({ scope, path }) => {
    const s = readSettings(path);
    const p = s.data?.permissions ?? {};
    return { scope, path, error: s.error ?? null, mode: typeof p.defaultMode === 'string' ? p.defaultMode : null, ...Object.fromEntries(LISTS.map((k) => [k, strings(p[k])])) };
  }).filter((f) => f.scope !== 'managed' || f.error || LISTS.some((k) => f[k].length) || f.mode);
}

function writeFile(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  let mode = 0o644;
  try { mode = statSync(path).mode & 0o777; } catch { /* a new file */ }
  writeFileSync(tmp, text, { mode });
  renameSync(tmp, path);
}

// Adds or removes one rule (or folder) in one list of one settings file; every other setting stays as it is.
export function changePermission(cwd, home, { scope, list, value, remove = false }) {
  const file = settingsFiles(cwd, home).find((f) => f.scope === scope);
  if (!file || scope === 'managed') fail('Those settings can’t be changed from here.');
  if (!LISTS.includes(list)) fail('That isn’t a list of rules.');
  const rule = `${value ?? ''}`.trim();
  if (!rule || rule.length > CONFIG.ruleMax || /[\r\n]/.test(rule)) fail(list === 'additionalDirectories' ? 'Name one folder.' : 'Write one rule, such as Bash(npm test:*).');
  if (list === 'additionalDirectories' && !remove) {
    const full = resolve(cwd, rule === '~' ? home : rule.startsWith('~/') ? join(home, rule.slice(2)) : rule);
    let dir = false;
    try { dir = statSync(full).isDirectory(); } catch { /* not there */ }
    if (!dir) fail(`There is no folder ${full} on this computer.`);
    return write(full);
  }
  return write(rule);

  function write(entry) {
    const s = readSettings(file.path);
    if (s.error) fail(`${file.path}: ${s.error}`);
    const p = s.data.permissions && typeof s.data.permissions === 'object' ? s.data.permissions : {};
    const had = Array.isArray(p[list]) ? p[list] : [];
    const next = remove ? had.filter((x) => x !== entry) : had.includes(entry) ? had : [...had, entry];
    s.data.permissions = { ...p, [list]: next };
    if (!next.length) delete s.data.permissions[list];
    writeFile(file.path, `${JSON.stringify(s.data, null, 2)}\n`);
    return { scope, list, value: entry };
  }
}

// Claude Code's own folder for what it remembers about work in `cwd`: named after the repository the folder is in.
export function memoryDir(cwd, home) {
  let root = cwd;
  for (let d = cwd; ; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) {
      // A worktree remembers with its repository: its .git is a file that points into the repository's own.
      let main = null;
      try { main = /^gitdir: (.+)\/\.git\/worktrees\/[^/]+\s*$/.exec(readFileSync(join(d, '.git'), 'utf8'))?.[1]; } catch { /* a folder: the repository itself */ }
      root = main ? resolve(d, main) : d;
      break;
    }
    if (dirname(d) === d) break;
  }
  return join(home, '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'), 'memory');
}

// The instruction files a session in `cwd` reads: yours, the folder's (and those of the folders above it that have
// one), and what Claude Code has remembered there. The two usual ones are listed even before they exist.
export function memoryFiles(cwd, home) {
  const out = [];
  const add = (path, label, always = false) => { if (!out.some((f) => f.path === path) && (always || existsSync(path))) out.push({ path, label, there: existsSync(path) }); };
  add(join(home, '.claude', 'CLAUDE.md'), 'Yours, everywhere', true);
  add(join(cwd, 'CLAUDE.md'), 'This folder, shared', true);
  add(join(cwd, '.claude', 'CLAUDE.md'), 'This folder, shared (.claude)');
  add(join(cwd, 'CLAUDE.local.md'), 'This folder, only you');
  for (let d = dirname(cwd); dirname(d) !== d; d = dirname(d)) {
    add(join(d, 'CLAUDE.md'), `From ${d}`);
    add(join(d, 'CLAUDE.local.md'), `From ${d}, only you`);
  }
  const mem = memoryDir(cwd, home);
  let notes = [];
  try { notes = readdirSync(mem).filter((n) => n.endsWith('.md')).sort((a, b) => (a === 'MEMORY.md' ? -1 : b === 'MEMORY.md' ? 1 : a.localeCompare(b))); } catch { /* none remembered */ }
  for (const n of notes.slice(0, CONFIG.files)) add(join(mem, n), `Remembered: ${n}`);
  return out;
}

const listed = (cwd, home, path) => memoryFiles(cwd, home).find((f) => f.path === path) ?? fail('That isn’t one of this conversation’s instruction files.');

export function readMemory(cwd, home, path) {
  const f = listed(cwd, home, path);
  if (!f.there) return { path, text: '', there: false };
  if (statSync(path).size > CONFIG.fileMax) fail('That file is too big to edit here.');
  return { path, text: readFileSync(path, 'utf8'), there: true };
}

// Saves one of them. `was` is the text the page opened it with: a file changed since is not written over.
export function writeMemory(cwd, home, { path, text, was }) {
  const now = readMemory(cwd, home, path);
  const next = `${text ?? ''}`.replace(/\r\n/g, '\n');
  if (next.length > CONFIG.fileMax) fail('That is too long to save from here.');
  if (typeof was === 'string' && now.text !== was) fail('The file changed since you opened it. Close this and open it again.');
  writeFile(path, next && !next.endsWith('\n') ? `${next}\n` : next);
  return { path };
}

// The hooks set for a session in `cwd`: [{ event, matcher, run, scope }].
export function hooks(cwd, home) {
  const out = [];
  const problems = [];
  for (const { scope, path } of settingsFiles(cwd, home)) {
    const s = readSettings(path);
    if (s.error) { problems.push(`${path}: ${s.error}`); continue; }
    for (const [event, groups] of Object.entries(s.data.hooks ?? {})) {
      for (const g of Array.isArray(groups) ? groups : []) {
        for (const h of Array.isArray(g?.hooks) ? g.hooks : []) out.push({ event, matcher: typeof g.matcher === 'string' ? g.matcher : '', run: `${h?.command ?? h?.url ?? h?.prompt ?? h?.type ?? ''}`, scope });
      }
    }
  }
  return { hooks: out, problems };
}

// What could be installed (`claude plugin list --available --json`) that has every word of `q`: those named for it
// first, then the most installed. Only plugins of marketplaces already added are there.
export function availablePlugins(json, q, max = 20) {
  const words = `${q ?? ''}`.toLowerCase().split(/\s+/).filter(Boolean);
  const there = new Set((json?.installed ?? []).map((p) => p?.id));
  if (!words.length) return [];
  const named = (p) => (p.name.toLowerCase().includes(words[0]) ? 0 : 1);
  return (json?.available ?? []).filter((p) => p && typeof p.pluginId === 'string' && /^[\w.-]+@[\w.-]+$/.test(p.pluginId) && !there.has(p.pluginId))
    .map((p) => ({ id: p.pluginId, name: `${p.name ?? p.pluginId.split('@')[0]}`, from: `${p.marketplaceName ?? p.pluginId.split('@')[1]}`, about: `${p.description ?? ''}`.replace(/\s+/g, ' ').slice(0, 200), installs: Number(p.installCount) || 0 }))
    .filter((p) => words.every((w) => `${p.name} ${p.from} ${p.about}`.toLowerCase().includes(w)))
    .sort((a, b) => named(a) - named(b) || b.installs - a.installs || a.name.localeCompare(b.name))
    .slice(0, max);
}

// `claude plugin list --json` as the page lists it.
export function pluginList(json) {
  return (Array.isArray(json) ? json : []).filter((p) => p && typeof p.id === 'string').map((p) => {
    const [name, from = ''] = p.id.split('@');
    return { id: p.id, name, from, version: p.version === 'unknown' ? '' : `${p.version ?? ''}`, scope: `${p.scope ?? ''}`, enabled: Boolean(p.enabled || p.projectEnabled) };
  // Claude Code's own parts are listed beside installed plugins; they aren't the person's to switch.
  }).filter((p) => !(p.from === 'builtin' && p.name.startsWith('cc-plugin-'))).sort((a, b) => a.name.localeCompare(b.name));
}
