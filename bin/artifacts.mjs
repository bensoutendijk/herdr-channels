// Claude artifacts in the web app: the pages a chat or a task publishes to claude.ai with its Artifact tool.
//
// claude.ai doesn't let another site show its pages in a frame, and an artifact is private to the account that
// made it, so the app can't embed the published page. What it can do is draw the same page itself: a session
// publishes from a file on this computer (or sends the page's text in the call), and its transcript says which.
// This module reads the publishes out of a transcript, keeps a copy of each page in the store when it sees one
// (the session's own file may be in a scratch folder that is cleared later), and serves that copy to a frame that
// can run the page's scripts and nothing else: it can't reach this app, the store, or the network.
//
// What can't be drawn here still shows, as a link to claude.ai: an artifact made from a type (a design canvas, a
// slide deck, a document), whose page is claude.ai's own; a page that needs claude.ai's runtime (its database,
// connectors, asking Claude); and a page whose file was gone before the app saw it.
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, resolve } from 'node:path';

export const ART = { pageMax: 16 * 1024 * 1024, fileMax: 32 * 1024 * 1024, files: 64 };
export const ART_ID = /^[A-Za-z0-9_-]{6,64}$/;
const LINK = /https:\/\/claude\.ai\/(?:code\/)?artifact\/([A-Za-z0-9_-]{6,64})/;
const MCP = /^mcp__[\w-]*artifacts?__(publish_version|publish_files|edit_version|create_from_type)$/;
const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '');
const isHtml = (p) => /\.html?$/i.test(`${p ?? ''}`);
// A path inside an artifact, as its files are served: no way up and out of its folder.
const inside = (p) => { const n = normalize(`${p ?? ''}`).replace(/^[/\\]+/, ''); return n && !n.startsWith('..') && !isAbsolute(n) ? n : null; };

// Whether a tool call publishes an artifact, and what it sends: null for any other call.
//   { page: true, file, files }       the page, from a file on this computer (with the files beside it, if any)
//   { page: true, content }           the page's own text
//   { page: true, edits, path }       replacements in the published page (or one of its files)
//   { page: false }                   something this app can't draw: a new artifact of a type, or one of its data files
export function publishOf(name, input = {}) {
  if (name === 'Artifact') {
    if ((input.action ?? 'publish') !== 'publish' || input.asset) return null;
    const listed = Array.isArray(input.files) ? input.files.map((f) => ({ as: f?.path, path: f?.path })) : Object.entries(input.files ?? {}).map(([as, v]) => ({ as, path: typeof v === 'string' ? v : v?.from }));
    if (!input.file_path) return input.type_url || input.url ? { page: false, title: input.title ?? null, url: input.url ?? null } : null;
    return { page: isHtml(input.file_path), maybe: true, file: input.file_path, root: input.root ?? null, files: listed.filter((f) => typeof f.path === 'string'), title: input.title ?? null, url: input.url ?? null };
  }
  const m = MCP.exec(name);
  if (!m) return null;
  if (m[1] === 'create_from_type') return { page: false, title: input.title ?? null };
  if (m[1] === 'publish_version') return typeof input.content === 'string' ? { page: true, content: input.content, title: input.title ?? null } : null;
  if (m[1] === 'edit_version') {
    const edits = (input.edits ?? []).map((e) => ({ old: `${e?.old_text ?? ''}`, new: `${e?.new_text ?? ''}` }));
    return { page: true, edits, path: input.path && input.path !== 'index.html' ? input.path : null, title: input.title ?? null };
  }
  const files = (input.files ?? []).filter((f) => typeof f?.as === 'string' && typeof f?.path === 'string');
  const index = files.find((f) => f.as === 'index.html');
  // Files sent without the page itself are beside a page already published (a stylesheet, its data), or a type's.
  return index ? { page: true, file: index.path, files: files.filter((f) => f !== index), title: input.title ?? null } : { page: Boolean(files.length), beside: true, files, title: input.title ?? null };
}

