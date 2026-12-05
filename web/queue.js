// Messages sent while a session works, as the page draws them: in a strip above the box, the ones left for the turn's
// end and the ones it hasn't read yet. And the words by the box that go with them. What the session host says of them
// is `info.queued` (absent where no host here can hold a message). web/app.js holds the state and acts.
import { ic } from './icons.js';
import { esc } from './text.js';

export const canQueue = (info) => Boolean(info && !info.down && Array.isArray(info.queued));
export const laterOf = (info) => (canQueue(info) ? info.queued.filter((q) => q.later) : []);

const same = (a, b) => `${a ?? ''}`.trim().replace(/^!\s*/, '!') === `${b ?? ''}`.trim().replace(/^!\s*/, '!');

// The strip above the message box: every message that waits for the session, each once. That is the host's queue
// (`info.queued`: the ones kept for the turn's end, and the ones sent into the turn it hasn't read yet), with the
// messages this page sent into a turn, or kept for its end, that the host doesn't list yet: they show the moment they
// are sent, and the host's entry takes their place without a jump (known by the page's own uuid, else by the words).
// `hidden`: entries being taken back. `nowing`: entries being sent now. Rows: { uuid, text, files, later,
// state: 'sending' | 'now' | null, mine: the page's own message, or null }.
export function stripOf({ info, pending = [], items = [], hidden = new Set(), nowing = new Set() }) {
  const listed = canQueue(info) ? info.queued.filter((q) => !hidden.has(q.uuid)) : [];
  // One sent into the turn shows until the conversation has it; once the turn is over it is the next one, going now.
  const shown = (q) => items.some((it) => (it.t === 'me' || it.t === 'relay' || it.t === 'shell') && same(it.text, q.text) && Date.parse(it.at) >= Date.parse(q.at) - 5000);
  const rows = listed.filter((q) => q.later || (info.working && !shown(q))).map((q) => ({ uuid: q.uuid, text: q.text, files: q.files ?? [], later: Boolean(q.later), mine: null }));
  const free = [...listed];
  for (const p of pending) {
    if (hidden.has(p.uuid)) continue;
    // One sent to a session that looked at rest is in the conversation, unless the host says it waits after all.
    const here = p.later || p.steer;
    let at = free.findIndex((q) => q.uuid === p.uuid);
    if (at < 0) at = free.findIndex((q) => same(q.text, p.text));
    const row = at >= 0 ? rows.find((r) => r.uuid === free[at].uuid) : null;
    if (!here && !row) continue;
    const q = at >= 0 ? free.splice(at, 1)[0] : null;
    if (row) row.mine = p;
    else if (!q) rows.push({ uuid: p.uuid, text: p.text, files: p.files ?? [], later: Boolean(p.later), mine: p });
  }
  for (const r of rows) r.state = nowing.has(r.uuid) ? 'now' : r.mine?.sending ? 'sending' : null;
  return rows;
}

const says = (q) => [q.text, q.files?.length ? `${q.files.length} file${q.files.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');

// Above the message box: the rows of stripOf. `can`: a host here can take one back or send it now.
export function queueHtml({ sid, box, rows, working, can = true }) {
  if (!rows?.length) return '';
  const later = rows.filter((r) => r.later).length;
  const btn = (act, q, label, icon) => `<button type="button" class="ib sm" data-act="${act}" data-box="${box}" data-sid="${esc(sid ?? '')}" data-uuid="${esc(q.uuid ?? '')}" aria-label="${label}" title="${label}"${q.state === 'now' ? ' disabled' : ''}>${ic(icon, 14)}</button>`;
  const tag = (q) => (q.state === 'now' ? 'Sending now…' : q.state === 'sending' ? 'Sending…' : !q.later && later ? 'Not read yet' : '');
  const when = !working ? 'Going now' : later === rows.length ? 'Goes when this turn ends' : later ? 'Queued ones go when this turn ends' : 'Read when the turn can take it';
  return `<div class="queue" role="group" aria-label="Queued messages"><div class="queue-hd">${rows.length} message${rows.length === 1 ? '' : 's'} ${later === rows.length ? 'queued' : 'waiting'}<span>${when}</span></div>${rows.map((q) => `<div class="queue-row"><span class="t" title="${esc(q.text)}">${esc(says(q))}</span>${tag(q) ? `<span class="s" role="status">${tag(q)}</span>` : ''}${can ? `${btn('q-now', q, 'Send now: stops the turn', 'up')}${btn('q-edit', q, 'Edit in the message box', 'pencil')}${btn('q-remove', q, 'Remove from the queue', 'x')}` : ''}</div>`).join('')}</div>`;
}

// Whether a message sent from here still waits to show in its conversation. It stops waiting when the conversation
// has it, when a turn that began after it has ended (it was taken some other way: a command, an answer in place),
// or after `max` ms. What came after it is counted from the last message the page held when it was sent (`p.after`,
// null when there was none), so that another computer's clock running ahead can't make it look answered already; by
// the clock only when that message is no longer in view.
export function waits(p, th, max, now = Date.now()) {
  if (now - p.at > max) return false;
  const items = th?.items ?? [];
  const from = p.after ? items.findIndex((i) => i.id === p.after) : -1;
  const later = from >= 0 ? items.slice(from + 1) : p.after === null ? items : items.filter((i) => Date.parse(i.at) >= p.at - 5000);
  if (later.some((i) => (i.t === 'me' || i.t === 'relay' || i.t === 'shell') && same(i.text, p.text))) return false;
  return Boolean(th?.working) || !later.some((i) => i.t === 'ai' || i.t === 'steps' || i.t === 'stopped' || i.t === 'out');
}

// A message's own id, made here. crypto.randomUUID is there only on https or localhost, and the app is also served
// over a private network by plain http.
export function newUuid(rand = (a) => crypto.getRandomValues(a)) {
  const b = rand(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// What the empty box says while a turn runs, or null when there is nothing special to say.
export function queueHint(info, { working, mod, queued = laterOf(info).length > 0 }) {
  if (!canQueue(info)) return null;
  if (queued && working) return `${mod}↵ sends the queued message now`;
  return working ? `Enter sends into this turn · ${mod}↵ queues for after it` : null;
}

// The next message the session guesses, offered in an empty box once its turn is over.
export const suggestionOf = (info) => (info && !info.down && !info.working && info.suggestion) || null;
