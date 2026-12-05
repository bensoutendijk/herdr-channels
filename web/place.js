// Where the person was, kept so that nothing they were doing is lost when the page loads again: a reload, a tab or
// the installed app closed and opened again, a computer that slept, the page's own reload for an update.
//   - The reading place in each conversation (the first message in view, and how far up the screen it sits), kept in
//     this browser for the last conversations read, chats and tasks alike. A conversation read at its end keeps
//     nothing: it opens at its end, following it. Messages that arrived meanwhile don't move the place; the
//     conversation's "Latest" button goes to them.
//   - The channel, task and pane open last, for an address that names none (`/`, which the installed app opens).
//   - A dialog that is a place (the Files view and its file, the Changes view, a session's outputs, Channel settings),
//     in the history entry, so a reload and Back and Forward bring it back; what was typed in Channel settings and the
//     side chat, in storage for this tab.
//   - Which box had the cursor, and where in it, for a reload soon after.
export const PLACE = { keep: 50, days: 30, holdMs: 4000, findMs: 2500, focusMs: 10 * 60_000 };
const DAY = 86_400_000;
const KEYS = { places: 'channels:places', last: 'channels:last', focus: 'channels:resume', edits: 'channels:edits', side: 'channels:side', view: 'channels:view' };
// The boxes whose cursor comes back: the message boxes, and what a dialog that comes back has to type in.
const BOXES = '#say, #tsay, #nsay, #ec-name, #ec-icon, #ec-desc, #ec-notify, #fv-q';

// ---------- pure ----------
// The kept places with one more (or, with `at` null, one fewer): the newest `keep`, none older than `days`.
export function putPlace(map, sid, at, now = Date.now()) {
  const all = { ...(map && typeof map === 'object' && !Array.isArray(map) ? map : {}) };
  if (at?.id) all[sid] = { id: `${at.id}`, n: Math.max(0, Math.floor(Number(at.n) || 0)), off: Math.round(Number(at.off) || 0), at: now }; else delete all[sid];
  const cut = now - PLACE.days * DAY;
  return Object.fromEntries(Object.entries(all).filter(([, p]) => typeof p?.id === 'string' && p.at > cut).sort((a, b) => b[1].at - a[1].at).slice(0, PLACE.keep));
}
export function placeIn(map, sid, now = Date.now()) {
  const p = sid && map && typeof map === 'object' ? map[sid] : null;
  return typeof p?.id === 'string' && p.at > now - PLACE.days * DAY ? { id: p.id, n: Math.max(0, Math.floor(Number(p.n) || 0)), off: Number(p.off) || 0 } : null;
}
// The part of an address worth coming back to: all of it but a linked message (that was a moment, not a place).
export function placeOfUrl(path) {
  const u = new URL(path, 'http://x');
  if (u.pathname === '/' || !/^\/(everything|pages|c\/[^/]+\/?)$/.test(u.pathname)) return null;
  u.searchParams.delete('m');
  return `${u.pathname}${u.search}`;
}
const refOf = (t) => t.id ?? `${t.machine}/${t.session_id}`;
// Where `/` opens: the place kept, if what it names is still there. A channel archived or gone: nowhere (the page
// opens as it always did). A task gone: its channel, with the task list open.
export function lastPlace(path, data) {
  if (typeof path !== 'string' || !data?.channels) return null;
  let u;
  try { u = new URL(path, 'http://x'); } catch { return null; }
  const chans = data.channels;
  if (u.pathname === '/pages') return placeOfUrl(path);
  const name = u.pathname === '/everything' ? null : /^\/c\/([^/]+)\/?$/.exec(u.pathname)?.[1];
  let c = null;
  try { c = u.pathname === '/everything' ? chans.find((x) => x.everything) : name ? chans.find((x) => x.name === decodeURIComponent(name)) : null; } catch { return null; }
  if (!c || c.archived_at) return null;
  const ref = u.searchParams.get('task');
  if (ref && !chans.flatMap((x) => x.tasks ?? []).some((t) => refOf(t) === ref && !t.superseded_by)) u.searchParams.delete('task');
  return placeOfUrl(`${u.pathname}${u.search}`);
}
// What a dialog open now is, as a place to come back to (null: it isn't one). `task` is the session of the task beside
// the chat, so the Files view knows whose folder it showed.
export function viewOf(o, { task = null } = {}) {
  if (!o) return null;
  if (o.kind === 'files' && o.session && !o.why) return { kind: 'files', in: task && o.session === task ? 'task' : 'chat', session: o.session, path: o.file?.path ?? null, line: o.line ?? null };
  if (o.kind === 'diff' && o.session) return { kind: 'diff', session: o.session, runs: o.runs ?? null, file: o.file ?? null, tab: o.tab ?? null };
  if (o.kind === 'outputs' && o.session) return { kind: 'outputs', session: o.session };
  if (o.kind === 'edit-channel' && o.was) return { kind: 'edit-channel', channel: o.was };
  return null;
}
// Whether two views are the same place (how far down it was read doesn't make it another).
export const sameView = (a, b) => JSON.stringify(a ? { ...a, top: undefined } : null) === JSON.stringify(b ? { ...b, top: undefined } : null);
// The dialog to open again after a reload: the one the history entry names, as it was when the page was left (the
// file opened since, how far down it was read), which is kept for the tab as the page goes.
export function viewBack(named, left, now = Date.now()) {
  const v = left?.view;
  if (!named || !v || !(now - left.at < PLACE.focusMs) || v.kind !== named.kind || (v.session ?? v.channel) !== (named.session ?? named.channel)) return named ?? null;
  return v;
}
// What was typed in Channel settings, kept only while it differs from what is saved.
export function editsOf(o, fields) {
  if (o?.kind !== 'edit-channel' || o.loading || !fields) return null;
  const now = { channel: o.was, name: fields.name ?? o.name, icon: fields.icon ?? o.icon ?? '', description: fields.description ?? o.description ?? '', notify: fields.notify ?? o.notify ?? null };
  const same = now.name === o.was && now.icon === (o.iconWas ?? o.icon ?? '') && now.description === (o.had ?? '') && (now.notify == null || now.notify === (o.notifyWas ?? ''));
  return same ? null : now;
}