// Follows a transcript's tool calls and answers each publish that went through:
//   { call, at, id, url, version, title, page, src }
// `id` is the artifact's own (the end of its claude.ai link), the same from whichever session publishes to it.
export function publishTracker() {
  const calls = new Map();
  return {
    use(block) { const p = publishOf(block?.name, block?.input ?? {}); if (p) calls.set(block.id, p); return p; },
    result(block, record, { at = null, cwd = null } = {}) {
      const p = calls.get(block?.tool_use_id);
      if (!p) return null;
      calls.delete(block.tool_use_id);
      if (block.is_error) return null;
      const said = textOf(block.content) || '';
      const m = LINK.exec(said) ?? LINK.exec(p.url ?? '');
      if (!m) return null;
      const version = Number(/\(Version (\d+)/.exec(said)?.[1] ?? /"seq":\s*(\d+)/.exec(said)?.[1] ?? 0) || null;
      // The Artifact tool publishes a page ("Published <file> at <link>") or sends one file of an artifact made
      // from a type ("Updated the Artifact … served at …"): only the first is a page to draw.
      const page = p.page && !(p.maybe && /served at "/.test(said)) && !/from the Artifact type/.test(said.slice(0, 400));
      const base = p.root ? resolve(cwd ?? '/', p.root) : cwd ?? '/';
      const files = (p.files ?? []).map((f) => ({ as: inside(f.as), path: resolve(base, f.path) })).filter((f) => f.as);
      const title = p.title ?? (typeof record?.toolUseResult?.title === 'string' ? record.toolUseResult.title : null);
      return { call: block.tool_use_id, at, id: m[1], url: `https://claude.ai/artifact/${m[1]}`, version, title, page, src: page ? { file: p.file ? resolve(cwd ?? '/', p.file) : null, content: p.content ?? null, edits: p.edits ?? null, path: p.path ?? null, beside: Boolean(p.beside), files } : null };
    },
  };
}

// Every publish in a transcript, oldest first. Only lines that can hold one are parsed.
export function artifactsIn(text) {
  const tracker = publishTracker();
  const out = [];
  let cwd = null;
  for (const line of text.split('\n')) {
    if (!line || line.length > 20_000_000 || !line.includes('rtifact')) continue;
    if (line.startsWith('{"type":"api-request') || line.startsWith('{"type":"data-flow')) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    if ((r.type !== 'user' && r.type !== 'assistant') || r.isSidechain || !Array.isArray(r.message?.content)) continue;
    if (typeof r.cwd === 'string' && r.cwd) cwd = r.cwd;
    for (const b of r.message.content) {
      if (b?.type === 'tool_use') tracker.use(b);
      else if (b?.type === 'tool_result') { const p = tracker.result(b, r, { at: r.timestamp ?? null, cwd }); if (p) out.push(p); }
    }
  }
  return out;
}

const UNESC = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': '\'', '&nbsp;': ' ' };
export function titleOf(html) {
  const m = /<title[^>]*>([^<]{1,300})<\/title>/i.exec(`${html ?? ''}`.slice(0, 200_000));
  return m ? m[1].replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (e) => UNESC[e]).replace(/\s+/g, ' ').trim() : '';
}
const nameOf = (file) => { const b = basename(`${file ?? ''}`).replace(/\.html?$/i, '').replace(/[-_]+/g, ' ').trim(); return b && b !== 'index' ? b[0].toUpperCase() + b.slice(1) : ''; };
// A page that calls claude.ai's runtime (its database, connectors, asking Claude) only works there.
const needsClaude = (html) => /\bwindow\.claude\b|\bclaude\.(db|complete|connectors|ask|user|assets)\b/.test(html);

export function readMeta(dir, id) {
  try { return JSON.parse(readFileSync(join(dir, id, 'meta.json'), 'utf8')); } catch { return null; }
}

