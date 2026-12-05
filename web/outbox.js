// The messages sent from a message box, kept in this browser (localStorage) from the moment Enter is pressed until the
// conversation shows them: so a lost connection, a server starting again, a reload or a closed tab loses none, and
// none is sent twice. Each message has an id of its own; the server remembers what it did with each id
// (bin/web-sent.mjs), so sending one again after a lost answer is safe.
//
// An entry is `new` (not tried yet), `sending`, `waiting` (no answer: tried again by itself), `maybe` (the server
// stopped while sending it, and can't tell: the person decides), or `accepted` (the server took it; it stays until the
// conversation shows it, so the page can draw it till then). A refusal takes it out, and its words go back in the box.
// Messages to one conversation go in the order they were written: one waits while one before it hasn't gone.
//
// The pure functions take and give the list; createOutbox does the storing, the sending and the timers.
import { esc } from './text.js';

export const OUTBOX = { key: 'channels:outbox', firstMs: 2000, maxMs: 30_000, leaseMs: 25_000, timeoutMs: 20_000, staleMs: 24 * 3_600_000, keepMs: 10 * 60_000, max: 100 };

const ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/;
export const newId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);

// The wait before try n+1, after n tries that had no answer.
export const backoff = (tries) => Math.min(OUTBOX.maxMs, OUTBOX.firstMs * 2 ** Math.max(0, tries - 1));

// What an answer means: { status } is 0 when nothing answered.
export function outcome({ status = 0, body = null } = {}) {
  if (status >= 200 && status < 300) return 'accepted';
  if (status === 409 && body?.maybe) return 'maybe';
  if (!status || status === 408 || status === 502 || status === 503 || status === 504) return 'retry';
  return 'refused';
}

const tidy = (e) => e && typeof e === 'object' && ID.test(`${e.id}`) && typeof e.key === 'string' && typeof e.path === 'string' && e.data && typeof e.data === 'object';
export function parse(text) {
  try { const l = JSON.parse(text ?? '[]'); return Array.isArray(l) ? l.filter(tidy) : []; } catch { return []; }
}

export const add = (list, entry, now = Date.now()) => [...list, { files: [], later: false, ...entry, at: entry.at ?? now, state: 'new', tries: 0, next: 0, why: null, lease: null }];
const put = (list, id, f) => list.map((e) => (e.id === id ? f(e) : e));
export const begin = (list, id, tab, now = Date.now()) => put(list, id, (e) => ({ ...e, state: 'sending', lease: { tab, until: now + OUTBOX.leaseMs } }));
// What an answer does to the entry: kept as taken, tried again later, left for the person, or taken out.
export function settle(list, id, result, { now = Date.now(), why = null } = {}) {
  if (result === 'refused') return list.filter((e) => e.id !== id);
  return put(list, id, (e) => (result === 'accepted' ? { ...e, state: 'accepted', acceptedAt: now, lease: null, why: null }
    : result === 'maybe' ? { ...e, state: 'maybe', lease: null, why }
      : { ...e, state: 'waiting', tries: e.tries + 1, next: now + backoff(e.tries + 1), lease: null, why }));
}
export const drop = (list, id) => list.filter((e) => e.id !== id);
// Try now whatever waits for its next try (the network came back, the server answers again).
export const wake = (list, now = Date.now()) => list.map((e) => (e.state === 'waiting' ? { ...e, next: Math.min(e.next, now) } : e));
// Sent again on purpose, after "maybe sent": as a new message, so the server doesn't answer "maybe" again.
export const again = (list, id, now = Date.now()) => put(list, id, (e) => ({ ...e, id: newId(), state: 'new', tries: 0, next: 0, why: null, lease: null, at: now }));

// The entries to send now, one per conversation: its first one not taken yet, when it may go.
export function due(list, { now = Date.now(), tab, busy = new Set() } = {}) {
  const firsts = new Map();
  for (const e of list) if (e.state !== 'accepted' && !firsts.has(e.key)) firsts.set(e.key, e);
  return [...firsts.values()].filter((e) => {
    if (busy.has(e.id) || e.state === 'maybe') return false;
    if (e.state === 'sending') return !e.lease || e.lease.tab === tab || e.lease.until <= now; // a tab gone mid-send
    if (e.state === 'waiting') return e.next <= now;
    return true;
  });
}
// When the next timed try is.
export const nextAt = (list) => Math.min(Infinity, ...list.filter((e) => e.state === 'waiting').map((e) => e.next));

// Found at load: entries never sent that are too old to send by themselves now. They go back as drafts.
export const stale = (list, now = Date.now()) => list.filter((e) => e.state !== 'accepted' && now - e.at > OUTBOX.staleMs);
// Bounded: taken ones go after a while (the conversation has them by then, or never will), and the list is capped.
export function prune(list, now = Date.now()) {
  const kept = list.filter((e) => e.state !== 'accepted' || now - (e.acceptedAt ?? e.at) < OUTBOX.keepMs);
  if (kept.length <= OUTBOX.max) return kept;
  const extra = kept.length - OUTBOX.max;
  const old = new Set(kept.filter((e) => e.state === 'accepted').slice(0, extra).map((e) => e.id));
  return kept.filter((e) => !old.has(e.id)).slice(-OUTBOX.max);
}

// Whether one shown as sent is on its way as usual (so its conversation reads as working), not stuck.
export const going = (e) => e.state !== 'waiting' && e.state !== 'maybe' && !(e.state === 'new' && e.held);

