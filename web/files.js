// The files of a session, in a dialog over the page: its folder as a tree, a box that finds a file by name, and the
// file picked, with line numbers and colours. The server answers only for what is inside that folder.
import { ic } from './icons.js';
import { highlight, langOfFile } from './highlight.js';
import { esc } from './text.js';
import { isRich, richHtml } from './preview.js';

export const LINE = 20; // the height of a line of a file, as the page's styles have it
const sizeOf = (n) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const downloadSrc = (session, path) => `/api/files/download?session=${encodeURIComponent(session)}&path=${encodeURIComponent(path)}`;
export const rawSrc = (session, path) => `/api/files/raw?session=${encodeURIComponent(session)}&path=${encodeURIComponent(path)}`;

const row = (act, path, label, { depth = 0, icon = '', on = false } = {}) => `<button type="button" class="fv-row${on ? ' on' : ''}" data-act="${act}" data-path="${esc(path)}" style="padding-left:${8 + depth * 14}px" title="${esc(path)}">${icon}<span>${esc(label)}</span></button>`;

export function listHtml(o) {
  if (o.why) return '';
  if (o.q.trim()) {
    if (!o.found) return '<div class="fv-note">Looking…</div>';
    if (o.found.error) return `<div class="fv-note">${esc(o.found.error)}</div>`;
    if (!o.found.files.length) return `<div class="fv-note">No file called “${esc(o.q.trim())}”.</div>`;
    return `${o.found.files.map((p) => row('fv-file', p, p, { on: o.file?.path === p })).join('')}${o.found.cut ? '<div class="fv-note">More match: type more of the name.</div>' : ''}`;
  }
  const tree = (dir, depth) => {
    const l = o.lists.get(dir);
    if (!l) return `<div class="fv-note" style="padding-left:${8 + depth * 14}px">Opening…</div>`;
    if (l.error) return `<div class="fv-note">${esc(l.error)}</div>`;
    if (!l.entries.length && !depth) return '<div class="fv-note">The folder is empty.</div>';
    return `${l.entries.map((e) => {
      const path = dir ? `${dir}/${e.name}` : e.name;
      if (!e.dir) return row('fv-file', path, e.name, { depth, icon: '<span class="fv-ico"></span>', on: o.file?.path === path });
      const open = o.openDirs.has(path);
      return `${row('fv-dir', path, e.name, { depth, icon: `<span class="fv-ico">${ic(open ? 'down' : 'right', 12)}</span>` })}${open ? tree(path, depth + 1) : ''}`;
    }).join('')}${l.cut ? '<div class="fv-note">Only the first 2,000 are listed. Use the box above.</div>' : ''}`;
  };
  return tree('', 0);
}

export function fileHtml(o) {
  const say = (words) => `<div class="fv-none">${esc(words)}</div>`;
  if (o.why) return say(o.why);
  const f = o.file;
  if (!f) return say('Pick a file to read it.');
  if (f.loading) return say('Opening…');
  if (f.error) return say(f.error);
  if (f.choose) return `<div class="fv-none"><span>Several files end in ${esc(f.asked)}. Which one?</span>${f.choose.map((p) => row('fv-file', p, p)).join('')}</div>`;
  const pdf = /\.pdf$/i.test(f.path ?? '');
  // Markdown and tables are read as such, unless a line is pointed at or the source is asked for.
  const rich = Boolean(f.text) && isRich(f.path) && !o.line;
  const take = `${rich ? `<button type="button" class="code-cp" data-act="fv-source">${o.source ? 'Rendered' : 'Source'}</button>` : ''}${pdf ? `<a class="code-cp" href="${esc(downloadSrc(o.session, f.path))}&amp;view=1" target="_blank" rel="noopener">Open</a>` : ''}<a class="code-cp" href="${esc(downloadSrc(o.session, f.path))}" download="${esc(`${f.path}`.split('/').pop())}">Download</a>`;
  const head = `<div class="fv-hd"><span class="fv-path" title="${esc(f.path)}">${esc(f.path)}</span><span class="help">${f.size != null ? sizeOf(f.size) : ''}${o.line ? ` · line ${o.line}` : ''}</span><span class="sp"></span>${take}<button type="button" class="code-cp" data-act="fv-copy-path">Copy path</button>${f.text != null ? '<button type="button" class="code-cp" data-act="fv-copy">Copy contents</button>' : ''}</div>`;
  if (f.image) return `${head}<div class="fv-scroll"><img class="fv-img" src="${esc(rawSrc(o.session, f.path))}" alt="${esc(f.path)}"></div>`;
  if (f.text == null) return `${head}${say(pdf ? 'A PDF: Open shows it in the browser.' : 'This file isn’t text, so it isn’t shown here.')}`;
  if (!f.text) return `${head}${say('The file is empty.')}`;
  if (rich && !o.source) return `${head}${f.cut ? '<div class="fv-note">Only the first 1 MB is shown.</div>' : ''}<div class="fv-scroll">${richHtml(f.path, f.text)}</div>`;
  const lines = f.text.replace(/\n$/, '').split('\n').length;
  const past = o.line > lines;
  const nums = Array.from({ length: lines }, (_, i) => i + 1).join('\n');
  return `${head}${f.cut ? '<div class="fv-note">Only the first 1 MB is shown.</div>' : ''}${past ? `<div class="fv-note">It has ${lines} lines, so there is no line ${o.line} to show.</div>` : ''}<div class="fv-scroll"><div class="fv-code">${o.line && !past ? `<span class="fv-at" style="top:${8 + (o.line - 1) * LINE}px"></span>` : ''}<pre class="fv-nums" aria-hidden="true">${nums}</pre><pre class="fv-text">${highlight(f.text.replace(/\n$/, ''), langOfFile(f.path))}</pre></div></div>`;
}

