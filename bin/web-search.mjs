// Finding words inside conversations: every channel's chat and every task whose transcript is on this computer (or
// has been read here from another). What is searched is what was said, by the person or by the session, not what
// tools printed.
import { closeSync, openSync, readSync, statSync } from 'node:fs';

export const SEARCH = { bytes: 8 * 1024 * 1024, hits: 30, before: 40, after: 90, kept: 600 };
const SAID = new Set(['me', 'ai', 'relay', 'peer']);

// The end of a long transcript, in whole lines.
function readEnd(file, size) {
  const cut = size > SEARCH.bytes;
  const buf = Buffer.alloc(cut ? SEARCH.bytes : size);
  const fd = openSync(file, 'r');
  try {
    const text = buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, cut ? size - SEARCH.bytes : 0));
    return cut ? text.slice(text.indexOf('\n') + 1) : text;
  } finally { closeSync(fd); }
}

// The words around a hit, on one line: [before, the word, after].
export function snippet(text, word) {
  const flat = text.replace(/\s+/g, ' ').trim();
  const at = flat.toLowerCase().indexOf(word.toLowerCase());
  if (at < 0) return [flat.slice(0, SEARCH.after), '', ''];
  const from = Math.max(0, at - SEARCH.before);
  const end = at + word.length;
  return [`${from ? '…' : ''}${flat.slice(from, at)}`, flat.slice(at, end), `${flat.slice(end, end + SEARCH.after)}${end + SEARCH.after < flat.length ? '…' : ''}`];
}

// `parse(text)` answers a conversation's items (parseThread). What a file said is kept until the file changes.
export function createSearch({ parse }) {
  const kept = new Map(); // file → { mark, said: [{ id, at, who, text }] }
  function saidIn(file) {
    let st;
    try { st = statSync(file); } catch { return []; }
    const mark = `${st.size}:${st.mtimeMs}`;
    const had = kept.get(file);
    if (had?.mark === mark) return had.said;
    let said = [];
    try { said = parse(readEnd(file, st.size)).items.filter((i) => SAID.has(i.t) && i.text).map((i) => ({ id: i.id, at: i.at, who: i.t === 'ai' ? 'ai' : 'me', text: `${i.text}` })); } catch { /* unreadable: nothing in it is found */ }
    kept.delete(file);
    kept.set(file, { mark, said });
    if (kept.size > SEARCH.kept) kept.delete(kept.keys().next().value);
    return said;
  }
  // `places` are { file, …whatever says where it is }. Every word must be in one message. The newest hit of each
  // conversation, newest first.
  function find(q, places) {
    const words = `${q ?? ''}`.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    if (!words.length) return [];
    const out = [];
    for (const { file, ...where } of places) {
      const said = saidIn(file);
      for (let i = said.length - 1; i >= 0; i--) {
        const low = said[i].text.toLowerCase();
        if (!words.every((w) => low.includes(w))) continue;
        out.push({ ...where, id: said[i].id, at: said[i].at, who: said[i].who, snippet: snippet(said[i].text, words[0]) });
        break;
      }
    }
    return out.sort((a, b) => `${b.at ?? ''}`.localeCompare(`${a.at ?? ''}`)).slice(0, SEARCH.hits);
  }
  return { find };
}
