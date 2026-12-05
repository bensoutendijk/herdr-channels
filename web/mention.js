// The list that follows an "@" in a message box: files, folders and agents (the server's /api/mention). What it
// reads of the box and what a pick writes there; web/app.js holds the state and the keys.
import { ic } from './icons.js';
import { keys } from './keys.js';
import { esc } from './text.js';

// The "@word" the cursor is at the end of: { start, q }, or null. Not one inside a word, as in an address.
export function mentionAt(value, caret) {
  const m = /(^|\s)@("[^"\n]*|[^\s@"]*)$/.exec(value.slice(0, caret));
  return m ? { start: m.index + m[1].length, q: m[2].replace(/^"/, '') } : null;
}

// The box with the pick written in: a folder stays open for what is in it, anything else is followed by a space.
export function mentionPut(value, caret, start, item) {
  const open = item.kind === 'dir';
  // A quoted folder keeps its quote open.
  const words = open ? item.insert.replace(/"$/, '') : `${item.insert} `;
  const rest = value.slice(caret).replace(open ? /^$/ : /^ /, '');
  return { value: `${value.slice(0, start)}${words}${rest}`, caret: start + words.length };
}

const ICONS = { dir: 'right', file: 'file', agent: 'chat' };

export function mentionHtml(m) {
  if (!m) return '';
  const pop = (inner) => `<div class="pop slash mention" role="listbox" aria-label="Files, folders and agents">${inner}</div>`;
  if (m.error) return pop(`<div class="pop-note">${esc(m.error)}</div>`);
  if (!m.items) return pop('<div class="pop-note">Looking…</div>');
  if (!m.items.length) return pop(`<div class="pop-note">Nothing matches <span class="mono">${esc(m.q)}</span>.</div>`);
  const i = Math.min(m.i, m.items.length - 1);
  const rows = m.items.map((it, n) => `<button type="button" class="mi${n === i ? ' hi' : ''}" role="option" aria-selected="${n === i}" data-act="mention-pick" data-box="${m.box}" data-i="${n}">${ic(ICONS[it.kind] ?? 'file', 16)}<span class="cmd">${esc(it.name)}</span><span class="d">${esc(it.about ?? '')}</span>${it.kind === 'agent' ? '<span class="tag">agent</span>' : ''}</button>`).join('');
  return pop(`<div class="rows">${rows}</div><div class="kbd"><span>↑↓ to move</span><span>${keys('enter')} or ${keys('tab')} to pick</span><span>${keys('esc')} to close</span></div>`);
}
