// What a session wrote, as the page draws it: its markdown as safe HTML, cut into the bubbles a chat shows, with
// tasks, channels, files and web addresses made into links. Plain functions with no DOM, so the tests run them in Node.
import { highlight } from './highlight.js';

export const esc = (s) => `${s ?? ''}`.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const FENCE = /^\s*(`{3,}|~{3,})/;
// Whether `line` closes the fence `open` started: the same mark, at least as many, and nothing after.
const closes = (open, line) => { const m = /^\s*(`{3,}|~{3,})\s*$/.exec(line); return Boolean(m) && m[1][0] === open[0] && m[1].length >= open.length; };
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
// Four spaces or a tab in: code, where it doesn't carry on a paragraph or a list.
const INDENTED = /^( {4}|\t)/;
const indentOf = (line) => /^\s*/.exec(line)[0].replace(/\t/g, '    ').length;

// The blocks a message is made of, each its own bubble: paragraphs, and a list, table or code block whole. A
// line that ends with a colon stays with the block it introduces. A list stays one block through the blank lines
// between its items and the code inside them.
export function blocksOf(text) {
  const out = [];
  let cur = [];
  let fence = null;
  const lines = `${text ?? ''}`.replace(/\r/g, '').split('\n');
  const inList = () => cur.length > 0 && ITEM.test(cur[0]);
  const flush = () => { while (cur.length && !cur[cur.length - 1].trim()) cur.pop(); if (cur.length) out.push(cur.join('\n')); cur = []; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence) { cur.push(line); if (closes(fence, line)) { fence = null; if (!inList()) flush(); } continue; }
    if (FENCE.test(line)) { fence = FENCE.exec(line)[1]; cur.push(line); continue; }
    if (!line.trim()) {
      // A blank line ends the block, unless a list goes on after it (its next item, or more of this one).
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      if (inList() && j < lines.length && (ITEM.test(lines[j]) || indentOf(lines[j]) >= 2)) { cur.push(''); continue; }
      // Indented code goes on through its own blank lines.
      if (cur.length && INDENTED.test(cur[0]) && !inList() && j < lines.length && INDENTED.test(lines[j])) { cur.push(''); continue; }
      flush();
      continue;
    }
    if (inList() && !ITEM.test(line) && indentOf(line) < 2 && cur[cur.length - 1] === '') flush();
    cur.push(line);
  }
  flush();
  // Join a lead-in ("These change:") to the list, table or code it introduces.
  const joined = [];
  for (const b of out) {
    const prev = joined[joined.length - 1];
    // A rule on its own is drawn with what it sets apart, not as a bubble of its own.
    if (prev != null && RULE.test(prev)) joined[joined.length - 1] = `${prev}\n${b}`;
    else if (prev != null && /:\s*$/.test(prev) && !/\n/.test(prev) && /^(\s*([-*+]|\d+[.)])\s|\s*\||\s*```)/.test(b)) joined[joined.length - 1] = `${prev}\n${b}`;
    else joined.push(b);
  }
  return joined;
}

const SAFE_URL = /^(https?:\/\/|mailto:)/i;
// An address: no spaces, and brackets only in pairs (one level), so "(see https://x.y/z)" ends before the bracket.
const URL_BODY = '(?:[^\\s()<\\u0000]|\\([^\\s()<\\u0000]*\\))+';
const MD_LINK = new RegExp(`\\[([^\\]\\n]+)\\]\\((${URL_BODY})\\)`, 'g');
const MD_IMAGE = new RegExp(`!\\[([^\\]\\n]*)\\]\\((${URL_BODY})\\)`, 'g');
const BARE_URL = new RegExp(`(^|[\\s(]|&quot;|&#39;)(https?:\\/\\/${URL_BODY})`, 'g');
const TAIL = /^([\s\S]*?)((?:[.,;:!?]|&quot;|&#39;)*)$/;
const ext = (url, label) => `<a class="tl ext" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;

// A path a reply names ("src/cart.ts:12", "math.js#L3"): { path, line } when it is a file's, else null.
const EXTS = '(?:m?jsx?|cjs|tsx?|jsonc?|mdx?|txt|py|rb|go|rs|java|kts?|swift|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|fish|toml|ya?ml|xml|html?|css|scss|sass|less|sql|graphql|proto|tf|hcl|ini|cfg|conf|env|lock|csv|tsv|log|svg|png|jpe?g|gif|webp|vue|svelte|lua|exs?|erl|hs|scala|clj|dart|gradle|plist|diff|patch)';
const SEG = '[\\w@+.\\-\\[\\]]+';
const NAMED = 'Makefile|Dockerfile|LICENSE|\\.gitignore|\\.env(?:\\.\\w+)?';
const FILE = `(?:~\\/|\\.{1,2}\\/|\\/)?(?:${SEG}\\/)*(?:[\\w@+.\\-\\[\\]]*\\.${EXTS}|${NAMED})`;
const AT = '(?::(\\d+)(?:[:-]\\d+)*|#L(\\d+)(?:C\\d+)?(?:-L?\\d+)?)?';
const WHOLE_FILE = new RegExp(`^(${FILE})${AT}$`);
const IN_TEXT = new RegExp(`(^|[\\s(\\[*]|&quot;|&#39;)(${FILE})${AT}(?![\\w/\\\\-]|\\.\\w)`, 'g');
export function fileRef(text) {
  const m = WHOLE_FILE.exec(`${text ?? ''}`);
  return m ? { path: m[1], line: Number(m[2] ?? m[3]) || null } : null;
}
// A link, not a button: a button can't break across lines, which put a long path on a line of its own.
const fileLink = ({ path, line }, label) => `<a href="#" class="tl path" data-act="open-file" data-path="${path}"${line ? ` data-line="${line}"` : ''} title="Open ${path}">${label}</a>`;
// In running words, only what can't be a name like "Node.js": it has a folder in it, or a line, and isn't a site.
const inWords = (path, line) => (line != null || path.includes('/')) && !/^[\w-]+(\.[\w-]+)*\.(com|org|net|io|dev|ai|app)\//i.test(path);

// Inline markdown to HTML. `links` turns plain words into links (tasks, channels): it gets escaped text and
// answers HTML, and never sees what is inside code.
export function inline(text, links = (s) => s) {
  const held = [];
  const codes = new Map(); // a held piece of code → what it says
  const hold = (html) => { held.push(html); return `\u0000${held.length - 1}\u0000`; };
  const back = (x) => x.replace(/\u0000(\d+)\u0000/g, (_, n) => back(held[Number(n)] ?? ''));
  const code = (m, body) => { const mark = hold(`<code class="c">${body}</code>`); codes.set(held.length - 1, body); return mark; };
  let s = esc(`${text ?? ''}`.replace(/\u0000/g, ''));
  s = s.replace(/``\s?([^\n]+?)\s?``/g, code).replace(/`([^`\n]+)`/g, code);
  s = s.replace(/\\([\\`*_{}[\]()#+\-.!~|])/g, (m, ch) => hold(ch));
  // A picture: one of the session's own is drawn (the page gives it its address); one from the web is a link, so
  // nothing is fetched from elsewhere just by reading.
  s = s.replace(MD_IMAGE, (m, alt, url) => {
    if (SAFE_URL.test(url)) return hold(ext(url, back(alt) || 'picture'));
    const f = fileRef(url);
    return f && /\.(png|jpe?g|gif|webp)$/i.test(f.path) ? hold(fileLink(f, `<img class="mdimg" data-local-src="${f.path}" alt="${back(alt) || f.path}">`)) : m;
  });
  s = s.replace(MD_LINK, (m, label, url) => {
    if (SAFE_URL.test(url)) return hold(ext(url, back(label)));
    const f = fileRef(url);
    return f ? hold(fileLink(f, back(label))) : m;
  });
  // Code that is a file's name opens it (not inside another link, which was dealt with above).
  for (const [, n] of s.matchAll(/\u0000(\d+)\u0000/g)) {
    const f = codes.has(Number(n)) ? fileRef(codes.get(Number(n))) : null;
    if (f) held[Number(n)] = fileLink(f, held[Number(n)]);
  }
  s = s.replace(/\[\^([\w-]{1,24})\](?!:)/g, (m, id) => hold(`<sup class="fnref">${id}</sup>`));
  s = s.replace(/&lt;(https?:\/\/[^\s&\u0000]+)&gt;/g, (m, url) => hold(ext(url, url.replace(/^https?:\/\//, ''))));
  s = s.replace(BARE_URL, (m, pre, found) => { const [, url, tail] = TAIL.exec(found); return `${pre}${hold(ext(url, url.replace(/^https?:\/\//, '')))}${tail}`; });
  s = s.replace(/(^|[\s(])(www\.[\w-]+\.[^\s()<\u0000]*[^\s()<.,;:!?\u0000])/g, (m, pre, host) => `${pre}${hold(ext(`https://${host}`, host))}`);
  s = links(s, hold);
  s = s.replace(IN_TEXT, (m, pre, path, a, b) => {
    const line = a ?? b ?? null;
    return inWords(path, line) ? `${pre}${hold(fileLink({ path, line }, m.slice(pre.length)))}` : m;
  });
  s = s.replace(/\*\*\*(?=\S)([^*\n]*[^*\s]|[^*\s])\*\*\*/g, '<b><i>$1</i></b>')
    .replace(/\*\*(?=\S)([^*\n]*[^*\s]|[^*\s])\*\*/g, '<b>$1</b>')
    .replace(/(^|[^\w_])__(?=[^\s_])([^_\n]*[^_\s]|[^_\s])__(?![\w_])/g, '$1<b>$2</b>')
    .replace(/~~(?=\S)([^~\n]*[^~\s]|[^~\s])~~/g, '<s>$1</s>')
    .replace(/(^|[^\w*])\*(?=[^\s*])([^*\n]*[^*\s]|[^*\s])\*(?![\w*])/g, '$1<i>$2</i>')
    .replace(/(^|[^\w_])_(?=[^\s_])([^_\n]*[^_\s]|[^_\s])_(?![\w_])/g, '$1<i>$2</i>');
  return back(s);
}

// A table row's cells: split on the bars between them, never on one inside code or written "\|".
function cells(line) {
  const out = [];
  let cur = '';
  let code = false;
  const row = line.trim();
  for (let i = 0; i < row.length; i++) {
    const ch = row[i];
    if (ch === '\\' && row[i + 1] === '|') { cur += '|'; i++; continue; }
    if (ch === '`') code = !code;
    if (ch === '|' && !code) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  if (out.length && !out[0].trim()) out.shift();
  if (out.length && !out[out.length - 1].trim()) out.pop();
  return out.map((c) => c.trim());
}

// A fenced block that opens at lines[i]: its HTML and the line after it. Its own indent comes off every line.
// A block of code: what it is written in when the fence says, a button to copy it, and the code.
export const codeHtml = (code, lang = '') => `<div class="code"><div class="code-hd"><span>${esc(lang)}</span><button type="button" class="code-cp" data-act="code-copy">Copy</button></div><pre>${highlight(code, lang)}</pre></div>`;
function fenced(lines, i) {
  const pad = indentOf(lines[i]);
  const open = FENCE.exec(lines[i])[1];
  const lang = (/^\s*(?:`{3,}|~{3,})\s*([\w+#.-]{1,24})/.exec(lines[i])?.[1] ?? '').toLowerCase();
  const body = [];
  i++;
  while (i < lines.length && !closes(open, lines[i])) { const l = lines[i++]; body.push(indentOf(l) >= pad ? l.replace(/\t/g, '    ').slice(pad) : l.trimStart()); }
  return { html: codeHtml(body.join('\n'), lang), next: i + 1 };
}

// One item of a list; one written "[ ]" or "[x]" is drawn as a box, ticked or not.
function item(t, links) {
  const m = /^\[([ xX])\](?:\s+(.*))?$/.exec(t.text);
  if (!m) return `<li>${inline(t.text, links)}${t.more}</li>`;
  const done = m[1] !== ' ';
  return `<li class="check${done ? ' done' : ''}"><span class="cbx" role="checkbox" aria-checked="${done}" aria-disabled="true">${done ? '✓' : ''}</span>${inline(m[2] ?? '', links)}${t.more}</li>`;
}

// A list that opens at lines[i]: items at its indent, lists inside items, code inside items, and blank lines
// between items. A numbered list keeps the number it starts at.
function list(lines, i, links) {
  const base = indentOf(lines[i]);
  const first = ITEM.exec(lines[i]);
  const ordered = /\d/.test(first[2]);
  const from = ordered ? Number.parseInt(first[2], 10) : 1;
  const items = [];
  let wide = false;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      if (j < lines.length && ((ITEM.test(lines[j]) && indentOf(lines[j]) >= base) || indentOf(lines[j]) > base)) { i = j; continue; }
      break;
    }
    const pad = indentOf(line);
    const m = ITEM.exec(line);
    if (FENCE.test(line) && items.length) { const f = fenced(lines, i); items[items.length - 1].more += f.html; wide = true; i = f.next; continue; }
    if (m && pad >= base + 2 && items.length) { const inner = list(lines, i, links); items[items.length - 1].more += inner.html; wide = wide || inner.wide; i = inner.next; continue; }
    if (RULE.test(line)) break;
    if (m && pad < base) break;
    if (m) { items.push({ text: m[3], more: '' }); i++; continue; }
    if (pad > base && items.length) { items[items.length - 1].text += ` ${line.trim()}`; i++; continue; }
    break;
  }
  const tag = ordered ? 'ol' : 'ul';
  return { html: `<${tag}${ordered && from !== 1 && Number.isFinite(from) ? ` start="${from}"` : ''}>${items.map((t) => item(t, links)).join('')}</${tag}>`, next: i, wide };
}

// One block to HTML, and whether it wants a wide bubble (a table or code).
export function blockHtml(block, links) {
  const lines = block.split('\n');
  const html = [];
  let wide = false;
  let i = 0;
  const para = [];
  const flushPara = () => { if (para.length) html.push(`<p>${para.map((l) => inline(l, links)).join('<br>')}</p>`); para.length = 0; };
  while (i < lines.length) {
    const line = lines[i];
    if (FENCE.test(line)) {
      flushPara();
      const f = fenced(lines, i);
      html.push(f.html);
      i = f.next;
      wide = true;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? '') && (lines[i + 1] ?? '').includes('-')) {
      flushPara();
      const head = cells(line);
      const align = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? ' class="al-c"' : /-:$/.test(c) ? ' class="al-r"' : ''));
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      html.push(`<div class="tw"><table class="tbl"><thead><tr>${head.map((c, n) => `<th${align[n] ?? ''}>${inline(c, links)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, n) => `<td${align[n] ?? ''}>${inline(c, links)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      wide = true;
      continue;
    }
    if (para.length && /^\s{0,3}(=+|-{3,})\s*$/.test(line)) { const title = para.pop(); flushPara(); const tag = line.trim()[0] === '=' ? 'h3' : 'h4'; html.push(`<${tag}>${inline(title, links)}</${tag}>`); i++; continue; }
    if (RULE.test(line)) { flushPara(); html.push('<hr>'); i++; continue; }
    if (!para.length && INDENTED.test(line) && line.trim() && (i === 0 || !lines[i - 1].trim() || /^#{1,6}\s/.test(lines[i - 1]))) {
      const body = [];
      while (i < lines.length && (INDENTED.test(lines[i]) || !lines[i].trim())) body.push(lines[i++].replace(INDENTED, ''));
      while (body.length && !body[body.length - 1].trim()) body.pop();
      html.push(codeHtml(body.join('\n')));
      wide = true;
      continue;
    }
    if (ITEM.test(line)) {
      flushPara();
      const l = list(lines, i, links);
      html.push(l.html);
      wide = wide || l.wide;
      i = Math.max(l.next, i + 1);
      continue;
    }
    const h = /^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(line);
    if (h) { flushPara(); const tag = h[1].length === 1 ? 'h3' : h[1].length === 2 ? 'h4' : 'h5'; html.push(`<${tag}>${inline(h[2], links)}</${tag}>`); i++; continue; }
    if (/^\s{0,3}>/.test(line)) {
      flushPara();
      const said = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i])) said.push(lines[i++].replace(/^\s{0,3}> ?/, ''));
      // What is quoted is markdown too: lists, code and quotes within it. A plain line or two stays bare.
      const inner = blocksOf(said.join('\n')).map((x) => blockHtml(x, links));
      const one = inner.length === 1 ? /^<p>((?:(?!<\/?p>)[\s\S])*)<\/p>$/.exec(inner[0].html) : null;
      html.push(`<blockquote>${one ? one[1] : inner.map((x) => x.html).join('')}</blockquote>`);
      wide = wide || inner.some((x) => x.wide);
      continue;
    }
    const foot = /^\[\^([\w-]{1,24})\]:\s*(.*)$/.exec(line);
    if (foot) { flushPara(); html.push(`<p class="fn"><sup>${foot[1]}</sup> ${inline(foot[2], links)}</p>`); i++; continue; }
    if (line.trim()) para.push(line);
    i++;
  }
  flushPara();
  return { html: html.join(''), wide };
}

const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The links a message gets from what exists: `tasks` are { ref, name, live } (a task's id is `machine/session`;
// `live` is false for one resolved or replaced), and `channels` are names. Answers a function for inline() and
// the refs it linked, in `seen`.
//   - a task's id, with or without its name before it in quotes: the task's link
//   - a task's name in quotes, or bare when it is two words or more: the task's link (of two tasks with one
//     name, the live one, then the newer)
//   - #name of a channel that exists: the channel's link
export function linker({ tasks = [], channels = [], taskHtml, channelHtml }) {
  const seen = new Set();
  const byRef = new Map(tasks.map((t) => [t.ref.toLowerCase(), t]));
  const named = tasks.map((t, i) => ({ t, i })).filter(({ t }) => t.name && t.name.length >= 3)
    .sort((a, b) => (b.t.name.length - a.t.name.length) || (Number(b.t.live ?? true) - Number(a.t.live ?? true)) || (b.i - a.i)).map(({ t }) => t);
  const chans = new Map(channels.map((c) => [c.toLowerCase(), c]));
  const link = (s, hold) => {
    let out = s;
    // "name" (machine/id), `machine/id` alone, and Task "name" (machine/id). The name never crosses a quote.
    out = out.replace(/(?:(?:&quot;|“)((?:(?!&quot;)[^“”\n]){1,120}?)(?:&quot;|”)\s*)?\(?\b([\w.-]+\/(?:job:)?[0-9a-f]{8}-[0-9a-f-]{20,60})\)?/gi, (m, _name, ref) => {
      const t = byRef.get(ref.toLowerCase());
      if (!t) return m;
      seen.add(t.ref);
      return hold(taskHtml(t));
    });
    for (const t of named) {
      const n = reEsc(esc(t.name));
      const quoted = new RegExp(`(?:&quot;|“|<b>|\\*\\*)${n}(?:&quot;|”|</b>|\\*\\*)`, 'g');
      out = out.replace(quoted, () => { seen.add(t.ref); return hold(taskHtml(t)); });
      if (/\s/.test(t.name)) {
        const bare = new RegExp(`(^|[^\\w/-])${n}(?![\\w-])`, 'g');
        out = out.replace(bare, (m, pre) => { seen.add(t.ref); return `${pre}${hold(taskHtml(t))}`; });
      }
    }
    // A short id after the name ("the pick a word task (studio/e350c233)") is the terminal's way of pointing: the
    // link already does that, so the id goes when its task is linked on this line, and is the link when not.
    out = out.replace(/\s*\(?\b([\w.-]+\/[0-9a-f]{8})\b(?!-)\)?/gi, (m, short) => {
      const t = tasks.find((x) => x.ref.toLowerCase().startsWith(short.toLowerCase()));
      if (!t) return m;
      if (seen.has(t.ref)) return '';
      seen.add(t.ref);
      return ` ${hold(taskHtml(t))}`;
    });
    out = out.replace(/(^|[^\w&/])#([\w.-]{1,64})\b/g, (m, pre, name) => (chans.has(name.toLowerCase()) ? `${pre}${hold(channelHtml(chans.get(name.toLowerCase())))}` : m));
    return out;
  };
  return { link, seen };
}

// A message that opens with quoted lines ("> …") is a reply: the words it answers, and what was said to them.
export function quoted(text) {
  const m = /^((?:>[^\n]*\n)*>[^\n]*)(?:\n+([\s\S]*))?$/.exec(`${text ?? ''}`);
  if (!m) return { quote: '', text: `${text ?? ''}` };
  return { quote: m[1].split('\n').map((l) => l.replace(/^> ?/, '')).join(' ').trim(), text: (m[2] ?? '').trim() };
}
// Words as the quoted line a reply opens with.
export const quoteOf = (text) => `> ${`${text ?? ''}`.replace(/\s+/g, ' ').trim()}`;

// The options a held question offers, from the lines `channels read` gives ("   - alpha: Choose alpha.").
export function promptOptions(lines = []) {
  const out = [];
  let q = null;
  for (const line of lines) {
    const m = /^\s+-\s+(.+?)(?::\s+(.*))?$/.exec(line);
    if (m && q) q.options.push({ label: m[1].trim(), description: (m[2] ?? '').trim() });
    else if (line.trim()) { q = { question: line.replace(/^\d+\.\s*/, '').trim(), options: [] }; out.push(q); }
  }
  return out;
}

// How long something has been going: "42s", "5m 07s", "3h 05m", and in days once it is past one ("16d 14h").
export function running(iso, now = Date.now()) {
  const t = Date.parse(iso ?? '');
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  const two = (n) => String(n).padStart(2, '0');
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${two(s % 60)}s`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ${two(Math.floor((s % 3600) / 60))}m`;
  return `${Math.floor(s / 86_400)}d ${Math.floor((s % 86_400) / 3600)}h`;
}

// "2m", "3h", "4d": how long ago, in the fewest characters.
// A routine's schedule as the dialog's fields, and the fields as the command's words again.
const WEEK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export function scheduleParts(spec) {
  const parts = { kind: 'weekdays', time: '09:00', day: 'mon', minute: 0, cron: '' };
  const t = `${spec ?? ''}`.trim();
  let m;
  if (!t) return parts;
  if (t === 'manual') return { ...parts, kind: 'manual' };
  if ((m = /^(weekdays|daily) (\d\d:\d\d)$/.exec(t))) return { ...parts, kind: m[1], time: m[2] };
  if ((m = /^hourly :(\d\d)$/.exec(t))) return { ...parts, kind: 'hourly', minute: Number(m[1]) };
  if ((m = /^weekly ([a-z]{3}) (\d\d:\d\d)$/.exec(t)) && WEEK.includes(m[1])) return { ...parts, kind: 'weekly', day: m[1], time: m[2] };
  return { ...parts, kind: 'cron', cron: t.replace(/^cron /, '') };
}
export function scheduleSpec({ kind, time, day, minute, cron }) {
  if (kind === 'manual') return 'manual';
  if (kind === 'hourly') return `hourly :${`${Math.min(59, Math.max(0, Math.round(Number(minute) || 0)))}`.padStart(2, '0')}`;
  if (kind === 'cron') return `cron ${`${cron ?? ''}`.trim()}`;
  if (kind === 'weekly') return `weekly ${day} ${time || '09:00'}`;
  return `${kind} ${time || '09:00'}`;
}
// A routine's name from what was typed: lower case, with dashes for spaces.
export const routineSlug = (text) => `${text ?? ''}`.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9_-]/g, '').replace(/^[-_]+/, '').slice(0, 80);

export function age(iso, now = Date.now()) {
  const t = Date.parse(iso ?? '');
  if (!Number.isFinite(t)) return '';
  const min = Math.max(0, Math.round((now - t) / 60_000));
  if (min < 1) return 'now';
  if (min < 60) return `${min}m`;
  if (min < 48 * 60) return `${Math.round(min / 60)}h`;
  return `${Math.round(min / 1440)}d`;
}

// "Today 9:12 AM", "Yesterday 4:05 PM", "Nov 3, 2:10 PM".
export function dayLine(iso, now = new Date()) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86_400_000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

// A conversation the page holds (`had`: a run of its items to its end, as of `v`), with what the server says it
// gained since (`d`: items changed in place, items added at the end, the ids of items taken out, and the facts
// beside them when those changed). Null when `d` doesn't follow from what is held: the page then asks for a run.
export function gained(had, d) {
  if (!had || had.missing || had.epoch !== d.epoch || had.v < d.since) return null;
  const { items, added, gone, since, ...rest } = d;
  // Older news than what is held (a run asked for since): only where the conversation runs is taken from it.
  if (d.v < had.v) return { ...had, away: d.away, unreached: d.unreached, catching: d.catching };
  const list = gone.length ? had.items.filter((i) => !gone.includes(i.id)) : had.items.slice();
  if (items.length || added.length) {
    const at = new Map(list.map((i, n) => [i.id, n]));
    // A changed item this page doesn't hold is older than its run: it comes with the older items, if they are asked for.
    for (const it of items) { const n = at.get(it.id); if (n != null) list[n] = it; }
    for (const it of added) { const n = at.get(it.id); if (n != null) list[n] = it; else list.push(it); }
  }
  return { ...had, ...rest, items: list };
}

// What a list of channels has waiting on the person, each under a key that stays the same while it waits: a chat's
// held prompt, a task that needs them, a task with new replies. Each with the words and the place for a notification.
export function waitsOf(data, { chatPrompt, needs, refOf }) {
  const out = new Map();
  for (const c of data?.channels ?? []) {
    if (c.archived_at || c.everything) continue;
    const p = chatPrompt(c);
    if (p) out.set(`chat:${p.id}`, { title: `#${c.name} needs you`, body: `${p.lines?.[0] ?? 'The chat is waiting.'}`.slice(0, 160), to: { channel: c.name } });
    for (const t of c.tasks ?? []) {
      if (t.dismissed || t.superseded_by) continue;
      const ref = refOf(t);
      const to = { channel: c.name, pane: 'tasks', task: ref };
      if (needs(t)) out.set(`needs:${ref}`, { title: `${t.name || 'A task'} needs you`, body: `#${c.name}`, to });
      else if (t.unread) out.set(`new:${ref}`, { title: `${t.name || 'A task'} has new replies`, body: `#${c.name}`, to });
    }
  }
  return out;
}

// A step still under way, in the words for it: "Ran" was done, "Running" is being done.
const DOING = { Ran: 'Running', Read: 'Reading', Edited: 'Editing', Wrote: 'Writing', 'Searched for': 'Searching for', 'Searched the web for': 'Searching the web for', 'Asked a helper to': 'A helper is on:', 'Ran the workflow': 'Running the workflow', Published: 'Publishing', Used: 'Using', Asked: 'Asking', 'Looked for tools': 'Looking for tools', 'Checked on': 'Checking on', Stopped: 'Stopping', Watched: 'Watching', 'Sent a message to': 'Sending a message to' };
export const doingWords = (verb) => DOING[verb] ?? verb;

// A model's name as people say it: "claude-sonnet-5-5-20260101" is "Sonnet 5.5", and "opus" is "Opus".
export function modelName(id) {
  const s = `${id ?? ''}`.replace(/\[.*\]$/, '');
  const m = /^(?:[a-z]+\.)?(?:anthropic\.)?claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?!\d)/.exec(s);
  const word = (w) => w.charAt(0).toUpperCase() + w.slice(1);
  if (m) return `${word(m[1])} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
  return /^[a-z]+$/.test(s) && s !== 'inherit' ? word(s) : s === 'inherit' ? '' : s;
}
// How long something took: "8s", "2m 3s", "1h 12m".
export function took(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

// What is known of where a task stands, and from where. A task on this computer (or in the cloud) is known as it is.
// One on another computer is known as that computer last said: `down` while the list says the computer can't be
// reached (its standing is as of `heard`, the last time it answered for the task), `old` once that answer is older
// than `KNOWN.oldMs`. `here` is the computer that serves the page, `machines` what the list says of the others
// ({ name, connected }); a task's own `reach` (channels list) says it for the task.
export const KNOWN = { oldMs: 150_000 };
export function knownOf(t, { here = null, machines = [], now = Date.now() } = {}) {
  if (!t?.machine || !here || t.machine === here || t.machine === 'cloud') return { far: false, down: false, old: false, heard: null, machine: t?.machine ?? null };
  const m = (machines ?? []).find((x) => x?.name === t.machine);
  const connected = typeof t.reach?.connected === 'boolean' ? t.reach.connected : typeof m?.connected === 'boolean' ? m.connected : null;
  const heard = t.reach?.heard_at ?? null;
  const at = Date.parse(heard ?? '');
  return { far: true, machine: t.machine, down: connected === false, old: Number.isFinite(at) && now - at > KNOWN.oldMs, heard };
}
// "3m ago", "just now".
export function ago(iso, now = Date.now()) {
  const a = age(iso, now);
  return !a ? '' : a === 'now' ? 'just now' : `${a} ago`;
}
// How a task stands: its words, the class they are drawn in, its ring (icons.js `st`), and whether it counts as
// working now (`busy`). One whose computer can't be reached doesn't: it reads "Can’t reach mac2 · was working 3m ago",
// with a still ring. One whose computer's last word about it is old says so.
export function standOf(t, k = { far: false }, now = Date.now()) {
  if (t.dismissed) return { words: 'Resolved', cls: '', ring: 'd', busy: false };
  const asOf = k.far && k.old && k.heard ? ` · as of ${ago(k.heard, now)}` : '';
  if (t.standing === 'needs') return { words: `Needs you${asOf}`, cls: 'need-tx', ring: 'n', busy: false };
  if (t.standing === 'working') {
    if (k.down) return { words: `Can’t reach ${k.machine} · was working${k.heard ? ` ${ago(k.heard, now)}` : ''}`, cls: '', ring: 'a', busy: false, away: true };
    return { words: `Working${asOf}`, cls: 'acc-tx', ring: 'w', busy: true };
  }
  if (t.state === 'failed') return { words: `Stopped${asOf}`, cls: 'warn-tx', ring: 'f', busy: false };
  if (t.unread) return { words: `New replies${asOf}`, cls: 'acc-tx', ring: 'r', busy: false };
  if (t.standing === 'ready') return { words: `Ready for review${asOf}`, cls: 'ok-tx', ring: 'r', busy: false };
  return { words: `Idle${asOf}`, cls: '', ring: 'r', busy: false };
}
