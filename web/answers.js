// What is half done in a held prompt's form (web/ask.js), kept through anything that ends the page: a reload, the page
// loading itself again for a new version, a closed tab. The step and picks of a question (`S.asks`), what is typed in
// its boxes and in a note or a tool server's form (`S.typed`), and the picks in a task's question (`S.picks`) are kept
// in this browser by the prompt's id (a task's picks by its ref and what was asked), and put back before the prompt is
// drawn. They go when the prompt is answered, or when the server no longer holds it: what was typed for it is then
// said once, by the box, not dropped. An answer is sent with an id of its own (`aid`), so sending it again after no
// answer came (the server starting again, the page loaded again in between) is taken as done and never goes twice
// (bin/web-answered.mjs). Plain functions first, with no DOM, so the tests run them in Node.
import { esc } from './text.js';

export const KEEP = { key: 'channels:answers', max: 30, ageMs: 7 * 86_400_000, goneMax: 5, goneMs: 86_400_000, focusMs: 120_000, textMax: 20_000 };
// How long a prompt is looked for before it counts as gone: one this page saw listed (or one of this computer's) goes
// when a few lists in a row lack it; one of a task on another computer may be listed late, so it is waited for longer.
export const GONE = { quietMs: 4000, farMs: 60_000, retryMs: 5000, waitMs: 30_000, slowMs: 1500 };

const idOf = (key) => `${key}`.slice(0, `${key}`.indexOf(':'));
const isAsk = (st) => Boolean(st && (st.step || st.note || st.answers?.some((a) => (Array.isArray(a) ? a.length : a)) || st.skipped?.some(Boolean)));

// What is kept, from what the page holds now. `prev` is what was kept before: a prompt keeps its time until it changes.
export function pack({ asks, typed, picks, sending, gone = [], focus = null, sidOf = () => null, sigOf = () => null, prev = null, now = Date.now() }) {
  const prompts = {};
  const one = (id) => (prompts[id] ??= {});
  for (const [id, st] of asks) if (isAsk(st)) one(id).state = st;
  for (const [key, v] of Object.entries(typed)) {
    const id = idOf(key);
    if (!id || (typeof v === 'string' ? !v : typeof v !== 'boolean')) continue;
    (one(id).typed ??= {})[key] = typeof v === 'string' ? v.slice(0, KEEP.textMax) : v;
  }
  for (const [id, s] of sending) one(id).sending = { body: s.body, aid: s.aid, state: s.state === 'error' ? 'error' : 'failed', ...(s.error ? { error: s.error } : {}) };
  for (const [id, p] of Object.entries(prompts)) {
    const was = prev?.prompts?.[id];
    p.sid = sidOf(id) ?? was?.sid ?? null;
    p.sig = sigOf(id) ?? was?.sig ?? null;
    const same = was && JSON.stringify({ ...was, at: 0 }) === JSON.stringify({ ...p, at: 0 });
    p.at = same ? was.at : now;
  }
  const kept = {};
  for (const [ref, p] of picks) {
    if (!p?.answers?.some((a) => (Array.isArray(a) ? a.length : a)) && !p?.step) continue;
    const was = prev?.picks?.[ref];
    kept[ref] = { p, at: was && JSON.stringify(was.p) === JSON.stringify(p) ? was.at : now };
  }
  return prune({ v: 1, prompts, picks: kept, gone, focus }, now);
}

// None older than a week, only the newest few, and a cursor only for a short while.
export function prune(kept, now = Date.now()) {
  const newest = (o, ms, max) => Object.fromEntries(Object.entries(o ?? {}).filter(([, e]) => e && now - e.at < ms).sort((a, b) => b[1].at - a[1].at).slice(0, max));
  return {
    v: 1,
    prompts: newest(kept?.prompts, KEEP.ageMs, KEEP.max),
    picks: newest(kept?.picks, KEEP.ageMs, KEEP.max),
    gone: (kept?.gone ?? []).filter((g) => g && now - g.at < KEEP.goneMs).slice(-KEEP.goneMax),
    focus: kept?.focus && now - kept.focus.at < KEEP.focusMs ? kept.focus : null,
  };
}

// What was kept, as the page holds it.
export function unpack(kept, now = Date.now()) {
  const k = prune(kept, now);
  const asks = new Map();
  const typed = {};
  const sending = new Map();
  for (const [id, p] of Object.entries(k.prompts)) {
    if (p.state) asks.set(id, { step: 0, answers: [], skipped: [], note: false, ...p.state });
    Object.assign(typed, p.typed ?? {});
    if (p.sending?.body) sending.set(id, { ...p.sending, sid: p.sid });
  }
  const picks = new Map(Object.entries(k.picks).map(([ref, e]) => [ref, e.p]));
  return { asks, typed, picks, sending, gone: k.gone, focus: k.focus, kept: k };
}