// A reply is drawn as several bubbles that share its id: the place is the `n`th of them.
export const bubbleOf = (list, n) => list[Math.min(n ?? 0, list.length - 1)] ?? null;

// ---------- storage, which may be full or off ----------
const read = (store, key) => { try { return JSON.parse(store.getItem(key) ?? 'null'); } catch { return null; } };
const write = (store, key, v) => {
  try { if (v == null) store.removeItem(key); else store.setItem(key, JSON.stringify(v)); return true; } catch { return false; }
};

// ---------- the page's side ----------
// `S` is the page's state (S.anchor and S.tanchor hold a place being gone back to); `sids()` the sessions of the chat
// and the task shown; `loadRun` asks for a run of a conversation from one item on; `open` opens each dialog kind;
// `side` is the side chat; `say(text)` puts a line where the person is looking.
export function createPlace({ S, sids, loadRun, open, side, say, render }) {
  const L = globalThis.localStorage;
  const T = globalThis.sessionStorage;
  const feeds = { feed: 'anchor', tfeed: 'tanchor' };
  let told = false;
  const tell = (ok) => { if (!ok && !told) { told = true; say('This browser isn’t keeping anything for the page, so a reload opens each conversation at its end.'); } };

  // ----- the reading place -----
  // The place being gone back to, if it still is: it is let go a moment after it was first reached.
  const live = (key) => {
    if (S[key]?.held && Date.now() - S[key].held > PLACE.holdMs) S[key] = null;
    return S[key];
  };
  // Kept after each scroll: the first message in view (which bubble of it) and where it sits. At the end, nothing.
  function keep(sid, feed, nearEnd = feed && feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80) {
    if (!sid || !feed || live(feeds[feed.id])) return;
    let at = null;
    if (!nearEnd) {
      const top = feed.getBoundingClientRect().top;
      const el = [...feed.querySelectorAll('[data-mid]')].find((x) => x.getBoundingClientRect().bottom > top + 4);
      if (!el) return;
      const n = [...feed.querySelectorAll(`[data-mid="${CSS.escape(el.dataset.mid)}"]`)].indexOf(el);
      at = { id: el.dataset.mid, n, off: el.getBoundingClientRect().top - top };
    }
    const map = read(L, KEYS.places);
    if (!at && !placeIn(map, sid)) return;
    tell(write(L, KEYS.places, putPlace(map, sid, at)));
  }
  // The place to go back to in a conversation the page opens with.
  function want(feedId, sid) {
    const at = sid ? placeIn(read(L, KEYS.places), sid) : null;
    S[feeds[feedId]] = at ? { sid, ...at } : null;
  }
  const giveUp = (key, feed) => {
    if (!S[key]) return;
    S[key] = null;
    feed.style.visibility = '';
    feed.scrollTop = feed.scrollHeight;
  };
  // Called each time the page is drawn, and as the conversation settles (pictures, code colours, the font): the place
  // is put back until it has held a moment, or the person scrolls. A message further back than the page holds is
  // asked for first (the conversation is hidden meanwhile, so it doesn't show its end and then jump).
  function apply(feed, sid) {
    const key = feeds[feed?.id];
    const a = key ? live(key) : null;
    if (!a) return;
    if (a.sid !== sid) { S[key] = null; feed.style.visibility = ''; return; } // another conversation is shown now
    if (feed.hidden) return;
    const th = S.threads.get(sid);
    if (!th) return;
    const el = bubbleOf([...feed.querySelectorAll(`[data-mid="${CSS.escape(a.id)}"]`)], a.n);
    if (!el) {
      if (a.held || (!th.more && !a.asked)) { giveUp(key, feed); return; }
      if (!a.asked) {
        a.asked = true;
        feed.style.visibility = 'hidden';
        loadRun(sid, { from: a.id }).then((d) => { if (S[key] === a && !d?.items?.some((i) => i.id === a.id)) giveUp(key, feed); });
        setTimeout(() => { if (S[key] === a && !a.held) giveUp(key, feed); }, PLACE.findMs);
      }
      return;
    }
    const by = el.getBoundingClientRect().top - feed.getBoundingClientRect().top - a.off;
    if (Math.abs(by) >= 1) feed.scrollTop += by;
    feed.style.visibility = '';
    a.held ??= Date.now();
  }
  const holds = (feedId) => Boolean(live(feeds[feedId]));
  // The person scrolling, or pressing a key, takes over from the place being put back.
  const letGo = (feedId) => { const key = feeds[feedId]; if (S[key]?.held) S[key] = null; };
  for (const id of Object.keys(feeds)) {
    const feed = document.getElementById(id);
    if (!feed) continue;
    for (const ev of ['wheel', 'touchstart', 'mousedown']) feed.addEventListener(ev, () => letGo(id), { passive: true });
    // The conversation grows above the place as it lays out: it is put back each time.
    const col = document.getElementById(id === 'feed' ? 'col' : 'tcol');
    if (col && globalThis.ResizeObserver) new ResizeObserver(() => { if (S[feeds[id]]?.held) apply(feed, sids()[id]); }).observe(col);
  }
  addEventListener('keydown', (e) => { if (/^(Page|Arrow|Home$|End$| $)/.test(e.key)) { letGo('feed'); letGo('tfeed'); } }, true);

  // ----- where `/` opens -----
  function route(path) {
    const p = placeOfUrl(path);
    if (p) write(L, KEYS.last, { path: p, at: Date.now() });
  }
  // At the start: an address that names no place opens the one open last. Answers whether it moved.
  let booted = null; // the list it was checked against: the page may have been given one a little old
  function openLast(data) {
    if (location.pathname !== '/' || location.search) return false;
    const p = lastPlace(read(L, KEYS.last)?.path, data);
    if (!p) return false;
    history.replaceState(history.state, '', p);
    booted = data;
    return true;
  }
  // When the first list newer than that comes: the place opened is checked again. Answers where to go instead ('/'
  // when it is gone altogether), or null.
  function recheck(data) {
    if (!booted || !data || data === booted) return null;
    booted = null;
    const now = placeOfUrl(location.pathname + location.search);
    if (!now) return null;
    const p = lastPlace(now, data);
    return p === now ? null : p ?? '/';
  }

  // ----- dialogs that are places, and what is typed in them -----
  let shown = null; // the view open now, as the history entry has it
  let back = null; // a view to open again, once the page knows its sessions
  let top = null; // how far down that view was read
  let edits = null; // what was typed in Channel settings, to put back once it has opened
  const dialogBody = () => document.querySelector('#fv-main .fv-scroll, .diff-dlg .dlg-bd');
  let first = true;
  function again(state) {
    back = state?.view ?? null;
    if (first) { first = false; back = viewBack(back, read(T, KEYS.view)); write(T, KEYS.view, null); }
    top = back?.top ?? null;
    edits = back?.kind === 'edit-channel' ? read(T, KEYS.edits) : null;
    if (back) shown = back; // not written over before it is open
  }
  function reopen() {
    const v = back;
    back = null;
    const s = sids();
    if (v.kind === 'files' && (v.in === 'task' ? s.tfeed : s.feed) === v.session) open.files(v.in === 'task', v.path, v.line, top);
    else if (v.kind === 'diff') open.diff(v.session, v);
    else if (v.kind === 'outputs') open.outputs(v.session);
    else if (v.kind === 'edit-channel') {
      open.channel(v.channel)?.then?.(() => {
        const o = S.overlay;
        if (o?.kind === 'edit-channel' && !o.loading && o.was === edits?.channel) {
          S.overlay = { ...o, name: edits.name, icon: edits.icon, description: edits.description, ...(edits.notify == null ? {} : { notify: edits.notify }) };
          write(T, KEYS.edits, edits);
          render();
        }
        // The dialog was drawn again with what was typed: the cursor goes back into it, where it was.
        if (placed?.box?.startsWith('ec-')) focus = { ...placed, seen: Date.now() };
        focusBack();
      });
    }
    if (v.kind === 'diff') pendingTop = top;
    top = null;
  }
  let pendingTop = null;
  // After each draw: the history entry says which dialog is open; a dialog to open again is opened; its place in it,
  // and the cursor, go back once they can.
  function sync() {
    if (back) { if (S.data) setTimeout(() => { if (back) reopen(); }); return; }
    const v = viewOf(S.overlay, { task: sids().tfeed });
    if (!sameView(v, shown)) {
      shown = v;
      try { history.replaceState({ ...(history.state ?? {}), view: v }, ''); } catch { /* too often: the next draw says it */ }
    }
    if (S.overlay?.kind !== 'edit-channel') write(T, KEYS.edits, null);
    if (S.overlay?.kind !== 'diff') pendingTop = null;
    if (pendingTop != null && !S.overlay.loading) {
      const body = dialogBody();
      if (body && body.scrollHeight > body.clientHeight) { body.scrollTop = pendingTop; pendingTop = null; }
    }
    if (focus && Date.now() - focus.seen < 5000) focusBack({ later: true }); else focus = null;
  }
  // What is typed in Channel settings is kept as it is typed.
  document.addEventListener('input', (e) => {
    const form = e.target.closest?.('form[data-form="edit-channel"]');
    if (!form) return;
    const f = form.elements;
    write(T, KEYS.edits, editsOf(S.overlay, { name: f.name?.value, icon: f.icon?.value, description: f.description?.value, notify: f.notify?.value }));
  });
  // Whether a dialog, and what is typed in it, comes back after a reload: then the page may load itself again for an
  // update while it is open. (A question the side chat is still waiting on would be lost: that waits.)
  const keeps = (o) => Boolean(viewOf(o)) && !o.busy;
  const typedKept = (el) => Boolean((el?.closest?.('.sidechat') && !side.asking) || (S.overlay?.kind === 'edit-channel' && keeps(S.overlay) && el?.closest?.('form[data-form="edit-channel"]')));

  // ----- the cursor -----
  let focus = null; // { box, from, to, seen }: where the cursor goes back to, once that box is on the page
  let placed = null; // …and where it went
  function saveFocus() {
    const el = document.activeElement;
    const box = el?.closest?.('.sidechat') && el.matches('textarea') ? 'side' : el?.matches?.(BOXES) ? el.id : null;
    write(T, KEYS.focus, { at: Date.now(), box, from: el?.selectionStart ?? null, to: el?.selectionEnd ?? null });
  }
  function takeFocus() {
    const r = read(T, KEYS.focus);
    write(T, KEYS.focus, null);
    if (r?.box && Date.now() - r.at < PLACE.focusMs) focus = { ...r, seen: Date.now() };
    focusBack();
  }
  // The box may come a moment later (a dialog opening again): it is looked for after each draw, for a few seconds,
  // unless the person has put the cursor somewhere meanwhile.
  function focusBack({ later = false } = {}) {
    if (!focus) return;
    const el = focus.box === 'side' ? side.input : document.getElementById(focus.box);
    if (!el || el.closest('[hidden]') || el.disabled || !el.getClientRects().length) return;
    const r = focus;
    focus = null;
    placed = r;
    const now = document.activeElement;
    if (later && now && now !== document.body && now !== el) return;
    el.focus();
    if (r.from != null && el.setSelectionRange) el.setSelectionRange(Math.min(r.from, el.value.length), Math.min(r.to ?? r.from, el.value.length));
  }

  // ----- leaving the page -----
  function leave() {
    // The place as it is now, even if no scroll said so (a message sent goes to the end by itself).
    for (const [id, sid] of Object.entries(sids())) { const feed = document.getElementById(id); if (feed && !feed.hidden && feed.offsetParent) keep(sid, feed); }
    saveFocus();
    write(T, KEYS.side, side.snapshot());
    // The dialog open, as it is now (a file opened in it doesn't draw the page again), and how far down it is read.
    const v = back ? null : viewOf(S.overlay, { task: sids().tfeed });
    const body = v && dialogBody();
    write(T, KEYS.view, v ? { view: { ...v, top: body ? Math.round(body.scrollTop) : null }, at: Date.now() } : null);
  }
  addEventListener('pagehide', leave);
  document.addEventListener('visibilitychange', () => { if (document.hidden) leave(); });
  // At the start, once the page knows its sessions: the side chat as it was.
  function sideBack() {
    const s = read(T, KEYS.side);
    write(T, KEYS.side, null);
    if (s) side.restore(s);
  }

  return { keep, want, apply, holds, route, openLast, recheck, again, sync, keeps, typedKept, saveFocus, takeFocus, sideBack };
}
