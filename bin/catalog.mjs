// The pages every session published, for the web app's Pages list (bin/web.mjs, bin/artifacts.mjs).
//
// A publish is a few lines somewhere in a session's transcript, and the list wants them from every chat and task
// there is: hundreds of megabytes of transcripts. So they are found once and remembered. Each transcript is read in
// the background, a piece at a time, from where its last reading ended; what it published is written down beside
// the pages' copies (`<store>/artifacts/scans.json`), so a server that starts again reads only what grew since.
// A request for the list never reads a transcript: it gets what is known, and is told when more is being read.
import { existsSync, readFileSync, renameSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { artifactTool, publishTracker } from './artifacts.mjs';
import { readLines } from './threads.mjs';

export const CATALOG = { lineMax: 24 * 1024 * 1024, back: 4 * 1024 * 1024, saveMs: 1500 };
// A publish as the list needs it: not what the page was made from, which matters only while its copy is made.
const slim = (p) => ({ call: p.call, at: p.at, id: p.id, url: p.url, version: p.version ?? null, title: p.title ?? null, page: Boolean(p.page) });

// `keep(pubs, away)` makes the store's copies of the pages just found (`away` is the task they came from when it
// runs on another machine). `dir` is where the copies are kept; without one nothing is written down.
export function createCatalog({ dir = null, keep = async () => {}, log = () => {} }) {
  const path = dir ? join(dir, 'scans.json') : null;
  // a transcript → { size, ino, off (read up to), cwd, pubs, refused (why its last publish was), tool (whether it has
  // one to publish with, as artifactTool carries it), when }
  const scans = new Map();
  try { if (path && existsSync(path)) for (const [file, s] of Object.entries(JSON.parse(readFileSync(path, 'utf8')).files ?? {})) if (Array.isArray(s?.pubs) && Number.isInteger(s.off)) scans.set(file, s); } catch { /* read again from the transcripts */ }
  const queue = []; // { file, away }
  const queued = new Set();
  let running = null;
  let saveTimer = null;
  const save = () => {
    saveTimer = null;
    if (!path) return;
    try { mkdirSync(dir, { recursive: true, mode: 0o700 }); writeFileSync(`${path}.tmp`, JSON.stringify({ files: Object.fromEntries(scans) }), { mode: 0o600 }); renameSync(`${path}.tmp`, path); } catch (err) { log(`pages: ${err.message}`); }
  };
  const saveSoon = () => { if (path && !saveTimer) { saveTimer = setTimeout(save, CATALOG.saveMs); saveTimer.unref?.(); } };

  async function scan(file, away) {
    const st = await stat(file);
    const had = scans.get(file);
    const s = had && had.ino === st.ino && st.size >= had.size ? had : { size: 0, ino: st.ino, off: 0, cwd: null, pubs: [], refused: null, tool: null, when: 0 };
    const tracker = publishTracker();
    const tool = artifactTool(s.tool ?? undefined);
    const known = new Set(s.pubs.map((p) => p.call));
    let refused = s.refused ?? null;
    const waiting = new Map(); // a publish call not yet answered → where its line starts
    const found = [];
    const end = await readLines(file, s.off, (line, from) => {
      tool.line(line);
      if (!line.includes('rtifact') || line.startsWith('{"type":"api-request') || line.startsWith('{"type":"data-flow')) return;
      let r;
      try { r = JSON.parse(line); } catch { return; }
      if ((r.type !== 'user' && r.type !== 'assistant') || r.isSidechain || !Array.isArray(r.message?.content)) return;
      if (typeof r.cwd === 'string' && r.cwd) s.cwd = r.cwd;
      for (const b of r.message.content) {
        if (b?.type === 'tool_use') { if (tracker.use(b)) waiting.set(b.id, from); } else if (b?.type === 'tool_result') { waiting.delete(b.tool_use_id); const p = tracker.result(b, r, { at: r.timestamp ?? null, cwd: s.cwd }); if (p?.refused) refused = { ...p.refused, at: p.at }; else if (p) { if (!known.has(p.call)) found.push(p); refused = null; } }
      }
    }, { upTo: st.size, lineMax: CATALOG.lineMax });
    const fresh = found;
    // The copies are made now, while what each page was made from is at hand.
    if (fresh.length) { try { await keep(fresh, away); } catch (err) { log(`pages ${file}: ${err.message}`); } }
    s.pubs.push(...fresh.map(slim));
    // A call still waiting for its answer is read again next time, unless it has waited too long to be answered.
    const back = [...waiting.values()].filter((from) => end - from < CATALOG.back);
    s.off = back.length ? Math.min(...back) : end;
    const { has, ...carry } = tool.state();
    s.tool = carry;
    s.refused = refused;
    s.can = refused ? false : s.pubs.length ? true : has;
    s.when = st.mtimeMs;
    s.size = st.size;
    s.ino = st.ino;
    scans.set(file, s);
    saveSoon();
  }
  async function work() {
    while (queue.length) {
      const { file, away } = queue.shift();
      try { await scan(file, away); } catch (err) { if (err.code !== 'ENOENT') log(`pages ${file}: ${err.message}`); }
      queued.delete(file);
    }
  }
  const kick = () => { running ??= work().finally(() => { running = null; if (queue.length) kick(); }); };
  return {
    // Has this transcript read (again) when it has grown since its last reading. Never waits.
    want(file, away = null) {
      if (!file || queued.has(file)) return;
      let size;
      try { size = statSync(file).size; } catch { return; }
      if (scans.get(file)?.size === size) return;
      queued.add(file);
      queue.push({ file, away });
      kick();
    },
    // What a transcript is known to have published, oldest first; and on that list, whether its session can publish
    // at all (`can`: true, false, or null when the transcript doesn't say), why its last publish was refused when it
    // was (`off`), and when the transcript last changed (`when`).
    pubsOf(file) { const s = scans.get(file); return Object.assign([...(s?.pubs ?? [])], { can: s?.can ?? null, off: s?.refused ?? null, when: s?.when ?? 0 }); },
    get busy() { return Boolean(running); },
    // Done when nothing is being read, or after `ms`, whichever is first.
    settled(ms = 0) { return !running ? Promise.resolve() : ms ? Promise.race([running, new Promise((done) => { setTimeout(done, ms).unref?.(); })]) : running; },
    flush() { if (saveTimer) { clearTimeout(saveTimer); save(); } },
  };
}