// The words typed for a prompt: its own answers, its note, the text of a form. What a person would miss.
export function wordsOf(typed, id) {
  return Object.entries(typed).filter(([k, v]) => idOf(k) === id && typeof v === 'string' && v.trim() && /^[^:]+:(own:\d+|note|f:[^:]+)$/.test(k)).map(([, v]) => v.trim()).join('\n');
}

// What an answer's sending came to, from the server's status (0: no answer at all) and what it said:
// done, gone (the prompt was answered some other way, or ended), kept (try again later) or error (said, and kept).
export function outcome(status, body) {
  if (status === 200) return 'done';
  if (status === 409 && !body?.going) return 'gone';
  if (!status || status === 409 || status === 502 || status === 503 || status === 504) return 'kept';
  return 'error';
}

// The prompts kept here the server's list no longer holds, for long enough to say they are gone. `ids` → its session;
// `listed`: the ids the list holds; `seen`: ids this page saw listed; `missing`: id → when first found missing (kept up
// to date here); `down(sid)`: the session's host isn't answering, so nothing of it is known; `far(sid)`: a task on
// another computer, listed late.
export function goneNow({ ids, listed, seen, missing, now = Date.now(), down = () => false, far = () => false }) {
  const out = [];
  for (const [id, sid] of ids) {
    if (listed.has(id)) { seen.add(id); missing.delete(id); continue; }
    if (sid && down(sid)) { missing.delete(id); continue; }
    if (!missing.has(id)) missing.set(id, now);
    const wait = !seen.has(id) && (!sid || far(sid)) ? GONE.farMs : GONE.quietMs;
    if (now - missing.get(id) >= wait) out.push(id);
  }
  return out;
}

// What a prompt asks, so that the same one asked again under a new id (its session started again, by the session host
// starting again) takes what was picked and typed for the old one.
export const sigOf = (p) => JSON.stringify([p.kind ?? null, p.tool ?? null, p.command ?? null, p.file ?? null, p.input ?? null, p.plan ?? null, (p.questions ?? []).map((q) => [q.question, (q.options ?? []).map((o) => o.label)]), (p.fields ?? []).map((f) => f.name)]);
// The prompt now listed for the same session that asks what a gone one asked, and holds nothing of its own yet.
export function heirOf({ sid, sig, listed, held }) {
  if (!sid || !sig) return null;
  const p = listed[sid];
  return p && p.id && !held(p.id) && sigOf(p) === sig ? p.id : null;
}