// Brings the store's copies up to date with these publishes (oldest first, from any sessions), and answers what
// each artifact is now: Map<id, { id, url, title, version, at, call, page, behind, v }>. `page` is whether there
// is a copy to draw; `behind`, that claude.ai has a newer version than the copy; `v` changes when the copy does.
// Without a store folder nothing is kept and nothing can be drawn.
export function keepArtifacts(dir, pubs) {
  const out = new Map();
  const sorted = [...pubs].filter((p) => ART_ID.test(p.id)).sort((a, b) => Date.parse(a.at ?? 0) - Date.parse(b.at ?? 0));
  const touched = new Set();
  for (const p of sorted) {
    let meta = out.get(p.id);
    if (!meta) { meta = (dir && readMeta(dir, p.id)) || { id: p.id, url: p.url, title: '', version: null, at: null, call: null, page: false, behind: false, v: null }; out.set(p.id, meta); }
    const when = Date.parse(p.at ?? '') || 0;
    if (p.call === meta.call || when <= (Date.parse(meta.at ?? '') || 0)) continue;
    touched.add(p.id);
    const home = dir ? join(dir, p.id) : null;
    const index = home ? join(home, 'index.html') : null;
    let wrote = null; // true: the copy is this version; false: it couldn't be brought to it; null: nothing of the page changed
    if (p.page && home) {
      try {
        mkdirSync(home, { recursive: true, mode: 0o700 });
        const s = p.src;
        const beside = () => {
          for (const f of s.files.slice(0, ART.files)) {
            if (f.as === 'meta.json' || !existsSync(f.path)) continue;
            const st = statSync(f.path);
            if (!st.isFile() || st.size > ART.fileMax) continue;
            mkdirSync(dirname(join(home, f.as)), { recursive: true, mode: 0o700 });
            copyFileSync(f.path, join(home, f.as));
          }
        };
        if (s.content != null) { writeFileSync(index, s.content.slice(0, ART.pageMax), { mode: 0o600 }); wrote = true; }
        else if (s.edits) {
          const at = join(home, inside(s.path ?? 'index.html') ?? 'index.html');
          let text = existsSync(at) && !meta.behind ? readFileSync(at, 'utf8') : null;
          for (const e of s.edits) text = text != null && e.old && text.split(e.old).length === 2 ? text.replace(e.old, () => e.new) : null;
          if (text != null) writeFileSync(at, text, { mode: 0o600 });
          wrote = text != null;
        } else if (s.beside) { beside(); wrote = existsSync(index) ? true : null; }
        else if (s.file && existsSync(s.file) && statSync(s.file).isFile() && statSync(s.file).size <= ART.pageMax) { copyFileSync(s.file, index); beside(); wrote = true; }
        else wrote = false;
      } catch { wrote = false; }
    }
    let html = '';
    try { html = index && existsSync(index) ? readFileSync(index, 'utf8') : ''; } catch { /* no copy */ }
    meta.url = p.url;
    meta.at = p.at;
    meta.call = p.call;
    meta.version = p.version ?? meta.version;
    meta.title = p.title || (wrote ? titleOf(html) || nameOf(p.src?.file) : '') || meta.title || titleOf(html);
    meta.page = Boolean(html) && !needsClaude(html);
    meta.behind = meta.page && (wrote === false || (wrote === null && meta.behind));
    if (wrote) meta.v = `${when.toString(36)}${p.call.slice(-4)}`;
  }
  if (dir) for (const id of touched) { try { mkdirSync(join(dir, id), { recursive: true, mode: 0o700 }); writeFileSync(join(dir, id, 'meta.json'), JSON.stringify(out.get(id)), { mode: 0o600 }); } catch { /* next time */ } }
  return out;
}

// The page as the frame gets it: a whole document (claude.ai wraps a bare fragment the same way), dark like the
// app (a page follows `data-theme` on its root), and with links to other sites opening outside the frame.
const LINKS = '<script>addEventListener("click",function(e){var a=e.target&&e.target.closest&&e.target.closest("a[href]");if(a&&/^(https?:|mailto:)/i.test(a.getAttribute("href"))){a.target="_blank";a.rel="noopener noreferrer"}},true)</script>';
export function pageHtml(raw) {
  const s = `${raw ?? ''}`;
  if (!/<html[\s>]/i.test(s)) return `<!doctype html><html lang="en" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${LINKS}</head><body>${s.replace(/^\s*<!doctype[^>]*>/i, '')}</body></html>`;
  const themed = s.replace(/<html(?![^>]*\bdata-theme=)([^>]*)>/i, '<html data-theme="dark"$1>');
  return /<head[^>]*>/i.test(themed) ? themed.replace(/<head[^>]*>/i, (m) => `${m}${LINKS}`) : themed.replace(/<html[^>]*>/i, (m) => `${m}<head>${LINKS}</head>`);
}

// What a page may do, as claude.ai's own frame allows it: run its scripts, load the libraries and fonts claude.ai
// lets it load, and its own files. Nothing else: no reaching this app (its origin is its own, with no cookies or
// storage of the app's), no other site, no network calls. `self` is this server's address for the artifact's folder.
const CDN = 'https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com https://cdn.tailwindcss.com https://code.jquery.com https://cdn.plot.ly';
export const SANDBOX = 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox';
export function pagePolicy(self) {
  return [
    `sandbox ${SANDBOX}`, 'default-src \'none\'',
    `script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob: ${self} ${CDN}`,
    `style-src 'unsafe-inline' ${self} https://fonts.googleapis.com`, `font-src data: ${self} https://fonts.gstatic.com`,
    `img-src data: blob: ${self}`, `media-src data: blob: ${self}`, `connect-src ${self}`, `worker-src blob: ${self}`,
    'frame-src \'none\'', 'form-action \'none\'', 'object-src \'none\'',
  ].join('; ');
}
