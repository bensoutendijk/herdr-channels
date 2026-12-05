// Files as things to look at and take: the cards of what a session sent you, the list of what it has handed over, and
// a preview of one file (markdown as a page, CSV as a table, text with colours; a PDF in the browser's own viewer),
// with a download. Also for a file still waiting in the message box.
import { ic } from './icons.js';
import { withKeys } from './keys.js';
import { highlight, langOfFile } from './highlight.js';
import { blockHtml, blocksOf, esc } from './text.js';

export const PREVIEW = { text: 1024 * 1024, fetch: 20 * 1024 * 1024, rows: 500, cols: 50 };
const extOf = (name) => /\.([^./]+)$/.exec(`${name ?? ''}`)?.[1].toLowerCase() ?? '';
export const sizeOf = (n) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
export const isRich = (name) => ['md', 'markdown', 'csv', 'tsv'].includes(extOf(name));
export const sentUrl = (session, use, n) => `/api/sent?session=${encodeURIComponent(session)}&use=${encodeURIComponent(use)}&n=${n}`;

// The file sent to you that a path named in a reply means: the one at that path, else (a bare name) the latest so named.
export function sentFor(made, path) {
  const sent = (made ?? []).filter((m) => m.t === 'file').reverse();
  return sent.find((m) => m.path === path) ?? (`${path}`.includes('/') ? null : sent.find((m) => m.name === path)) ?? null;
}