const rand = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`).replace(/[^\w-]/g, '');

// The keeper the page runs. `S` is the page's state; `render` draws it; `sidOf(id)` the session a listed prompt is of;
// `far(sid)` whether that session is a task on another computer; `boxOf(sid)` the message box of that session.
export function createAnswers({ S, render, sidOf, far = () => false, boxOf = () => 'say', storage = globalThis.localStorage, fetcher = (...a) => fetch(...a), now = Date.now }) {
  let ok = true;
  let kept = null;
  let last = '';
  let timer = null;
  let trouble = null; // a line when nothing can be kept here
  const sending = new Map(); // prompt id → { body, aid, sid, state: going|failed|error, error, at }
  const aids = new Map(); // prompt id → the id its answer goes with from this page
  const seen = new Set();
  const missing = new Map();
  let gone = [];
  let focus = null; // { key, from, to, at }: the box of a form being typed in
  let refocus = null; // the same, to put back after a load
  const sids = new Map(); // prompt id → session, as last listed
  const sigs = new Map(); // prompt id → what it asks (sigOf), as last listed
  const errors = new Map(); // prompt id → what the server said against the last answer

  let raw = null;
  try { raw = storage.getItem(KEEP.key); } catch { ok = false; trouble = 'This browser won’t keep what you picked and typed here: it is lost if the page reloads.'; }
  let read = null;
  try { read = raw ? JSON.parse(raw) : null; } catch { /* unreadable: started afresh */ }
  {
    const u = unpack(read, now());
    kept = u.kept;
    for (const [id, st] of u.asks) S.asks.set(id, st);
    Object.assign(S.typed, u.typed);
    for (const [ref, p] of u.picks) if (!S.picks.has(ref)) S.picks.set(ref, p);
    // An answer that was on its way when the page ended: sent again (the same aid) once the list is known.
    for (const [id, s] of u.sending) { sending.set(id, { ...s, state: s.state === 'error' ? 'error' : 'failed', at: 0 }); if (s.aid) aids.set(id, s.aid); }
    for (const [id, p] of Object.entries(kept.prompts)) { if (p.sid) sids.set(id, p.sid); if (p.sig) sigs.set(id, p.sig); }
    gone = u.gone;
    refocus = u.focus;
  }

  const sidFor = (id) => sidOf(id) ?? sids.get(id) ?? null;
  function save() {
    clearTimeout(timer);
    timer = null;
    if (!ok) return;
    try {
      kept = pack({ asks: S.asks, typed: S.typed, picks: S.picks, sending, gone, focus, sidOf: sidFor, sigOf: (id) => sigs.get(id) ?? null, prev: kept, now: now() });
      const text = JSON.stringify(kept);
      if (text === last) return;
      storage.setItem(KEEP.key, text);
      last = text;
      trouble = null;
    } catch {
      // Full, or turned off: the page says so where the form is, once.
      if (!trouble) { trouble = 'This browser won’t keep what you picked and typed here: it is lost if the page reloads.'; render(); }
    }
  }
  const soon = () => { if (!timer) timer = setTimeout(save, 250); };

  // Everything of one prompt goes: what was picked, typed, and on its way.
  function clear(id) {
    S.asks.delete(id);
    for (const k of Object.keys(S.typed)) if (idOf(k) === id) delete S.typed[k];
    sending.delete(id);
    aids.delete(id);
    missing.delete(id);
    if (focus && idOf(focus.key) === id) focus = null;
    save();
  }
  // What was picked and typed for one prompt goes to another: the same one, asked again under a new id.
  function move(from, to) {
    if (S.asks.has(from)) { S.asks.set(to, S.asks.get(from)); S.asks.delete(from); }
    for (const [k, v] of Object.entries(S.typed)) if (idOf(k) === from) { S.typed[`${to}${k.slice(from.length)}`] = v; delete S.typed[k]; }
    for (const f of [focus, refocus]) if (f && idOf(f.key) === from) f.key = `${to}${f.key.slice(from.length)}`;
    missing.delete(from);
    save();
    render();
  }
  function lost(id) {
    const words = wordsOf(S.typed, id);
    const sid = sidFor(id);
    clear(id);
    if (words) { gone = [...gone.filter((g) => g.id !== id), { id, sid, words, at: now() }].slice(-KEEP.goneMax); save(); render(); }
  }

  async function attempt(id) {
    const s = sending.get(id);
    if (!s || s.state === 'going') return;
    s.state = 'going';
    s.error = null;
    s.at = now();
    save();
    render();
    let status = 0;
    let body = {};
    // A server that took it and says nothing is no answer either: its buttons don't wait for ever.
    const stop = globalThis.AbortController ? new AbortController() : null;
    const late = setTimeout(() => stop?.abort(), GONE.waitMs);
    const slow = setTimeout(render, GONE.slowMs);
    try {
      const r = await fetcher('/api/chat-answer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...s.body, aid: s.aid }), signal: stop?.signal });
      status = r.status;
      body = await r.json().catch(() => ({}));
    } catch { status = 0; }
    clearTimeout(late);
    clearTimeout(slow);
    if (sending.get(id) !== s) return;
    const how = outcome(status, body);
    if (how === 'done') clear(id);
    else if (how === 'gone') lost(id);
    else if (how === 'kept') { s.state = 'failed'; save(); }
    else { sending.delete(id); errors.set(id, body?.error || 'That didn’t work.'); save(); }
    render();
  }
  return {
    get ok() { return ok; },
    // Nothing of a form is lost by a load now, except an answer on its way.
    quiet: () => ok && !trouble && ![...sending.values()].some((s) => s.state === 'going'),
    // After any change of the page's state: kept, a moment later.
    touch: soon,
    save,
    // An answer to a held prompt, sent until the server says it took it (or that the prompt is gone).
    send(id, body) {
      if (sending.get(id)?.state === 'going') return Promise.resolve();
      if (!aids.has(id)) aids.set(id, rand());
      errors.delete(id);
      sending.set(id, { body, aid: aids.get(id), sid: sidFor(id), state: 'failed', at: 0 });
      return attempt(id);
    },
    // Words typed in a message box answering a held prompt: the id they go with (the same, sent again), and done.
    aidFor: (id) => { if (!aids.has(id)) aids.set(id, rand()); return aids.get(id); },
    answered: clear,
    // A task's question was answered with its picks: they go.
    picked: (ref) => { S.picks.delete(ref); save(); },
    // The server's list: prompts no longer in it go (saying what was typed), answers that didn't go are sent again.
    settle(data) {
      if (!data) return;
      const listed = new Map(Object.entries(data.chat_prompts ?? {}).map(([sid, p]) => [p.id, sid]));
      for (const [sid, p] of Object.entries(data.chat_prompts ?? {})) { sids.set(p.id, sid); sigs.set(p.id, sigOf(p)); }
      const ids = new Map();
      for (const id of [...S.asks.keys(), ...Object.keys(S.typed).map(idOf), ...sending.keys()]) if (id) ids.set(id, sidFor(id));
      const down = (sid) => Boolean(data.hosted?.[sid]?.down || data.hosted?.[sid]?.old);
      for (const id of goneNow({ ids, listed: new Set(listed.keys()), seen, missing, now: now(), down, far })) {
        // One on its way is asked about: the server says whether it was this answer that took it.
        if (sending.has(id)) continue;
        const heir = heirOf({ sid: sidFor(id), sig: sigs.get(id), listed: data.chat_prompts ?? {}, held: (x) => S.asks.has(x) || Object.keys(S.typed).some((k) => idOf(k) === x) });
        if (heir) move(id, heir); else lost(id);
      }
      for (const [id, s] of sending) if (s.state === 'failed' && now() - s.at >= GONE.retryMs) attempt(id);
      soon();
    },
    // The form's box the cursor is in, kept as it moves.
    typing(el) {
      const key = el?.dataset?.typed;
      if (key == null) return;
      focus = { key, from: el.selectionStart ?? null, to: el.selectionEnd ?? null, at: now() };
      soon();
    },
    left(el, to) { if (el?.dataset?.typed != null && to && to.dataset?.typed == null && to !== document.body) { focus = null; soon(); } },
    // After a draw: the cursor back in the box it was in before the load, once that box is drawn.
    drawn(doc = globalThis.document) {
      if (!refocus) return;
      if (now() - refocus.at > KEEP.focusMs) { refocus = null; return; }
      const el = [...doc.querySelectorAll('[data-typed]')].find((x) => x.dataset.typed === refocus.key);
      if (!el || el.closest('[hidden]')) return;
      const r = refocus;
      refocus = null;
      el.focus({ preventScroll: true });
      try { if (r.from != null) el.setSelectionRange(Math.min(r.from, el.value.length), Math.min(r.to ?? r.from, el.value.length)); } catch { /* a box with no cursor */ }
    },
    // What the form says under its buttons, and whether they wait.
    busy: (id) => sending.get(id)?.state === 'going',
    line(id) {
      const s = sending.get(id);
      if (s?.state === 'going') return now() - s.at >= GONE.slowMs ? { text: 'Sending…' } : null;
      if (s?.state === 'failed' && s.at) return { text: 'Not sent: Channels didn’t answer. Your answer is kept; try again. It also goes by itself once Channels answers.', bad: true };
      if (errors.has(id)) return { text: `Not sent: ${errors.get(id)}`, bad: true };
      if (trouble && (S.asks.has(id) || wordsOf(S.typed, id))) return { text: trouble };
      return null;
    },
    // By a session's box: what was typed for a prompt that went before it was answered here.
    goneHtml(sid) {
      return gone.filter((g) => g.sid === sid).map((g) => `<div class="hostline gone" role="status">That question is no longer waiting: it was answered elsewhere, or the session moved on. What you had typed: <q>${esc(g.words.length > 300 ? `${g.words.slice(0, 300)}…` : g.words)}</q> <button class="lk" data-act="gone-put" data-id="${esc(g.id)}">Put it in the message box</button> · <button class="lk" data-act="gone-copy" data-id="${esc(g.id)}">Copy</button> · <button class="lk" data-act="gone-x" data-id="${esc(g.id)}">Dismiss</button></div>`).join('');
    },
    goneAct(el, what) {
      const g = gone.find((x) => x.id === el.dataset.id);
      if (!g) return;
      if (what === 'copy') { navigator.clipboard?.writeText(g.words).catch(() => {}); el.textContent = 'Copied'; return; }
      if (what === 'put') {
        const box = document.getElementById(boxOf(g.sid));
        if (box) {
          box.value = box.value.trim() ? `${box.value.replace(/\s+$/, '')}\n${g.words}` : g.words;
          box.dispatchEvent(new Event('input', { bubbles: true }));
          box.focus();
        }
      }
      gone = gone.filter((x) => x !== g);
      save();
      render();
    },
  };
}
