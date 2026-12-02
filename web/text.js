// What a session wrote, as the page draws it: its markdown as safe HTML, cut into the bubbles a chat shows, with
// tasks, channels and web addresses made into links. Plain functions with no DOM, so the tests run them in Node.

export const esc = (s) => `${s ?? ''}`.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// The blocks a message is made of, each its own bubble: paragraphs, and a list, table or code block whole. A
// line that ends with a colon stays with the block it introduces.
export function blocksOf(text) {
  const out = [];
  let cur = [];
  let fence = false;
  const flush = () => { if (cur.length) out.push(cur.join('\n')); cur = []; };
  for (const line of `${text ?? ''}`.replace(/\r/g, '').split('\n')) {
    if (/^\s*```/.test(line)) { fence = !fence; cur.push(line); if (!fence) flush(); continue; }
    if (fence) { cur.push(line); continue; }
    if (!line.trim()) { flush(); continue; }
    cur.push(line);
  }
  flush();
  // Join a lead-in ("These change:") to the list, table or code it introduces.
  const joined = [];
  for (const b of out) {
    const prev = joined[joined.length - 1];
    if (prev != null && /:\s*$/.test(prev) && !/\n/.test(prev) && /^(\s*([-*+]|\d+[.)])\s|\s*\||\s*```)/.test(b)) joined[joined.length - 1] = `${prev}\n${b}`;
    else joined.push(b);
  }
  return joined;
}

const SAFE_URL = /^(https?:\/\/|mailto:)/i;

// Inline markdown to HTML. `links` turns plain words into links first (tasks, channels): it gets escaped text and
// answers HTML, and is never run inside code.
export function inline(text, links = (s) => s) {
  const parts = `${text ?? ''}`.split(/(`[^`\n]+`)/g);
  return parts.map((part, i) => {
    if (i % 2) return `<code class="c">${esc(part.slice(1, -1))}</code>`;
    let s = esc(part);
    const held = [];
    const hold = (html) => { held.push(html); return `\u0000${held.length - 1}\u0000`; };
    s = s.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (m, label, url) => (SAFE_URL.test(url) ? hold(`<a class="tl ext" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`) : m));
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:!?])/g, (m, pre, url) => `${pre}${hold(`<a class="tl ext" href="${url}" target="_blank" rel="noopener noreferrer">${url.replace(/^https?:\/\//, '')}</a>`)}`);
    s = links(s, hold);
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/(^|[^\w*])\*([^*\n]+)\*(?!\w)/g, '$1<i>$2</i>').replace(/(^|[^\w_])_([^_\n]+)_(?!\w)/g, '$1<i>$2</i>');
    return s.replace(/\u0000(\d+)\u0000/g, (_, n) => held[Number(n)]);
  }).join('');
}

const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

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
    if (/^\s*```/.test(line)) {
      flushPara();
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      html.push(`<pre>${esc(body.join('\n'))}</pre>`);
      wide = true;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? '') && (lines[i + 1] ?? '').includes('-')) {
      flushPara();
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      html.push(`<div class="tw"><table class="tbl"><thead><tr>${head.map((c) => `<th>${inline(c, links)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c, links)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      wide = true;
      continue;
    }
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      flushPara();
      const ordered = /\d/.test(item[2]);
      const items = [];
      while (i < lines.length) {
        const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (m) items.push(m[3]);
        else if (/^\s{2,}\S/.test(lines[i]) && items.length) items[items.length - 1] += ` ${lines[i].trim()}`;
        else break;
        i++;
      }
      html.push(`<${ordered ? 'ol' : 'ul'}>${items.map((t) => `<li>${inline(t, links)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    if (h) { flushPara(); html.push(`<h4>${inline(h[1], links)}</h4>`); i++; continue; }
    const q = /^>\s?(.*)$/.exec(line);
    if (q) { flushPara(); html.push(`<blockquote>${inline(q[1], links)}</blockquote>`); i++; continue; }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { flushPara(); i++; continue; }
    para.push(line);
    i++;
  }
  flushPara();
  return { html: html.join(''), wide };
}

const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The links a message gets from what exists: `tasks` are { ref, name } (a task's id is `machine/session`), and
// `channels` are names. Answers a function for inline() and the refs it linked, in `seen`.
//   - a task's id, with or without its name before it in quotes: the task's link
//   - a task's name in quotes, or bare when it is two words or more: the task's link
//   - #name of a channel that exists: the channel's link
export function linker({ tasks = [], channels = [], taskHtml, channelHtml }) {
  const seen = new Set();
  const byRef = new Map(tasks.map((t) => [t.ref.toLowerCase(), t]));
  const named = tasks.filter((t) => t.name && t.name.length >= 3).sort((a, b) => b.name.length - a.name.length);
  const chans = new Set(channels.map((c) => c.toLowerCase()));
  const link = (s, hold) => {
    let out = s;
    // "name" (machine/id), `machine/id` alone, and Task "name" (machine/id)
    out = out.replace(/(?:(?:&quot;|“)([^”\n]{1,120}?)(?:&quot;|”)\s*)?\(?\b([\w.-]+\/(?:job:)?[0-9a-f]{8}-[0-9a-f-]{20,60})\)?/gi, (m, _name, ref) => {
      const t = byRef.get(ref.toLowerCase());
      if (!t) return m;
      seen.add(t.ref);
      return hold(taskHtml(t));
    });
    // A short id after the name ("the pick a word task (studio/e350c233)") is the terminal's way of pointing: the
    // link already does that, so the id goes, or becomes the link when the name wasn't there.
    out = out.replace(/\s*\(?\b([\w.-]+\/[0-9a-f]{8})\b(?!-)\)?/gi, (m, short) => {
      const t = tasks.find((x) => x.ref.toLowerCase().startsWith(short.toLowerCase()));
      if (!t) return m;
      if (seen.has(t.ref) || named.some((n) => n.ref === t.ref && s.includes(esc(n.name)))) return '';
      seen.add(t.ref);
      return ` ${hold(taskHtml(t))}`;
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
    out = out.replace(/(^|[^\w&/])#([\w.-]{1,64})\b/g, (m, pre, name) => (chans.has(name.toLowerCase()) ? `${pre}${hold(channelHtml(name))}` : m));
    return out;
  };
  return { link, seen };
}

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

// "2m", "3h", "4d": how long ago, in the fewest characters.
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
