// What "@" in a message box offers: the files and folders of the session's folder, and its agents, as Claude Code's
// own list has them in a terminal. Nothing outside the folder is listed.
import { allFiles, inside, listDir } from './web-files.mjs';

export const MENTION = { found: 30, agents: 8 };

// What is typed for it: a name with a space is quoted.
const typed = (path) => (/[\s"]/.test(path) ? `@"${path.replace(/"/g, '')}"` : `@${path}`);
const item = (kind, path) => { const name = kind === 'dir' ? `${path}/` : path; return { kind, name, insert: typed(name) }; };

// How well `path` answers `q` (smaller is better), or null: the letters in order are enough, a run of them is better.
export function score(path, q) {
  const p = path.toLowerCase();
  const base = p.slice(p.lastIndexOf('/') + 1);
  if (base.startsWith(q)) return 0;
  if (base.includes(q)) return 1;
  if (p.includes(q)) return 2;
  let at = 0;
  for (const ch of q) { at = p.indexOf(ch, at) + 1; if (!at) return null; }
  return 3;
}

const agentItems = (agents, q) => (agents ?? [])
  .filter((a) => typeof a?.name === 'string' && /^[\w:.-]+$/.test(a.name) && (!q || score(a.name, q.replace(/^agent-/, '')) != null))
  .slice(0, MENTION.agents)
  .map((a) => ({ kind: 'agent', name: a.name, insert: `@agent-${a.name}`, about: `${a.description ?? ''}`.replace(/\s+/g, ' ').slice(0, 120) }));

export async function mentionList(cwd, query, { agents = [], home = null } = {}) {
  const q = `${query ?? ''}`.replace(/^"/, '');
  const low = q.toLowerCase();
  // A folder typed whole ("src/"), or nothing yet: what is in it.
  if (!q || q.endsWith('/')) {
    const here = await listDir(cwd, q.replace(/\/+$/, ''), home);
    const inDir = here.entries.slice(0, MENTION.found).map((e) => item(e.dir ? 'dir' : 'file', here.dir ? `${here.dir}/${e.name}` : e.name));
    return { items: [...inDir, ...(q ? [] : agentItems(agents, ''))] };
  }
  const files = await allFiles(inside(cwd, '').real);
  const dirs = new Set();
  for (const f of files) for (let i = f.indexOf('/'); i > 0; i = f.indexOf('/', i + 1)) dirs.add(f.slice(0, i));
  const found = [...[...dirs].map((p) => ['dir', p]), ...files.map((p) => ['file', p])]
    .map(([kind, p]) => ({ kind, p, s: score(p, low) }))
    .filter((x) => x.s != null)
    .sort((a, b) => a.s - b.s || a.p.length - b.p.length || a.p.localeCompare(b.p))
    .slice(0, MENTION.found)
    .map((x) => item(x.kind, x.p));
  const named = agentItems(agents, low);
  // An agent asked for by name comes first; else the files do.
  return { items: low.startsWith('agent') || named.some((a) => a.name.toLowerCase().startsWith(low)) ? [...named, ...found] : [...found, ...named] };
}
