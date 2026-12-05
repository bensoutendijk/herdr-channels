// A reply while it is being written, and the line that says what a turn is doing. Plain functions (the tests run
// them in Node) and a pacer that shows words evenly, though they arrive in bursts.
import { esc } from './text.js';

const FENCE = /^\s*(`{3,}|~{3,})/;
const SEPARATOR = /^\s*\|?[\s:|-]*-[\s:|-]*\|\s*$/;

// Markdown cut off mid-way, as it should look so far: a mark still open is closed, and what can't be drawn yet (a
// table's first line, a half-typed link address, a lone "#") waits instead of showing as its raw characters.
export function tidyPartial(text) {
  const lines = `${text ?? ''}`.split('\n');
  let fence = null;
  let opened = -1;
  for (const [i, l] of lines.entries()) {
    const m = FENCE.exec(l);
    if (!m) continue;
    if (!fence) { fence = m[1]; opened = i; } else if (m[1][0] === fence[0] && m[1].length >= fence.length && l.trim() === m[1]) fence = null;
  }
  // A block of code shows once its first line (and the language it names) is whole.
  if (fence && opened === lines.length - 1) return lines.slice(0, -1).join('\n');
  if (fence) return lines.join('\n');
  // A table: nothing until the line under its head is there, then a row at a time.
  let from = lines.length;
  while (from > 0 && /^\s*\|/.test(lines[from - 1])) from--;
  if (from < lines.length) {
    const table = lines.slice(from);
    if (table.length < 2 || !SEPARATOR.test(table[1])) return lines.slice(0, from).join('\n');
    // A row only begun ("|") waits; one cut mid-cell is closed.
    if (table.length > 2 && /^\s*\|\s*$/.test(table.at(-1))) lines.pop();
    else if (table.length > 2 && !/\|\s*$/.test(table.at(-1))) lines[lines.length - 1] = `${table.at(-1)} |`;
    return lines.join('\n');
  }
  let last = lines.pop() ?? '';
  if (/^\s*(#{1,6}|[-*+>]|\d+[.)]|`{1,3}|~{1,3})\s*$/.test(last)) last = '';
  // A picture shows when its address is whole (it stands on its own, so its words first would jump); a link's
  // words show at once.
  last = last.replace(/!\[[^\]\n]*(?:\]\([^)\n]*)?$/, '').replace(/\[([^\]\n]*)\]\([^)\n]*$/, '$1');
  // A backtick or ** with no partner yet.
  if ((last.match(/`/g)?.length ?? 0) % 2) last = last.endsWith('`') ? last.slice(0, -1) : `${last}\``;
  const code = last.replace(/`[^`]*`/g, '');
  if ((code.match(/\*\*/g)?.length ?? 0) % 2) last = last.endsWith('**') ? last.slice(0, -2) : `${last}**`;
  return [...lines, last].join('\n');
}

// How far to show next: a share of what is waiting, so a burst plays out over a few frames and never falls behind.
export const advance = (shown, length) => Math.min(length, shown + Math.max(2, Math.ceil((length - shown) * 0.08)));

// `draw(key)` is called as more of `key`'s words come to be shown; `text(key)` is how much that is.
export function createPacer({ draw, frame = (f) => requestAnimationFrame(f), still = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false }) {
  const all = new Map(); // key → { text, shown }
  let going = false;
  const step = () => {
    let more = false;
    for (const [key, at] of all) {
      if (at.shown >= at.text.length) continue;
      at.shown = advance(at.shown, at.text.length);
      draw(key);
      more ||= at.shown < at.text.length;
    }
    if (more) frame(step); else going = false;
  };
  return {
    set(key, text) {
      if (!text) { all.delete(key); return; }
      const had = all.get(key);
      // A page that opens mid-reply shows what there is; a new message starts from its first word.
      const shown = still() ? text.length : !had ? (text.length > 300 ? text.length : 0) : text.startsWith(had.text.slice(0, had.shown)) ? had.shown : 0;
      all.set(key, { text, shown });
      if (!going && shown < text.length) { going = true; frame(step); }
    },
    text: (key) => { const at = all.get(key); return at ? at.text.slice(0, at.shown) : ''; },
    full: (key) => all.get(key)?.text ?? '',
  };
}

export const tokenWords = (n) => (!n ? '' : n === 1 ? '1 token' : n < 1000 ? `${n} tokens` : `${(n / 1000).toFixed(1)}K tokens`);
export const phaseWords = (phase) => ({ thinking: 'Thinking', writing: 'Writing', compacting: 'Compacting the conversation' })[phase] ?? 'Working';

// The line under a turn with no call to name: what it is doing, for how long, how much it has written; and, while it
// thinks, the thinking so far, folded.
export function turnLine({ sid, spin, clock, at = null, open = false, chevron = '' }) {
  const thought = at?.phase === 'thinking' ? at.thought ?? '' : '';
  const words = `${spin}<span data-phase>${phaseWords(at?.phase)}</span>${clock}<span class="e" data-tokens>${at?.tokens ? `· ${tokenWords(at.tokens)}` : ''}</span>`;
  if (!thought) return `<div class="live" data-live="${esc(sid)}">${words}</div>`;
  const line = `<button type="button" class="live think" data-live="${esc(sid)}" data-act="think" data-sid="${esc(sid)}" aria-expanded="${open}">${words}${chevron}</button>`;
  return open ? `<div class="thinking">${line}<div class="thought-now" data-tail data-thought="${esc(sid)}">${esc(thought)}</div></div>` : line;
}