export const dialogHtml = () => `<div class="scrim" data-act="close-overlay"><div class="dlg fv" role="dialog" aria-modal="true" aria-label="Files"><div class="dlg-hd"><span>Files</span><small class="fv-root" id="fv-root"></small><span class="sp"></span><button type="button" class="ib" data-act="close-overlay" data-force aria-label="Close">${ic('x', 16)}</button></div><div class="fv-bd"><div class="fv-side"><input id="fv-q" class="in" placeholder="Find a file" aria-label="Find a file" autocomplete="off" spellcheck="false"><div class="fv-list" id="fv-list"></div></div><div class="fv-main" id="fv-main"></div></div></div></div>`;

export function createFiles({ S, render, copy, instead = () => false }) {
  const ask = async (o, what, params) => {
    const q = new URLSearchParams({ session: o.session, ...params });
    try {
      const d = await fetch(`/api/files/${what}?${q}`).then((r) => r.json());
      if (d.root) o.root = d.root;
      return d;
    } catch { return { error: 'Channels isn’t answering, so that couldn’t be read.' }; }
  };
  const shown = (o) => S.overlay === o;
  const fill = (id, html) => {
    const el = document.getElementById(id);
    if (!el || el.html === html) return false;
    el.html = html;
    el.innerHTML = html;
    return true;
  };
  // Called after each draw of the page, while the dialog is up.
  function draw() {
    const o = S.overlay;
    if (o?.kind !== 'files') return;
    const q = document.getElementById('fv-q');
    if (q && !q.dataset.ready) { q.dataset.ready = '1'; q.value = o.q; q.disabled = Boolean(o.why); }
    fill('fv-root', esc(o.root ?? ''));
    fill('fv-list', listHtml(o));
    fill('fv-main', fileHtml(o));
    if (o.jump) {
      const sc = document.querySelector('#fv-main .fv-scroll');
      if (sc) { sc.scrollTop = o.line ? Math.max(0, (o.line - 1) * LINE - sc.clientHeight / 3) : 0; o.jump = false; }
    }
  }
  // What each session's folder held when last looked at: the dialog opens with it, and is brought up to date behind.
  const seen = new Map(); // session → { root, lists }
  async function loadDir(o, dir) {
    const d = await ask(o, 'list', { path: dir });
    o.lists.set(dir, d);
    if (!d.error) { const had = seen.get(o.session) ?? { root: '', lists: new Map() }; had.root = o.root; had.lists.set(dir, d); seen.set(o.session, had); }
    if (shown(o)) draw();
  }
  async function read(o, path, line = null) {
    const n = (o.reading = (o.reading ?? 0) + 1);
    o.file = { loading: true, path };
    o.line = line;
    draw();
    const d = await ask(o, 'read', { path });
    if (!shown(o) || o.reading !== n) return;
    // Not in the folder, yet a file the session sent you has that path or name: that is the one meant.
    if (d.error && instead(o.session, path)) return;
    if (d.folder) { o.file = null; if (d.path) { const parts = d.path.split('/'); for (let i = 1; i <= parts.length; i++) { const dir = parts.slice(0, i).join('/'); o.openDirs.add(dir); loadDir(o, dir); } } } else o.file = d.error ? { error: d.error } : d.choose ? { choose: d.choose, asked: path } : d;
    o.jump = true;
    draw();
  }
  // `session` is whose folder; `why` says, instead, that there is none to show.
  function open({ session = null, why = null, path = null, line = null }) {
    const had = session && !why ? seen.get(session) : null;
    const o = { kind: 'files', session, why, root: had?.root ?? '', q: '', found: null, lists: new Map(had?.lists ?? []), openDirs: new Set(), file: null, line: null, jump: false };
    S.overlay = o;
    render();
    if (why) return;
    loadDir(o, '');
    if (path) read(o, path, line); else document.getElementById('fv-q')?.focus();
  }
  let typed = null;
  document.addEventListener('input', (e) => {
    const o = S.overlay;
    if (e.target.id !== 'fv-q' || o?.kind !== 'files') return;
    o.q = e.target.value;
    o.found = null;
    draw();
    clearTimeout(typed);
    if (!o.q.trim()) return;
    typed = setTimeout(async () => {
      const q = o.q;
      const d = await ask(o, 'find', { q });
      if (shown(o) && o.q === q) { o.found = d; draw(); }
    }, 150);
  });
  document.addEventListener('keydown', (e) => {
    const o = S.overlay;
    if (e.key !== 'Enter' || e.target.id !== 'fv-q' || o?.kind !== 'files') return;
    e.preventDefault();
    if (o.found?.files?.length) read(o, o.found.files[0]);
  });
  const acts = {
    'fv-file': (el) => read(S.overlay, el.dataset.path),
    'fv-dir': (el) => {
      const o = S.overlay;
      const dir = el.dataset.path;
      if (o.openDirs.has(dir)) o.openDirs.delete(dir); else { o.openDirs.add(dir); loadDir(o, dir); }
      draw();
    },
    'fv-copy': () => copy(S.overlay.file.text, S.overlay.file.cut ? 'Copied the first 1 MB' : 'Copied'),
    'fv-source': () => { S.overlay.source = !S.overlay.source; draw(); },
    'fv-copy-path': () => copy(S.overlay.file.path),
  };
  return { open, draw, acts };
}
