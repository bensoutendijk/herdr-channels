// Finding your way back: pins and unread marks, moving through the lists by key, and words found inside
// conversations. What it decides and draws, without the page: web/app.js holds the state and acts.
import { ic, st } from './icons.js';
import { age, esc } from './text.js';

export const channelKey = (c) => `channel:${c.id}`;
export const taskKey = (ref) => `task:${ref}`;
export const markOf = (data, key) => data?.marks?.[key] ?? {};

// Pinned ones first, each group in the order it came.
export const pinnedFirst = (list, pinned) => [...list.filter(pinned), ...list.filter((x) => !pinned(x))];

// The one `step` away from `at` in a list, round the ends; from outside the list, its first (or last).
export function neighbour(list, at, step) {
  if (!list.length) return null;
  const i = list.indexOf(at);
  if (i < 0) return step > 0 ? list[0] : list[list.length - 1];
  return list[(i + step + list.length) % list.length];
}

// The chats whose turn ended between two looks at what the host says, by channel name.
export function finished(was, now) {
  return (now?.channels ?? []).filter((c) => {
    const sid = c.chat?.session_id;
    return sid && was?.hosted?.[sid]?.working && now.hosted?.[sid] && !now.hosted[sid].working;
  }).map((c) => c.name);
}

// The words found inside conversations, as rows of the switcher: `from` is the index its first row has there.
export function hitRows(found, { from, on, title }) {
  if (!found) return '';
  const head = (words) => `<div class="pop-h">${esc(words)}</div>`;
  if (found.error) return `${head('Inside conversations')}<div class="sw-none">${esc(found.error)}</div>`;
  if (!found.hits) return `${head('Inside conversations')}<div class="sw-none" role="status">Looking…</div>`;
  const rows = found.hits.map((h, n) => {
    const i = from + n;
    const [before, word, after] = h.snippet;
    return `<button class="sw-row hit${i === on ? ' on' : ''}" role="option" aria-selected="${i === on}" data-act="layer-pick" data-i="${i}"><span class="st">${h.ref ? st.r : ic('chat', 15)}</span><span class="hit-bd"><span class="n">${esc(title(h))}</span><span class="q">${h.who === 'me' ? 'You: ' : ''}${esc(before)}<b>${esc(word)}</b>${esc(after)}</span></span><span class="w">${h.at ? esc(age(h.at)) : ''}</span></button>`;
  }).join('');
  const unread = found.unread ? `<div class="sw-none">${found.unread} task${found.unread === 1 ? '' : 's'} on other computers not looked in: open one once and it is.</div>` : '';
  return `${head('Inside conversations')}${rows || '<div class="sw-none">Nothing said has those words.</div>'}${unread}`;
}
