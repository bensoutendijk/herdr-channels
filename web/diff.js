// A change to a file, as the page draws it: numbered lines, only the changed ones marked, and how many were added
// and taken out. A hunk is Claude Code's own shape (its tool results' `structuredPatch`):
//   { oldStart, newStart, lines: [' kept', '-taken out', '+put in'] }
// `oldStart` null means the place in the file isn't known (an edit not made yet), and no numbers are shown.
// Plain functions with no DOM, so the tests run them in Node.
import { highlightLines, langOfFile } from './highlight.js';
import { ic } from './icons.js';
import { esc } from './text.js';

const CELLS = 4_000_000; // beyond this many pairs of lines, a change is shown as all out, all in
const linesOf = (text) => { const s = `${text ?? ''}`.replace(/\r\n/g, '\n'); return s ? s.replace(/\n$/, '').split('\n') : []; };

// Two texts, line by line: each line kept (' '), taken out ('-') or put in ('+').
export function diffLines(before, after) {
  const a = linesOf(before);
  const b = linesOf(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const mid = [];
  if (x.length * y.length > CELLS) mid.push(...x.map((l) => `-${l}`), ...y.map((l) => `+${l}`));
  else {
    // The longest run of lines both keep, from the end back.
    const w = y.length + 1;
    const keep = new Uint32Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) keep[i * w + j] = x[i] === y[j] ? keep[(i + 1) * w + j + 1] + 1 : Math.max(keep[(i + 1) * w + j], keep[i * w + j + 1]);
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { mid.push(` ${x[i]}`); i++; j++; } else if (i < x.length && (j >= y.length || keep[(i + 1) * w + j] >= keep[i * w + j + 1])) mid.push(`-${x[i++]}`); else mid.push(`+${y[j++]}`);
    }
  }
  return [...a.slice(0, head).map((l) => ` ${l}`), ...mid, ...a.slice(a.length - tail).map((l) => ` ${l}`)];
}

// The changed lines of two texts with `around` kept lines either side, as hunks. With `placed`, the texts are whole
// files, so the hunks are numbered; without it (a piece of a file, as an edit names it) they are not.
export function hunksOf(before, after, { around = 3, placed = false } = {}) {
  const lines = diffLines(before, after);
  const shown = new Array(lines.length).fill(false);
  lines.forEach((l, i) => { if (l[0] !== ' ') for (let k = Math.max(0, i - around); k <= Math.min(lines.length - 1, i + around); k++) shown[k] = true; });
  const out = [];
  let oldAt = 1;
  let newAt = 1;
  let cur = null;
  lines.forEach((l, i) => {
    if (shown[i]) { if (!cur) { cur = { oldStart: placed ? oldAt : null, newStart: placed ? newAt : null, lines: [] }; out.push(cur); } cur.lines.push(l); } else cur = null;
    if (l[0] !== '+') oldAt++;
    if (l[0] !== '-') newAt++;
  });
  return out;
}

export function countOf(hunks) {
  let add = 0;
  let del = 0;
  for (const h of hunks ?? []) for (const l of h.lines) { if (l[0] === '+') add++; else if (l[0] === '-') del++; }
  return { add, del };
}

export const countHtml = ({ add = 0, del = 0 } = {}) => `<span class="pm"><span class="add">+${add}</span> <span class="del">−${del}</span></span>`;

// The hunks drawn: one row a line, with its number (a line taken out has its old one), its mark and its text.
// With the file's name, the code is in its language's colours: the old side and the new are each read as a whole, so a
// comment or string over several lines keeps its colour.
function colours(lines, lang) {
  const side = (skip) => {
    const own = lines.map((l, i) => [l, i]).filter(([l]) => l[0] !== skip && l[0] !== '\\');
    const out = highlightLines(own.map(([l]) => l.slice(1)).join('\n'), lang);
    return new Map(own.map(([, i], n) => [i, out[n]]));
  };
  const before = side('+');
  const after = side('-');
  return lines.map((l, i) => (l[0] === '-' ? before.get(i) : after.get(i)));
}

export function diffHtml(hunks, { max = 1500, file = '' } = {}) {
  const lang = file ? langOfFile(file) : '';
  const rows = [];
  let left = max;
  let over = 0;
  (hunks ?? []).forEach((h, n) => {
    const numbered = Number.isFinite(h.newStart) && Number.isFinite(h.oldStart);
    let o = h.oldStart;
    let w = h.newStart;
    if (n && left > 0) rows.push(`<span class="dl gap" aria-label="Lines not shown">${ic('more', 14)}</span>`);
    const painted = lang && left > 0 ? colours(h.lines, lang) : null;
    for (const [at, l] of h.lines.entries()) {
      const mark = l[0] === '+' || l[0] === '-' ? l[0] : l[0] === '\\' ? '\\' : ' ';
      if (mark === '\\') continue; // "No newline at end of file"
      const no = mark === '-' ? o : w;
      if (mark !== '+') o++;
      if (mark !== '-') w++;
      if (left <= 0) { over++; continue; }
      left--;
      rows.push(`<span class="dl${mark === '+' ? ' add' : mark === '-' ? ' del' : ''}">${numbered ? `<i class="no">${no}</i>` : ''}<i class="mk">${mark === ' ' ? ' ' : mark === '-' ? '−' : '+'}</i><span class="tx">${(painted ? painted[at] : esc(l.slice(1))) || ' '}</span></span>`);
    }
  });
  if (over) rows.push(`<span class="dl gap">${over} more line${over === 1 ? '' : 's'} not shown</span>`);
  return rows.length ? `<div class="dif">${rows.join('')}</div>` : '';
}

// The edits a conversation made, as one entry a file, in the order first touched: { file, hunks, add, del }.
export function byFile(edits) {
  const all = new Map();
  for (const e of edits ?? []) {
    const f = all.get(e.file) ?? { file: e.file, hunks: [], add: 0, del: 0, times: 0 };
    f.hunks.push(...(e.hunks ?? []));
    f.add += e.add ?? 0;
    f.del += e.del ?? 0;
    f.times++;
    all.set(e.file, f);
  }
  return [...all.values()];
}