// This tab's own name, kept through a reload of it: what it was sending when it went is sent again at once.
export function tabId(storage = globalThis.sessionStorage) {
  try {
    const had = storage.getItem('channels:tab');
    if (had) return had;
    const id = newId();
    storage.setItem('channels:tab', id);
    return id;
  } catch { return newId(); }
}

// A new task's id, kept with its brief: starting the same brief again (after no answer, or a reload) is the same start,
// which the server makes once. A changed brief is a new start.
const START = 'channels:start-id';
export function startId(storage, slot, brief) {
  try {
    const had = JSON.parse(storage.getItem(START) ?? '{}');
    if (had[slot]?.brief === brief && ID.test(`${had[slot].id}`)) return had[slot].id;
    const id = newId();
    storage.setItem(START, JSON.stringify({ ...had, [slot]: { id, brief } }));
    return id;
  } catch { return newId(); }
}
export function startDone(storage, slot) {
  try { const had = JSON.parse(storage.getItem(START) ?? '{}'); delete had[slot]; storage.setItem(START, JSON.stringify(had)); } catch { /* none kept */ }
}

// What the page shows as just sent, by conversation: messages, not starts, and not ones the session holds for the
// turn's end once it has them (those show in its queue).
export function shown(list) {
  const out = new Map();
  for (const e of list) {
    if (e.kind === 'start' || (e.later && e.state === 'accepted')) continue;
    out.set(e.key, [...(out.get(e.key) ?? []), e]);
  }
  return out;
}

// The line under a message not taken yet, or null for one that is on its way as usual.
export function capHtml(e, { box, where }) {
  const btn = (act, words, title) => `<button type="button" class="lk" data-act="${act}" data-box="${box}" data-oid="${esc(e.id)}" title="${title}">${words}</button>`;
  const back = btn('ob-back', 'Take back', 'Out of the outbox, into the message box');
  if (e.state === 'maybe') return `<span class="cap warn-tx">${esc(e.why ?? 'This may already have been sent: check the conversation.')} ${btn('ob-again', 'Send again', 'Send it once more')} · ${back}</span>`;
  if (e.state !== 'waiting' && !(e.state === 'new' && e.held)) return null;
  const why = e.state === 'new' ? 'Waits for the message before it' : e.why ? `Not sent yet: ${e.why}` : `Not sent yet: Channels on ${where} didn’t answer`;
  return `<span class="cap">${esc(why)} · trying again · ${back}</span>`;
}

// The outbox of this page: kept in `storage` and shared with the other tabs of this browser. `send(path, data)` answers
// { status, body }; `done(entry, how, body)` is told each answer; `changed()` when anything moved.
export function createOutbox({ storage = globalThis.localStorage, tab = newId(), send, done = () => {}, changed = () => {}, now = () => Date.now(), timer = (f, ms) => setTimeout(f, ms) }) {
  let mem = [];
  let off = false;
  const busy = new Set();
  const read = () => { if (off) return mem; try { return (mem = parse(storage.getItem(OUTBOX.key))); } catch { off = true; return mem; } };
  const write = (list) => {
    mem = prune(list, now());
    if (off) return;
    try { if (mem.length) storage.setItem(OUTBOX.key, JSON.stringify(mem)); else storage.removeItem(OUTBOX.key); } catch { off = true; }
  };
  const change = (f) => { write(f(read())); changed(); };
  let wakeAt = Infinity;
  const schedule = () => {
    const at = nextAt(read());
    if (at >= wakeAt || !Number.isFinite(at)) return;
    wakeAt = at;
    timer(() => { wakeAt = Infinity; pump(); }, Math.max(0, at - now()));
  };
  async function go(e) {
    busy.add(e.id);
    change((l) => begin(l, e.id, tab, now()));
    let answer;
    try { answer = await send(e.path, { ...e.data, id: e.id }); } catch { answer = { status: 0 }; }
    busy.delete(e.id);
    const how = outcome(answer);
    // Taken out meanwhile (taken back by the person): nothing more to do.
    if (!read().some((x) => x.id === e.id)) { changed(); return; }
    change((l) => settle(l, e.id, how, { now: now(), why: answer.body?.error ?? null }));
    done(e, how, answer.body ?? {});
    pump();
  }
  function pump() {
    for (const e of due(read(), { now: now(), tab, busy })) go(e);
    schedule();
  }
  return {
    tab,
    get off() { return off; },
    list: read,
    // A message written: kept first, then sent (after any before it to the same conversation).
    add(entry) {
      const l = read();
      const held = l.some((x) => x.key === entry.key && x.state !== 'accepted');
      change((x) => add(x, { ...entry, held }, now()));
      pump();
      return entry.id;
    },
    drop(id) { change((l) => drop(l, id)); },
    // Taken back by the person: not while it is on its way from this tab, when it may arrive all the same.
    take(id) { const e = read().find((x) => x.id === id); if (!e || busy.has(id)) return null; change((l) => drop(l, id)); return e; },
    again(id) { change((l) => again(l, id, now())); pump(); },
    wake() { change((l) => wake(l, now())); pump(); },
    // At load: what is too old goes back to the person; the rest carries on.
    start() { const old = stale(read(), now()); const ids = new Set(old.map((e) => e.id)); if (old.length) change((l) => l.filter((e) => !ids.has(e.id))); pump(); return old; },
    pump,
    // Another tab changed it.
    seen() { changed(); schedule(); },
  };
}

// A message's request, answered as { status, body }: status 0 when nothing answered in time.
export async function sendJson(path, data, { timeoutMs = OUTBOX.timeoutMs } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(`/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data), signal: ctl.signal });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  } catch { return { status: 0, body: null }; } finally { clearTimeout(t); }
}