// Comma (or tab) separated text as rows of cells, quotes and all.
export function parseTable(text, sep = ',') {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const s = `${text ?? ''}`;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"' && !cell) quoted = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// A file's text as it is meant to be read: markdown drawn, a table as a table; else (or with `source`) as written.
export function richHtml(name, text, { source = false } = {}) {
  const ext = extOf(name);
  if (!source && (ext === 'md' || ext === 'markdown')) return `<div class="pv-md bub">${blocksOf(text).map((b) => blockHtml(b, (s) => s).html).join('')}</div>`;
  if (!source && (ext === 'csv' || ext === 'tsv')) {
    const [head = [], ...rows] = parseTable(text, ext === 'tsv' ? '\t' : ',');
    const cut = (r) => r.slice(0, PREVIEW.cols);
    return `<div class="pv-table"><table><thead><tr>${cut(head).map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.slice(0, PREVIEW.rows).map((r) => `<tr>${cut(r).map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>${rows.length > PREVIEW.rows || head.length > PREVIEW.cols ? '<div class="fv-note">Only part of the table is shown. Download it for the whole.</div>' : ''}</div>`;
  }
  return `<pre class="pv-text">${highlight(text, langOfFile(name))}</pre>`;
}

const badge = (name) => esc((extOf(name) || 'file').slice(0, 4).toUpperCase());
// One file as a card: it opens, and the arrow beside it downloads.
export function fileCard({ name, url, size = null }) {
  return `<span class="fcard"><button type="button" class="fc-open" data-act="preview" data-url="${esc(url)}" data-name="${esc(name)}" data-size="${size ?? ''}" aria-label="Open ${esc(name)}" title="Open ${esc(name)}"><span class="fx">${badge(name)}</span><span class="fn"><b>${esc(name)}</b>${size == null ? '' : `<small>${sizeOf(size)}</small>`}</span></button><a class="ib sm" href="${esc(url)}" download="${esc(name)}" aria-label="Download ${esc(name)}" title="Download">${ic('dl', 16)}</a></span>`;
}

// What a session sent you: its words about it, the pictures large enough to read, the rest as cards.
export function sentHtml(session, it) {
  const files = (it.files ?? []).map((f, n) => ({ ...f, url: sentUrl(session, it.use, n) }));
  const pics = files.filter((f) => f.kind === 'image');
  const rest = files.filter((f) => f.kind !== 'image');
  return `${it.caption ? `<div class="sent-cap">${esc(it.caption)}</div>` : ''}${pics.length ? `<div class="thumbs left sent-pics">${pics.map((f) => `<button type="button" class="thumb" data-act="zoom" data-url="${esc(f.url)}" data-name="${esc(f.name)}" aria-label="Open ${esc(f.name)}" title="${esc(f.name)}"><img src="${esc(f.url)}" alt="${esc(f.name)} (can’t be shown: the file is gone)" loading="lazy"></button>`).join('')}</div>` : ''}${rest.length ? `<div class="fcards">${rest.map(fileCard).join('')}</div>` : ''}`;
}

// Everything the session has handed over, newest first: files it sent and pages it published.
export function outputsHtml(session, made = []) {
  const row = (o) => {
    if (o.t === 'page') return `<div class="out-row"><a class="fc-open" href="${esc(o.url)}" target="_blank" rel="noopener noreferrer"><span class="fx">${ic('pages', 16)}</span><span class="fn"><b>${esc(o.title || 'Untitled page')}</b><small>Page</small></span></a></div>`;
    return `<div class="out-row">${fileCard({ name: o.name, size: o.size, url: sentUrl(session, o.use, o.n) })}</div>`;
  };
  return `<div class="scrim" data-act="close-overlay"><div class="dlg outs" role="dialog" aria-modal="true" aria-label="Files and pages"><div class="dlg-hd"><span style="flex:1">Files and pages</span><button type="button" class="ib sm" data-act="close-overlay" data-force aria-label="Close" title="${withKeys('Close', 'esc')}">${ic('x', 16)}</button></div><div class="dlg-bd">${[...made].reverse().map(row).join('') || '<span class="help">No files or pages from this conversation yet.</span>'}</div></div></div>`;
}

export function previewHtml(o) {
  const body = o.loading ? '<div class="fv-none">Opening…</div>' : o.error ? `<div class="fv-none">${esc(o.error)}</div>` : !o.text ? '<div class="fv-none">The file is empty.</div>' : `${o.cut ? '<div class="fv-note">Only the first 1 MB is shown.</div>' : ''}${richHtml(o.name, o.text, o)}`;
  const toggle = o.text && isRich(o.name) ? `<button type="button" class="code-cp" data-act="pv-source">${o.source ? 'Rendered' : 'Source'}</button>` : '';
  return `<div class="scrim" data-act="close-overlay"><div class="dlg pv" role="dialog" aria-modal="true" aria-label="${esc(o.name)}"><div class="dlg-hd"><span class="pv-name" title="${esc(o.name)}">${esc(o.name)}</span><small class="mut">${sizeOf(o.size)}</small><span class="sp"></span>${toggle}${o.text ? '<button type="button" class="code-cp" data-act="pv-copy">Copy contents</button>' : ''}${o.href ? `<a class="code-cp" href="${esc(o.href)}" download="${esc(o.name)}">Download</a>` : ''}<button type="button" class="ib sm" data-act="close-overlay" data-force aria-label="Close" title="${withKeys('Close', 'esc')}">${ic('x', 16)}</button></div><div class="pv-bd">${body}</div></div></div>`;
}

export function createPreview({ S, render, copy, picture }) {
  const withView = (url) => `${url}${url.includes('?') ? '&' : '?'}view=1`;
  // `blob` is a file still in this page (waiting in the message box); otherwise `url` is where the server has it.
  async function open({ name, url = null, blob = null, size = null, image = false }) {
    const ext = extOf(name);
    const local = blob ? URL.createObjectURL(ext === 'pdf' ? new Blob([blob], { type: 'application/pdf' }) : blob) : null;
    if (image || ['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext)) return picture({ name, url: url ?? local });
    if (ext === 'pdf') { window.open(url ? withView(url) : local, '_blank', 'noopener'); return undefined; }
    const o = { kind: 'preview', name, size: size ?? blob?.size ?? null, href: url ?? local, loading: true, text: '', error: null, source: false, cut: false };
    S.overlay = o;
    render();
    try {
      let data = blob;
      if (!data) {
        if (o.size > PREVIEW.fetch) throw new Error('Too big to show here. Download it to read it.');
        const r = await fetch(url);
        if (!r.ok) { o.href = null; throw new Error((await r.json().catch(() => ({}))).error ?? 'That file couldn’t be read.'); }
        data = await r.blob();
      }
      o.size = data.size;
      const text = await data.slice(0, PREVIEW.text).text();
      if (text.slice(0, 8000).includes('\u0000')) o.error = 'This file isn’t text, so it isn’t shown here. Download it to open it.';
      else { o.text = text; o.cut = data.size > PREVIEW.text; }
    } catch (err) {
      o.error = err instanceof TypeError ? 'Channels didn’t answer, so that couldn’t be read. Try again.' : err.message;
    }
    o.loading = false;
    if (S.overlay === o) render();
    return undefined;
  }
  const acts = {
    preview: (el) => open({ name: el.dataset.name, url: el.dataset.url, size: Number(el.dataset.size) || null }),
    'pv-source': () => { if (S.overlay?.kind === 'preview') { S.overlay.source = !S.overlay.source; render(); } },
    'pv-copy': () => copy(S.overlay.text, S.overlay.cut ? 'Copied the first 1 MB' : 'Copied'),
  };
  return { open, acts };
}
