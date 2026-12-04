// Messages sent while a session works, as the page draws them: the ones left for the turn's end, above the box, and
// the ones it hasn't read yet, under the message. And the words by the box that go with them. What the session host
// says of them is `info.queued` (absent where no host here can hold a message). web/app.js holds the state and acts.
import { ic } from './icons.js';
import { esc } from './text.js';

export const canQueue = (info) => Boolean(info && !info.down && Array.isArray(info.queued));
export const laterOf = (info) => (canQueue(info) ? info.queued.filter((q) => q.later) : []);

const says = (q) => [q.text, q.files?.length ? `${q.files.length} file${q.files.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');

// Above the message box: what waits for the turn to end.
export function queueHtml({ sid, box, info }) {
  const list = laterOf(info);
  if (!list.length) return '';
  const btn = (act, q, label, icon) => `<button type="button" class="ib sm" data-act="${act}" data-box="${box}" data-sid="${esc(sid)}" data-uuid="${esc(q.uuid)}" aria-label="${label}" title="${label}">${ic(icon, 14)}</button>`;
  return `<div class="queue" role="group" aria-label="Queued messages"><div class="queue-hd">${list.length} message${list.length === 1 ? '' : 's'} queued<span>${info.working ? 'Goes when this turn ends' : 'Going now'}</span></div>${list.map((q) => `<div class="queue-row"><span class="t" title="${esc(q.text)}">${esc(says(q))}</span>${btn('q-now', q, 'Send now: stops the turn', 'up')}${btn('q-edit', q, 'Edit in the message box', 'pencil')}${btn('q-remove', q, 'Remove from the queue', 'x')}</div>`).join('')}</div>`;
}

const same = (a, b) => `${a ?? ''}`.trim() === `${b ?? ''}`.trim();

// The messages sent into a turn that hasn't read them, matched with the ones the page shows as just sent:
// { of: Map<shown message, queued one>, more: queued ones the page doesn't show yet (after a reload) }.
export function unreadOf(info, pending, items = []) {
  const left = canQueue(info) ? info.queued.filter((q) => !q.later) : [];
  const of = new Map();
  for (const p of pending) {
    const i = left.findIndex((q) => same(q.text, p.text));
    if (i >= 0) of.set(p, left.splice(i, 1)[0]);
  }
  const shown = (q) => items.some((it) => (it.t === 'me' || it.t === 'relay' || it.t === 'shell') && same(it.text, q.text) && Date.parse(it.at) >= Date.parse(q.at) - 5000);
  return { of, more: info?.working ? left.filter((q) => !shown(q)) : [] };
}

export const unreadCap = ({ sid, box, q }) => {
  const btn = (act, words, title) => `<button type="button" class="lk" data-act="${act}" data-box="${box}" data-sid="${esc(sid)}" data-uuid="${esc(q.uuid)}" title="${title}">${words}</button>`;
  return `<span class="cap">Not read yet · ${btn('q-now', 'Send now', 'Stops the turn, so it is read at once')} · ${btn('q-edit', 'Take back', 'Out of the session’s queue, into the message box')}</span>`;
};

// What the empty box says while a turn runs, or null when there is nothing special to say.
export function queueHint(info, { working, mod }) {
  if (!canQueue(info)) return null;
  if (laterOf(info).length && working) return `${mod}↵ sends the queued message now`;
  return working ? `Enter sends into this turn · ${mod}↵ queues for after it` : null;
}

// The next message the session guesses, offered in an empty box once its turn is over.
export const suggestionOf = (info) => (info && !info.down && !info.working && info.suggestion) || null;
