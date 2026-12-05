// The channels app in a browser. One page: a sidebar of channels, the channel's chat, and a tasks panel beside it.
// Everything it shows comes from two things the server gives: the store's list (`channels list --json`, pushed when
// it changes) and a conversation's items (a chat's or a task's transcript). The page it opens with carries both for
// the address it was asked for, so it draws at once; after that it holds the end of each conversation it shows, is
// sent only what that gained, and asks for older items as you scroll up. Everything it does is a POST that becomes
// a `channels` command. The address says where you are, so links, Back and reload all work:
//   /everything                               the chat and tasks across every channel
//   /c/<channel>                              a channel's chat
//   /c/<channel>?m=<message>                  …scrolled to one message
//   /c/<channel>?pane=tasks                   …with its task list open
//   /c/<channel>?pane=tasks&task=<task id>    …with one task open beside it
//   /c/<channel>?art=<artifact id>            …with a page the chat published open beside it
//   /c/<channel>?pane=tasks&task=…&art=…      a task's page, in the chat's place, with the task beside it
import { byFile, countHtml, diffHtml, hunksOf } from './diff.js';
import { commandRank, commandsDialog, exportName, jobsDialog, pageCommand, replyAt, transcriptMarkdown } from './commands.js';
import * as C from './controls.js';
import { channelKey, finished, hitRows, markOf, neighbour, pinnedFirst, taskKey } from './finding.js';
import * as NT from './newtask.js';
import { createKept, OFF_LINE } from './kept.js';
import * as H from './hopes.js';
import { createFiles, dialogHtml, rawSrc } from './files.js';
import { createFind } from './find.js';
import { copyReport, sessionHtml, statusHtml, statusSections } from './info.js';
import { createPins, createReader } from './marks.js';
import { markedName, openMarkup } from './markup.js';
import { createSide } from './side.js';
import { createPreview, fileCard, outputsHtml, previewHtml, sentFor, sentHtml, sentUrl } from './preview.js';
import { mentionAt, mentionHtml, mentionPut } from './mention.js';
import { canQueue, laterOf, queueHint, queueHtml, suggestionOf, unreadCap, unreadOf } from './queue.js';
import * as OB from './outbox.js';
import { drawPush, loadPush, pushActs, pushOn, startPush } from './push.js';
import { highlight } from './highlight.js';
import { ic, st } from './icons.js';
import { createPacer, tidyPartial, tokenWords, turnLine } from './stream.js';
import { jobsOf, workHtml as stripHtml } from './work.js';
import { age, blockHtml, blocksOf, dayLine, doingWords, esc, gained, linker, modelName, promptOptions, quoted, quoteOf, routineSlug, running, scheduleParts, scheduleSpec, took, waitsOf } from './text.js';
import { answeredHtml, answeredWords, answerOf, answersAsk, answersOf, askHtml, askState, formValues, saidAnswer } from './ask.js';
import { joinWords, listen, listMics, openMic, unheard, WHY } from './voice.js';

const $ = (sel, el = document) => el.querySelector(sel);
const EVERYTHING = 'everything';
const S = {
  data: null, // the store's list
  threads: new Map(), // session id → { epoch, v, items, more, working, model, … }: a run of it, to its end
  hash: '', // the list's mark, as the server gave it
  anchor: null, // { sid, id, off }: the message a reload should come back to, and where it sat
  tanchor: null, // the same, for the task beside the chat
  reads: new Map(), // task ref → { key, summary } (`channels read`, for a held prompt's options)
  route: { channel: null, pane: null, task: null, m: null, art: null, pages: false, inn: null },
  pg: { list: [], loaded: false, off: null, q: '', sel: null, keys: false, seen: null, cards: new Map() }, // Pages: every channel's, what is typed to find one, the one the arrows are on
  arts: { channel: null, list: [] }, // the pages published in the channel shown
  artSeen: new Set(), // publishes already seen, so one that arrives while you watch can open by itself
  open: new Set(), // folded steps opened
  details: new Map(), // folded steps id → { sig, steps }: its steps in full (asked for when opened)
  pending: new Map(), // channel id, or a task's ref → the outbox's messages not yet in the transcript (web/outbox.js)
  shells: new Map(), // id → a `!` command the server is running, or has just run: what it printed, as lines
  partials: new Map(), // session id → the words a chat the host runs is writing now
  doing: new Map(), // session id → what its turn is doing: { phase, tokens, thought }
  links: new Map(), // session id → how links are drawn in what it is writing
  note: null, // { channel, text }: a line about the last message sent to a chat (it moved)
  cmds: new Map(), // a message box's key → what its session has: { at, loading, how, why, commands, models }
  slash: null, // the / menu: { box, q, i, browse } (`browse`: opened from its button, over words already typed)
  slashShut: null, // the words the / menu was closed on with Escape: it stays closed until they change
  mention: null, // the list after an "@": { box, start, q, i, items, error }
  mentionShut: null,
  mpick: null, // a control's menu by a message box: { box, menu: model|mode|context|usage, key, busy, error, data }
  usage: null, // the account's limits, as last asked: { limits, error }
  recall: null, // a sent message brought back with ↑: { box, n, text }
  picks: new Map(), // task ref → { step, answers: [] } in a question form
  asks: new Map(), // a held request's id → what is picked in its form (web/ask.js askState)
  typed: {}, // a box in such a form → what is typed or ticked in it, kept through redraws
  trouble: null,
  ver: null, // what the server runs: { version, build, page, since }
  grace: 0, // until when a server that said it is starting again isn't "not answering"
  typedAt: 0, // when a key was last pressed
  starting: new Set(), // channels whose chat is being started
  resolvedOpen: false,
  nt: null, // the New task dialog: { channel, machine, folder, model, mode, effort, opts, loading, busy, error, started }
  found: null, // what the switcher found inside conversations: { q, hits, unread, error }
  fresh: new Set(), // channels whose chat finished a turn while you were elsewhere
  visited: null, // the channel and task last looked at, so a mark is taken off on arriving, not while there
  overlay: null, // { kind: 'new-channel' | 'edit-channel' | 'pages', … }
  source: null,
  sourceKey: '',
  atts: new Map(), // a message box's key → the files waiting to go with its next message
  reply: new Map(), // a message box's key → { who, text } it replies to
  notes: {}, // a message box → a line it has to say (why it can't listen, a file still going)
  menu: null, // the menu open at the pointer
  lightbox: null, // { list: [{ url, name }], i }: a picture shown large
  voice: null, // { box, held, stop, cancel } while listening
  hearing: null, // the microphone it is listening to, once open: { name, missing, level }
  lastBox: 'say', // the message box last written in
  pt: { x: 0, y: 0 }, // where the pointer last pressed
  live: new Map(), outputs: new Map(), unseen: new Map(), // a session → what its running jobs are doing now, by job id
  workOpen: {}, // `${session}:${job id}` → opened
  layer: null, // the switcher or the keys sheet: { kind, q, i }
  jump: {}, // a conversation's scroller → { key, read }: how much of it was read at its end
  offline: false, // the server stopped answering
  noNet: false, // …because this device has no network
  routedKey: null, // the channel and task the page last set itself up for
  feedKey: null, // the chat and message the feed was last scrolled for
  mDone: null, // the linked message already scrolled to
  panKey: null,
  html: {},
};
// The messages on their way, kept in this browser until the conversation has them (web/outbox.js).
const outbox = OB.createOutbox({ tab: OB.tabId(), send: OB.sendJson, done: (e, how, body) => sentDone(e, how, body), changed: () => { syncPending(); render(); } });

// ---------- the store ----------
const allChannels = () => S.data?.channels ?? [];
const openChannels = () => allChannels().filter((c) => !c.archived_at && !c.everything);
const everything = () => allChannels().find((c) => c.everything && !c.archived_at) ?? null;
const channelNamed = (name) => allChannels().find((c) => c.name === name) ?? null;
const current = () => channelNamed(S.route.channel);
const refOf = (t) => t.id ?? `${t.machine}/${t.session_id}`;
// A store with a command of its own (channels web --command) says what that command can do, and whether tasks on
// its other machines read here; this repo's own store does everything the page offers, for this computer's tasks.
const can = (f) => !S.data?.web || S.data.web.features.includes(f);
const readable = (t) => Boolean(t) && (t.machine === S.data?.machine || Boolean((S.data?.far || S.data?.web?.far) && t.machine !== 'cloud'));
// Whether the page was opened on the computer that serves it, or from another one (through a server's own address).
const HERE = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
// The host this page talks to is the server's own: a task on another machine is never its.
// One on another computer counts once that computer has said how its host holds it.
const farHosted = (t) => (t?.session_id && S.data?.machine && t.machine !== S.data.machine ? S.data.hosted?.[t.session_id] ?? null : null);
const hostedHere = (t) => t?.runs_on === 'host' && (!S.data?.machine || t.machine === S.data.machine || Boolean(farHosted(t) && !farHosted(t).old));
// For a task on another computer, its host there says whether it is working, sooner than the list does.
const taskBusy = (t) => { const h = farHosted(t); return h && !h.old && !h.down ? Boolean(h.working) : t?.standing === 'working'; };
const where = () => (HERE ? 'this computer' : S.data?.machine || 'the server');
const liveTasks = (c) => (c?.tasks ?? []).filter((t) => !t.dismissed && !t.superseded_by);
const needs = (t) => t.standing === 'needs';
// What the channel's chat itself waits on: a question of its own, or a permission prompt (null when nothing).
const chatPrompt = (c) => (c?.chat?.session_id ? S.data?.chat_prompts?.[c.chat.session_id] ?? null : null);
const needCount = (c) => liveTasks(c).filter(needs).length + (chatPrompt(c) ? 1 : 0);
const everyTask = () => allChannels().flatMap((c) => (c.tasks ?? []).map((t) => ({ ...t, channel: c.name })));
const taskByRef = (ref) => everyTask().find((t) => refOf(t) === ref) ?? null;
// The tasks a channel's chat can speak of: its own, and every channel's for Everything.
const tasksFor = (c) => (c?.everything ? everyTask() : (c?.tasks ?? []).map((t) => ({ ...t, channel: c.name })));
const ringOf = (t) => (t.dismissed ? st.d : needs(t) ? st.n : t.standing === 'working' ? st.w : t.state === 'failed' ? st.f : st.r);
const stateWords = (t) => (t.starting ? 'Starting…' : t.dismissed ? 'Resolved' : needs(t) ? 'Needs you' : t.standing === 'working' ? 'Working' : t.state === 'failed' ? 'Stopped' : t.unread ? 'New replies' : t.standing === 'ready' ? 'Ready for review' : 'Idle');
const stateClass = (t) => (t.dismissed ? '' : needs(t) ? 'need-tx' : t.standing === 'working' ? 'acc-tx' : t.state === 'failed' ? 'warn-tx' : t.unread ? 'acc-tx' : t.standing === 'ready' ? 'ok-tx' : '');
const machineIcon = (m) => (m === 'cloud' ? 'cloud' : (m === S.data?.machine) === !S.data?.web ? 'laptop' : 'server');

// ---------- addresses ----------
const pathOf = (name) => (name === EVERYTHING ? '/everything' : `/c/${encodeURIComponent(name)}`);
function href({ channel = S.route.channel, pane = null, task = null, m = null, art = null } = {}) {
  const q = new URLSearchParams();
  if (m) q.set('m', m);
  if (pane || task) q.set('pane', 'tasks');
  if (task) q.set('task', task);
  if (art) q.set('art', art);
  const s = q.toString();
  return `${pathOf(channel)}${s ? `?${s}` : ''}`;
}
function readRoute() {
  const u = new URL(location.href);
  const m = /^\/c\/([^/]+)\/?$/.exec(u.pathname);
  const channel = u.pathname === '/everything' ? EVERYTHING : m ? decodeURIComponent(m[1]) : null;
  const task = u.searchParams.get('task');
  const pages = u.pathname === '/pages';
  return { channel, pane: !pages && (u.searchParams.get('pane') === 'tasks' || task) ? 'tasks' : null, task: pages ? null : task, m: u.searchParams.get('m'), art: u.searchParams.get('art'), pages, inn: pages ? u.searchParams.get('in') : null };
}
function go(to, { replace = false } = {}) {
  const url = typeof to === 'string' ? to : href(to);
  if (url !== location.pathname + location.search) history[replace ? 'replaceState' : 'pushState'](null, '', url);
  S.route = readRoute();
  S.overlay = null;
  routed();
}
// A task that moved keeps its link working: its address follows it to the channel it is in now.
function settle() {
  const r = S.route;
  if (!S.data || r.pages) return;
  if (!r.channel || !channelNamed(r.channel)) {
    const first = everything() ?? openChannels()[0];
    if (first && !r.channel) return go({ channel: first.name }, { replace: true });
  }
  if (r.task) {
    const t = taskByRef(r.task);
    const here = current();
    if (t && here && !here.everything && t.channel !== here.name) go({ channel: t.channel, pane: 'tasks', task: r.task }, { replace: true });
  }
}

// ---------- talking to the server ----------
// Asks the server to do something. Answers what it said, or null after saying what went wrong; with `quiet`, the
// caller shows the trouble itself and gets { error }.
async function post(path, data, { quiet = false } = {}) {
  try {
    const r = await fetch(`/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(out.error || 'That didn\'t work.');
    return out;
  } catch (err) {
    const text = err instanceof TypeError ? `Channels on ${where()} didn’t answer, so this may not have been done. Try again in a moment.` : err.message;
    if (quiet) return { error: text };
    trouble(text);
    return null;
  }
}
// A line over the chat's message box, or (`pan`) over the task's.
function trouble(text, { pan = false } = {}) {
  S.trouble = text;
  S.troublePan = pan;
  render();
  clearTimeout(trouble.timer);
  trouble.timer = setTimeout(() => { S.trouble = null; render(); }, 9000);
}
// The store's list as the server sent it (`S.base`, as text), with the changes made here that it doesn't show yet
// (web/hopes.js) made on a fresh copy of it: that copy is `S.data`.
const hopes = H.createHopes();
function takeState(text) { S.base = text; return hopes.apply(JSON.parse(text)); }
function restate() { if (S.base) S.data = hopes.apply(JSON.parse(S.base)); }
// A change shown at once (`hope`: a put/done pair from web/hopes.js), then asked of the server: when it refuses, the
// change is taken back and why is said (in a line, or by `fail`). Answers what the server said, or null.
async function hoping(hope, path, data, { pan = false, fail = null } = {}) {
  const h = hopes.add(hope);
  restate();
  render();
  const r = await post(path, data, { quiet: true });
  if (r.error) { hopes.drop(h); restate(); if (fail) fail(r.error); else trouble(r.error, { pan }); return null; }
  hopes.took(h);
  // A list that never shows it lets the server's word win after a while: drawn again then.
  setTimeout(() => { restate(); render(); }, H.LATE + 50);
  return r;
}
// A file of a task on another computer is brought whole before it is saved, so that when it can't be (too big, an
// older channels there) the page says why, where it was asked for, instead of the browser reporting a failed download.
function saveFar(link) {
  const href = link.getAttribute('href') ?? '';
  const sid = /^\/api\/(?:files\/download|sent)\?session=([^&]+)/.exec(href)?.[1];
  if (!sid || !S.threads.get(decodeURIComponent(sid))?.away) return false;
  const name = link.getAttribute('download');
  const dialog = link.closest('.dlg, .lbx');
  const pan = Boolean(link.closest('#pan'));
  fetch(href).then(async (r) => {
    if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? 'That file couldn’t be downloaded.');
    const url = URL.createObjectURL(await r.blob());
    Object.assign(document.createElement('a'), { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }).catch((err) => {
    const why = err instanceof TypeError ? `Channels on ${where()} didn’t answer, so nothing was downloaded.` : err.message;
    if (!dialog?.isConnected) { trouble(why, { pan }); return; }
    dialog.querySelector(':scope > .trouble')?.remove();
    dialog.firstElementChild.after(Object.assign(document.createElement('div'), { className: 'trouble', role: 'alert', textContent: why }));
  });
  return true;
}
const sessionsWanted = () => {
  const out = [];
  const c = current();
  if (c?.chat?.session_id) out.push(c.chat.session_id);
  const t = S.route.task ? taskByRef(S.route.task) : null;
  if (t?.session_id) out.push(t.session_id);
  return out;
};
function connect() {
  const want = sessionsWanted();
  const key = want.join(',');
  if (S.source && key === S.sourceKey && S.source.readyState !== EventSource.CLOSED) return;
  S.source?.close();
  S.sourceKey = key;
  // What this page already holds goes with the request, so only what differs comes back.
  const held = want.map((s) => { const th = S.threads.get(s); return `thread=${s}${th?.epoch && !th.missing ? `~${th.epoch}~${th.v}` : ''}`; });
  const src = new EventSource(`/api/events?${[...held, ...(S.hash ? [`state=${S.hash}`] : [])].join('&')}`);
  S.source = src;
  src.addEventListener('state', (e) => {
    const next = takeState(e.data);
    for (const name of finished(S.data, next)) if (name !== current()?.name || document.hidden) S.fresh.add(name);
    S.data = next;
    S.hash = e.lastEventId || '';
    K.prune(keptAlive);
    for (const id of S.asks.keys()) if (!Object.values(next.chat_prompts ?? {}).some((p) => p?.id === id)) S.asks.delete(id);
    tellOutside();
    settle();
    connect();
    look();
    settlePending();
    // The address is acted on once what it names is known: after a reload that is now, not at the first draw.
    if (routeKey() !== S.routedKey) routed(); else render();
    reopenNt();
  });
  src.addEventListener('thread', (e) => { const d = JSON.parse(e.data); const was = S.threads.get(d.session)?.working; const t = takeThread(d); if (!t) return; tellDone(was, t); settlePending(); sawArts(t, true); render(); });
  src.addEventListener('partial', (e) => {
    const d = JSON.parse(e.data);
    const had = S.partials.has(d.session);
    if (d.text) S.partials.set(d.session, d.text); else S.partials.delete(d.session);
    pacer.set(d.session, d.text);
    // The words themselves are paced onto the page as they come; the whole page is drawn when a reply begins or ends.
    if (!d.text || !had || !document.querySelector(`[data-writing="${d.session}"]`)) render();
  });
  src.addEventListener('progress', (e) => progressed(JSON.parse(e.data)));
  src.addEventListener('shells', (e) => { S.shells = new Map(); for (const d of JSON.parse(e.data)) takeShell(d); render(); });
  src.addEventListener('shell', (e) => { takeShell(JSON.parse(e.data)); drawShells(); });
  src.addEventListener('shell-gone', (e) => { S.shells.delete(JSON.parse(e.data).id); render(); });
  src.addEventListener('trouble', (e) => trouble(JSON.parse(e.data).text));
  src.addEventListener('hello', (e) => { S.ver = JSON.parse(e.data); K.kick(); freshen(); render(); });
  // The server is starting again on a new version: it answers again in a moment, which isn't "not answering".
  src.addEventListener('restarting', () => {
    S.grace = Date.now() + RESTART_MS;
    setTimeout(() => { if (S.source?.readyState !== EventSource.OPEN && !S.offline) { S.offline = true; render(); } }, RESTART_MS + 100);
  });
  src.onopen = () => {
    if (S.source !== src) return;
    // Cards stay as they are until what is told has arrived, so a card being typed into is left alone.
    if (S.shells.size) setTimeout(render, 500);
    S.doing.clear(); // told again by the server
    S.shells.clear();
    outbox.wake(); // what waited for the server goes now
    if (S.offline) { S.offline = false; render(); }
  };
  src.onerror = () => {
    if (S.source !== src) return;
    if (!S.offline && Date.now() > S.grace) { S.offline = true; render(); }
    // The browser tries again by itself unless it gave up: then this does.
    if (src.readyState === EventSource.CLOSED) { S.source = null; S.sourceKey = ''; setTimeout(connect, 3000); }
  };
}
// What the server says of a conversation: a run of it (its end, or the run this page asked for), or what it gained
// since the run this page holds. Answers the conversation as it is held now.
function takeThread(d) {
  const had = S.threads.get(d.session);
  if (d.since == null) {
    // The server read the conversation afresh while this page had read further back in it: the place is kept, by
    // asking for the run from the oldest item held.
    if (d.fresh && had?.items?.length > d.items.length && d.more && !d.items.some((i) => i.id === had.items[0].id)) { loadRun(d.session, { from: had.items[0].id }); return null; }
    S.threads.set(d.session, d);
    return d;
  }
  const now = gained(had, d);
  if (!now) { loadRun(d.session); return null; }
  S.threads.set(d.session, now);
  return now;
}
// A run of a conversation, asked for: its end, or from one item on (`from`).
const runs = new Map();
function loadRun(sid, { from = null } = {}) {
  const key = `${sid}|${from ?? ''}`;
  if (runs.has(key)) return runs.get(key);
  const p = fetch(`/api/thread?session=${sid}${from ? `&from=${encodeURIComponent(from)}` : ''}`).then((r) => r.json()).then((d) => {
    if (!d.session) return null;
    S.threads.set(d.session, d);
    sawArts(d, false);
    settlePending();
    render();
    return d;
  }).catch(() => null).finally(() => runs.delete(key));
  runs.set(key, p);
  return p;
}
// The items before the oldest one held, put above it. What is being read stays where it is on the screen.
async function loadOlder(sid, feedId) {
  const th = S.threads.get(sid);
  if (!th?.more || !th.items?.length || runs.has(`${sid}|older`)) return;
  const first = th.items[0].id;
  const p = fetch(`/api/thread?session=${sid}&before=${encodeURIComponent(first)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  runs.set(`${sid}|older`, p);
  const d = await p;
  runs.delete(`${sid}|older`);
  const now = S.threads.get(sid);
  if (!d?.items || !now || now.epoch !== d.epoch || now.items[0]?.id !== first) return;
  const feed = $(`#${feedId}`);
  const below = feed.scrollHeight - feed.scrollTop;
  S.threads.set(sid, { ...now, items: [...d.items, ...now.items], more: d.more && d.items.length > 0 });
  render();
  feed.scrollTop = feed.scrollHeight - below;
  wantOlder();
}
// Older items are fetched before the top of what is held comes into view.
function wantOlder() {
  const c = current();
  const t = S.route.task ? taskByRef(S.route.task) : null;
  for (const [sid, id] of [[c?.chat?.session_id, 'feed'], [t?.session_id, 'tfeed']]) {
    const feed = $(`#${id}`);
    if (sid && feed && !feed.hidden && feed.offsetParent && feed.scrollTop < 1200 && S.threads.get(sid)?.more && !(S.anchor?.sid === sid)) loadOlder(sid, id);
  }
}
// Where the chat is being read, kept for a reload to come back to: the first message in view, and how far down
// the screen it sits. Nothing is kept while the chat is read at its end.
function keepPlace(sid = current()?.chat?.session_id, feed = $('#feed')) {
  if (!sid || (feed.id === 'feed' ? S.anchor : S.tanchor)) return;
  try {
    if (nearBottom(feed)) { sessionStorage.removeItem(`at:${sid}`); return; }
    const top = feed.getBoundingClientRect().top;
    const el = [...feed.querySelectorAll('[data-mid]')].find((x) => x.getBoundingClientRect().bottom > top + 4);
    if (el) sessionStorage.setItem(`at:${sid}`, JSON.stringify({ id: el.dataset.mid, off: Math.round(el.getBoundingClientRect().top - top) }));
  } catch { /* storage is off: a reload opens at the end */ }
}
const routeKey = () => `${current()?.id ?? ''}|${S.route.task && taskByRef(S.route.task) ? S.route.task : ''}`;

// ---------- moving to a new version ----------
// An update installs by itself, and the server starts again on it by itself. The page then holds code older than
// the server's (the server says which code it serves; this page carries the id of the code it was drawn from), so it
// loads itself again: at a moment when nothing would be lost. What is typed in a message box is kept as that box's
// draft and is back, with the cursor where it was, after the load, as are the files and reply going with it and the
// New task dialog (web/kept.js); anything else half done (a menu, a file on its way whose bytes couldn't be put away,
// a question half answered, a message not yet in the conversation) makes it wait, as does typing.
const RESTART_MS = 15_000;
const PAGE = document.querySelector('meta[name="channels-page"]')?.content ?? null;
const RESUME = 'channels:resume';
const stale = () => Boolean(PAGE && S.ver?.page && S.ver.page !== PAGE);
function quiet() {
  if (S.overlay || S.layer || S.lightbox || S.menu || S.voice || S.picks.size) return false;
  if (Object.values(S.data?.chat_prompts ?? {}).some((p) => S.asks.has(p.id) || Object.entries(S.typed).some(([k, v]) => v && k.startsWith(`${p.id}:`)))) return false;
  // Files that arrived or whose bytes are put away, the reply strip (web/kept.js) and messages on their way (the outbox)
  // come back after it; unless this browser won't keep them.
  if (!K.safe() || (outbox.off && [...S.pending.values()].some((l) => l.length))) return false;
  const el = document.activeElement;
  if (el?.matches?.('input, textarea, [contenteditable]') && !el.matches('#say, #tsay, #nsay, #addbox input') && el.value) return false;
  return document.hidden || Date.now() - S.typedAt > 3000;
}
function freshen() {
  if (!stale()) return;
  clearTimeout(freshen.timer);
  if (!quiet()) { freshen.timer = setTimeout(freshen, 1000); return; }
  const el = document.activeElement;
  for (const box of ['say', 'tsay', 'nsay']) saveDraft(box);
  try { sessionStorage.setItem(RESUME, JSON.stringify({ at: Date.now(), box: el?.matches?.('#say, #tsay') ? el.id : null, from: el?.selectionStart ?? null, to: el?.selectionEnd ?? null })); } catch { /* the draft is kept all the same */ }
  if (freshen.going) return;
  freshen.going = true;
  K.flush().then(() => location.reload()); // a file's bytes being put away are, first
}
// After such a load: the cursor back where it was, once the box has its draft again.
function resume() {
  let r = null;
  try { r = JSON.parse(sessionStorage.getItem(RESUME)); sessionStorage.removeItem(RESUME); } catch { /* none */ }
  if (!r?.box || Date.now() - r.at > 60_000) return;
  const el = $(`#${r.box}`);
  if (!el || el.closest('[hidden]')) return;
  el.focus();
  if (r.from != null) el.setSelectionRange(Math.min(r.from, el.value.length), Math.min(r.to ?? r.from, el.value.length));
}
// What a held question offers comes from `channels read`: asked for once for each thing a task says.
async function look() {
  for (const t of everyTask()) {
    if (!needs(t) || t.dismissed) continue;
    const ref = refOf(t);
    const key = `${t.said?.at ?? ''}:${t.state}`;
    if (S.reads.get(ref)?.key === key) continue;
    S.reads.set(ref, { key, summary: null });
    S.picks.delete(ref);
    fetch(`/api/task?ref=${encodeURIComponent(ref)}`).then((r) => (r.ok ? r.json() : null)).then((d) => { if (d?.summary) { S.reads.set(ref, { key, summary: d.summary }); render(); } }).catch(() => {});
  }
}
// What the page shows as just sent comes from the outbox: a message the server took stays until its conversation has it.
function syncPending() {
  S.pending = new Map([...OB.shown(outbox.list())].map(([k, l]) => [k, l.map((e) => ({ ...e, at: e.acceptedAt ?? e.at }))]));
}
function settlePending() {
  syncPending();
  const gone = [];
  const look = (key, sid, max) => {
    const th = sid ? S.threads.get(sid) : null;
    if (th) for (const p of S.pending.get(key) ?? []) if (p.state === 'accepted' && !waits(p, th, max)) gone.push(p.id);
  };
  for (const c of allChannels()) look(c.id, c.chat?.session_id, 120_000);
  for (const t of everyTask()) look(refOf(t), t.session_id, 60_000);
  for (const id of gone) outbox.drop(id);
  if (gone.length) syncPending();
}
// The server's answer to a message from the outbox. A refusal puts the words (and files) back, with the reason.
function sentDone(e, how, body) {
  if (how === 'accepted') {
    if (body.note && e.kind === 'chat') S.note = { channel: e.key, text: body.note };
    if (body.shell) outbox.drop(e.id); // a command the server runs shows in a card of its own from here on
  }
  if (how === 'refused') putBack(e, body.error ?? 'That didn’t work.');
  syncPending();
  render();
}
// A message back in its box: in the box when it is shown, else in front of the conversation's draft. Nothing typed
// since is lost.
function putBack(e, why) {
  const task = e.kind === 'task';
  const box = task ? 'tsay' : 'say';
  const here = task ? S.route.task === e.key : current()?.id === e.key;
  const ta = $(`#${box}`);
  const join = (had) => [e.text, `${had ?? ''}`.trim()].filter(Boolean).join('\n\n');
  if (here && ta) { ta.value = join(ta.value); grow(ta); saveDraft(box); } else {
    const k = task ? `draft:t:${e.key}` : `draft:${e.key}`;
    try { const v = join(localStorage.getItem(k)); if (v) localStorage.setItem(k, v); } catch { /* storage is off: the line below says what it was */ }
  }
  const key = `${task ? 't' : 'c'}:${e.key}`;
  if (e.files?.length) K.setAtts(key, [...e.files.map((f) => ({ ...f, key: f.id, url: f.kind === 'image' ? fileUrl(f) : null, sub: 'Not sent yet' })), ...(S.atts.get(key) ?? [])]);
  if (why) trouble(why, { pan: task });
}
// Whether a message sent from here still waits to show in its conversation. It stops waiting when the conversation
// has it, when a turn that began after it has ended (it was taken some other way: a command, an answer in place),
// or after a while.
function waits(p, th, max) {
  if (Date.now() - p.at > max) return false;
  const later = th.items.filter((i) => Date.parse(i.at) >= p.at - 5000);
  if (later.some((i) => (i.t === 'me' || i.t === 'relay' || i.t === 'shell') && i.text.trim().replace(/^!\s*/, '!') === p.text.trim().replace(/^!\s*/, '!'))) return false;
  return th.working || !later.some((i) => i.t === 'ai' || i.t === 'steps' || i.t === 'stopped' || i.t === 'out');
}

// ---------- artifacts: the pages a chat or task publishes ----------
// A page by its artifact's id, from the conversations open or the channel's list.
function artOf(id) {
  const c = current();
  const t = S.route.task ? taskByRef(S.route.task) : null;
  for (const s of [t?.session_id, c?.chat?.session_id]) {
    const it = s ? S.threads.get(s)?.items.findLast((i) => i.t === 'artifact' && i.art === id) : null;
    if (it) return it;
  }
  return S.arts.list.find((a) => a.art === id) ?? S.pg.list.find((a) => a.art === id) ?? null;
}
async function loadArts() {
  const c = current();
  if (!c) return;
  const d = await fetch(`/api/artifacts?channel=${encodeURIComponent(c.name)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (d && current()?.name === d.channel) { S.arts = { channel: d.channel, list: d.artifacts ?? [] }; render(); }
  if (d && (d.off?.text ?? null) !== (S.pg.off?.text ?? null)) { S.pg.off = d.off ?? null; render(); }
}
// What a conversation has published. A page published while you watch the chat opens beside it by itself, when
// nothing else is open there; the channel's list is read again for anything new.
function sawArts(th, live) {
  let fresh = false;
  for (const it of th.items ?? []) {
    if (it.t !== 'artifact') continue;
    const key = `${it.art}:${it.call}`;
    if (S.artSeen.has(key)) continue;
    S.artSeen.add(key);
    fresh = true;
    const c = current();
    const quiet = !S.route.pane && !S.route.art && !S.overlay && !S.layer && !S.lightbox && !S.menu;
    if (live && it.page && quiet && c?.chat?.session_id === th.session && Date.now() - Date.parse(it.at) < 60_000) go({ art: it.art, m: S.route.m });
  }
  if (fresh && live) { loadArts(); loadPages(); }
}

// ---------- Pages: everything published, in every channel ----------
// Which version of each page has been opened here, so one that is new or published again can say so. The first
// time, everything already there counts as seen.
const SEEN = 'pages:seen';
const seenKey = (a) => `${a.v ?? a.at ?? ''}`;
function seenMap() { try { return JSON.parse(localStorage.getItem(SEEN) ?? 'null'); } catch { return null; } }
function markSeen(a) {
  if (!a?.art) return;
  const m = S.pg.seen ?? {};
  if (m[a.art] === seenKey(a)) return;
  m[a.art] = seenKey(a);
  S.pg.seen = m;
  try { localStorage.setItem(SEEN, JSON.stringify(m)); } catch { /* storage is full or off */ }
}
const isNew = (a) => Boolean(S.pg.seen) && S.pg.seen[a.art] !== seenKey(a);
const pagesHref = ({ inn = S.route.pages ? S.route.inn : null, art = null } = {}) => { const q = new URLSearchParams(); if (inn) q.set('in', inn); if (art) q.set('art', art); const s = q.toString(); return `/pages${s ? `?${s}` : ''}`; };
async function loadPages() {
  const d = await fetch('/api/artifacts').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!d) return;
  const list = d.artifacts ?? [];
  // The server is still finding what was published: ask again soon, and on a first visit wait for all of it
  // before taking what is there as already seen.
  if (d.reading) { clearTimeout(loadPages.again); loadPages.again = setTimeout(loadPages, 1500); }
  if (!S.pg.seen && (!d.reading || seenMap())) { S.pg.seen = seenMap(); if (!S.pg.seen) { S.pg.seen = {}; for (const a of list) S.pg.seen[a.art] = seenKey(a); try { localStorage.setItem(SEEN, JSON.stringify(S.pg.seen)); } catch { /* off */ } } }
  const same = S.pg.loaded && JSON.stringify(list) === JSON.stringify(S.pg.list) && (d.off?.text ?? null) === (S.pg.off?.text ?? null);
  S.pg.off = d.off ?? null;
  S.pg.list = list;
  S.pg.loaded = true;
  if (!same) render();
}
// Where a page came from, in words and as a place to go: its task while that still exists, else its channel's chat.
const pageTask = (a) => (a.from?.kind === 'task' ? taskByRef(a.from.ref) : null);
const pageFrom = (a) => (a.from?.kind === 'task' ? a.from.name || 'A task' : 'The chat');
const pageHome = (a) => { const t = pageTask(a); return href({ channel: a.from?.channel, pane: t ? 'tasks' : null, task: t ? refOf(t) : null, art: a.page ? a.art : null }); };
// The pages shown: the channel picked, and the words typed (in a page's name, its channel, or what made it).
function pagesShown() {
  const words = S.pg.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const inn = S.route.inn;
  return S.pg.list.filter((a) => (!inn || a.from?.channel === inn) && words.every((w) => `${a.title} #${a.from?.channel ?? ''} ${pageFrom(a)}`.toLowerCase().includes(w)));
}
const dayGroup = (iso, now = new Date()) => {
  const d = new Date(iso);
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86_400_000);
  return !Number.isFinite(days) ? 'Earlier' : days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? 'This week' : 'Earlier';
};
const pageWhen = (iso) => { const d = new Date(iso); return Date.now() - d < 48 * 3_600_000 ? age(iso) : d.toLocaleDateString([], { month: 'short', day: 'numeric' }); };
// The grid. Each page's card is made once and kept: only what changed in it is touched, so a page already drawn
// small isn't drawn again because another was published, the minute turned, or the list was narrowed by typing.
const PG_W = 1200;
const PG_FEW = 8;
function drawPages() {
  const bd = $('#pg-bd');
  const shown = new Set(pagesShown().map((a) => a.art));
  const open = S.route.art;
  const cards = S.pg.cards;
  const want = [];
  let group = null;
  const groupsShown = new Set();
  for (const a of S.pg.list) {
    const g = dayGroup(a.at);
    if (g !== group) { want.push(`g:${g}`); group = g; }
    want.push(a.art);
    if (shown.has(a.art)) groupsShown.add(g);
    let el = cards.get(a.art);
    if (!el) {
      el = document.createElement('a');
      el.className = 'pc';
      el.dataset.art = a.art;
      el.innerHTML = '<span class="pth"></span><span class="pmt"><b><i class="nd" hidden></i><span class="pt"></span></b><small><span class="pw"></span><span class="pa"></span></small></span>';
      cards.set(a.art, el);
    }
    const th = el.firstChild;
    if (a.page) {
      let f = th.querySelector('iframe');
      if (!f) { th.className = 'pth'; th.innerHTML = '<iframe sandbox="allow-scripts" loading="lazy" tabindex="-1" aria-hidden="true" scrolling="no" title=""></iframe>'; f = th.firstChild; }
      if (f.getAttribute('src') !== artSrc(a)) f.setAttribute('src', artSrc(a));
      el.setAttribute('href', pagesHref({ art: open === a.art ? null : a.art }));
      el.dataset.nav = '';
      el.removeAttribute('target');
    } else {
      if (!th.classList.contains('flat')) { th.className = 'pth flat'; th.innerHTML = `${ic('out', 22)}<span>Opens on claude.ai</span>`; }
      el.setAttribute('href', a.url);
      el.target = '_blank';
      el.rel = 'noopener noreferrer';
      delete el.dataset.nav;
    }
    const fresh = isNew(a);
    el.classList.toggle('new', fresh);
    el.classList.toggle('sel', open === a.art || (S.pg.keys && S.pg.sel === a.art));
    el.hidden = !shown.has(a.art);
    el.querySelector('.nd').hidden = !fresh;
    el.querySelector('.pt').textContent = a.title;
    const sub = `#${a.from?.channel ?? ''} · ${pageFrom(a)}${a.page ? timesWords(a.n) : ''}`;
    const who = el.querySelector('.pw');
    if (who.textContent !== sub) { who.textContent = sub; who.title = sub; }
    const when = pageWhen(a.at);
    if (el.querySelector('.pa').textContent !== when) el.querySelector('.pa').textContent = when;
    el.setAttribute('aria-label', `${a.title}${fresh ? ', new' : ''}, from ${pageFrom(a)} in #${a.from?.channel ?? ''}`);
  }
  for (const [id, el] of cards) if (!want.includes(id)) { el.remove(); cards.delete(id); }
  for (const h of [...bd.querySelectorAll('.pgrp')]) if (!want.includes(`g:${h.textContent}`)) h.remove();
  // In order, moving nothing that is already in its place: a frame that moves is drawn again.
  let at = bd.firstElementChild;
  for (const key of want) {
    let el = key.startsWith('g:') ? [...bd.querySelectorAll('.pgrp')].find((h) => h.textContent === key.slice(2)) : cards.get(key);
    if (!el) { el = document.createElement('div'); el.className = 'pgrp'; el.textContent = key.slice(2); }
    if (key.startsWith('g:')) el.hidden = shown.size <= PG_FEW || !groupsShown.has(key.slice(2));
    if (el === at) at = at.nextElementSibling; else bd.insertBefore(el, at);
  }
  const none = $('#pg-none');
  none.hidden = shown.size > 0 || !S.pg.loaded;
  if (!none.hidden) {
    const q = S.pg.q.trim();
    put('pg-none', !S.pg.list.length ? (S.pg.off ? `<div class="hero">${ic('pages', 30)}<h1>Pages are off here</h1><p>${esc(S.pg.off.text)}</p><p>Until then a chat or a task can still write a page as a file; it just can’t publish it, so nothing shows here.</p></div>` : `<div class="hero">${ic('pages', 30)}<h1>No pages yet</h1><p>When a chat or a task publishes a page (a report, a dashboard, a small tool), it shows up here. Ask one for a page to try it.</p></div>`) : `<div class="hero"><p>${q ? `No page called “${esc(q)}”${S.route.inn ? ` in #${esc(S.route.inn)}` : ''}.` : `Nothing published in #${esc(S.route.inn ?? '')} yet.`}</p></div>`);
  }
  bd.hidden = shown.size === 0;
  // Pages from before artifacts were turned off stay; a line above them says no new one can come.
  const off = $('#pg-off');
  off.hidden = !S.pg.off || !S.pg.list.length;
  if (!off.hidden) put('pg-off', `${ic('warn', 14)}<span>No new pages can be published: ${esc(S.pg.off.text)}</span>`);
  bd.classList.toggle('few', shown.size <= PG_FEW);
  // Which channels have pages, to narrow to one. Not worth a row for a single channel.
  const by = new Map();
  for (const a of S.pg.list) by.set(a.from?.channel, (by.get(a.from?.channel) ?? 0) + 1);
  const order = allChannels().map((c) => c.name).filter((n) => by.has(n));
  const chip = (name, n, on) => `<a class="chip${on ? ' on' : ''}" href="${esc(pagesHref({ inn: name }))}" data-nav aria-current="${on}">${name ? `#${esc(name)}` : 'All'} <i>${n}</i></a>`;
  put('pg-chips', order.length > 1 || S.route.inn ? `${chip(null, S.pg.list.length, !S.route.inn)}${order.map((n) => chip(n, by.get(n), S.route.inn === n)).join('')}` : '');
  sizePages();
  if (open || S.pg.keys) cards.get(open ?? S.pg.sel)?.scrollIntoView({ block: 'nearest' });
}
// A page drawn small is the page at full width, scaled to its card.
function sizePages() {
  const th = $('#pg-bd .pc:not([hidden]) .pth');
  if (th?.clientWidth) $('#pg-bd').style.setProperty('--ps', `${th.clientWidth / PG_W}`);
}
// The arrow keys move through the pages shown; with one open, the one beside the list follows.
function pagesMove(key) {
  const list = pagesShown();
  if (!list.length) return;
  const cols = S.route.art ? 1 : getComputedStyle($('#pg-bd')).gridTemplateColumns.split(' ').length;
  const cur = list.findIndex((a) => a.art === (S.route.art ?? S.pg.sel));
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols }[key];
  const to = cur < 0 ? 0 : Math.max(0, Math.min(list.length - 1, cur + step));
  S.pg.sel = list[to].art;
  S.pg.keys = true;
  if (S.route.art && list[to].art !== S.route.art) go(pagesHref({ art: list[to].art }), { replace: true }); else render();
}
function pagesOpen() {
  const a = pagesShown().find((x) => x.art === S.pg.sel) ?? pagesShown()[0];
  if (a) S.pg.cards.get(a.art)?.click();
}

// A page that can't be drawn here opens on claude.ai in a window of its own beside this one, the same window each
// time, so it sits where the pane would. (A click with a key held, or the middle button, is the browser's.)
function sideWindow(url) {
  const w = Math.max(520, Math.round(screen.availWidth * 0.46));
  const left = (screen.availLeft ?? 0) + screen.availWidth - w;
  const win = window.open(url, 'channels-page', `popup,width=${w},height=${screen.availHeight},left=${left},top=${screen.availTop ?? 0}`);
  win?.focus?.();
  return Boolean(win);
}
const ARTLINK = /^https:\/\/claude\.ai\/(?:code\/)?artifact\/([A-Za-z0-9_-]{6,64})/;
const timesWords = (n) => (n <= 1 ? '' : n === 2 ? ' · updated once' : n === 3 ? ' · updated twice' : ` · updated ${n - 1} times`);
const FRAME = 'sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer"';
const artSrc = (a) => `/artifact/${encodeURIComponent(a.art)}/?v=${encodeURIComponent(a.v ?? '')}`;
// A published page in a conversation: drawn small, and a click away from full size. One that can't be drawn here
// is a link to claude.ai.
function artCard(it, task) {
  const on = S.route.art === it.art;
  const meta = (sub, tail) => `<span class="ameta"><span class="ai">${ic('file', 16)}</span><span class="tt"><b>${esc(it.title || 'Untitled page')}</b><small>${sub}</small></span><span class="go">${ic(tail, 15)}</span></span>`;
  if (!it.page) return `<a class="acard flat" id="m-${esc(it.id)}" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer" aria-label="Open ${esc(it.title || 'the page')} on claude.ai">${meta('Opens on claude.ai', 'out')}</a>`;
  const to = on ? href({ pane: task ? 'tasks' : null, task: task ? refOf(task) : null }) : href({ pane: task ? 'tasks' : null, task: task ? refOf(task) : null, art: it.art });
  return `<a class="acard${on ? ' on' : ''}" id="m-${esc(it.id)}" href="${esc(to)}" data-nav aria-label="${on ? 'Close' : 'Open'} ${esc(it.title || 'the page')}"><span class="aprev"><iframe src="${esc(artSrc(it))}" sandbox="allow-scripts" loading="lazy" tabindex="-1" aria-hidden="true" scrolling="no" title=""></iframe></span>${meta(`Page${timesWords(it.n)}`, 'right')}</a>`;
}
// The pane a page opens in: its name, a way to claude.ai (where it is shared and commented on), and the page.
function artHead(a) {
  const back = S.route.pages ? pagesHref() : href({ pane: S.route.pane, task: S.route.task, m: S.route.m });
  const from = S.route.pages && a?.from ? `<a class="from" href="${esc(pageHome(a))}" data-nav aria-label="Go to ${a.from.kind === 'task' ? 'the task' : 'the chat'} that made it">${ic('chat', 13)}<span>${esc(pageFrom(a))} · #${esc(a.from.channel ?? '')}</span></a>` : '';
  return `<span class="ai">${ic('file', 16)}</span><span class="ttl">${esc(a?.title || 'Page')}</span>${from}${a?.behind ? '<span class="sub">A newer version is on claude.ai</span>' : ''}<span class="sp"></span>${a ? `<a class="ib" href="${esc(a.url)}" target="_blank" rel="noopener noreferrer" aria-label="Open on claude.ai, to share or comment">${ic('out', 16)}</a>` : ''}<a class="ib" href="${esc(back)}" data-nav aria-label="Close the page">${ic('x', 16)}</a>`;
}
function artBody(a) {
  if (!a) return `<div class="hero"><p>${S.route.pages ? (S.pg.loaded ? 'That page isn’t here any more.' : 'Opening…') : S.data && S.arts.channel === current()?.name ? 'That page isn’t in this channel.' : 'Opening…'}</p></div>`;
  if (!a.page) return `<div class="hero"><h1>${esc(a.title || 'This page')}</h1><p>It can’t be drawn here: it opens on claude.ai.</p><a class="btn pri" href="${esc(a.url)}" target="_blank" rel="noopener noreferrer">Open on claude.ai</a></div>`;
  return `<iframe src="${esc(artSrc(a))}" ${FRAME} title="${esc(a.title || 'Page')}"></iframe>`;
}
// The channel's pages, from its header: each with who published it, newest first.
function pagesPop() {
  const row = (a) => {
    const who = a.from?.kind === 'task' ? a.from.name : 'The chat';
    const sub = `${esc(who)}${current()?.everything && a.from?.channel ? ` · #${esc(a.from.channel)}` : ''}${a.page ? '' : ' · opens on claude.ai'}`;
    const inner = `<span class="ai">${ic('file', 15)}</span><span class="tt"><b>${esc(a.title)}</b><small>${sub}</small></span><span class="ag">${a.page ? esc(age(a.at)) : ic('out', 13)}</span>`;
    if (!a.page) return `<a class="mi arow" role="menuitem" href="${esc(a.url)}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
    const task = a.from?.kind === 'task' && taskByRef(a.from.ref) ? a.from.ref : null;
    return `<a class="mi arow${S.route.art === a.art ? ' sel' : ''}" role="menuitem" href="${esc(href({ pane: task ? 'tasks' : null, task, art: a.art }))}" data-nav>${inner}</a>`;
  };
  return `<div class="pop apop" role="menu"><div class="pop-h">Pages in ${current()?.everything ? 'every channel' : `#${esc(current()?.name ?? '')}`}</div>${S.arts.list.map(row).join('')}<div class="sepr"></div><a class="mi arow" role="menuitem" href="${esc(current()?.everything ? '/pages' : pagesHref({ inn: current()?.name }))}" data-nav><span class="ai">${ic('pages', 15)}</span><span class="tt"><b>All pages</b></span></a></div>`;
}

// ---------- pieces ----------
const hue = (name) => { let h = 0; for (const ch of name) h = (h * 31 + ch.codePointAt(0)) % 360; return h; };
function chi(c, s = 22) {
  if (c.everything) return `<span class="chi" style="width:${s}px;height:${s}px">${ic('layers', Math.round(s * 0.72))}</span>`;
  const col = `hsl(${hue(c.name)} 62% 62%)`;
  return `<span class="chi" style="width:${s}px;height:${s}px;color:${col};background:color-mix(in srgb, ${col} 18%, transparent)">${c.icon ? `<span class="emo">${esc(c.icon)}</span>` : `<b style="font-size:${Math.round(s * 0.5)}px">${esc(c.name[0].toUpperCase())}</b>`}</span>`;
}
const taskLink = (t) => `<a class="tl${t.dismissed ? ' done' : ''}" href="${esc(href({ channel: current()?.everything ? current().name : t.channel, pane: 'tasks', task: refOf(t) }))}" data-nav>${ic(t.dismissed ? 'check' : 'chat', 15)}${esc(t.name || 'Task')}</a>${needs(t) && !t.dismissed ? '<span class="wdot" aria-label="waiting on you"></span>' : ''}`;
const channelLink = (name) => `<a class="tl" style="font-weight:400" href="${esc(pathOf(name))}" data-nav>#${esc(name)}</a>`;
function labelFor(t) {
  const words = t.dismissed ? '' : stateWords(t);
  return `<a class="slabel${t.dismissed ? ' done' : ''}" href="${esc(href({ pane: 'tasks', task: refOf(t) }))}" data-nav><span class="corner">${ic('corner', 13)}</span>${ic(t.dismissed ? 'check' : 'chat', 14)}<span class="nm">${esc(t.name || 'Task')}</span>${words ? `<span class="stt">·</span><span class="stt ${stateClass(t)}">${words}</span>` : ''}</a>`;
}

function bubbles(text, links) {
  return blocksOf(text).map((b) => blockHtml(b, links));
}

// One step of work, opened: what it did in a line, then the command and what it printed, or the lines of a file it
// changed.
function stepHtml(s) {
  const d = s.detail;
  const changes = s.add != null ? ` ${countHtml(s)}` : '';
  const about = [s.kind === 'agent' && s.agent && s.agent !== 'general-purpose' ? s.agent : '', s.kind === 'agent' ? modelName(s.model) : '', s.kind === 'agent' && s.ms != null ? took(s.ms) : '', s.note ?? ''].filter(Boolean).join(' · ');
  if (s.kind === 'thought') return `<div class="stepd"><span class="s">Thought</span>${d?.out ? `<div class="thought">${bubbles(d.out, (x) => x).map((b) => b.html).join('')}</div>` : ''}</div>`;
  const head = `<span class="s">${esc(s.running ? doingWords(s.verb) : s.verb)} <b>${esc(s.what)}</b>${changes}${about ? ` <span class="mut">· ${esc(about)}</span>` : ''}${s.failed ? ' <span class="warn-tx">· failed</span>' : ''}</span>`;
  if (!d) return head;
  const body = [];
  if (d.file) body.push(`<span class="sfile">${esc(d.file)}</span>`);
  const copyable = (pre) => `<div class="cpw"><button type="button" class="code-cp" data-act="pre-copy">Copy</button>${pre}</div>`;
  if (d.command) body.push(copyable(`<pre class="scode">${highlight(d.command, s.kind === 'command' ? 'sh' : '')}</pre>`));
  // The change as it was made, numbered; one not made (waiting, or refused) as it was asked for, unnumbered.
  const asked = d.edits ?? (d.before != null || d.after != null ? [d] : []);
  const hunks = d.hunks ?? asked.flatMap((e) => hunksOf(e.before, e.after));
  if (hunks.length) body.push(diffHtml(hunks, { file: d.file ?? s.path ?? '' }));
  else if (d.hunks) body.push('<span class="mut">No lines changed.</span>');
  if (d.cut) body.push(`<span class="mut">${d.cut} more lines not shown.</span>`);
  // A change that went through says nothing worth reading; one that failed says why.
  const quiet = ((s.kind === 'edit' || s.kind === 'write') && !s.failed) || /^\(Bash completed with no output\)$/.test(d.out ?? '');
  if (d.did?.length) body.push(`<div class="did">${d.did.map((l) => `<span>${esc(l)}</span>`).join('')}</div>`);
  if (d.links?.length) body.push(`<div class="did">${d.links.map((l) => `<a class="tl ext" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.title)}</a>`).join('')}</div>`);
  if (d.out && !quiet && !d.links?.length) body.push(copyable(`<pre class="scode out">${esc(d.out)}</pre>`));
  // Never opens onto nothing.
  if (!body.length && !s.running) body.push('<span class="mut">It answered with nothing to show here.</span>');
  return `<div class="stepd">${head}${body.join('')}</div>`;
}
// What an opened run of work is asked for again by: it changes when a step of it ends or changes.
const stepsSig = (steps) => JSON.stringify(steps.map((s) => [s.what, s.running ?? false, s.failed ?? false, s.add, s.ms]));
async function wantSteps(session, id, sig) {
  const key = `${session}:${id}:${sig}`;
  if (wantSteps.busy.has(key)) return;
  wantSteps.busy.add(key);
  try {
    const d = await fetch(`/api/steps?session=${session}&id=${encodeURIComponent(id)}`).then((r) => (r.ok ? r.json() : null));
    if (d?.steps) { S.details.set(id, { sig, steps: d.steps }); render(); }
  } catch { /* the short list stays */ } finally { setTimeout(() => wantSteps.busy.delete(key), 1500); }
}
wantSteps.busy = new Set();

// ---------- changes to files ----------
// A file's name as the session would say it: from its folder, where it is inside it.
const inFolder = (file, cwd) => (cwd && file.startsWith(`${cwd}/`) ? file.slice(cwd.length + 1) : file);
const sum = (list) => list.reduce((a, f) => ({ add: a.add + (f.add ?? 0), del: a.del + (f.del ?? 0) }), { add: 0, del: 0 });
// Under a turn's reply: each file it changed, with how much, opening its diff.
function changedHtml(th, steps) {
  const files = byFile(steps.map((s) => ({ file: s.path, add: s.add, del: s.del })));
  if (!files.length || !th.session) return '';
  const runs = [...new Set(steps.map((s) => s.run))].join(',');
  const row = (f) => `<button type="button" class="chg" data-act="diff-open" data-session="${esc(th.session)}" data-runs="${esc(runs)}" data-file="${esc(f.file)}" title="See what changed in ${esc(f.file)}">${ic('file', 14)}<span class="n">${esc(inFolder(f.file, th.cwd))}</span>${countHtml(f)}</button>`;
  return `<div class="changed" role="group" aria-label="Files changed">${files.slice(0, 8).map(row).join('')}${files.length > 8 ? `<button type="button" class="chg" data-act="diff-open" data-session="${esc(th.session)}" data-runs="${esc(runs)}"><span class="n">${files.length - 8} more files</span></button>` : ''}</div>`;
}
// The Changes view: every change (`runs` null), or what one turn changed, a file at a time.
function openDiff(session, { runs = null, file = null, cwd = null } = {}) {
  const o = { kind: 'diff', session, runs, file, cwd, tab: null, loading: Boolean(session), d: null, error: session ? null : 'Nothing has been done here yet.' };
  S.overlay = o;
  render();
  if (!session) return;
  fetch(`/api/changes?session=${encodeURIComponent(session)}`).then((r) => r.json()).then((d) => { o.d = d.error ? null : d; o.error = d.error ?? null; }, () => { o.error = 'No answer.'; }).finally(() => { o.loading = false; if (S.overlay === o) render(); });
}
function diffViewHtml(o) {
  const d = o.d;
  const cwd = d?.cwd ?? o.cwd;
  const edited = d ? byFile(d.edits.filter((e) => !o.runs || o.runs.includes(e.run))).map((f) => ({ ...f, file: inFolder(f.file, cwd), full: f.file })) : [];
  const git = !o.runs && d?.git?.files ? d.git.files.map((f) => ({ ...f, full: f.file })) : null;
  const tab = git ? o.tab ?? (git.length || !edited.length ? 'git' : 'edits') : 'edits';
  const files = tab === 'git' ? git : edited;
  const total = sum(files);
  const section = (f) => `<details class="dfile"${files.length <= 5 || o.file === f.full ? ' open' : ''}><summary><span class="n">${esc(f.file)}</span>${f.made ? '<span class="tag">new</span>' : f.gone ? '<span class="tag">deleted</span>' : ''}${countHtml(f)}</summary>${f.binary ? '<span class="help">Not text, or too large to show.</span>' : diffHtml(f.hunks, { file: f.full }) ||'<span class="help">No lines changed.</span>'}${f.cut ? `<span class="help">${f.cut} more lines not shown.</span>` : ''}</details>`;
  const note = !d ? '' : tab === 'git' ? `What differs in the folder from ${esc(d.git.base)}.${d.git.more ? ` ${d.git.more} more files not shown.` : ''}` : o.runs ? 'What was edited in this turn.' : `The edits made in this conversation. Changes made by commands aren’t among them.${d.git?.why ? ` ${esc(d.git.why)}` : ''}`;
  const tabs = git ? `<div class="dtabs" role="tablist">${[['git', 'In the folder'], ['edits', 'Edited here']].map(([k, label]) => `<button type="button" class="btn${tab === k ? ' on' : ''}" role="tab" aria-selected="${tab === k}" data-act="diff-tab" data-tab="${k}">${label}</button>`).join('')}</div>` : '';
  return `<div class="scrim" data-act="close-overlay"><div class="dlg diff-dlg" role="dialog" aria-label="Changes"><div class="dlg-hd"><span style="flex:1">Changes ${files.length ? `<span class="mut">${files.length} file${files.length === 1 ? '' : 's'}</span> ${countHtml(total)}` : ''}</span><button type="button" class="ib sm" data-act="close-overlay" data-force aria-label="Close">${ic('x', 15)}</button></div><div class="dlg-bd">${tabs}${o.loading ? '<span class="help">Reading the changes…</span>' : o.error ? `<span class="err">${esc(o.error)}</span>` : `<span class="help">${note}</span>${files.map(section).join('') || '<span class="help">No changes.</span>'}`}</div></div></div>`;
}

// Where a task works and what it has put up: its folder and branch, and the pull requests its conversation names.
function factsHtml(th) {
  const edited = th?.session && th.items?.some((i) => i.t === 'steps' && i.steps.some((s) => s.add != null));
  if (!th?.cwd && !th?.prs?.length && !edited) return '';
  const folder = th.cwd ? th.cwd.split('/.claude/worktrees/')[0].split('/').filter(Boolean).slice(-1)[0] : '';
  return `<div class="facts">${folder ? `<span class="fact" title="${esc(th.cwd)}">${ic('repo', 13)}${esc(folder)}</span>` : ''}${th.branch ? `<span class="fact">${ic('branch', 13)}${esc(th.branch)}</span>` : ''}${(th.prs ?? []).map((p) => `<a class="fact pr" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${ic('out', 12)}${esc(p.repo.split('/')[1])} #${p.number}</a>`).join('')}${edited ? `<button type="button" class="fact" data-act="diff-open" data-session="${esc(th.session)}" title="All changes (/diff)">${ic('file', 13)}Changes</button>` : ''}</div>`;
}

// The pictures a run of work made or read, shown whether or not the work is opened.
const picsHtml = (session, pics) => `<div class="thumbs left">${pics.map((p) => { const url = `/api/picture?session=${session}&use=${encodeURIComponent(p.use)}&n=${p.n}`; return `<button class="thumb" data-act="zoom" data-url="${esc(url)}" data-name="${esc(p.name)}" aria-label="Open ${esc(p.name)}" title="${esc(p.name)}"><img src="${esc(url)}" alt="${esc(p.name)}" loading="lazy"></button>`; }).join('')}</div>`;

// A message's own buttons, shown while the pointer is on it. Its menu has the rest.
// When a message was said: with its buttons, so it shows while the pointer is on it.
const whenHtml = (at) => (Number.isFinite(Date.parse(at ?? '')) ? `<time class="when" datetime="${esc(at)}" title="${esc(new Date(at).toLocaleString())}">${esc(dayLine(at))}</time>` : '');
const pins = createPins(localStorage);
const reader = createReader(window, () => render());
// Pin and, on a reply, read aloud: for a message the conversation has a name for.
function markButtons({ sid, id, ai = false } = {}) {
  if (!sid || !id) return '';
  const btn = (act, icon, on, label) => `<button class="ib sm${on ? ' on' : ''}" data-act="${act}" data-sid="${esc(sid)}" aria-pressed="${on}" aria-label="${label}" title="${label}">${ic(icon, 14)}</button>`;
  const pinned = Boolean(pins.get(sid, id));
  return `${btn('msg-pin', 'pin', pinned, pinned ? 'Unpin' : 'Pin as a chapter')}${ai ? btn('msg-speak', 'speak', reader.now === id, reader.now === id ? 'Stop reading' : 'Read aloud') : ''}`;
}
const actbar = (at, mark) => `<div class="acts">${whenHtml(at)}${markButtons(mark)}<button class="ib sm" data-act="msg-reply" aria-label="Reply" title="Reply">${ic('reply', 15)}</button><button class="ib sm" data-act="msg-copy" aria-label="Copy" title="Copy">${ic('copy', 14)}</button><button class="ib sm" data-act="msg-more" aria-label="More" title="More">${ic('more', 15)}</button></div>`;
// The files that went with a message: pictures as thumbnails that open large, the rest as files to open.
function filesHtml(files = []) {
  const shown = files.filter((f) => f.kind === 'image' && fileUrl(f));
  const rest = files.filter((f) => !(f.kind === 'image' && fileUrl(f)));
  return `${shown.length ? `<div class="thumbs">${shown.map((f) => `<button class="thumb" data-act="zoom" data-url="${esc(fileUrl(f))}" data-name="${esc(f.name)}" aria-label="Open ${esc(f.name)}"><img src="${esc(fileUrl(f))}" alt="${esc(f.name)}"></button>`).join('')}</div>` : ''}${rest.length ? `<div class="fcards">${rest.map((f) => (fileUrl(f) ? fileCard({ name: f.name, url: fileUrl(f) }) : `<span class="att sent"><span class="th">${ic('file', 16)}</span><span class="an">${esc(f.name)}</span></span>`)).join('')}</div>` : ''}`;
}
// One of the person's own messages: what it replies to, its files, its words.
function mineHtml(it, { cls = '', attrs = '', cap = '', bar = true, sid = null } = {}) {
  const acts = bar ? actbar(it.at, { sid, id: it.id }) : '';
  const { quote, text } = quoted(it.text);
  // A slash command reads as one: its name as it was typed, then its arguments.
  if (it.cmd) return `<div class="msg me${cls}" ${attrs} data-kind="me"><div class="bub"><p><span class="sl">/${esc(it.cmd.name)}</span>${it.cmd.args ? ` ${esc(it.cmd.args)}` : ''}</p></div>${cap}${acts}</div>`;
  return `<div class="msg me${cls}" ${attrs} data-kind="me">${quote ? `<div class="quote"><span class="bar"></span>${ic('reply', 12)}<span class="qt">${esc(quote)}</span></div>` : ''}${filesHtml(it.files)}${text ? `<div class="bub">${bubbles(text, (s) => s).map((b) => b.html).join('')}</div>` : ''}${cap}${acts}</div>`;
}

// What to do about an error that ends a turn, where there is something to do.
const ERROR_HINTS = {
  authentication_failed: 'Signing in is done in a terminal on that computer: run claude there, then /login.',
  oauth_org_not_allowed: 'Signing in is done in a terminal on that computer: run claude there, then /login.',
  billing_error: 'The account’s plan or credit needs attention, on claude.ai.',
  rate_limit: 'Type /usage to see the limits and when they reset.',
};

// What can be done about the error a conversation ends on.
function errorActionsHtml(it, last, box, wait) {
  const btn = (act, label, extra = '') => `<button type="button" class="btn" data-act="${act}" data-box="${box}" ${extra}>${label}</button>`;
  const out = [];
  if (it.kind === 'rate_limit') {
    if (wait?.error) out.push(`<span class="mut">It couldn’t carry on by itself: ${esc(wait.error)}</span>`);
    if (wait && !wait.error) out.push(`<span class="mut" role="status">Will continue by itself ${esc(C.when(new Date(wait.at).toISOString()))}.</span>`, btn('limit-wait', 'Don’t continue', 'data-on="0"'));
    else out.push(btn('limit-wait', 'Continue when the limit resets', 'data-on="1"'));
  } else if (last?.text && !last.files?.length && !['authentication_failed', 'oauth_org_not_allowed', 'billing_error'].includes(it.kind)) out.push(btn('send-again', 'Try again', `data-text="${esc(last.text)}"`));
  if (last?.text) out.push(btn('retry', 'Put my message back', `data-text="${esc(last.text)}"`));
  return out.length ? `<div class="err-acts">${out.join('')}</div>` : '';
}

// A plan the session asks to start on, as the form above the message box: the plan whole, then yes or no.
const planDock = (plan, who, yes, no) => `<div class="dock" role="group" aria-label="${who} asks to start on a plan"><div class="dock-hd"><span style="color:var(--need-dot);display:inline-flex">${ic('file', 16)}</span><span>${who} has a plan. Start on it?</span></div><div class="plan-bd dock-plan">${bubbles(plan, (s) => s).map((b) => b.html).join('')}</div><div class="btns"><button class="btn pri" data-go ${yes}>Start on the plan</button><button class="btn" ${no}>Keep planning</button><span class="help" style="flex:1;text-align:right">Or say what to change below.</span></div></div>`;

// A conversation's items as HTML. `chat` is the channel whose chat this is (null for a task's own view).
function feedHtml(th, { chat = null, task = null, pending = [] } = {}) {
  const known = chat ? tasksFor(chat) : [];
  const { link, seen } = linker({ tasks: known.map((t) => ({ ...t, ref: refOf(t), live: !t.dismissed && !t.superseded_by })), channels: allChannels().map((c) => c.name), taskHtml: taskLink, channelHtml: channelLink });
  const links = chat ? link : (s) => s;
  const out = [];
  let lastAt = 0;
  let lastSeen = [];
  const items = th?.items ?? [];
  const first = task && th?.brief ? items.findIndex((i) => i.id === th.brief) : -1;
  const marked = th?.session ? pins.of(th.session).length : 0;
  if (marked) out.push(`<div class="pins-at"><button type="button" class="btn" data-act="pins" data-sid="${esc(th.session)}" aria-haspopup="menu">${ic('pin', 13)}${marked} pinned</button></div>`);
  if (th?.more) out.push(`<div class="older">${st.w}<span>Earlier messages</span></div>`);
  // The edits of the turn being walked: listed under its reply, when the next message begins another.
  let edits = [];
  const changed = () => { const html = changedHtml(th, edits); if (html) out.push(html); edits = []; };
  items.forEach((it, idx) => {
    if ((it.t === 'me' && !`${it.id}`.endsWith('-a')) || it.t === 'relay' || it.t === 'peer' || it.t === 'routine' || it.t === 'notice') changed();
    const at = Date.parse(it.at ?? '');
    if (Number.isFinite(at) && at - lastAt > 15 * 60_000) out.push(`<div class="day">${esc(dayLine(it.at))}</div>`);
    if (Number.isFinite(at)) lastAt = at;
    const mark = `id="m-${esc(it.id)}"`;
    const hl = S.route.m === it.id ? ' hl' : '';
    const pinned = th.session ? pins.get(th.session, it.id) : null;
    if (pinned) out.push(`<div class="chapter">${ic('pin', 13)}<span>${esc(pinned.title)}</span></div>`);
    if (it.t === 'me') {
      if (idx === first) { out.push(`<div class="brief" ${mark}><span style="display:flex;gap:8px;align-items:center">${ic('file', 14)}<b>Brief</b></span><span>${bubbles(it.text, links).map((b) => b.html).join('')}</span></div>`); return; }
      out.push(mineHtml(it, { cls: hl, attrs: `${mark} data-mid="${esc(it.id)}"`, sid: th.session }));
    } else if (it.t === 'peer' || (it.t === 'relay' && it.via === 'chat')) {
      // Another session's words, never yours: the channel's chat writing to its task, or a session that messaged
      // this one by itself.
      const who = it.t === 'peer' ? (it.name ? `${esc(it.name)}, another session` : 'Another session') : `${it.channel ? `The #${esc(it.channel)} chat` : 'The chat'}, another session`;
      out.push(`<div class="msg other${hl}" ${mark} data-mid="${esc(it.id)}" data-kind="other"><span class="cap">${ic('chat', 12)}${who} · not your words</span><div class="bub">${bubbles(it.text, links).map((b) => b.html).join('')}</div>${actbar(it.at, { sid: th.session, id: it.id })}</div>`);
    } else if (it.t === 'relay') {
      // What you typed into the task is your message, plain. What the chat passed on says so.
      out.push(mineHtml(it, { sid: th.session, cls: `${it.via === 'panel' ? '' : ' relay'}${hl}`,attrs: `${mark} data-mid="${esc(it.id)}"`, cap: it.via === 'panel' ? '' : `<span class="cap">${ic('chat', 12)}You, passed on by ${it.channel ? `the #${esc(it.channel)} chat` : 'the chat'}</span>` }));
    } else if (it.t === 'ai') {
      seen.clear();
      for (const b of bubbles(it.text, links)) out.push(`<div class="msg${b.wide ? ' wide' : ''}${hl}" ${mark} data-mid="${esc(it.id)}" data-kind="ai"><div class="bub">${b.html}</div>${actbar(it.at, { sid: th.session, id: it.id, ai: true })}</div>`);
      lastSeen = [...seen];
    } else if (it.t === 'steps') {
      const open = S.open.has(it.id);
      // A run of work that is all still under way is what the line below says, with its output.
      if (!open && th.working && idx === items.length - 1 && it.steps.every((s) => s.running)) return;
      const going = th.working ? it.steps.filter((s) => s.running).length : 0;
      edits.push(...it.steps.filter((s) => s.path && s.add != null).map((s) => ({ ...s, run: it.id })));
      const lines = it.steps.filter((s) => s.add != null);
      out.push(`<button class="fold" data-act="fold" data-id="${esc(it.id)}">${ic(open ? 'down' : 'right', 13)}<span>${esc(it.line || `${it.steps.length} steps`)}${lines.length ? ` ${countHtml(sum(lines))}` : ''}${going ? ` · ${going} still running` : ''}</span></button>`);
      if (it.pics?.length && th.session) out.push(`<div class="msg pics">${picsHtml(th.session, it.pics)}</div>`);
      if (open) {
        const sig = stepsSig(it.steps);
        const full = S.details.get(it.id);
        if (th.session && full?.sig !== sig) wantSteps(th.session, it.id, sig);
        // While it is asked for again, what is held stays, if it is of the same steps.
        out.push(`<div class="steps">${(full?.steps.length === it.steps.length ? full.steps : it.steps).map(stepHtml).join('')}</div>`);
      }
    } else if (it.t === 'routine') {
      // A routine's run is a line, not a message of yours: what it asked opens under it.
      const open = S.open.has(it.id);
      out.push(`<button class="fold" data-act="fold" data-id="${esc(it.id)}" id="m-${esc(it.id)}" aria-expanded="${open}">${ic(open ? 'down' : 'right', 13)}<span>Routine <b>${esc(it.name)}</b> · ${esc(it.why)}</span></button>`);
      if (open) out.push(`<div class="steps rt-prompt">${esc(it.text)}</div>`);
    } else if (it.t === 'started' || it.t === 'notice') {
      const t = it.t === 'started' ? taskByRef(it.ref) : it.task ? taskByRef(it.task) : null;
      if (t) out.push(labelFor({ ...t, channel: t.channel }));
    } else if (it.t === 'artifact') {
      out.push(artCard(it, task));
    } else if (it.t === 'files') {
      if (th.session) out.push(`<div class="msg sentf" id="m-${esc(it.id)}">${sentHtml(th.session, it)}</div>`);
    } else if (it.t === 'artifact-off') {
      // A page that couldn't be published because artifacts aren't allowed here: said where its card would be.
      out.push(`<div class="acard flat off" id="m-${esc(it.id)}" role="status"><span class="ameta"><span class="ai">${ic('file', 16)}</span><span class="tt"><b>This page wasn’t published</b><small>${esc(it.text)}</small></span></span></div>`);
    } else if (it.t === 'shell') {
      // A command the person ran in the session's shell: the line, then what it printed.
      const running = it.out == null && idx === items.length - 1;
      out.push(`<div class="msg me sh${hl}" ${mark} data-mid="${esc(it.id)}" data-kind="me"><div class="bub"><span class="bang">!</span>${esc(it.command)}</div>${actbar(it.at)}</div>`);
      out.push(`<div class="msg wide shout"><div class="code"><div class="code-hd"><span>${running ? 'Running' : it.stopped ? 'Shell · stopped' : it.failed ? 'Shell · failed' : 'Shell'}</span>${it.out ? '<button class="code-cp" data-act="code-copy">Copy</button>' : ''}</div><pre data-end>${it.out ? esc(it.out) : `<span class="mut">${running ? 'Nothing printed yet.' : 'Printed nothing.'}</span>`}</pre></div></div>`);
    } else if (it.t === 'out') {
      // What a command printed: a line under it when it is one line, else its text (as markdown when it is).
      if (it.md) for (const b of bubbles(it.text, (s) => s)) out.push(`<div class="msg wide" data-kind="ai"><div class="bub">${b.html}</div></div>`);
      else if (!it.text.includes('\n') && it.text.length <= 200) out.push(`<div class="outl${it.failed ? ' warn-tx' : ''}" ${mark}>${esc(it.text).replace(/`([^`]+)`/g, '<b>$1</b>')}</div>`);
      else out.push(`<div class="msg wide shout" ${mark}><div class="code"><div class="code-hd"><span>${it.name ? `/${esc(it.name)}` : 'Command'}</span><button class="code-cp" data-act="code-copy">Copy</button></div><pre>${esc(it.text)}</pre></div></div>`);
    } else if (it.t === 'info') {
      out.push(`<div class="notice" ${mark}><span>${esc(it.text)}</span></div>`);
    } else if (it.t === 'error') {
      const last = items.slice(0, idx).findLast((i) => i.t === 'me' || (i.t === 'relay' && i.via !== 'chat'));
      const hint = ERROR_HINTS[it.kind] ?? '';
      const key = task ? `task:${refOf(task)}` : chat ? `chat:${chat.name}` : null;
      const open = idx === items.length - 1 && !pending.length && !th.working;
      out.push(`<div class="err" ${mark} role="alert"><b>${ic('shield', 14)}It stopped on an error</b><span>${esc(it.text)}</span>${hint ? `<span class="mut">${esc(hint)}</span>` : ''}${open ? errorActionsHtml(it, last, task ? 'tsay' : 'say', key ? S.data?.limit_waits?.[key] : null) : ''}</div>`);
    } else if (it.t === 'plan') {
      const waiting = it.state === 'asked' && (chat ? chatPrompt(chat)?.plan : task && (taskAsk(task)?.plan || S.reads.get(refOf(task))?.summary?.prompt?.plan));
      if (waiting && idx === items.length - 1) return; // it is in the form above the message box
      out.push(`<div class="plan" ${mark}><div class="plan-hd">${ic('file', 13)}<span>Plan</span><span class="sp"></span><span class="mut">${it.state === 'approved' ? 'Approved' : it.state === 'declined' ? 'Not approved' : 'Not answered yet'}</span></div><div class="plan-bd">${bubbles(it.text, links).map((b) => b.html).join('')}</div></div>`);
    } else if (it.t === 'stopped') {
      out.push(`<div class="notice">${ic('stopc', 13)}<span>You stopped this</span></div>`);
    } else if (it.t === 'asked') {
      if (chat && chatPrompt(chat) && idx === items.length - 1) return; // it is the form above the message box
      for (const q of it.questions) out.push(`<div class="msg" ${mark}><div class="bub"><p>${esc(q.question)}</p>${q.options.length ? `<ul>${q.options.map((o) => `<li><b>${esc(o.label)}</b>${o.description ? `: ${esc(o.description)}` : ''}</li>`).join('')}</ul>` : ''}</div></div>`);
    }
  });
  if (!th?.working) changed();
  const info = th?.session ? S.data?.hosted?.[th.session] ?? null : null;
  const box = chat ? 'say' : 'tsay';
  const unread = unreadOf(info, pending, items);
  const cap = (q) => (q && th?.working ? unreadCap({ sid: th.session, box, q }) : `<span class="cap">${th?.working ? 'Waiting its turn' : 'Sending'}</span>`);
  for (const p of pending) out.push(mineHtml(p, { attrs: 'style="opacity:.6"', bar: false, cap: OB.capHtml(p, { box, where: where() }) ?? cap(unread.of.get(p)) }));
  for (const q of unread.more) out.push(mineHtml({ text: q.text, files: q.files }, { attrs: 'style="opacity:.6"', bar: false, cap: cap(q) }));
  const last = items[items.length - 1];
  // A task that waits on you isn't working, though its turn hasn't ended: its question is what shows.
  const asks = chat ? chatPrompt(chat) : null;
  const waits = Boolean(asks || (task && th?.working && !task.dismissed && (taskAsk(task) || needs(task))));
  const working = !asks && ((Boolean(th?.working) && !(task && (needs(task) || task.dismissed))) || pending.some(OB.going));
  if (waits) out.push(`<div class="live waits">${st.n}<span>Needs your input</span></div>`);
  if (working) {
    const sid = chat ? chat.chat?.session_id : task?.session_id;
    // What it is writing now, until the conversation has it.
    const whole = sid ? S.partials.get(sid) : null;
    const writing = whole && !(last?.t === 'ai' && whole.trim().endsWith(last.text));
    if (writing) {
      S.links.set(sid, links);
      out.push(`<div class="writing" data-writing="${esc(sid)}">${writingHtml(sid).join('')}</div>`);
    }
    // Its reply is done and only what it left running keeps it going: the strip says that, not "Working".
    const behind = !whole && !pending.length && th?.replied && jobsOf(th, S.live.get(sid) ?? {}).running.length;
    if (!behind) out.push(...liveHtml(th, sid));
  } else if (chat && !asks && last?.t === 'ai') {
    // One question at a time: the task the chat just spoke of when it waits on you, else the one waiting longest.
    const waiting = liveTasks(chat.everything ? { tasks: everyTask() } : chat).filter(needs);
    const pick = waiting.find((t) => lastSeen.includes(refOf(t))) ?? waiting[0];
    const qs = pick ? questionsOf(S.reads.get(refOf(pick))?.summary) : [];
    const isPermission = pick && S.reads.get(refOf(pick))?.summary?.prompt && S.reads.get(refOf(pick)).summary.prompt.kind !== 'question';
    const opts = isPermission ? [{ label: 'Allow it' }, { label: 'Deny it' }] : qs.length === 1 ? qs[0].options : [];
    if (opts.length) out.push(`<div class="chips">${opts.slice(0, 4).map((o) => `<button class="sug" data-act="pill" data-text="${esc(o.label)}">${esc(o.label)}</button>`).join('')}</div>`);
  }
  // A picture a reply names is read from the session's folder.
  return th?.session ? out.map((h) => h.replace(/data-local-src="([^"]*)"/g, (m, path) => `src="${esc(rawSrc(th.session, path))}" loading="lazy"`)) : out;
}
// The turn under way: each call it waits on, how long for, and what a command has printed so far; or just how long
// it has been working.
const clock = (at) => (at ? `<span class="e" data-since="${esc(at)}">${elapsed(at)}</span>` : '');
const writingHtml = (sid) => bubbles(tidyPartial(pacer.text(sid)), S.links.get(sid) ?? ((x) => x)).map((b) => `<div class="msg${b.wide ? ' wide' : ''}"><div class="bub">${b.html}</div></div>`);
// More of a reply shown: only its own bubbles are touched, and a chat read at its end stays there.
const pacer = createPacer({
  draw: (sid) => {
    for (const el of document.querySelectorAll(`[data-writing="${sid}"]`)) {
      const feed = el.closest('#col') ? $('#feed') : $('#tfeed');
      const stick = nearBottom(feed);
      patch(el, writingHtml(sid));
      el.html = null;
      if (stick && !S.route.m) feed.scrollTop = feed.scrollHeight;
    }
  },
});
// What the turn is doing changed. A new phase draws the page; more of the same is put in place.
function progressed({ session, ...at }) {
  const had = S.doing.get(session);
  if (at.phase) S.doing.set(session, at); else S.doing.delete(session);
  const lines = document.querySelectorAll(`[data-live="${session}"]`);
  if (!lines.length || (had?.phase ?? null) !== (at.phase ?? null) || Boolean(had?.thought) !== Boolean(at.thought)) { render(); return; }
  for (const el of lines) el.querySelector('[data-tokens]').textContent = at.tokens ? `· ${tokenWords(at.tokens)}` : '';
  for (const el of document.querySelectorAll(`[data-thought="${session}"]`)) {
    const feed = el.closest('#col') ? $('#feed') : $('#tfeed');
    const follow = nearBottom(feed);
    const stick = nearBottom(el);
    el.textContent = at.thought ?? '';
    if (stick) el.scrollTop = el.scrollHeight;
    if (follow && !S.route.m) feed.scrollTop = feed.scrollHeight;
  }
}
function liveHtml(th, sid) {
  const calls = th?.working ? (th.running ?? []).slice(-4) : [];
  const open = S.open.has(`think:${sid}`);
  if (!calls.length) return [turnLine({ sid: sid ?? '', spin: st.w, clock: clock(th?.turnAt), at: S.doing.get(sid), open, chevron: ic(open ? 'down' : 'right', 13) })];
  return calls.map((c) => {
    // A command or helper the turn waits on can be left running beside it.
    const aside = ['Bash', 'Agent', 'Task'].includes(c.tool) && !c.background && canQueue(S.data?.hosted?.[th.session]) ? `<button type="button" class="lk bgrun" data-act="run-bg" data-sid="${esc(th.session)}" data-use="${esc(c.use)}" title="Leave it running, and let the turn go on">Run in background</button>` : '';
    const line = `<div class="live">${st.w}<span>${esc(doingWords(c.verb))} ${esc(c.what)}</span>${clock(c.at)}${aside}</div>`;
    if (c.tool !== 'Bash' || c.background) return line;
    const printed = S.outputs.get(th.session)?.[c.use]?.out ?? '';
    if (!printed && Date.now() - Date.parse(c.at) < 3000) return line;
    const first = `${c.command ?? ''}`.split('\n')[0];
    const unseen = S.unseen.get(th.session);
    return `${line}<div class="msg wide shout liveout"><div class="code"><div class="code-hd"><span title="${esc(c.command ?? '')}">$ ${esc(first.length > 90 ? `${first.slice(0, 89)}…` : first)}</span>${printed ? '<button class="code-cp" data-act="code-copy">Copy</button>' : ''}</div><pre data-keep="${esc(c.use)}">${printed ? esc(printed) : `<span class="mut">${unseen ? `What it prints shows when it ends: ${esc(unseen)} doesn’t send it as it goes yet.` : 'Nothing printed yet.'}</span>`}</pre></div></div>`;
  });
}

// A held question's questions and options: as data when the store gives them, else read from its lines.
const questionsOf = (summary) => summary?.prompt?.questions ?? promptOptions(summary?.prompt?.lines);

// What an empty message box says of the queue, or the next message it is offered, else null.
function boxWords(box, working) {
  const { info } = boxSession(box);
  const next = suggestionOf(info);
  return queueHint(info, { working, mod: MAC ? '⌘' : 'Ctrl ' }) ?? (next && !working ? `${next}   (Tab to use)` : null);
}

// ---------- regions ----------
function sideHtml() {
  const sel = S.route.channel;
  const ev = everything();
  const total = allChannels().filter((c) => !c.archived_at).reduce((n, c) => n + needCount(c), 0);
  const row = (c) => {
    const n = c.everything ? total : needCount(c);
    const mark = markOf(S.data, channelKey(c));
    const unseen = !n && (mark.unread || S.fresh.has(c.name) || liveTasks(c).some((t) => t.unread || markOf(S.data, taskKey(refOf(t))).unread));
    const busy = !n && !c.everything && (S.data?.hosted?.[c.chat?.session_id]?.working || liveTasks(c).some((t) => t.standing === 'working'));
    const draft = c.name !== sel && localStorage.getItem(`draft:${c.id}`);
    return `<a class="row${c.name === sel ? ' sel' : ''}${unseen ? ' unseen' : ''}" href="${esc(pathOf(c.name))}" data-nav data-channel="${esc(c.name)}" title="${esc(c.everything ? 'Everything' : c.name)}" aria-label="${esc(c.everything ? 'Everything' : c.name)}${n ? `, ${n} need you` : ''}">${chi(c)}<span class="nm">${c.everything ? 'Everything' : esc(c.name)}</span><span class="tail" style="display:inline-flex;gap:6px;align-items:center">${draft ? `<span style="display:inline-flex" aria-label="Unsent draft">${ic('pencil', 13)}</span>` : ''}${mark.pinned ? `<span class="pinned" role="img" aria-label="Pinned">${ic('pin', 12)}</span>` : ''}${busy ? `<span class="busy" role="img" aria-label="Working" title="Working">${st.w}</span>` : ''}${c.creating ? '<span style="color:var(--mut);font-size:12px">creating…</span>' : ''}${n ? `<span class="badge">${n}</span>` : unseen ? '<span class="dot" aria-label="Unread"></span>' : ''}</span></a>`;
  };
  // The version the server runs (not the one installed: they differ for a moment while an update lands).
  const v = S.ver?.version ?? (S.ver ? null : S.data?.updates?.build?.version);
  const to = S.data?.updates?.release?.update?.state === 'running' ? S.data.updates.release.update.to ?? S.data.updates.release.latest : null;
  const vs = (x) => `${x}`.split('+')[0];
  const moving = to && vs(to) !== vs(v ?? '') ? `updating to ${vs(to)}…` : stale() ? 'updating…' : '';
  const fresh = S.pg.list.filter(isNew).length;
  return `<div class="side-top"><span class="brand">Channels</span></div>
<div class="nav">${ev ? row(ev) : ''}<a class="row${S.route.pages ? ' sel' : ''}" href="/pages" data-nav title="Pages" aria-label="Pages${fresh ? `, ${fresh} new` : ''}"><span class="chi">${ic('pages', 16)}</span><span class="nm">Pages</span>${fresh ? '<span class="nd"></span>' : ''}</a></div>
<div class="sect">Channels</div>
<div class="nav grow">${pinnedFirst(openChannels(), (c) => markOf(S.data, channelKey(c)).pinned).map(row).join('')}
<button class="row" data-act="new-channel" title="New channel" aria-label="New channel"><span class="chi">${ic('plus', 15)}</span><span class="nm">New channel</span></button>${archivedHtml()}</div>
<div class="side-foot"><div class="mach"><span class="led${S.offline ? ' amber' : ''}"></span>${ic(HERE ? 'laptop' : 'server', 14)}<span>${esc(S.data?.machine ?? '')}</span><span class="sp"></span><span>${S.offline ? 'not answering' : HERE ? 'this computer' : 'connected'}</span></div>${v || moving ? `<div class="mach ver" style="margin-top:4px" title="${esc(`Channels ${v ?? ''}${S.ver?.since ? `, running since ${new Date(S.ver.since).toLocaleString()}` : ''}. New versions install by themselves.`)}"><span>${v ? `Channels ${esc(vs(v))}` : 'Channels'}</span><span class="sp"></span>${moving ? `<span>${esc(moving)}</span>` : ''}</div>` : ''}${updateFailedHtml()}</div>`;
}

// An update that didn't go through is said at the foot, with why, and can be asked for again.
function updateFailedHtml() {
  const u = S.data?.updates?.release?.update;
  if (u?.state !== 'failed' || !can('update')) return '';
  return `<div class="mach upd-failed" role="alert" title="${esc(u.message ?? '')}"><span class="warn-tx">Update failed</span><span class="sp"></span><button type="button" class="lk" data-act="update-now">Try again</button></div>`;
}

function archivedHtml() {
  const gone = allChannels().filter((c) => c.archived_at && !c.everything);
  if (!gone.length) return '';
  const open = S.archivedOpen || gone.some((c) => c.name === S.route.channel);
  return `<button class="row" data-act="archived" title="Archived channels" aria-label="Archived channels" aria-expanded="${open}"><span class="chi">${ic('archive', 15)}</span><span class="nm">Archived</span><span class="tail" style="display:inline-flex;color:var(--mut)">${ic(open ? 'down' : 'right', 13)}</span></button>${open ? gone.map((c) => `<a class="row off${c.name === S.route.channel ? ' sel' : ''}" href="${esc(pathOf(c.name))}" data-nav data-channel="${esc(c.name)}">${chi(c)}<span class="nm">${esc(c.name)}</span></a>`).join('') : ''}`;
}

// Files and pages the conversation handed over, once it has any.
function outputsButton(session) {
  const n = (session && S.threads.get(session)?.made?.length) || 0;
  return n ? `<button class="ib" data-act="outputs" data-session="${esc(session)}" aria-label="Files and pages from this conversation, ${n}" title="Files and pages from this conversation">${ic('dl', 17)}</button>` : '';
}

function headHtml() {
  const c = current();
  if (!c) return '';
  const n = c.everything ? allChannels().reduce((a, x) => a + needCount(x), 0) : needCount(c);
  const on = S.route.pane === 'tasks';
  return `<button class="hd-title" data-act="channel-menu" aria-label="Channel menu" aria-haspopup="menu">${chi(c)}<span>${c.everything ? 'Everything' : esc(c.name)}</span>${ic('down', 14)}</button>${c.archived_at ? `<span class="chip">Archived</span>${can('restore') ? '<button class="btn" data-act="restore" style="margin-left:8px">Restore</button>' : ''}` : ''}
<span class="sp"></span>
${outputsButton(c.chat?.session_id)}<button class="ib" data-act="files" aria-label="Files in this chat’s folder" title="Files in this chat’s folder">${ic('repo', 17)}</button>${S.arts.channel === c.name && S.arts.list.length ? `<button class="ib${S.overlay?.kind === 'pages' ? ' on' : ''}" data-act="pages" aria-haspopup="menu" aria-label="Pages in this channel, ${S.arts.list.length}">${ic('pages', 17)}</button>${S.overlay?.kind === 'pages' ? pagesPop() : ''}` : ''}
<a class="ib${on ? ' on' : ''}" href="${esc(href({ pane: on ? null : 'tasks' }))}" data-nav aria-label="Tasks${n ? `, ${n} need you` : ''}" style="position:relative;display:inline-grid;place-items:center;width:34px;height:34px;border-radius:8px;color:inherit">${ic('panel', 17)}${n ? `<span class="badge" style="position:absolute;top:-2px;right:-4px">${n}</span>` : ''}</a>`;
}

function chatParts() {
  const c = current();
  if (!S.data) return ['<div class="hero"><p>Opening…</p></div>'];
  if (!c) return [`<div class="hero"><h1>No channel here</h1><p>${S.route.channel ? `There is no #${esc(S.route.channel)}. It may have been renamed.` : 'Make your first channel: one for each stream of work.'}</p><button class="btn pri" data-act="new-channel">New channel</button></div>`];
  if (c.creating) return [`<div class="hero">${chi(c, 44)}<h1>#${esc(c.name)}</h1><p role="status">Making the channel…</p></div>`];
  const th = c.chat?.session_id ? S.threads.get(c.chat.session_id) : null;
  const pending = S.pending.get(c.id) ?? [];
  if (!th?.items?.length && !pending.length) {
    if (shellsOf(`chat:${c.name}`, th).length) return [];
    // A conversation not read yet isn't an empty channel.
    if (c.chat?.session_id && !th) return ['<div class="hero"><p role="status">Opening the conversation…</p></div>'];
    const waiting = c.archived_at ? [] : tasksFor(c).filter((t) => !t.dismissed && !t.superseded_by && (needs(t) || t.standing === 'working')).sort((x, y) => Number(needs(y)) - Number(needs(x))).slice(0, 5);
    return [`<div class="hero">${chi(c, 44)}<h1>${c.everything ? 'Everything' : `#${esc(c.name)}`}</h1><p>${c.archived_at ? 'This channel is archived. Restore it to carry on here.' : c.everything ? 'One chat across all your channels: ask what needs you, or how something is going.' : 'Talk an idea through here. When it turns into work, the chat writes a brief and starts a task, then brings you what it finds or asks.'}</p>${c.archived_at ? (can('restore') ? '<button class="btn" data-act="restore">Restore</button>' : '') : `<button type="button" class="btn" data-act="new-task">New task</button>${waiting.map((t) => `<a class="hero-task" href="${esc(href({ channel: c.everything ? c.name : t.channel, pane: 'tasks', task: refOf(t) }))}" data-nav>${ringOf(t)}<span class="${stateClass(t)}">${stateWords(t)}</span><span class="n">${esc(t.name || 'Task')}</span></a>`).join('')}`}</div>`];
  }
  return feedHtml(th, { chat: c, pending });
}

function taskRow(t, { showChannel = false } = {}) {
  const ref = refOf(t);
  const sub = t.dismissed ? '' : t.starting ? '<span class="acc-tx">Starting…</span>' : `<span class="${stateClass(t)}">${stateWords(t)}</span>${t.said?.text ? ` · ${esc(t.said.text.replace(/^asks: /, ''))}` : t.doing && t.standing === 'working' ? ` · ${esc(t.doing)}` : ''}`;
  const mark = markOf(S.data, taskKey(ref));
  return `<a class="task${t.dismissed ? ' dim' : ''}" href="${esc(href({ pane: 'tasks', task: ref }))}" data-nav data-ref="${esc(ref)}" style="color:inherit;text-decoration:none">${ringOf(t)}
<div class="bd"><span class="t">${esc(t.name || 'Task')}${(t.unread && !t.dismissed) || mark.unread ? '<span class="dot" aria-label="Not seen yet"></span>' : ''}${mark.pinned ? `<span class="pinned" role="img" aria-label="Pinned">${ic('pin', 12)}</span>` : ''}</span>${sub ? `<span class="s">${sub}</span>` : ''}<span class="m">${ic(machineIcon(t.machine), 12)}${esc(t.machine)}${showChannel ? ` · #${esc(t.channel)}` : ''}</span></div>
<span class="age">${esc(age(t.said?.at ?? t.added_at))}</span></a>`;
}

function listHtml() {
  const c = current();
  const all = tasksFor(c);
  const isPinned = (t) => markOf(S.data, taskKey(refOf(t))).pinned;
  const open = all.filter((t) => !t.dismissed && !t.superseded_by);
  const pinned = open.filter(isPinned);
  const live = open.filter((t) => !isPinned(t));
  const group = (title, rows, opts) => (rows.length ? `<div class="grp">${title} · ${rows.length}</div>${rows.map((t) => taskRow(t, opts)).join('')}` : '');
  const opts = { showChannel: Boolean(c?.everything) };
  const done = all.filter((t) => t.dismissed);
  const body = open.length || done.length
    ? `${group('Pinned', pinned, opts)}${group('Needs you', live.filter(needs), opts)}${group('Working', live.filter((t) => t.standing === 'working'), opts)}${group('Ready for review', live.filter((t) => !needs(t) && t.standing !== 'working'), opts)}
${done.length ? `<button class="grp" data-act="resolved" style="background:none;border:0;cursor:pointer">${ic(S.resolvedOpen ? 'down' : 'right', 12)}Resolved · ${done.length}</button>${S.resolvedOpen ? done.slice(-40).reverse().map((t) => taskRow(t, opts)).join('') : ''}` : ''}`
    : '<div class="empty" style="padding:40px 24px;text-align:center;color:var(--mut)">No tasks yet. Ask the chat for something, or add one below.<br><button type="button" class="btn" data-act="new-task" style="margin-top:12px">New task</button></div>';
  return `<div class="pan-hd"><span class="ttl">Tasks${c && !c.everything ? ` in #${esc(c.name)}` : ''}</span><span class="sp"></span>${c && !c.archived_at ? `<button type="button" class="ib" data-act="new-task" aria-label="New task" title="New task">${ic('plus', 16)}</button>` : ''}<a class="ib" href="${esc(href({}))}" data-nav aria-label="Close tasks" style="display:inline-grid;place-items:center;width:30px;height:30px;border-radius:8px;color:inherit">${ic('x', 16)}</a></div>
<div class="pan-body">${body}</div>`;
}

// A session that waits on something this page can't draw, said so in place of a page that looks busy or idle.
function stuckHtml(session, who, buttons) {
  const on = session ? S.data?.stuck?.[session] : null;
  if (!on) return '';
  return `<div class="dock" role="group" aria-label="${who} is waiting on something"><div class="dock-hd"><span style="color:var(--need-dot);display:inline-flex">${ic('shield', 16)}</span><span>${who} is waiting on something this page can’t show</span></div><div class="help">Claude Code says: ${esc(on)}. This page can’t draw that.</div><div class="btns">${buttons}</div></div>`;
}

// A task's prompt answered from here (`channels approve`, or words for its question), folded to what was answered until
// the task says something new: task ref → { key, words, took }.
const told = new Map();
function promptHtml(t, summary) {
  const p = summary?.prompt;
  const was = told.get(refOf(t));
  if (was && was.key === (S.reads.get(refOf(t))?.key ?? null) && needs(t)) return answeredHtml(was.words, { sending: !was.took });
  if (!p) { const stuck = stuckHtml(t.session_id, 'This task', '<span class="help">Answer it where the task runs, in a terminal or the Claude app.</span>'); if (stuck) return stuck; }
  if (!p || (!needs(t) && !S.data?.web)) return ''; // a store on a server may not say a task needs you: its held prompt does
  const ref = refOf(t);
  if (p.plan) return planDock(p.plan, 'This task', `data-act="approve" data-ref="${esc(ref)}" data-decision="allow"`, `data-act="approve" data-ref="${esc(ref)}" data-decision="deny"`);
  if (p.kind !== 'question') {
    return `<div class="dock"><div class="dock-hd"><span style="color:var(--need-dot);display:inline-flex">${ic('shield', 16)}</span><span>It asks to go ahead</span></div><div class="mono" style="background:var(--code);border:1px solid var(--line);border-radius:9px;padding:8px 11px;font-size:12.5px;white-space:pre-wrap;word-break:break-word">${esc((p.lines ?? []).join('\n'))}</div><div class="btns"><button class="btn pri" data-go data-act="approve" data-ref="${esc(ref)}" data-decision="allow">Allow once</button><button class="btn" data-act="approve" data-ref="${esc(ref)}" data-decision="deny">Deny</button></div></div>`;
  }
  const qs = questionsOf(summary);
  if (!qs.length) return '';
  const pick = pickOf(ref);
  const step = Math.min(pick.step, qs.length - 1);
  const q = qs[step];
  const chosen = pick.answers[step] ?? (q.multi ? [] : null);
  const on = (label) => (q.multi ? chosen.includes(label) : chosen === label);
  const any = q.multi ? chosen.length > 0 : Boolean(chosen);
  return `<div class="dock" role="group" aria-label="Question ${step + 1} of ${qs.length}"><div class="dock-hd"><span style="flex:1">${esc(q.question)}</span>${qs.length > 1 ? `<span class="help" style="font-weight:400">${step + 1} of ${qs.length}</span>` : ''}</div>
<div>${q.options.map((o, i) => `<button class="qopt${on(o.label) ? ' on' : ''}" data-act="choose" data-ref="${esc(ref)}" data-label="${esc(o.label)}" data-pick="${i + 1}"><span class="mark${q.multi ? ' box' : ''}"></span><span>${esc(o.label)}${o.description ? `<span class="d">${esc(o.description)}</span>` : ''}</span></button>`).join('')}</div>
<div class="btns" style="justify-content:flex-end"><span class="help" style="flex:1">${q.multi ? 'Pick one or more. ' : ''}Or answer in your own words below.</span><button class="btn" data-act="approve" data-ref="${esc(ref)}" data-decision="deny">Skip</button><button class="btn pri" data-go data-act="answer" data-ref="${esc(ref)}" ${any ? '' : 'disabled'}>${step + 1 < qs.length ? 'Next' : 'Send'}</button></div></div>`;
}

// The chat's own prompt, docked above the message box: its question as a form, one question at a time, or what it
// asks leave to do. Typing in the message box answers it too.
// What to know about a chat the session host runs, in lines above the message box: it can't be reached, it was
// given up, it waits for another program to let go of it, a call was blocked.
const hostedHtml = (c) => hostLinesHtml(c.chat?.session_id, 'chat', S.note?.channel === c.id ? S.note.text : null);
function hostLinesHtml(sid, what, said = null) {
  const h = S.data?.hosted?.[sid];
  const lines = [];
  if (h?.down) lines.push(['bad', `The session host isn’t running on ${h.where ?? 'this computer'}, so this ${what} can’t answer. Installing channels again${h.where ? ' there' : ''} (node install.mjs) starts it.`]);
  else if (h?.old) lines.push(['', `${h.where} runs an older channels: stopping it, its model and mode, and its full prompts wait until it updates.`]);
  else if (h?.failed) lines.push(['bad', h.failed]);
  else if (h?.blocked) lines.push(['', h.blocked]);
  else if (h?.error && !h.working) lines.push(['', `Its Claude Code ended: ${h.error}`]);
  if (h?.draining && h.waiting) lines.push(['', 'channels is updating: your message goes in once it has.']);
  if (h?.notice) lines.push(['', h.notice]);
  if (said) lines.push(['', said]);
  return lines.map(([kind, text]) => `<div class="hostline${kind ? ` ${kind}` : ''}" role="${kind ? 'alert' : 'status'}">${esc(text)}</div>`).join('');
}

// A request the page holds whole (web/ask.js): the chat's, or a task's that the session host runs.
const heldAsk = (p, who) => askHtml(p, { who, state: S.asks.get(p.id), typed: S.typed, md: (text) => bubbles(text, (s) => s).map((b) => b.html).join(''), mod: MAC ? '⌘' : 'Ctrl ' });
const askOf = (id) => Object.values(S.data?.chat_prompts ?? {}).find((p) => p.id === id) ?? null;
const taskAsk = (t) => (t?.session_id && !t.dismissed ? S.data?.chat_prompts?.[t.session_id] ?? null : null);
const askStateOf = (id) => { if (!S.asks.has(id)) S.asks.set(id, askState()); return S.asks.get(id); };
// An answer to a held request. Its card folds at once to what was answered, and takes no second answer; what was
// picked and typed goes once the answer is taken. Refused, the card is back as it was (if it still waits), with why.
async function reply(id, answer) {
  const p = askOf(id);
  const state = askStateOf(id);
  if (state.sent) return;
  const t = S.route.task ? taskByRef(S.route.task) : null;
  const pan = Boolean(t && taskAsk(t)?.id === id);
  state.sent = { words: p ? answeredWords(p, answer) : 'Answered', took: false };
  render();
  const r = await post('chat-answer', { id, ...answer }, { quiet: true });
  if (r.error) { state.sent = null; trouble(r.error, { pan }); return; }
  state.sent.took = true;
  for (const k of Object.keys(S.typed)) if (k.startsWith(`${id}:`)) delete S.typed[k];
  render();
}
const noteOf = (id) => `${S.typed[`${id}:note`] ?? ''}`.trim();
// On a question's last step the answers go; before it, the next one shows.
async function stepOn(p, state) {
  if (state.step + 1 < p.questions.length) { state.step++; render(); return; }
  const answers = answersOf(p, state, S.typed);
  await reply(p.id, answers ? { answers } : { decision: 'deny' });
}

function chatDockHtml(c) {
  const p = chatPrompt(c);
  if (!p) return stuckHtml(c.chat?.session_id, 'The chat', '<span class="help">Stop ends the turn it is in.</span>');
  return heldAsk(p, 'The chat');
}

function taskHtml() {
  const t = taskByRef(S.route.task);
  if (!t) return `<div class="pan-hd" style="padding-left:8px"><a class="ib" href="${esc(href({ pane: 'tasks' }))}" data-nav aria-label="Back to the task list" style="display:inline-grid;place-items:center;width:30px;height:30px;color:inherit">${ic('left', 17)}</a><span class="ttl">Task</span></div>`;
  const ref = refOf(t);
  const th = t.session_id ? S.threads.get(t.session_id) : null;
  const local = readable(t);
  if (t.starting) return `<div class="pan-hd" style="padding-left:8px"><a class="ib" href="${esc(href({ pane: 'tasks' }))}" data-nav aria-label="Back to the task list" style="display:inline-grid;place-items:center;width:30px;height:30px;color:inherit">${ic('left', 17)}</a><div style="display:flex;flex-direction:column;min-width:0;line-height:1.25"><span class="ttl">${esc(t.name || 'Task')}</span><span style="font-size:12px" class="acc-tx">Starting…</span></div><span class="sp"></span><a class="ib" href="${esc(href({}))}" data-nav aria-label="Close" style="display:inline-grid;place-items:center;width:30px;height:30px;border-radius:8px;color:inherit">${ic('x', 16)}</a></div>`;
  return `<div class="pan-hd" style="padding-left:8px"><a class="ib" href="${esc(href({ pane: 'tasks' }))}" data-nav aria-label="Back to the task list" style="display:inline-grid;place-items:center;width:30px;height:30px;border-radius:8px;color:inherit">${ic('left', 17)}</a>
<div style="display:flex;flex-direction:column;min-width:0;line-height:1.25"><span class="ttl"${t.dismissed ? ' style="color:var(--mut)"' : ''}>${esc(t.name || 'Task')}</span><span style="font-size:12px;color:var(--mut);display:flex;gap:6px;align-items:center"><span class="${stateClass(t)}">${stateWords(t)}</span>·${ic(machineIcon(t.machine), 12)}${esc(t.machine)}</span></div>
<span class="sp"></span>${local ? outputsButton(t.session_id) : ''}<button class="ib" data-act="files" data-in="task" aria-label="Files in this task’s folder" title="Files in this task’s folder">${ic('repo', 17)}</button><button class="ib" data-act="task-menu" aria-label="More" aria-haspopup="menu">${ic('more', 17)}</button>${t.dismissed ? `<span class="ib" aria-label="Resolved" style="display:inline-grid;place-items:center;width:24px;height:24px;border-radius:50%;background:var(--tx);color:var(--bg)">${ic('check', 14)}</span>` : `<button class="ib" data-act="resolve" data-ref="${esc(ref)}" aria-label="Resolve">${ic('check', 17)}</button>`}<a class="ib" href="${esc(href({}))}" data-nav aria-label="Close" style="display:inline-grid;place-items:center;width:30px;height:30px;border-radius:8px;color:inherit">${ic('x', 16)}</a></div>
${t.said?.text ? `<div class="gist">${esc(t.said.text.replace(/^asks: /, ''))}</div>` : ''}${local ? factsHtml(th) : ''}`;
}
// A task's conversation, as the pieces its column holds.
function taskParts(t) {
  if (!t) return ['<div class="notice">This task is gone. It may have been removed.</div>'];
  if (t.starting) return [`<div class="notice late" role="status">${st.w}<span>Starting the task…</span></div>`];
  if (!readable(t)) return [`<div class="notice">This task runs on ${esc(t.machine)}. Its conversation shows on that computer.</div>`];
  const th = t.session_id ? S.threads.get(t.session_id) : null;
  // A task on another machine reads through the server: say so when that machine can't be reached.
  if (th?.away && th.unreached && !th.items.length) return [`<div class="notice">This task runs on ${esc(th.away)}, which isn’t answering right now. Its conversation shows when it is back.</div>`];
  const pending = S.pending.get(refOf(t)) ?? [];
  if (!th) return [`<div class="notice">${t.session_id ? 'Opening…' : 'Starting…'}</div>`];
  if (!th.items.length && !pending.length && shellsOf(`task:${refOf(t)}`, th).length) return [];
  if (!th.items.length && !pending.length) return [`<div class="notice">${t.standing === 'working' || !t.dismissed && Date.now() - Date.parse(t.added_at ?? 0) < 120_000 ? 'Nothing to show yet.' : `This task’s conversation is no longer on ${th.away ? esc(th.away) : 'this computer'}.`}</div>`];
  return [...(th.away && th.unreached ? [`<div class="notice">${esc(th.away)} isn’t answering right now. This is the conversation as it was last read.</div>`] : []), ...feedHtml(th, { task: t, pending }), ...(th.away && th.catching ? [`<div class="notice late">${st.w}<span>Asking ${esc(th.away)} for anything newer</span></div>`] : [])];
}
const pickOf = (ref) => { const key = S.reads.get(ref)?.key ?? null; const p = S.picks.get(ref); return p && p.key === key ? p : { key, step: 0, answers: [] }; };

function overlayHtml() {
  const o = S.overlay;
  if (o?.kind === 'rename-task') {
    return `<div class="scrim" data-act="close-overlay"><form class="dlg" style="width:420px" data-form="rename-task" role="dialog" aria-label="Rename task"><div class="dlg-hd"><span style="flex:1">Rename task</span></div>
<div class="dlg-bd"><div class="fld"><label for="rt-name">Name</label><input id="rt-name" name="name" value="${esc(o.name)}" autocomplete="off" required maxlength="120"></div></div>
<div class="dlg-ft"><button type="button" class="btn" data-act="close-overlay" data-force>Cancel</button><button class="btn pri">Rename</button></div></form></div>`;
  }
  if (o?.kind === 'edit-channel') {
    return `<div class="scrim" data-act="close-overlay"><form class="dlg" style="width:480px;max-height:90vh" data-form="edit-channel" role="dialog" aria-label="Channel settings"><div class="dlg-hd"><span style="flex:1">Channel settings</span></div>
<div class="dlg-bd" style="overflow-y:auto"><div style="display:flex;gap:12px"><div class="fld" style="width:84px"><label for="ec-icon">Icon</label><input id="ec-icon" name="icon" value="${esc(o.icon)}" autocomplete="off" maxlength="8" placeholder="🛒"></div><div class="fld" style="flex:1"><label for="ec-name">Name</label><input id="ec-name" name="name" value="${esc(o.name)}" autocomplete="off" required pattern="[a-z0-9][a-z0-9._\\-]*" title="Lower case letters, digits, dots, dashes and underscores" maxlength="48"></div></div>
<div class="fld"><label for="ec-desc">Instructions</label><textarea id="ec-desc" name="description" style="min-height:140px" ${o.loading ? 'disabled placeholder="Opening…"' : 'placeholder="What this channel is for, and anything its chat should always know."'}>${esc(o.description ?? '')}</textarea><span class="help">The chat reads this every time it starts. A change reaches a running chat when it next restarts.</span></div>${can('notify') ? `<div class="fld"><label for="ec-notify">When tasks interrupt the chat</label><textarea id="ec-notify" name="notify" maxlength="1500" ${o.loading ? 'disabled' : ''} placeholder="One rule a line, e.g. Only when a task is blocked or fails. Quiet 22:00 to 07:00.">${esc(o.notify ?? '')}</textarea><span class="help">Empty: it is told when a task it started finishes, fails or asks.</span></div>` : ''}<div id="ec-push"></div>${o.error ? `<span class="err">${esc(o.error)}</span>` : ''}</div>
<div class="dlg-ft"><button type="button" class="btn" data-act="close-overlay" data-force>Cancel</button><button class="btn pri" ${o.loading || o.busy ? 'disabled' : ''}>${o.busy ? 'Saving…' : 'Save'}</button></div></form></div>`;
  }
  if (o?.kind === 'files') return dialogHtml();
  if (o?.kind === 'preview') return previewHtml(o);
  if (o?.kind === 'outputs') return outputsHtml(o.session, S.threads.get(o.session)?.made);
  if (o?.kind === 'page-command') return pageCommandHtml(o);
  if (o?.kind === 'mcp' || o?.kind === 'usage') return formsHtml(o);
  if (o?.kind === 'claude') return claudeHtml(o);
  if (o?.kind === 'diff') return diffViewHtml(o);
  if (o?.kind === 'routines') return o.form ? routineFormHtml(o) : routinesHtml(o);
  if (o?.kind !== 'new-channel') return '';
  return `<div class="scrim" data-act="close-overlay"><form class="dlg" style="width:440px" data-form="new-channel" role="dialog" aria-label="New channel"><div class="dlg-hd"><span style="flex:1">New channel</span></div>
<div class="dlg-bd"><div class="fld"><label for="nc-name">Name</label><input id="nc-name" name="name" value="${esc(o.name ?? '')}" placeholder="storefront" autocomplete="off" required pattern="[a-z0-9][a-z0-9._\\-]*" title="Lower case letters, digits, dots, dashes and underscores" maxlength="48"><span class="help">Lower case, no spaces. One channel for each stream of work.</span></div>
<div class="fld"><label for="nc-desc">What it's for</label><textarea id="nc-desc" name="description" placeholder="The online shop: checkout, product pages, orders.">${esc(o.description ?? '')}</textarea><span class="help">The chat reads this every time it starts.</span></div>${o.error ? `<span class="err">${esc(o.error)}</span>` : ''}</div>
<div class="dlg-ft"><button type="button" class="btn" data-act="close-overlay" data-force>Cancel</button><button class="btn pri" ${o.busy ? 'disabled' : ''}>${o.busy ? 'Creating…' : 'Create channel'}</button></div></form></div>`;
}

// ---------- drawing ----------
// Draws a region, when it changed. The control the keyboard is on is found again in what was drawn.
function put(id, html) {
  if (S.html[id] === html) return false;
  S.html[id] = html;
  const el = $(`#${id}`);
  const active = document.activeElement && el.contains(document.activeElement) ? document.activeElement : null;
  const had = active ? whereIs(active) : null;
  const at = active?.dataset?.typed == null ? null : [active.selectionStart, active.selectionEnd];
  el.innerHTML = html;
  for (const box of el.querySelectorAll('[data-typed]')) {
    const v = S.typed[box.dataset.typed];
    if (v !== undefined) { if (box.type === 'checkbox') box.checked = v; else box.value = v; }
  }
  if (had) {
    try {
      const now = el.querySelector(had);
      now?.focus({ preventScroll: true });
      if (at && at[0] != null) now?.setSelectionRange(at[0], at[1]);
    } catch { /* nothing like it now, or a box with no cursor to set */ }
  }
  return true;
}
const whereIs = (el) => {
  if (el.id) return `#${CSS.escape(el.id)}`;
  const data = Object.entries(el.dataset).map(([k, v]) => `[data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}="${CSS.escape(v)}"]`).join('');
  if (data) return `${el.tagName.toLowerCase()}${data}`;
  return el.getAttribute('href') ? `a[href="${CSS.escape(el.getAttribute('href'))}"]` : null;
};
// Draws a conversation: a column whose children are these pieces of HTML, in order. Only a piece that changed is
// touched, so the text someone is selecting, and where they have scrolled to, stay as they are while it grows.
function patch(el, parts) {
  const list = parts.filter((p) => p && p.trim());
  const kids = el.children;
  let changed = false;
  // Older pieces put in above what is there: what is already drawn is found again further down the list, and stays.
  if (kids.length > 2 && list.length > kids.length) {
    for (let j = 1; j < Math.min(4, kids.length); j++) {
      const k = list.indexOf(kids[j].html);
      if (k <= j) continue;
      const t = document.createElement('template');
      for (const piece of list.slice(0, k - j)) { t.innerHTML = piece.trim(); let node = t.content.firstElementChild; if (t.content.childElementCount !== 1) { node = document.createElement('div'); node.style.display = 'contents'; node.append(t.content); } node.html = piece; el.insertBefore(node, kids[0]); }
      changed = true;
      break;
    }
  }
  for (let i = 0; i < list.length; i++) {
    if (kids[i]?.html === list[i]) continue;
    const t = document.createElement('template');
    t.innerHTML = list[i].trim();
    let node = t.content.firstElementChild;
    if (t.content.childElementCount !== 1) { node = document.createElement('div'); node.style.display = 'contents'; node.append(t.content); }
    node.html = list[i];
    if (kids[i]) kids[i].replaceWith(node); else el.append(node);
    changed = true;
  }
  while (kids.length > list.length) { el.lastElementChild.remove(); changed = true; }
  return changed;
}
const nearBottom = (el) => !el || el.scrollHeight - el.scrollTop - el.clientHeight < 80;

function render() {
  const feed = $('#feed');
  const stick = nearBottom(feed);
  const held = new Map([...document.querySelectorAll('pre[data-keep]')].map((el) => [el.dataset.keep, el.scrollHeight - el.scrollTop - el.clientHeight < 24 ? null : el.scrollTop]));
  put('side', sideHtml());
  put('hd', headHtml());
  put('conn', S.offline ? `<div class="conn" role="status">${st.w}<span>${S.noNet ? 'This device is offline. It reconnects when the network is back.' : `Channels on ${esc(where())} isn’t answering. Trying again…`}</span><span class="sp"></span>${HERE ? '<span class="q">If it was stopped, start it with <code class="c">channels web</code>.</span>' : ''}</div>` : '');
  patch($('#col'), chatParts());
  const c = current();
  shellCards($('#shells'), c ? `chat:${c.name}` : null, c?.chat?.session_id);
  const th = c?.chat?.session_id ? S.threads.get(c.chat.session_id) : null;
  const working = Boolean(th?.working) || (S.pending.get(c?.id) ?? []).some(OB.going);
  put('above', `${S.trouble && !S.troublePan ? `<div class="trouble" role="alert">${esc(S.trouble)}</div>` : ''}${c ? `${hostedHtml(c)}${warnHtml('say')}${workHtml(c.chat?.session_id, th)}${chatDockHtml(c)}${queueHtml({ sid: c.chat?.session_id, box: 'say', info: S.data?.hosted?.[c.chat?.session_id] })}` : ''}`);
  const box = $('#cmp');
  box.hidden = !c || Boolean(c.archived_at);
  if (c) {
    const held = chatPrompt(c);
    $('#say').placeholder = held && held.kind !== 'elicitation' ? (held.kind === 'question' ? 'Or answer in your own words' : 'Or say what to do instead') : boxWords('say', working) ?? (working ? 'Enter to send into this turn' : `Message ${c.everything ? 'Everything' : `#${c.name}`}`);
    $('#stop').hidden = !th?.working;
    drawControls('say');
  }
  // A linked message is scrolled to once, when its conversation first holds it. Otherwise a chat read at its end
  // stays at its end, whatever grew: the conversation, a question above the box, or the box itself.
  if (S.route.m && S.mDone !== S.route.m) {
    const there = document.getElementById(`m-${S.route.m}`);
    if (there) { there.scrollIntoView({ block: 'center' }); S.mDone = S.route.m; S.mAt = Date.now(); }
  } else if (stick && !S.route.m) feed.scrollTop = feed.scrollHeight;
  // A page: beside the chat, or in the chat's place when it is a task's (the task stays beside it).
  const P = S.route.pages;
  const art = S.route.art && (c || P) ? artOf(S.route.art) : null;
  const artOn = Boolean(S.route.art && (c || P));
  if (art && artOn) markSeen(art);
  $('#art').hidden = !artOn;
  $('#main').hidden = P || (artOn && Boolean(S.route.task));
  $('#pgs').hidden = !P;
  $('#pgs').classList.toggle('narrow', P && artOn);
  if (P) drawPages();
  if (artOn) { put('art-hd', artHead(art)); put('art-bd', artBody(art)); } else { put('art-hd', ''); put('art-bd', ''); }
  if (stick && !S.route.m) feed.scrollTop = feed.scrollHeight; // the chat is narrower or wider now: still at its end
  if (S.anchor && S.anchor.sid === c?.chat?.session_id) {
    const el = document.getElementById(`m-${S.anchor.id}`);
    if (el) { feed.scrollTop += el.getBoundingClientRect().top - feed.getBoundingClientRect().top - S.anchor.off; S.anchor = null; feed.style.visibility = ''; }
  }
  const pan = $('#pan');
  const open = S.route.pane === 'tasks' && Boolean(c);
  pan.hidden = !open;
  pan.className = `pan${S.route.task ? ' wide' : ''}`;
  if (open) {
    const inTask = Boolean(S.route.task);
    const t = inTask ? taskByRef(S.route.task) : null;
    const tfeed = $('#tfeed');
    const tstick = nearBottom(tfeed) || S.panKey !== S.route.task;
    const rows = $('#pan-top .pan-body');
    const at = rows?.scrollTop ?? 0;
    $('#pan-top').className = inTask ? '' : 'list';
    if (put('pan-top', inTask ? taskHtml() : listHtml()) && !inTask && $('#pan-top .pan-body')) $('#pan-top .pan-body').scrollTop = at;
    tfeed.hidden = !inTask;
    if (inTask) patch($('#tcol'), taskParts(t));
    shellCards($('#tshells'), inTask && t ? `task:${refOf(t)}` : null, t?.session_id);
    put('pan-dock', inTask && t ? `${S.trouble && S.troublePan ? `<div class="trouble" role="alert">${esc(S.trouble)}</div>` : ''}${(hostedHere(t) || farHosted(t)) && !t.dismissed ? hostLinesHtml(t.session_id, 'task') : ''}${inTask && t && !t.dismissed ? warnHtml('tsay') : ''}${workHtml(t.session_id, t.session_id ? S.threads.get(t.session_id) : null)}${taskAsk(t) ? heldAsk(taskAsk(t), 'This task') : promptHtml(t, S.reads.get(refOf(t))?.summary)}${hostedHere(t) ? queueHtml({ sid: t.session_id, box: 'tsay', info: S.data?.hosted?.[t.session_id] }) : ''}` : '');
    $('#addbox').hidden = inTask || Boolean(c.archived_at);
    $('#add-talk').hidden = !canTalk();
    if (inTask && tstick) tfeed.scrollTop = tfeed.scrollHeight;
    // After a reload, a task that was being read further back opens where it was.
    if (inTask && S.tanchor && t?.session_id === S.tanchor.sid && S.threads.has(S.tanchor.sid)) {
      const el = tfeed.querySelector(`[data-mid="${CSS.escape(S.tanchor.id)}"]`);
      if (el) tfeed.scrollTop += el.getBoundingClientRect().top - tfeed.getBoundingClientRect().top - S.tanchor.off;
      S.tanchor = null;
    }
    S.panKey = S.route.task;
    $('#pan-cmp').hidden = !t || !readable(t) || Boolean(t.starting);
    if (t) drawControls('tsay');
    $('#tstop').hidden = !(t && hostedHere(t) && !t.dismissed && taskBusy(t));
    $('#pan-cmp').classList.toggle('busy', Boolean(t && !t.dismissed && taskBusy(t)));
    if (t) $('#tsay').placeholder = t.dismissed ? 'Reply to reopen this task' : taskAsk(t)?.kind === 'permission' || taskAsk(t)?.plan ? 'Or say what to do instead' : needs(t) ? 'Or answer in your own words' : boxWords('tsay', taskBusy(t)) ?? 'Message this task';
  }
  for (const box of ['say', 'tsay', ...(S.nt ? ['nsay'] : [])]) {
    put(`${box}-top`, topHtml(box));
    drawSlash(box);
    const on = S.voice?.box === box;
    $(`#${box}-v`).hidden = !on;
    if (on) {
      const m = S.hearing;
      const how = S.voice.held ? 'Let go of Space to finish · esc throws it away' : 'Click the microphone to finish · esc throws it away';
      const which = !m ? '' : m.level === 'silent' ? `No sound from ${m.name} · ` : m.missing ? `${m.missing} isn’t connected, using ${m.name} · ` : `${m.name} · `;
      const hint = $(`#${box}-v .vhint`);
      hint.textContent = hint.title = `${which}${how}`;
      hint.classList.toggle('silent', m?.level === 'silent');
    }
    $(`#${box}-mic`).hidden = $(`#${box}-pick`).hidden = !canTalk();
    $(`#${box}-pick`).title = micChoice() ? `Microphone: ${micChoice().label}` : 'Choose microphone';
    $(`#${box}-mic`).classList.toggle('rec', on);
    $(`#${box}`).closest('.cmp').classList.toggle('drop', S.dropBox === box);
  }
  for (const el of document.querySelectorAll('.work-open[data-tail], .thought-now')) el.scrollTop = el.scrollHeight;
  for (const el of document.querySelectorAll('pre[data-keep]')) el.scrollTop = held.get(el.dataset.keep) ?? el.scrollHeight;
  // What a command printed is first shown at its end, as it was while it ran; scrolled from there, it stays put.
  for (const el of document.querySelectorAll('pre[data-end]:not([data-seen])')) { if (!el.clientHeight) continue; el.dataset.seen = ''; el.scrollTop = el.scrollHeight; }
  put('over', overlayHtml());
  drawPush();
  if (S.nt) drawNewTask();
  if (c && !document.hidden) S.fresh.delete(c.name);
  files.draw();
  find.refresh();
  side.refresh();
  drawJump('feed', 'col', c?.id ?? null);
  drawJump('tfeed', 'tcol', S.route.task ?? null);
  if (S.layer?.kind === 'switch') drawLayer();
  const total = allChannels().filter((x) => !x.archived_at).reduce((n, x) => n + needCount(x), 0);
  badge(total);
  document.title = `${total ? `(${total}) ` : ''}${P ? 'Pages' : c ? (c.everything ? 'Everything' : `#${c.name}`) : 'Channels'}`;
}

// What follows a change of address: the right conversations, the draft of the channel now shown, the task seen.
function routed() {
  settle();
  connect();
  S.routedKey = routeKey();
  const c = current();
  // Arriving somewhere reads it: an unread mark put on it comes off.
  const visit = `${c?.id ?? ''}|${S.route.task ?? ''}`;
  if (S.data && visit !== S.visited) {
    S.visited = visit;
    for (const key of [c ? channelKey(c) : null, S.route.task ? taskKey(S.route.task) : null]) if (key && markOf(S.data, key).unread) mark(key, { unread: false });
  }
  const say = $('#say');
  // Only once the channel is known: before that there is no draft to find, and nothing typed to keep.
  if (S.data && say.dataset.channel !== (c?.id ?? '')) {
    say.dataset.channel = c?.id ?? '';
    say.value = c ? localStorage.getItem(`draft:${c.id}`) ?? '' : '';
    grow(say);
    K.open('say', keyOf('say'));
    $('#addbox input').value = (c && K.get(`draft:add:${c.id}`)) ?? '';
  }
  const t = S.route.task ? taskByRef(S.route.task) : null;
  const tsay = $('#tsay');
  if (tsay.dataset.task !== (S.route.task ?? '')) { tsay.dataset.task = S.route.task ?? ''; tsay.value = S.route.task ? localStorage.getItem(`draft:t:${S.route.task}`) ?? '' : ''; grow(tsay); K.open('tsay', keyOf('tsay')); }
  if (t?.unread) hoping(H.seeing(refOf(t)), 'task-seen', { ref: refOf(t) });
  // What each conversation's session can run, for the / menu and the model button.
  if (S.data) { loadCommands('say'); loadCommands('tsay'); }
  if (S.mpick && (!hasBox(S.mpick.box) || keyOf(S.mpick.box) !== S.mpick.key)) S.mpick = null;
  if (t && t.session_id && !S.threads.has(t.session_id)) loadRun(t.session_id);
  // A linked message further back than the run held: the run from that message on is asked for.
  const cth = c?.chat?.session_id ? S.threads.get(c.chat.session_id) : null;
  if (S.route.m && cth?.more && !cth.items.some((i) => i.id === S.route.m) && S.mAsked !== S.route.m) { S.mAsked = S.route.m; loadRun(c.chat.session_id, { from: S.route.m }); }
  // The chat goes to its end (or to the linked message) when it is another chat or another message: opening the
  // tasks beside it, or a task, leaves it where the person was reading.
  if (c && S.arts.channel !== c.name) { S.arts = { channel: c.name, list: [] }; loadArts(); }
  if (S.route.pages) { loadPages(); if (S.route.art) S.pg.sel = S.route.art; }
  const key = `${c?.id ?? ''}|${S.route.m ?? ''}`;
  const moved = key !== S.feedKey;
  S.feedKey = key;
  if (moved) S.mDone = null;
  render();
  if (moved && !S.route.m && !S.anchor) { const f = $('#feed'); f.scrollTop = f.scrollHeight; }
  if (S.data && !resume.done) { resume.done = true; resume(); }
  wantOlder();
}

// A message box is as tall as its words, up to a point. A conversation read at its end stays at its end.
function grow(ta) {
  if (ta.form) shellMode(ta);
  const feed = ta.id === 'tsay' ? $('#tfeed') : $('#feed');
  const stick = nearBottom(feed);
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(240, ta.scrollHeight)}px`;
  if (stick && feed && !(ta.id === 'say' && S.route.m)) feed.scrollTop = feed.scrollHeight;
}

// ---------- told outside the page ----------
// The installed app's icon carries the count too.
let badged = 0;
function badge(n) {
  if (n === badged) return;
  badged = n;
  try { (n ? navigator.setAppBadge?.(n) : navigator.clearAppBadge?.())?.catch?.(() => {}); } catch { /* none here */ }
}
// While the page isn't being looked at, what newly needs the person, or has new replies, is a notification of the
// system's: pressing it brings the page to it. Leave to send them is asked once, at the first message sent.
let waited = null;
function tellOutside() {
  const now = waitsOf(S.data, { chatPrompt, needs, refOf });
  const fresh = waited ? [...now].filter(([key]) => !waited.has(key)) : [];
  waited = now;
  for (const [key, w] of fresh.slice(0, 3)) notify(key, w);
}
function notify(key, w) {
  if ((document.visibilityState === 'visible' && document.hasFocus()) || globalThis.Notification?.permission !== 'granted') return;
  // A browser subscribed to push is told by the server while the page is hidden: not twice.
  if (document.visibilityState !== 'visible' && pushOn()) return;
  try {
    const n = new Notification(w.title, { body: w.body, tag: key, icon: '/icon.svg' });
    n.onclick = () => { window.focus(); go(w.to); n.close(); };
  } catch { /* a browser that only notifies from a worker */ }
}
// A chat the page holds that finished its turn while the page wasn't looked at.
function tellDone(was, thread) {
  if (!was || thread.working) return;
  const c = openChannels().find((x) => x.chat?.session_id === thread.session) ?? (everything()?.chat?.session_id === thread.session ? everything() : null);
  const said = thread.items?.at(-1);
  if (c) notify(`done:${thread.session}`, { title: `#${c.name} ${said?.t === 'error' ? 'stopped on an error' : 'replied'}`, body: `${said?.text ?? ''}`.replace(/\s+/g, ' ').slice(0, 160), to: { channel: c.name } });
}
const askToTell = () => { try { if (globalThis.Notification?.permission === 'default') Notification.requestPermission()?.catch?.(() => {}); } catch { /* none here */ } };

// ---------- doing ----------
async function say(text, files = [], { later = false } = {}) {
  const c = current();
  const words = text.trim();
  if (!c || (!words && !files.length)) return;
  K.put(`draft:${c.id}`, null);
  // What didn't go is put back: in the box when it is empty and still this channel's, and as the channel's draft.
  const back = () => {
    const ta = $('#say');
    if (current()?.id === c.id && !ta.value) { ta.value = words; grow(ta); }
    if (words && !localStorage.getItem(`draft:${c.id}`)) K.put(`draft:${c.id}`, words);
    if (files.length) K.setAtts(`c:${c.id}`, [...files.map((f) => ({ ...f, key: f.id, sub: 'Not sent yet' })), ...(S.atts.get(`c:${c.id}`) ?? [])]);
  };
  const held = chatPrompt(c);
  // A tool server's request is answered by its own buttons: words typed meanwhile are a message like any other.
  // One held for the turn's end (⌘↵) is no answer to what is being asked.
  if (!later && answersAsk(held, words)) { if (!(await post('chat-answer', saidAnswer(held, words)))) back(); return; }
  // Kept in the outbox, then sent: shown at once as sent, and settled when the chat has it. One left for the turn's end
  // is shown in the queue above the box once the session holds it.
  S.note = null;
  outbox.add({ id: OB.newId(), kind: 'chat', key: c.id, path: 'chat-send', data: { channel: c.name, text: words, files: files.map((f) => f.id), ...(later ? { later } : {}) }, text: words, files: files.map(({ id, name, kind }) => ({ id, name, kind })), later, ...(!files.length && cmdOf(words) ? { cmd: cmdOf(words) } : {}) });
  keptWarn();
  syncPending();
  if (S.route.m && current()?.id === c.id) go({ pane: S.route.pane, task: S.route.task, art: S.route.art }, { replace: true }); // back to following the chat
  render();
  const f = $('#feed');
  f.scrollTop = f.scrollHeight;
}
// Said once, when this browser won't keep the outbox: a message on its way then lives only in this page.
function keptWarn() {
  if (!outbox.off || keptWarn.said) return;
  keptWarn.said = true;
  trouble('This browser isn’t keeping messages on their way, so one that hasn’t gone yet is lost if this page closes.');
}
async function tell(ref, text, files = [], { later = false } = {}) {
  const words = text.trim();
  if (!ref || (!words && !files.length)) return;
  S.picks.delete(ref);
  // What a task asks on this page is answered by the words, as the chat's own question is.
  const asking = later || files.length ? null : taskAsk(taskByRef(ref));
  if (answersAsk(asking, words)) {
    if (!(await post('chat-answer', saidAnswer(asking, words)))) { const ta = $('#tsay'); if (S.route.task === ref && !ta.value) { ta.value = words; grow(ta); } }
    return;
  }
  // It shows at once, as sent, and settles when the task's conversation has it.
  outbox.add({ id: OB.newId(), kind: 'task', key: ref, path: 'task-send', data: { ref, text: words, files: files.map((f) => f.id), ...(later ? { later } : {}) }, text: words, files: files.map(({ id, name, kind }) => ({ id, name, kind })), later, ...(!files.length && cmdOf(words) ? { cmd: cmdOf(words) } : {}) });
  keptWarn();
  syncPending();
  render();
  const f = $('#tfeed');
  if (f) f.scrollTop = f.scrollHeight;
}

// ---------- what goes with a message: files, a reply, words spoken ----------
// A message box's things are kept by what it writes to: a channel's chat, or a task.
const keyOf = (box) => (box === 'nsay' ? (S.nt ? 'new' : null) : box === 'say' ? (current() ? `c:${current().id}` : null) : S.route.task ? `t:${S.route.task}` : null);
const boxOpen = (box) => { if (box === 'nsay') return Boolean(S.nt); if (S.nt) return false; const w = $(`#${box}`)?.closest('.cmp-wrap'); return Boolean(w) && !w.hidden && !(box === 'tsay' && $('#pan').hidden) && !(box === 'say' && $('#main').hidden); };
const sizeWords = (n) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const fileUrl = (f) => f.url ?? (f.id ? `/api/file/${encodeURIComponent(f.id)}` : null);
function note(box, text) { if (text) S.notes[box] = text; else delete S.notes[box]; render(); }
// What goes with a message survives a reload (web/kept.js): S.atts and S.reply are written only through it.
const K = createKept({ S, render: () => render(), note, boxShowing: (key) => ['nsay', 'say', 'tsay'].find((b) => boxOpen(b) && keyOf(b) === key) ?? null });
// A kept box whose channel or task is no more goes. A task can be missing from a list for a moment: one is kept an hour.
const keptAlive = (key, e) => (key === 'new' ? true : key.startsWith('c:') ? allChannels().some((c) => c.id === key.slice(2)) : key.startsWith('t:') ? Boolean(taskByRef(key.slice(2))) || Date.now() - e.at < 3_600_000 : false);
// The quick add box's words, kept for each channel.
function addDraft(v, c = current()) { if (c) K.put(`draft:add:${c.id}`, v || null); }

// Above the words in a message box: what it replies to, the files going with it, and anything it has to say.
function topHtml(box) {
  const key = keyOf(box);
  const r = key ? S.reply.get(key) : null;
  const list = key ? S.atts.get(key) ?? [] : [];
  const says = S.notes[box];
  return `${r ? `<div class="rstrip">${ic('reply', 14)}<span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Replying to <b>${esc(r.who)}</b> · ${esc(r.text)}</span><span class="sp"></span><button type="button" class="ib sm" data-act="reply-cancel" data-box="${box}" aria-label="Cancel reply">${ic('x', 14)}</button></div>` : ''}${list.length ? `<div class="atts">${list.map((a) => `<div class="att${a.error ? ' bad' : ''}"><button type="button" class="att-open" data-act="att-open" data-box="${box}" data-key="${esc(a.key)}" aria-label="Look at ${esc(a.name)}" title="Look at it"><span class="th">${a.kind === 'image' && fileUrl(a) ? `<img src="${esc(fileUrl(a))}" alt="">` : ic('file', 16)}</span><span class="an">${esc(a.name)}<small>${esc(a.error ?? (a.busy ? 'Sending…' : a.sub))}</small></span></button><button type="button" class="ib sm" data-act="att-remove" data-box="${box}" data-key="${esc(a.key)}" aria-label="Remove ${esc(a.name)}">${ic('x', 13)}</button></div>`).join('')}</div>` : ''}${says ? `<div class="cmp-note" role="status">${ic('mic', 15)}<span>${esc(says)}</span></div>` : ''}${K.off ? `<div class="cmp-note" role="status">${ic('warn', 15)}<span>${OFF_LINE}</span></div>` : ''}`;
}

const ATTACH_MAX = 12; // as the server has it
// Files picked, dropped or pasted go to the server at once, and wait in the box as chips until the message is sent.
async function addFiles(box, files, { label = null, sub = null } = {}) {
  const key = keyOf(box);
  if (!key || !boxOpen(box) || !files.length) return;
  delete S.notes[box];
  // A message takes so many: the rest are said to be left out.
  const room = Math.max(0, ATTACH_MAX - (S.atts.get(key)?.length ?? 0));
  if (files.length > room) S.notes[box] = `A message takes ${ATTACH_MAX} files, so ${files.length - room} ${files.length - room === 1 ? 'was' : 'were'} left out.`;
  const made = [...files].slice(0, room).map((f, i) => {
    const image = /^image\/(png|jpeg|gif|webp)$/.test(f.type);
    const pasted = image && /^image\.\w+$/.test(f.name ?? '');
    return { key: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}`, name: label ?? (pasted ? 'Pasted image' : f.name || 'file'), kind: image ? 'image' : 'file', url: image ? URL.createObjectURL(f) : null, blob: f, up: label && !f.name ? label : f.name || 'file', sub: sub ?? sizeWords(f.size), busy: true };
  });
  K.add(key, made); // sent from there, and tried again by itself while the server doesn't answer
}

function replyTo(box, who, text) {
  const key = keyOf(box);
  if (!key) return;
  const words = `${text}`.replace(/\s+/g, ' ').trim();
  K.setReply(key, { who, text: words.length > 280 ? `${words.slice(0, 279).trimEnd()}…` : words });
  render();
  $(`#${box}`).focus();
}
function editAgain(box, text) {
  const ta = $(`#${box}`);
  ta.value = text;
  grow(ta);
  ta.focus();
  ta.setSelectionRange(text.length, text.length);
  saveDraft(box);
}
const draftKey = (box) => (box === 'nsay' ? 'draft:new' : box === 'say' ? (current() ? `draft:${current().id}` : null) : S.route.task ? `draft:t:${S.route.task}` : null);
function saveDraft(box) {
  const k = draftKey(box);
  const el = $(`#${box}`);
  if (!k || !el) return; // the New task dialog's box is there only while it is open
  K.put(k, el.value || null); // with storage full or off, the boxes say so
}

// Enter, or the send button: the words, with the reply they answer and the files that arrived.
function submit(box, { later = false } = {}) {
  if (box === 'nsay') { startNewTask(); return; }
  const ta = $(`#${box}`);
  if (S.voice?.box === box) S.voice.stop();
  const key = keyOf(box);
  if (!key) return;
  const answering = !later && box === 'say' && chatPrompt(current()); // an answer to the chat's own question is words alone
  const list = answering ? [] : S.atts.get(key) ?? [];
  if (list.some((a) => a.busy)) { note(box, 'A file is still on its way. Send when it has arrived.'); return; }
  const files = list.filter((a) => a.id).map((a) => ({ id: a.id, name: a.name, kind: a.kind, url: a.url }));
  const r = answering ? null : S.reply.get(key);
  const words = ta.value.trim();
  if (!words && !files.length) return;
  // /model, /effort, /mode and /plan work the controls by the box.
  const ctl = !files.length && !r && !answering && canControl(box) ? C.controlOf(words) : null;
  if (ctl) {
    S.slash = null; ta.value = ''; grow(ta); saveDraft(box); drawSlash(box);
    if (ctl.menu) openCtl(box, ctl.menu); else planFirst(box, ctl.rest);
    return;
  }
  // Commands the page answers itself (web/commands.js): copy, export, help, skills, rename, background work, cost.
  const paged = !files.length && !r && !answering ? pageCommand(words, (name) => Boolean(findCmd(box, name)?.own)) : null;
  if (paged) { S.slash = null; ta.value = ''; grow(ta); saveDraft(box); drawSlash(box); pageDo(box, paged); return; }
  // The screens only a terminal drew have views here, whether or not the command list has arrived yet.
  const screen = !files.length && !r && !answering ? screenOf(words) : null;
  if (screen && openForm(box, screen.form, screen.arg)) { S.slash = null; ta.value = ''; grow(ta); saveDraft(box); drawSlash(box); return; }
  // A command with a view of its own here opens it, when it is sent bare.
  const bare = !files.length && !r && !answering ? /^\/([A-Za-z0-9_][\w:.-]*)$/.exec(words) : null;
  const form = bare ? findCmd(box, bare[1])?.form : null;
  S.slash = null;
  S.slashShut = null;
  if (form && openForm(box, form)) { ta.value = ''; grow(ta); saveDraft(box); drawSlash(box); return; }
  const text = `${r ? `${quoteOf(r.text)}\n\n` : ''}${words}`;
  ta.value = '';
  grow(ta);
  if (!answering) { K.setAtts(key, []); K.setReply(key, null); }
  delete S.notes[box];
  const k = draftKey(box);
  if (k) K.put(k, null);
  if (box === 'say') say(text, files, { later }); else tell(S.route.task, text, files, { later });
}

// ⌘↵ in a message box: while it works, what is written waits for the turn's end; with nothing written, the first one
// that waits goes now. Else it sends, as Enter does.
function queueKey(box) {
  const { sid, info } = boxSession(box);
  const ta = $(`#${box}`);
  const empty = !ta.value.trim() && !(S.atts.get(keyOf(box)) ?? []).length;
  if (empty) {
    const first = laterOf(info)[0];
    if (first) post('queue-now', { session: sid, uuid: first.uuid });
    return;
  }
  if (!boxBusy(box) || /^\s*!/.test(ta.value)) { submit(box); return; }
  if (!canQueue(info)) { note(box, `This ${boxWhat(box)} can’t hold a message for later from here: Enter sends it now.`); return; }
  askToTell();
  submit(box, { later: true });
}

// A queued or unread message taken out of the session: into the box again, or gone.
async function takeBack(el, keep) {
  const { box, sid, uuid } = el.dataset;
  const q = S.data?.hosted?.[sid]?.queued?.find((x) => x.uuid === uuid);
  el.disabled = true;
  const r = await post('queue-take', { session: sid, uuid });
  if (!r) { el.disabled = false; return; }
  const key = box === 'say' ? current()?.id : S.route.task;
  const was = (S.pending.get(key) ?? []).find((p) => p.state === 'accepted' && p.text.trim() === `${q?.text ?? r.text}`.trim());
  if (was) { outbox.drop(was.id); syncPending(); }
  if (keep) {
    if (r.files?.length) K.setAtts(keyOf(box), [...(S.atts.get(keyOf(box)) ?? []), ...r.files.map((f) => ({ ...f, key: f.id, url: f.kind === 'image' ? fileUrl(f) : null, sub: 'Not sent yet' }))]);
    const ta = $(`#${box}`);
    editAgain(box, [r.text, ta.value.trim()].filter(Boolean).join('\n\n'));
  }
  render();
}

// ---------- "@": files, folders and agents ----------
function mentionInput(box) {
  const ta = $(`#${box}`);
  const m = S.mentionShut !== ta.value ? mentionAt(ta.value, ta.selectionStart) : null;
  if (!m || !keyOf(box)) { shutMention(box); if (!m) S.mentionShut = null; return; }
  const was = S.mention?.box === box && S.mention.start === m.start ? S.mention : null;
  if (was && was.q === m.q) return;
  S.mention = { box, start: m.start, q: m.q, i: 0, items: was?.items ?? null, error: null, key: keyOf(box) };
  drawSlash(box);
  const mine = S.mention;
  const target = box === 'nsay' ? `channel=${encodeURIComponent(S.nt?.channel ?? '')}&folder=${encodeURIComponent(NT.away(S.nt ?? {}) ? '*' : S.nt?.folder ?? '')}` : box === 'say' ? `channel=${encodeURIComponent(current()?.name ?? '')}` : `ref=${encodeURIComponent(S.route.task ?? '')}`;
  fetch(`/api/mention?${target}&q=${encodeURIComponent(m.q)}`).then((r) => r.json()).then((d) => {
    if (S.mention !== mine) return;
    Object.assign(mine, { items: d.items ?? [], error: d.error ?? null });
    drawSlash(box);
  }).catch(() => { if (S.mention === mine) { mine.error = `Channels on ${where()} didn’t answer.`; drawSlash(box); } });
}
function shutMention(box) {
  if (S.mention?.box !== box) return;
  S.mention = null;
  drawSlash(box);
}
function pickMention(box, i) {
  const m = S.mention;
  const item = m?.box === box ? m.items?.[i] : null;
  if (!item) return;
  const ta = $(`#${box}`);
  const put_ = mentionPut(ta.value, ta.selectionStart, m.start, item);
  ta.value = put_.value;
  S.mention = null;
  ta.focus();
  ta.setSelectionRange(put_.caret, put_.caret);
  grow(ta);
  saveDraft(box);
  drawSlash(box);
  if (item.kind === 'dir') mentionInput(box);
}

// ---------- menus at the pointer ----------
function openMenu(x, y, items) {
  // No rule first or last, and never two together.
  const list = items.filter(Boolean).filter((it, i, all) => !it.sep || (i > 0 && i < all.length - 1 && !all[i - 1].sep));
  while (list.length && list[list.length - 1].sep) list.pop();
  if (!list.length) return;
  S.menu = { x, y, items: list, at: Date.now() };
  const el = $('#menu');
  el.innerHTML = `<div class="pop ctx" role="menu" style="left:${x}px;top:${y}px">${list.map((it, i) => (it.sep ? '<div class="sepr"></div>' : it.head ? `<div class="pop-h">${esc(it.head)}</div>` : it.text ? `<div class="pop-t">${esc(it.text)}</div>` : `<button class="mi" ${it.checked == null ? 'role="menuitem"' : `role="menuitemradio" aria-checked="${it.checked}"`} data-menu="${i}">${it.html ?? (it.checked == null ? ic(it.icon, 15) : `<span class="tick">${it.checked ? ic('check', 15) : ''}</span>`)}<span>${esc(it.label)}</span>${it.key ? `<span class="k">${esc(it.key)}</span>` : ''}</button>`)).join('')}</div>`;
  const pop = el.firstElementChild;
  const r = pop.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(x, innerWidth - r.width - 8))}px`;
  pop.style.top = `${Math.max(8, Math.min(y, innerHeight - r.height - 8))}px`;
  pop.querySelector('.mi')?.focus({ preventScroll: true });
}
function closeMenu() {
  if (!S.menu) return false;
  S.menu = null;
  $('#menu').innerHTML = '';
  return true;
}
// A word by the pointer that something happened, gone in a moment: "Copied".
function tip(text) {
  const el = $('#tipl');
  el.textContent = text;
  el.style.left = `${S.pt.x}px`;
  el.style.top = `${S.pt.y}px`;
  el.hidden = false;
  clearTimeout(tip.timer);
  tip.timer = setTimeout(() => { el.hidden = true; }, 1300);
}
async function copy(text, said = 'Copied') {
  try { await navigator.clipboard.writeText(text); } catch {
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.append(ta);
    ta.select();
    try { document.execCommand('copy'); } catch { said = 'Couldn’t copy'; }
    ta.remove();
  }
  tip(said);
}
const selectionIn = (el) => { const s = getSelection(); return s && !s.isCollapsed && s.anchorNode && el.contains(s.anchorNode) && el.contains(s.focusNode) ? s.toString().trim() : ''; };

// A message's words as drawn, without the headings and buttons of its code blocks.
function wordsOf(msg) {
  const bub = msg.querySelector('.bub');
  if (!bub) return '';
  const heads = [...bub.querySelectorAll('.code-hd')];
  for (const h of heads) h.style.display = 'none';
  const text = bub.innerText.trim();
  for (const h of heads) h.style.display = '';
  return text;
}

// What can be done with one message: the same from a right-click, a long press, or its "more" button.
function msgItems(msg, target) {
  const inTask = Boolean(msg.closest('#tfeed'));
  const box = inTask ? 'tsay' : 'say';
  const t = inTask ? taskByRef(S.route.task) : null;
  const th = inTask ? (t?.session_id ? S.threads.get(t.session_id) : null) : (current()?.chat?.session_id ? S.threads.get(current().chat.session_id) : null);
  const id = msg.dataset.mid;
  const it = th?.items.find((i) => i.id === id) ?? null;
  const mine = msg.dataset.kind === 'me';
  const who = mine ? 'You' : inTask ? 'Task' : 'Chat';
  const sel = selectionIn(msg);
  const pre = target?.closest?.('pre');
  const plain = wordsOf(msg);
  const write = boxOpen(box);
  const own = mine && it?.text ? quoted(it.text).text : '';
  return [
    sel && write && { icon: 'reply', label: 'Quote the selection', run: () => replyTo(box, who, sel) },
    sel && { icon: 'copy', label: 'Copy the selection', run: () => copy(sel) },
    sel && { sep: true },
    write && plain && { icon: 'reply', label: 'Reply to this message', run: () => replyTo(box, who, plain) },
    plain && { icon: 'copy', label: 'Copy message', run: () => copy(plain) },
    it && th.session && { icon: 'pin', label: pins.get(th.session, id) ? 'Unpin' : 'Pin as a chapter', run: () => pinMessage(th.session, msg) },
    plain && { icon: 'plus', label: 'Start a task from this', run: () => openNewTask({ ...(inTask && t ? { channel: t.channel } : {}), text: `\n\n${who === 'You' ? 'I said' : `The ${who.toLowerCase()} said`}:\n${quoteOf(plain)}` }) },
    !mine && it?.text && { icon: 'speak', label: reader.now === id ? 'Stop reading' : 'Read aloud', run: () => readAloud(msg) },
    !mine && it?.text && it.text.trim() !== plain && { icon: 'file', label: 'Copy as Markdown', run: () => copy(it.text) },
    !inTask && id && { icon: 'link', label: 'Copy link to message', run: () => copy(location.origin + href({ m: id }), 'Link copied') },
    inTask && { icon: 'link', label: 'Copy link to task', run: () => copy(location.origin + href({ pane: 'tasks', task: S.route.task }), 'Link copied') },
    pre && { sep: true },
    pre && { icon: 'copy', label: 'Copy the code', run: () => copy(pre.textContent) },
    own && write && { sep: true },
    own && write && { icon: 'pencil', label: 'Edit and send again', key: '↑', run: () => editAgain(box, own) },
  ];
}
// A chat's or a task's menu: under its title (`head`), or under the pointer on its row. The letter beside a line
// picks it while the menu is open.
const described = new Map(); // channel id → { description, notify }: what its settings said when last opened or saved
// A task resolved, or renamed: the row and its header change at once.
const resolveTask = (ref) => hoping(H.resolving(ref), 'task-dismiss', { ref }, { pan: Boolean(S.route.task) });
const renameTask = (ref, name) => hoping(H.renaming(ref, name), 'task-rename', { ref, name }, { pan: Boolean(S.route.task) });
const mark = (key, change) => hoping(H.marking(key, change), 'mark', { key, ...change });
const markItems = (key) => {
  const m = markOf(S.data, key);
  return [
    { icon: 'pin', label: m.pinned ? 'Unpin' : 'Pin', key: 'P', run: () => mark(key, { pinned: !m.pinned }) },
    { icon: 'bell', label: m.unread ? 'Mark as read' : 'Mark as unread', key: 'U', run: () => mark(key, { unread: !m.unread }) },
  ];
};
function channelItems(name, { head = false } = {}) {
  const c = channelNamed(name);
  if (!c) return [];
  const url = pathOf(c.name);
  const sid = c.chat?.session_id;
  const gone = Boolean(c.archived_at);
  return [
    !head && { icon: 'out', label: 'Open in a new tab', run: () => window.open(url, '_blank', 'noopener') },
    !gone && { icon: 'plus', label: 'New task', run: () => openNewTask({ channel: c.name }) },
    ...markItems(channelKey(c)),
    !c.everything && !gone && { icon: 'pencil', label: 'Rename', key: 'R', run: () => { go({ channel: c.name }); ACTS['edit-channel'](); } },
    { icon: 'link', label: 'Copy link', key: 'C', run: () => copy(location.origin + url, 'Link copied') },
    sid && { icon: 'copy', label: 'Copy session ID', run: () => copy(sid, 'Session ID copied') },
    can('claude-config') && { icon: 'term', label: 'Status', run: () => { go({ channel: c.name }); openClaude({ channel: c.name }, 'status'); } },
    { sep: true },
    !c.everything && { icon: 'gear', label: 'Channel settings', run: () => { go({ channel: c.name }); ACTS['edit-channel'](); } },
    can('routines') && !gone && { icon: 'refresh', label: 'Routines', run: () => { go({ channel: c.name }); ACTS.routines(); } },
    !c.everything && (gone ? can('restore') && { icon: 'refresh', label: 'Restore channel', run: () => hoping(H.archiving(c.name, false), 'channel-restore', { channel: c.name }) } : { icon: 'archive', label: 'Archive channel', key: 'A', run: () => { go({ channel: c.name }); ACTS.archive(); } }),
  ];
}
function taskItems(ref, { head = false } = {}) {
  const t = taskByRef(ref);
  if (!t) return [];
  const url = href({ channel: current()?.everything ? current().name : t.channel, pane: 'tasks', task: ref });
  const others = can('move-task') ? openChannels().filter((c) => c.name !== t.channel) : [];
  return [
    !head && { icon: 'out', label: 'Open in a new tab', run: () => window.open(url, '_blank', 'noopener') },
    !t.dismissed && { icon: 'check', label: 'Resolve', key: 'A', run: () => resolveTask(ref) },
    ...markItems(taskKey(ref)),
    { icon: 'pencil', label: 'Rename', key: 'R', run: () => ACTS['task-rename']({ dataset: { ref } }) },
    { icon: 'link', label: 'Copy link', key: 'C', run: () => copy(location.origin + url, 'Link copied') },
    t.session_id && { icon: 'copy', label: 'Copy session ID', run: () => copy(t.session_id, 'Session ID copied') },
    can('claude-config') && readable(t) && { icon: 'term', label: 'Status', run: () => openClaude({ ref }, 'status') },
    others.length && { sep: true },
    others.length && { head: 'Move to' },
    ...others.map((c) => ({ html: chi(c, 18), label: c.name, run: () => ACTS['task-move']({ dataset: { ref, channel: c.name } }) })),
  ];
}
function menuUnder(el, items) {
  const r = el.getBoundingClientRect();
  S.pt = { x: r.left, y: r.bottom + 4 };
  openMenu(r.left, r.bottom + 4, items);
}

// ---------- the New task dialog (web/newtask.js) ----------
function openNewTask({ channel = null, text = null, talk = false, picks = null } = {}) {
  const here = current();
  const name = channel ?? (here && !here.archived_at ? here.name : (everything() ?? openChannels()[0])?.name);
  if (!name) { trouble('Make a channel first: a task belongs to one.'); return; }
  closeMenu();
  closeLayer({ back: false });
  S.overlay = null;
  if (!S.nt) {
    S.ntFrom = document.activeElement;
    $('#newtask').innerHTML = NT.shellHtml();
    for (const id of ['nt-opts', 'nt-note', 'nsay-top', 'nsay-pop', 'nsay-arg']) delete S.html[id];
  }
  S.nt = { channel: name, machine: '', folder: '', model: '', mode: '', effort: '', ...NT.lastPicks(localStorage, name), ...picks, opts: null, loading: true, busy: false, error: null, started: null };
  K.keepNt(S.nt); // open again after a reload, with what is picked in it
  K.open('nsay', 'new');
  const ta = $('#nsay');
  ta.value = text ?? localStorage.getItem('draft:new') ?? '';
  saveDraft('nsay');
  grow(ta);
  ta.focus();
  // Words quoted for the task go under the line you write.
  const caret = ta.value.startsWith('\n') ? 0 : ta.value.length;
  ta.setSelectionRange(caret, caret);
  loadStartOptions();
  render();
  slashInput('nsay');
  if (talk) startVoice('nsay');
}
// A New task dialog open when the page went is open again, once the channels are known, with what was picked in it.
function reopenNt() {
  if (reopenNt.done || !S.data) return;
  reopenNt.done = true;
  const nt = K.ntSaved();
  if (!nt) return;
  if (S.nt || !channelNamed(nt.channel) || channelNamed(nt.channel).archived_at) { if (!S.nt) K.keepNt(null); return; }
  const from = document.activeElement;
  openNewTask({ channel: nt.channel, picks: nt });
  S.ntFrom = from;
}
function closeNewTask() {
  if (!S.nt) return;
  if (S.voice?.box === 'nsay') S.voice.cancel();
  if (S.slash?.box === 'nsay') S.slash = null;
  if (S.mention?.box === 'nsay') S.mention = null;
  S.nt = null;
  K.keepNt(null);
  $('#newtask').innerHTML = '';
  render();
  (S.ntFrom?.isConnected ? S.ntFrom : $('#say'))?.focus?.();
}
function drawNewTask() {
  const nt = S.nt;
  const channels = [everything(), ...openChannels()].filter(Boolean);
  $('#nt-title').textContent = `New task in ${nt.channel === EVERYTHING ? 'Everything' : `#${nt.channel}`}`;
  put('nt-opts', NT.optionsHtml(nt, channels));
  put('nt-note', NT.noteHtml({ ...nt, files: (S.atts.get('new') ?? []).length }, MOD));
  put('nsay-top', topHtml('nsay'));
}
async function loadStartOptions() {
  const nt = S.nt;
  const folder = NT.away(nt) ? '*' : nt.folder;
  const asked = (S.ntAsked = (S.ntAsked ?? 0) + 1);
  nt.loading = true;
  S.cmds.set('new', { how: null, why: null, commands: [], models: [], loading: true, at: Date.now() });
  // The choices offered last time for this channel and folder show at once; the answer brought up to date replaces them.
  const seenKey = `${nt.channel}|${folder}`;
  const had = startSeen.get(seenKey);
  if (had) { tookStartOptions(had, { loading: true }); render(); }
  const d = await fetch(`/api/start-options?channel=${encodeURIComponent(nt.channel)}&folder=${encodeURIComponent(folder)}`).then((r) => r.json()).catch(() => ({ basic: true, error: `Channels on ${where()} didn’t answer, so there are no choices to offer.` }));
  if (!S.nt || asked !== S.ntAsked) return;
  if (d.error && had) { tookStartOptions(had); render(); return; }
  if (!d.error) startSeen.set(seenKey, d);
  tookStartOptions(d);
  render();
  if (S.slash?.box === 'nsay') drawSlash('nsay');
}
const startSeen = new Map(); // `${channel}|${folder}` → what /api/start-options said
function tookStartOptions(d, { loading = false } = {}) {
  S.nt = NT.settled({ ...S.nt, opts: d.error && !d.basic ? { basic: true, error: d.error } : d, loading });
  const none = d.basic || !d.cwd;
  S.cmds.set('new', { how: none ? 'none' : 'full', why: none ? 'The skills there can’t be listed from here. Type /name.' : null, commands: d.commands ?? [], models: d.models ?? [], loading, at: Date.now() });
}
function pickNewTask(name, value) {
  if (!S.nt) return;
  const picks = name === 'channel' ? NT.lastPicks(localStorage, value) : {};
  S.nt = { ...S.nt, ...picks, [name]: value, error: null };
  if (S.nt.opts) S.nt = NT.settled(S.nt);
  K.keepNt(S.nt);
  if (name === 'channel' || name === 'folder' || name === 'machine') loadStartOptions();
  render();
}
// A task being started shows at once: a row in its channel's list, "Starting…", with the brief's first words, that
// becomes the task when the server says which one it made. Refused, the row goes and `fail` is told why.
let startN = 0;
const STARTS = 'channels:starts';
const startsKept = () => { try { const l = JSON.parse(localStorage.getItem(STARTS) ?? '[]'); return Array.isArray(l) ? l : []; } catch { return []; } };
const keepStarts = (list) => { try { if (list.length) localStorage.setItem(STARTS, JSON.stringify(list.slice(-10))); else localStorage.removeItem(STARTS); } catch { /* storage is off: a reload mid-start loses it */ } };
// Starts the page was still making when it last went carry on; one left over a day goes back as the new task's draft.
function resumeStarts() {
  for (const s of startsKept()) {
    const brief = `${s.body?.brief ?? ''}`;
    const back = (error) => { if (brief && !K.get?.('draft:new') && !localStorage.getItem('draft:new')) K.put('draft:new', brief); trouble(`${error} The task’s words are kept in New task.`); };
    if (Date.now() - s.at > 86_400_000) { keepStarts(startsKept().filter((x) => x.id !== s.id)); back('A task written over a day ago never started.'); } else startTask(s.channel, s.body, back);
  }
}
async function startTask(channel, body, fail) {
  const row = { id: `starting:${++startN}`, name: body.brief.split('\n').find((l) => l.trim())?.trim().slice(0, 80) ?? 'Task', at: new Date().toISOString(), machine: body.machine || '', ref: null };
  const h = hopes.add(H.starting(channel, row));
  restate();
  render();
  // The start is kept in this browser until the server has answered, and carries an id: with no answer it is tried
  // again by itself, a reload carries on with it (resumeStarts), and the server starts it once.
  const id = body.id ?? OB.newId();
  body = { ...body, id };
  keepStarts([...startsKept().filter((s) => s.id !== id), { id, channel, body, at: Date.now() }]);
  let a = null;
  for (let n = 1; ; n++) {
    a = await OB.sendJson('task-start', body);
    if (OB.outcome(a) !== 'retry') break;
    await new Promise((done) => setTimeout(done, OB.backoff(n)));
  }
  keepStarts(startsKept().filter((s) => s.id !== id));
  const r = OB.outcome(a) === 'accepted' ? a.body : { error: a.body?.error ?? 'That didn’t work.' };
  if (r.error) {
    hopes.drop(h);
    restate();
    if (S.route.task === row.id) go({ channel, pane: 'tasks' }, { replace: true });
    fail(r.error);
    render();
    return null;
  }
  const made = NT.startedRef(r.said);
  row.ref = made?.ref ?? null;
  hopes.took(h);
  setTimeout(() => { restate(); render(); }, H.LATE + 50);
  restate();
  // Opened while it started: the task itself opens in its place.
  if (S.route.task === row.id) go({ channel, pane: 'tasks', task: row.ref }, { replace: true }); else render();
  if (r.note) trouble(r.note);
  return { ...r, made, row };
}
async function startNewTask({ stay = false } = {}) {
  const nt = S.nt;
  if (!nt || nt.busy) return;
  if (S.voice?.box === 'nsay') S.voice.stop();
  const ta = $('#nsay');
  const brief = ta.value.trim();
  const list = S.atts.get('new') ?? [];
  const say = (error) => { if (S.nt) { S.nt = { ...S.nt, busy: false, error }; render(); } };
  if (list.some((a) => a.busy)) { say('A file is still on its way. Start when it has arrived.'); return; }
  if (!brief) { say('Say what the task should do: it is all the session gets.'); ta.focus(); return; }
  const files = list.filter((a) => a.id).map((a) => a.id);
  const body = NT.startData(nt, { channel: nt.channel, brief, files });
  // The dialog is done with at once (or, kept open, emptied for the next one); the words and files come back with why,
  // in the dialog opened again, if the task can't start.
  K.setAtts('new', []);
  delete S.notes.nsay;
  K.put('draft:new', null);
  S.slash = null;
  const fail = (error) => {
    if (!S.nt) openNewTask({ channel: nt.channel, text: brief });
    else if (!$('#nsay').value.trim()) { $('#nsay').value = brief; grow($('#nsay')); }
    S.nt = { ...S.nt, ...(S.nt.channel === nt.channel ? { machine: nt.machine, folder: nt.folder, model: nt.model, mode: nt.mode, effort: nt.effort } : {}), busy: false, error, started: null };
    if (list.length) K.setAtts('new', [...list, ...(S.atts.get('new') ?? [])]);
    saveDraft('nsay');
    render();
  };
  let going;
  if (stay) {
    ta.value = '';
    grow(ta);
    saveDraft('nsay');
    S.nt = { ...nt, busy: false, error: null, started: null };
    drawSlash('nsay');
    going = startTask(nt.channel, body, fail);
    ta.focus();
  } else {
    closeNewTask();
    going = startTask(nt.channel, body, fail);
    go({ channel: nt.channel, pane: 'tasks', task: `starting:${startN}` });
  }
  const r = await going;
  if (!r) return;
  NT.keepPicks(localStorage, nt.channel, nt);
  const to = { channel: nt.channel, pane: 'tasks', task: r.made?.ref ?? null };
  if (stay && S.nt) { S.nt = { ...S.nt, started: { href: href(to), name: r.made?.name ?? 'the task', note: r.note ?? null } }; render(); }
  if (!stay && boxOpen('tsay') && document.activeElement === document.body) $('#tsay').focus();
}

// ---------- moving by key ----------
// The channels as the sidebar lists them, and the tasks as the panel does.
const channelOrder = () => [everything(), ...pinnedFirst(openChannels(), (c) => markOf(S.data, channelKey(c)).pinned)].filter(Boolean).map((c) => c.name);
const taskOrder = () => { const seen = [...document.querySelectorAll('#pan-top a.task[data-ref]')].map((el) => el.dataset.ref); return seen.length ? seen : tasksFor(current()).filter((t) => !t.dismissed && !t.superseded_by).sort((a, b) => Number(needs(b)) - Number(needs(a))).map(refOf); };
function moveKey(e) {
  const mod = cmdKey(e);
  const t = e.target;
  const typed = Boolean(t.matches?.('input, textarea, select')) && Boolean(t.value);
  if (mod && e.shiftKey && !e.altKey && e.code === 'KeyO') { openNewTask(); return true; }
  if (mod && !e.shiftKey && !e.altKey && e.code === 'KeyB') { $('#app').classList.toggle('noside'); return true; }
  if (e.altKey && !mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !typed) {
    const step = e.key === 'ArrowUp' ? -1 : 1;
    if (e.shiftKey) {
      const ref = neighbour(taskOrder(), S.route.task, step);
      if (!ref) { tip('No tasks here'); return true; }
      go({ pane: 'tasks', task: ref });
    } else go({ channel: neighbour(channelOrder(), current()?.name, step) });
    return true;
  }
  if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !mod && !e.altKey && t.matches?.('a.task[data-ref]')) {
    const rows = [...document.querySelectorAll('#pan-top a.task[data-ref]')];
    neighbour(rows, t, e.key === 'ArrowUp' ? -1 : 1)?.focus();
    return true;
  }
  if (!(mod && e.altKey) || !['KeyR', 'KeyA', 'KeyU', 'KeyL'].includes(e.code)) return false;
  const task = S.route.task ? taskByRef(S.route.task) : null;
  const c = current();
  if (!task && !c) return true;
  if (e.code === 'KeyA' && !task) { tip('Open a task to resolve it'); return true; }
  const key = { KeyR: 'R', KeyA: 'A', KeyU: 'U', KeyL: 'C' }[e.code];
  const item = (task ? taskItems(S.route.task, { head: true }) : channelItems(c.name, { head: true })).find((i) => i && i.key === key);
  if (item) item.run(); else tip('Nothing to do that to here');
  return true;
}

// The menu for whatever is under the pointer, or null when the browser's own menu should show (a link in a
// message, a text field, anything else).
function menuFor(target) {
  if (target.closest('textarea, input, .pop, .lbx')) return null;
  const row = target.closest('.side a.row[data-channel]');
  if (row) return channelItems(row.dataset.channel);
  const task = target.closest('a.task[data-ref]');
  if (task) return taskItems(task.dataset.ref);
  const msg = target.closest('.msg[data-mid]');
  if (msg && !target.closest('a[href]')) return msgItems(msg, target);
  return null;
}

// ---------- a picture, large ----------
function drawLightbox() {
  const L = S.lightbox;
  const el = $('#lightbox');
  if (!L) { el.innerHTML = ''; return; }
  const f = L.list[L.i];
  const many = L.list.length > 1;
  el.innerHTML = `<div class="lbx" role="dialog" aria-modal="true" aria-label="${esc(f.name)}${many ? `, ${L.i + 1} of ${L.list.length}` : ''}" data-act="zoom-close"><div class="lbx-hd"><span>${esc(f.name)}</span>${many ? `<span class="n">${L.i + 1} of ${L.list.length}</span>` : ''}<span class="sp"></span>${f.mark ? '<button class="mk-b" data-act="zoom-mark">Mark up</button>' : ''}${many ? `<button class="ib" data-act="zoom-step" data-d="-1" aria-label="Previous" title="Previous (←)">${ic('left', 17)}</button><button class="ib" data-act="zoom-step" data-d="1" aria-label="Next" title="Next (→)">${ic('right', 17)}</button>` : ''}<a class="ib" href="${esc(f.url)}" download="${esc(f.name)}" aria-label="Download" title="Download">${ic('dl', 16)}</a><button class="ib" data-act="zoom-close" data-force aria-label="Close" title="Close (esc)">${ic('x', 17)}</button></div><div class="lbx-bd" data-ground><img src="${esc(f.url)}" alt="${esc(f.name)}"></div></div>`;
  el.querySelector('[data-force]').focus();
}
function zoomStep(d) {
  const L = S.lightbox;
  if (!L) return;
  L.i = (L.i + d + L.list.length) % L.list.length;
  drawLightbox();
}

// ---------- talking ----------
// The microphone picked in this browser, { id, label }; null is the system's default.
const MIC = 'mic';
function micChoice() { try { const m = JSON.parse(localStorage.getItem(MIC) ?? 'null'); return m?.id ? m : null; } catch { return null; } }
function pickMic(box, mic) {
  try { if (mic) localStorage.setItem(MIC, JSON.stringify(mic)); else localStorage.removeItem(MIC); } catch { /* storage is full or off: nothing to remember it in */ }
  S.voice?.stop(); // the next listening uses the one just picked
  delete S.notes[box];
  render();
  $(`#${box}`).focus();
}

// The menu beside the microphone button: which microphone to listen to, or why that can't be chosen here.
async function micMenu(button) {
  const box = button.dataset.box;
  const only = (text) => [{ head: 'Microphone' }, { text }];
  let items;
  try {
    if (!navigator.mediaDevices) items = only(WHY['no-capture']);
    else {
      let list = await listMics();
      if (!list) {
        // The browser names no microphone until it has been let use one.
        for (const t of (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks()) t.stop();
        list = await listMics();
      }
      if (!list) items = only(WHY['audio-capture']);
      else {
        const was = micChoice();
        const now = was ? list.mics.find((m) => m.id === was.id) ?? list.mics.find((m) => m.label === was.label) : null;
        const row = (mic, label, checked) => ({ label, checked, run: () => pickMic(box, mic) });
        items = [
          { head: 'Microphone' },
          row(null, list.fallback ? `System default (${list.fallback})` : 'System default', !was),
          ...list.mics.map((m) => row(m, m.label || 'Unnamed microphone', m === now)),
          was && !now ? row(was, `${was.label} (not connected)`, true) : null,
        ];
      }
    }
  } catch (e) {
    items = only(WHY[{ NotFoundError: 'audio-capture', NotReadableError: 'mic-busy' }[e?.name] ?? 'not-allowed']);
  }
  if (!button.isConnected) return;
  const r = button.getBoundingClientRect();
  openMenu(r.right - 280, r.top, items);
  const pop = $('#menu').firstElementChild;
  if (pop) pop.style.top = `${Math.max(8, r.top - pop.offsetHeight - 6)}px`; // above the button, not over it
}

// Whether there is dictation: Claude Code on the page's server does it, and says whether it will (bin/dictate.mjs).
const canTalk = () => Boolean(S.ver?.dictation?.on);
const talkOff = () => S.ver?.dictation?.why ?? 'Dictation isn’t ready yet.';
async function dictate(op, { id = null, pcm = null } = {}) {
  const r = await fetch(`/api/dictate/${op}${id ? `?id=${encodeURIComponent(id)}` : ''}`, { method: 'POST', ...(pcm ? { headers: { 'content-type': 'application/octet-stream' }, body: pcm } : {}) });
  return r.json();
}

function startVoice(box, held = false) {
  if (S.voice || !boxOpen(box)) return;
  if (!canTalk()) { note(box, talkOff()); return; }
  if (!navigator.mediaDevices?.getUserMedia) { note(box, WHY['no-capture']); return; }
  const ta = $(`#${box}`);
  delete S.notes[box];
  S.hearing = null;
  const base = ta.value;
  const h = listen({
    send: dictate,
    open: () => openMic(micChoice()),
    onMic: (m) => { S.hearing = m; render(); },
    onWords: (final, interim) => { ta.value = joinWords(joinWords(base, final), interim); grow(ta); ta.scrollTop = ta.scrollHeight; },
    onEnd: ({ final, error, mic }) => {
      S.voice = null;
      S.hearing = null;
      if (error === 'cancelled') ta.value = base;
      else if (error !== 'unstarted') {
        ta.value = joinWords(base, final);
        if (error && error !== 'no-speech') S.notes[box] = WHY[error] ?? error;
        else if (!final) S.notes[box] = unheard(mic);
      }
      grow(ta);
      saveDraft(box);
      ta.focus();
      render();
    },
  });
  if (!S.voice && h) S.voice = { box, held, ...h }; // unless it ended at once (not allowed)
  if (S.notes[box]) S.voice = null;
  render();
}

// ---------- `!` commands, while they run ----------
const isCommand = (text) => /^!\s*\S/.test(text.trim());
// What the server says of one: the facts, and the lines it printed from line `from` on.
function takeShell(d) {
  const had = S.shells.get(d.id) ?? { lines: [], first: d.first ?? 0, v: 0 };
  const next = { ...had, ...d };
  if (d.lines) {
    next.lines = [...had.lines.slice(Math.max(0, d.first - had.first), Math.max(0, d.from - had.first)), ...d.lines];
    next.first = d.first;
    next.v = had.v + 1;
  } else { next.lines = had.lines; next.first = had.first; }
  S.shells.set(d.id, next);
}
// The ones to show under a conversation: all of them, less one the conversation itself now shows.
const shellsOf = (key, th) => [...S.shells.values()].filter((r) => r.key === key && !(r.state === 'sent' && th?.items?.some((i) => i.t === 'shell' && i.command === r.command.trim() && Date.parse(i.at) >= Date.parse(r.at) - 5000)));
const shellStatus = (r) => {
  if (r.state === 'running') return r.stopping ? 'Stopping…' : `<span>Running</span> <span class="mut" data-since="${esc(r.at)}">${elapsed(r.at)}</span>`;
  const how = r.code ? (r.code === 130 || r.code === 137 || r.code === 143 ? 'Stopped' : `Failed (exit ${Number(r.code)})`) : 'Done';
  if (r.state === 'sending') return `${how} · giving it to the session`;
  if (r.state === 'sent') return `${how} · the session takes it when it is free`;
  return `${how} · the session didn’t get it: ${esc(r.why ?? '')}`;
};
// What the person needs to know about typing to it, if anything.
const shellAsks = (r) => {
  if (r.state !== 'running') return '';
  if (r.full) return 'It opened a full-screen view, which this page can’t draw. Stop it, and run it in a terminal.';
  if (r.live === false) return 'That computer only sends what the command printed once it ends. Until then nothing shows here, and it can’t be given input.';
  if (!r.pty) return 'It can’t be given input here. If it is asking for something, stop it and run it in a terminal.';
  if (!r.waiting) return '';
  if (r.raw) return 'Waiting for a key: use the keys below, or type and press Send.';
  if (!r.echo) return 'Waiting for something hidden, such as a password. What you type isn’t shown, or given to the session.';
  return 'Waiting for your answer.';
};
// A card for each, made once and then changed in place, so what is being typed and where its output is scrolled to
// stay as they are while it prints.
function shellCards(box, key, sid) {
  if (!box) return;
  const runs = key ? shellsOf(key, sid ? S.threads.get(sid) : null) : [];
  for (const el of [...box.children]) if (!runs.some((r) => r.id === el.dataset.run)) el.remove();
  for (const r of runs) {
    let el = [...box.children].find((x) => x.dataset.run === r.id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'shrun';
      el.dataset.run = r.id;
      el.innerHTML = `<div class="msg me sh"><div class="bub"><span class="bang">!</span>${esc(r.command)}</div></div><div class="msg wide shout"><div class="code"><div class="code-hd"><span class="shst" role="status"></span><span class="shbtns"></span></div><pre tabindex="0" aria-label="What it printed"></pre><div class="shwait" role="status" hidden></div><form class="shin" data-form="shell-in" data-id="${esc(r.id)}" hidden><input name="text" aria-label="Type to the command" placeholder="Type to the command" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"><button class="btn">Send</button><span class="shkeys" hidden>${[['up', '↑', 'Up'], ['down', '↓', 'Down'], ['space', 'Space', 'Space'], ['enter', '⏎', 'Enter']].map(([k, label, name]) => `<button type="button" class="btn" data-act="shell-key" data-id="${esc(r.id)}" data-key="${k}" aria-label="${name}">${label}</button>`).join('')}</span></form></div></div>`;
      box.append(el);
    }
    const status = shellStatus(r);
    const buttons = `${r.lines.some(Boolean) ? '<button class="code-cp" data-act="code-copy">Copy</button>' : ''}${r.state === 'running' && r.stoppable ? `<button class="code-cp shstop" data-act="shell-stop" data-id="${esc(r.id)}"><span class="sq"></span>Stop</button>` : ''}${r.state === 'unsent' ? `<button class="code-cp" data-act="shell-retry" data-id="${esc(r.id)}">Try again</button>` : ''}${r.state === 'sent' || r.state === 'unsent' ? `<button class="code-cp" data-act="shell-dismiss" data-id="${esc(r.id)}">Dismiss</button>` : ''}`;
    const st = el.querySelector('.shst');
    if (st.was !== status) { st.was = status; st.innerHTML = status; }
    const bt = el.querySelector('.shbtns');
    if (bt.was !== buttons) { bt.was = buttons; bt.innerHTML = buttons; }
    const pre = el.querySelector('pre');
    const sig = `${r.v}:${r.state}`;
    if (pre.was !== sig) {
      const tail = pre.was === undefined || pre.scrollHeight - pre.scrollTop - pre.clientHeight < 24;
      pre.was = sig;
      const text = r.lines.join('\n').replace(/\n+$/, '');
      pre.classList.toggle('none', !text);
      pre.textContent = text ? `${r.first ? '… earlier lines aren’t shown here …\n' : ''}${text}` : r.state === 'running' ? 'Nothing printed yet.' : 'Printed nothing.';
      if (tail) pre.scrollTop = pre.scrollHeight;
    }
    const asks = shellAsks(r);
    const wait = el.querySelector('.shwait');
    wait.hidden = !asks;
    if (wait.textContent !== asks) wait.textContent = asks;
    const form = el.querySelector('.shin');
    form.hidden = !(r.state === 'running' && r.pty && !r.full);
    form.classList.toggle('asking', Boolean(r.waiting));
    const input = form.elements.text;
    const type = r.echo ? 'text' : 'password';
    if (input.type !== type) input.type = type;
    form.querySelector('.shkeys').hidden = !r.raw;
  }
}
// Drawn as it prints, without drawing the rest of the page again: a feed read at its end stays at its end.
function drawShells() {
  const c = current();
  const t = S.route.task ? taskByRef(S.route.task) : null;
  for (const [feed, box, key, sid] of [['feed', 'shells', c ? `chat:${c.name}` : null, c?.chat?.session_id], ['tfeed', 'tshells', t ? `task:${refOf(t)}` : null, t?.session_id]]) {
    const el = $(`#${feed}`);
    if (!el) continue;
    const stick = nearBottom(el);
    const had = $(`#${box}`).childElementCount;
    shellCards($(`#${box}`), key, sid);
    // The first card of an empty conversation takes the place of what was there to read: the whole of it is drawn.
    if (!had && $(`#${box}`).childElementCount) return render();
    if (stick && !S.route.m) el.scrollTop = el.scrollHeight;
  }
}

// ---------- beside the turn: the session's to-do list, its helpers, commands left running, workflows ----------
const elapsed = (at) => running(at);
// What was cleared from a conversation's finished work, kept for this browser.
const clearedAt = (sid) => { try { return Number(localStorage.getItem(`cleared:${sid}`)) || 0; } catch { return 0; } };
function workHtml(sid, th) {
  // The host that runs a session can end one of these; one running anywhere else is stopped there.
  const here = S.data?.hosted?.[sid] && !S.data.hosted[sid].down && !S.data.hosted[sid].old;
  return stripHtml({ sid, th, live: S.live.get(sid) ?? {}, open: S.workOpen, unseen: S.unseen.get(sid) ?? null, cleared: clearedAt(sid), stoppable: (j) => Boolean(here) && !j.fg, md: (text) => bubbles(text, (x) => x).map((b) => b.html).join('') });
}
// The conversations on screen that have something running are asked how it is going: every second for a command the
// turn waits on (every few for one on another computer), every three for what runs beside it.
const polled = new Map(); // session → when it was last asked
async function pollWork({ now = false } = {}) {
  if (document.hidden || S.offline) return;
  const c = current();
  const t = S.route.task ? taskByRef(S.route.task) : null;
  const sids = [...new Set([c?.chat?.session_id, t?.session_id].filter(Boolean))];
  let changed = false;
  await Promise.all(sids.map(async (sid) => {
    const th = S.threads.get(sid);
    const open = Object.keys(S.workOpen).filter((k) => S.workOpen[k] && k.startsWith(`${sid}:`) && !/:(todos|finished)$/.test(k)).map((k) => k.slice(sid.length + 1))[0] ?? '';
    // A finished one that is opened is read once: what it printed, or what the helper did.
    const old = (th?.jobs ?? []).find((j) => j.id === open && j.state !== 'running');
    const had = old ? S.live.get(sid)?.[open] : null;
    const unread = Boolean(old) && !(had && (had.command !== undefined || had.items || had.phases || had.gone));
    const jobs = (th?.jobs ?? []).some((j) => j.state === 'running');
    const waits = Boolean(th?.working) && (th.running ?? []).some((x) => x.tool === 'Bash' && !x.background);
    if (!waits && S.outputs.has(sid)) { S.outputs.delete(sid); changed = true; }
    if (!jobs && !waits && !unread) { if (!old && S.live.delete(sid)) changed = true; return; }
    if (!now && Date.now() - (polled.get(sid) ?? 0) < (waits && !th.away ? 900 : 2900)) return;
    polled.set(sid, Date.now());
    try {
      const r = await fetch(`/api/jobs?session=${sid}${open ? `&open=${encodeURIComponent(open)}` : ''}`);
      if (!r.ok) return;
      const d = await r.json();
      if (waits && JSON.stringify(d.calls ?? {}) !== JSON.stringify(S.outputs.get(sid) ?? {})) { S.outputs.set(sid, d.calls ?? {}); changed = true; }
      if (d.unseen) S.unseen.set(sid, d.unseen); else S.unseen.delete(sid);
      if (old && unread) d.jobs[open] = d.jobs[open]?.items || d.jobs[open]?.phases || d.jobs[open]?.command !== undefined ? d.jobs[open] : { ...d.jobs[open], gone: true };
      else if (had) d.jobs[open] = had;
      if (!jobs && !old) { if (S.live.delete(sid)) changed = true; return; }
      const was = JSON.stringify(S.live.get(sid) ?? null);
      // One seen to have ended stays ended, until the conversation itself says so.
      const before = S.live.get(sid) ?? {};
      for (const [id, f] of Object.entries(before)) if (f.state && f.state !== 'running' && !d.jobs[id]) d.jobs[id] = { state: f.state };
      if (JSON.stringify(d.jobs) !== was) { S.live.set(sid, d.jobs); changed = true; }
    } catch { /* the next round asks again */ }
  }));
  if (changed) render();
}

// A message that opens with "!" is a shell command: the box says so while it is being typed.
function shellMode(ta) {
  const on = /^!/.test(ta.value);
  ta.form.classList.toggle('shell', on);
  let tag = ta.form.querySelector('.sh-tag');
  if (on && !tag) { tag = document.createElement('div'); tag.className = 'sh-tag'; tag.textContent = ta.id === 'tsay' ? 'Shell command: runs in this task\'s folder, and the task sees what it prints' : 'Shell command: runs in this chat\'s folder, and the chat sees what it prints'; ta.before(tag); }
  if (!on && tag) tag.remove();
}


// ---------- slash commands: the / menu, the model picker, and the views of commands that draw a screen ----------
// What a session has is Claude Code's own list (GET /api/commands): asked for when its conversation opens, and again
// when the menu opens on a list more than half a minute old.
const SLASH = /^\/([\w:.-]*)$/;
const cmdOf = (text) => { const m = /^\/([A-Za-z0-9_][\w:.-]*)(?:[ \t]+([\s\S]*))?$/.exec(`${text ?? ''}`.trim()); return m ? { name: m[1], args: (m[2] ?? '').trim() } : null; };
const hasBox = (box) => (box === 'nsay' ? Boolean(S.nt) : box === 'say' ? Boolean(current()) && !current().archived_at && !current().creating : Boolean(S.route.task) && readable(taskByRef(S.route.task)) && !taskByRef(S.route.task).starting);
function loadCommands(box, { force = false } = {}) {
  if (box === 'nsay') return S.cmds.get('new') ?? null; // asked with the dialog's own choices
  const key = keyOf(box);
  if (!key || !hasBox(box)) return null;
  // What the session had when this tab last asked (before a reload too) shows at once, and is asked again behind.
  if (!S.cmds.has(key)) { try { const kept = JSON.parse(sessionStorage.getItem(`cmds:${key}`) ?? 'null'); if (kept?.how) S.cmds.set(key, { ...kept, loading: false, at: 0 }); } catch { /* asked */ } }
  const had = S.cmds.get(key);
  if (had && !force && (had.loading || Date.now() - had.at < 30_000)) return had;
  const entry = { how: null, why: null, commands: [], models: [], ...(had ?? {}), loading: true, at: had?.at ?? 0 };
  S.cmds.set(key, entry);
  const q = box === 'say' ? `channel=${encodeURIComponent(current().name)}` : `ref=${encodeURIComponent(S.route.task)}`;
  fetch(`/api/commands?${q}`).then((r) => r.json()).then((d) => {
    S.cmds.set(key, d.error ? { ...entry, loading: false, at: Date.now() - 25_000 } : { at: Date.now(), loading: false, how: d.how ?? 'none', why: d.why ?? null, commands: d.commands ?? [], models: d.models ?? [] });
    if (!d.error) try { sessionStorage.setItem(`cmds:${key}`, JSON.stringify({ how: d.how ?? 'none', why: d.why ?? null, commands: d.commands ?? [], models: d.models ?? [] })); } catch { /* full: asked next time */ }
    render();
  }).catch(() => { S.cmds.set(key, { ...entry, loading: false, at: Date.now() - 25_000 }); render(); });
  return entry;
}
const findCmd = (box, name) => (S.cmds.get(keyOf(box))?.commands ?? []).find((c) => c.name === name || c.aliases.includes(name)) ?? null;
// The commands the menu shows for what is typed: names that start with it, then aliases, then names that hold it,
// then what a command is for; your own before Claude Code's at a tie. With nothing typed, all of them as listed.
function slashMatches(box) {
  const sl = S.slash;
  if (!sl || sl.box !== box) return null;
  const q = sl.q.toLowerCase();
  const data = S.cmds.get(keyOf(box)) ?? null;
  const rank = (c) => commandRank(c, q);
  const all = (data?.commands ?? []).map((c, at) => ({ c, at, r: q ? rank(c) : c.own ? 0 : 1 })).filter((x) => x.r >= 0);
  all.sort((a, b) => a.r - b.r || (q ? Number(b.c.own) - Number(a.c.own) : 0) || a.at - b.at);
  return { q, data, list: all.map((x) => x.c) };
}
// Follows what is typed: the menu is open while the box holds a "/" and the start of a name, and nothing else.
function slashInput(box) {
  const v = $(`#${box}`).value;
  const m = SLASH.exec(v);
  if (m && S.slashShut !== v && hasBox(box)) {
    if (!S.slash || S.slash.box !== box || S.slash.q !== m[1] || S.slash.browse) S.slash = { box, q: m[1], i: 0 };
    loadCommands(box);
  } else {
    if (S.slash?.box === box) S.slash = null;
    if (!m) S.slashShut = null;
  }
  drawSlash(box);
}
function slashHtml(box) {
  if (S.mpick?.box === box) return ctlHtml(box);
  const m = slashMatches(box);
  if (!m) return '';
  const pop = (inner) => `<div class="pop slash" role="listbox" aria-label="Skills and commands">${inner}</div>`;
  const d = m.data;
  const what = box === 'say' ? 'chat' : 'task';
  if (!d || (d.loading && !d.commands.length && d.how == null)) return pop(`<div class="pop-note">Asking Claude Code what this ${what} has…</div>`);
  if (d.how === 'none') return pop(`<div class="pop-note">${esc(d.why ?? `Commands can’t reach this ${what} from here.`)}</div>`);
  if (!d.commands.length) return pop(box === 'nsay' ? '<div class="pop-note">No skills were found for that folder. Type /name to call one.</div>' : `<div class="pop-note">Claude Code didn’t say what this ${what} has. Type the command, and Enter runs it.</div>`);
  if (!m.list.length) return pop(`<div class="pop-note">Nothing called <span class="mono">/${esc(m.q)}</span> ${box === 'nsay' ? 'in that folder' : `in this ${what}`}.</div>`);
  const i = Math.min(S.slash.i, m.list.length - 1);
  let own = null;
  const rows = m.list.map((c, n) => {
    const head = !m.q && c.own !== own ? `<div class="pop-h">${c.own ? 'Skills' : 'Commands'}</div>` : '';
    own = c.own;
    const starts = m.q && c.name.toLowerCase().startsWith(m.q);
    return `${head}<button type="button" class="mi${n === i ? ' hi' : ''}" role="option" aria-selected="${n === i}" data-act="slash-pick" data-box="${box}" data-name="${esc(c.name)}"><span class="cmd">${starts ? `<b>/${esc(c.name.slice(0, m.q.length))}</b>${esc(c.name.slice(m.q.length))}` : `/${esc(c.name)}`}</span><span class="d">${esc(c.about)}</span>${c.from ? `<span class="tag">${esc(c.from)}</span>` : ''}</button>`;
  }).join('');
  return pop(`<div class="rows">${rows}</div><div class="kbd"><span>↑↓ move</span><span>↵ or tab pick</span><span>esc close</span></div>`);
}
// Under a picked command, while its arguments are typed: what it takes, or what it is for.
function argHtml(box) {
  const m = /^\/([A-Za-z0-9_][\w:.-]*)\s/.exec($(`#${box}`).value);
  const c = m ? findCmd(box, m[1]) : null;
  return c ? `<div class="argline"><span class="mono">/${esc(c.name)}</span><span>${esc(c.hint || c.about)}</span></div>` : '';
}
function drawSlash(box) {
  put(`${box}-pop`, S.mention?.box === box && S.mention.key === keyOf(box) && !S.mpick ? mentionHtml(S.mention) : slashHtml(box));
  put(`${box}-arg`, argHtml(box));
  $(`#${box}-pop .mi.hi`)?.scrollIntoView({ block: 'nearest' });
  $(`#${box}-sl`)?.classList.toggle('on', S.slash?.box === box);
}
function shutSlash(box) {
  if (S.slash?.box !== box) return;
  S.slash = null;
  drawSlash(box);
}
// Picking a command fills the box with it, ready for its arguments; one with a view of its own here opens that.
function pickSlash(box, c) {
  const ta = $(`#${box}`);
  if (!c) return;
  const rest = S.slash?.browse ? ta.value.trim() : '';
  S.slash = null;
  S.slashShut = null;
  if (!rest && c.name === 'effort' && canControl(box)) { ta.value = ''; grow(ta); saveDraft(box); openCtl(box, 'model'); return; }
  if (c.form && !rest && openForm(box, c.form)) { ta.value = ''; grow(ta); saveDraft(box); drawSlash(box); return; }
  ta.value = `/${c.name} ${rest}`;
  grow(ta);
  saveDraft(box);
  drawSlash(box);
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}
// What a dialog filled from the server said last time, by what it was asked: it opens with that, brought up to date behind.
const seenForms = new Map();
// The page's own view of a command that draws a screen in a terminal. Answers whether it opened one.
function openForm(box, form, arg = '') {
  const q = box === 'say' ? `channel=${encodeURIComponent(current()?.name ?? '')}` : `ref=${encodeURIComponent(S.route.task ?? '')}`;
  if (VIEWS.some(([v]) => v === form)) { openClaude(box === 'say' ? { channel: current()?.name } : { ref: S.route.task }, form, arg); return true; }
  if (['btw', 'copy', 'export', 'help', 'skills', 'rename', 'tasks'].includes(form)){ pageDo(box, { what: form, args: arg }); return true; }
  if (form === 'plan') { if (!canControl(box)) return false; planFirst(box, arg); return true; }
  if (form === 'diff') { openDiff(box === 'say' ? current()?.chat?.session_id ?? null : taskByRef(S.route.task)?.session_id ?? null); return true; }
  if (form === 'model') { if (!canPick(box) && !canControl(box)) return false; openCtl(box, 'model'); return true; }
  if (form === 'mcp') {
    const had = seenForms.get(`mcp:${q}`);
    S.overlay = had ? { ...had, box } : { kind: 'mcp', box, loading: true, servers: [] };
    render();
    fetch(`/api/mcp?${q}`).then((r) => r.json()).then((d) => { const now = { kind: 'mcp', box, loading: false, servers: d.servers ?? [], how: d.how, error: d.error ?? null }; if (!d.error) seenForms.set(`mcp:${q}`, now); if (S.overlay?.kind === 'mcp' && !(d.error && had)) { S.overlay = now; render(); } }).catch(() => { if (S.overlay?.kind === 'mcp' && !had) { S.overlay = { kind: 'mcp', box, loading: false, servers: [], error: 'No answer.' }; render(); } });
    return true;
  }
  if (form === 'usage') {
    const had = seenForms.get(`use:${q}`);
    const o = { kind: 'usage', loading: !S.usage, limits: S.usage?.limits ?? [], error: S.usage?.error ?? null, use: had ?? { loading: true } };
    S.overlay = o;
    render();
    // The plan's limits and the session's own figures, each shown as it arrives.
    const got = (patch) => { Object.assign(o, patch); if (S.overlay === o) render(); };
    fetch('/api/usage').then((r) => r.json()).then((d) => got({ loading: false, limits: d.limits ?? [], error: d.error ?? null }), () => got({ loading: false, error: 'No answer.' }));
    fetch(`/api/session-usage?${q}`).then((r) => r.json()).then((d) => { const use = { session: d.session ?? null, why: d.error ?? null }; if (!d.error) seenForms.set(`use:${q}`, use); if (!(d.error && had)) got({ use }); }, () => { if (!had) got({ use: { why: 'No answer.' } }); });
    return true;
  }
  return false;
}
// ---------- commands the page answers itself ----------
// A line by the message box that something happened, gone in a moment.
function boxTip(box, text) {
  const at = $(`#${box}`).getBoundingClientRect();
  S.pt = { x: at.left + at.width / 2, y: at.top };
  tip(text);
}
async function pageDo(box, { what, args }) {
  const inTask = box === 'tsay';
  const c = current();
  const t = inTask ? taskByRef(S.route.task) : null;
  const sid = inTask ? t?.session_id : c?.chat?.session_id;
  const title = inTask ? t?.name || 'Task' : c?.everything ? 'Everything' : `#${c?.name}`;
  if (what === 'usage') { openForm(box, 'usage'); return; }
  if (what === 'btw') { openSide(box, args); return; }
  if (what === 'copy') {
    const text = replyAt(S.threads.get(sid)?.items, args ? Number(args) : 1);
    if (text == null) trouble(args ? `There is no reply number ${args}, counting back from the latest.` : 'There is no reply to copy yet.');
    else { await copy(text); boxTip(box, 'Reply copied'); }
    return;
  }
  if (what === 'export') {
    if (!sid || !S.threads.get(sid)?.items?.length) { trouble('There is nothing to export yet.'); return; }
    if (!(await loadAll(sid))) { trouble('The whole conversation couldn’t be read, so nothing was saved.'); return; }
    const url = URL.createObjectURL(new Blob([transcriptMarkdown(S.threads.get(sid).items, title)], { type: 'text/markdown' }));
    Object.assign(document.createElement('a'), { href: url, download: exportName(title) }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    boxTip(box, `Saved ${exportName(title)}`);
    return;
  }
  if (what === 'rename') {
    if (inTask) {
      if (args) renameTask(S.route.task, args);
      else ACTS['task-rename']({ dataset: { ref: S.route.task } });
      return;
    }
    if (!c || c.everything) { trouble('Everything can’t be renamed.'); return; }
    if (!args) { const opening = ACTS['edit-channel'](); $('#ec-name')?.select(); await opening; return; }
    const name = args.toLowerCase();
    // Shown under its new name at once; refused, it is back under the old one, with why.
    const h = H.channelSet(c.id, { name });
    h.put(S.data);
    go({ channel: name }, { replace: true });
    hoping(h, 'channel-rename', { channel: c.name, name }, { fail: (error) => { if (S.route.channel === name) go({ channel: c.name }, { replace: true }); trouble(error); } });
    return;
  }
  loadCommands(box);
  S.overlay = { kind: 'page-command', what, box, sid };
  render();
}
function pageCommandHtml(o) {
  if (o.what === 'tasks') {
    const th = o.sid ? S.threads.get(o.sid) : null;
    const h = S.data?.hosted?.[o.sid];
    return jobsDialog({ sid: o.sid, jobs: th?.jobs ?? [], running: new Set(jobsOf(th, S.live.get(o.sid) ?? {}).running.map((j) => j.id)), stoppable: Boolean(h && !h.down && !h.old), age });
  }
  const d = S.cmds.get(keyOf(o.box));
  return commandsDialog({ box: o.box, only: o.what, commands: d?.commands ?? [], loading: !d || d.loading, keys: keysNow().filter(([what]) => /Send|new line|commands|shell|Talk|last message|Stop/.test(what)) });
}

// ---------- the controls by a message box: mode, model and effort, context, usage limits (web/controls.js) ----------
const boxThread = (box) => { const sid = box === 'say' ? current()?.chat?.session_id : taskByRef(S.route.task)?.session_id; return sid ? S.threads.get(sid) ?? null : null; };
const boxBusy = (box) => (box === 'say' ? Boolean(boxThread(box)?.working) : taskBusy(taskByRef(S.route.task)));
const canPick = (box) => { const d = S.cmds.get(keyOf(box)); return d?.how === 'full' && d.models.length > 0; };
const boxWhat = (box) => (box === 'say' ? 'chat' : 'task');
const boxTarget = (box) => (box === 'say' ? { channel: current()?.name } : { ref: S.route.task });
// The session a box writes to, and what the host that runs it says of it (null when no host here does).
function boxSession(box) {
  const c = current();
  const t = box === 'say' ? null : taskByRef(S.route.task);
  const sid = box === 'say' ? c?.chat?.session_id : t?.session_id;
  const hosted = box === 'say' ? c?.chat?.runs_on === 'host' : hostedHere(t);
  const info = hosted && sid ? S.data?.hosted?.[sid] ?? null : null;
  return { sid, hosted, info: info?.down ? null : info };
}
// Mode and effort are set through the session host: a session it runs, or a chat not started yet (setting one starts it).
function canControl(box) {
  if (box === 'nsay') return false; // its choices are the dialog's own
  const s = boxSession(box);
  if (s.hosted) return Boolean(s.info);
  return box === 'say' && Boolean(current()) && !s.sid && canPick(box);
}
// Picks made here (mode, model, effort) that the session's host hasn't said back yet: shown as made, from the click on.
// `${box key}|${what}` → { value, took }. The host's word wins once it says the same, or a while after it said yes.
const chosen = new Map();
function chosenOf(box, info) {
  const key = keyOf(box);
  let out = info;
  for (const what of ['mode', 'picked', 'effort']) {
    const c = key && chosen.get(`${key}|${what}`);
    if (!c) continue;
    if (c.took && (Date.now() - c.took > H.LATE || info?.[what] === c.value)) { chosen.delete(`${key}|${what}`); continue; }
    out = { ...(out ?? {}), [what]: c.value, saving: out?.saving || !c.took };
  }
  return out;
}
// A pick, shown at once and then sent: when it is refused, what was there before is back, and why is said.
async function choose(box, path, more) {
  const key = keyOf(box);
  const [what, value] = 'model' in more ? ['picked', more.model] : Object.entries(more)[0];
  const id = `${key}|${what}`;
  const mine = { value, took: null };
  chosen.set(id, mine);
  render();
  const r = await post(path, { ...boxTarget(box), ...more }, { quiet: true });
  if (chosen.get(id) !== mine) return !r.error;
  if (r.error) { chosen.delete(id); trouble(r.error, { pan: box === 'tsay' }); return false; }
  mine.took = Date.now();
  setTimeout(render, H.LATE + 50);
  render();
  return true;
}
function modelsNow(box) {
  const info = chosenOf(box, boxSession(box).info);
  const models = S.cmds.get(keyOf(box))?.models ?? [];
  const th = boxThread(box);
  const current_ = C.currentModel(models, { picked: info?.picked, id: info?.model, name: th?.model });
  const effort = current_?.efforts && !current_.efforts.length ? null : info?.effort ?? th?.effort ?? null;
  return { models, current: current_, effort, info, th };
}
function openCtl(box, menu) {
  const key = keyOf(box);
  if (!key) return;
  S.slash = null;
  const sid = boxSession(box).sid;
  const P = S.mpick = { box, menu, key, busy: false, error: null, data: menu === 'usage' ? S.usage : menu === 'context' && sid ? ctxSeen.get(sid) ?? null : null };
  if (menu === 'model') loadCommands(box);
  if (menu === 'usage') loadUsage(true);
  if (menu === 'context') {
    fetch(`/api/context?${contextQuery(box)}`).then((r) => r.json()).catch(() => ({ error: 'No answer.' })).then((d) => {
      const sid = boxSession(box).sid;
      if (sid && !d.error && d.max && keyOf(box) === key) { askedContext.set(sid, { percentage: d.percentage, stale: false }); ctxSeen.set(sid, d); }
      // An answer that failed leaves what was last shown in place.
      if (S.mpick === P && !(d.error && P.data)) P.data = d;
      render();
    });
  }
  render();
}
function ctlHtml(box) {
  const P = S.mpick;
  if (P.menu === 'context') return C.contextMenu({ box, data: P.data });
  if (P.menu === 'usage') return C.usageMenu({ data: P.data });
  const { models, current: model, effort, info } = modelsNow(box);
  if (P.menu === 'mode') return C.modeMenu({ box, what: boxWhat(box), mode: info?.mode, busy: P.busy, error: P.error });
  return C.modelMenu({ box, what: boxWhat(box), models, current: model, effort, canEffort: canControl(box), busy: P.busy, held: !canControl(box) && boxBusy(box), error: P.error });
}
// A pick from a control's menu: the menu closes and the button says the new value at once.
function setPick(box, path, more) {
  if (!S.mpick) return;
  S.mpick = null;
  choose(box, path, more);
  $(`#${box}`).focus();
}
// "/plan", and "/plan what to do": plan mode (shown at once), then the words, once the mode has taken.
async function planFirst(box, words) {
  if (!(await choose(box, 'session-set', { mode: 'plan' })) || !words) return;
  if (box === 'say') say(words, []); else tell(S.route.task, words, []);
}
function loadUsage(now = false) {
  fetch(`/api/usage${now ? '?now=1' : ''}`).then((r) => r.json()).then((d) => {
    S.usage = { limits: d.limits ?? [], error: d.error ?? null };
    if (S.mpick?.menu === 'usage') S.mpick.data = S.usage;
    render();
  }).catch(() => { if (S.mpick?.menu === 'usage' && !S.mpick.data) { S.mpick.data = { limits: [], error: 'No answer.' }; render(); } });
}
// The lines above a message box when a limit or the context is close to running out.
function warnHtml(box) {
  const { info } = boxSession(box);
  return C.warnings({ limits: S.usage?.limits, limit: info?.limit, context: info?.context }).map((w) => `<div class="hostline" role="status">${esc(w)}</div>`).join('');
}
const askedContext = new Map(); // session → { percentage?, stale }
const ctxSeen = new Map(); // session → what its context menu last said, shown at once the next time it opens
const contextQuery = (box) => (box === 'say' ? `channel=${encodeURIComponent(current()?.name ?? '')}` : `ref=${encodeURIComponent(S.route.task ?? '')}`);
function contextAsked(box, sid, info) {
  let had = askedContext.get(sid);
  if (had && info.state !== 'idle') had.stale = true;
  if (C.asksContext(info, had)) {
    const now = { percentage: had?.percentage, stale: false };
    askedContext.set(sid, had = now);
    fetch(`/api/context?${contextQuery(box)}`).then((r) => r.json()).then((d) => { if (!d.error && d.max) { now.percentage = d.percentage; render(); } }).catch(() => { /* the word stays, and opening it says why */ });
  }
  return Number.isFinite(had?.percentage) ? { percentage: had.percentage } : null;
}
// The buttons under a message box's words.
function drawControls(box) {
  const set = (id, html, hidden, menu) => {
    const el = $(`#${id}`);
    if (el.html !== html) { el.html = html; el.innerHTML = html; }
    el.hidden = hidden;
    el.classList.toggle('on', S.mpick?.box === box && S.mpick.menu === menu);
    return el;
  };
  const { sid, hosted } = boxSession(box);
  const { models, current: model, effort, info, th } = modelsNow(box);
  const can = canControl(box);
  const mode = set(`${box}-mode`, `<span>${esc(C.modeName(info?.mode))}</span>${ic('down', 13)}`, !can, 'mode');
  mode.classList.toggle('plan', info?.mode === 'plan');
  mode.classList.toggle('saving', Boolean(info?.saving));
  const context = info?.context ?? (sid && info ? contextAsked(box, sid, info) : null);
  set(`${box}-ctx`, context ? `${C.ring(context.percentage)}<span>${context.percentage}%</span>` : '<span>Context</span>', !(hosted && sid && info), 'context').title = context ? `Context ${context.percentage}% full` : 'How full the context is';
  const top = C.headline(S.usage?.limits);
  set(`${box}-use`, top ? `${C.ring(top.percent)}<span class="opt">${top.percent}%</span>` : '', !top, 'usage').title = top ? `${top.label}: ${top.percent}% used` : 'Usage limits';
  const pick = canPick(box);
  const label = C.modelLabel(models, { picked: info?.picked, name: model?.name ?? th?.model, effort }) || (can && pick ? 'Model' : '');
  const mb = set(box === 'say' ? 'model' : 'tmodel', label ? `<span>${esc(label)}</span>${pick ? ic('down', 13) : ''}` : '', !label, 'model');
  mb.disabled = !pick;
  mb.classList.toggle('saving', Boolean(info?.saving));
}
const SERVER_WORDS = { connected: (s) => `${s.tools} tool${s.tools === 1 ? '' : 's'}`, pending: () => 'Connecting…', off: () => 'Off', 'sign-in': (s) => (s.where === 'claude.ai' ? 'Needs sign-in on claude.ai' : 'Needs sign-in, from a terminal'), failed: (s) => s.error || 'Didn’t connect' };
function formsHtml(o) {
  if (o.kind === 'usage') {
    return `<div class="scrim" data-act="close-overlay"><div class="dlg" style="width:480px;max-height:86vh" role="dialog" aria-label="Usage"><div class="dlg-hd"><span style="flex:1">Usage</span><button type="button" class="ib sm" data-act="close-overlay" data-force aria-label="Close">${ic('x', 15)}</button></div><div class="dlg-bd inf-bd">${o.loading || o.use.loading ? '' : copyReport({ limits: o.limits, session: o.use.session })}${o.loading ? '<span class="help">Asking Claude Code…</span>' : o.error ? `<span class="err">${esc(o.error)}</span>` : o.limits.length ? C.limitsHtml(o.limits) : '<span class="help">Claude Code gave no limits for this account.</span>'}${sessionHtml(o.use)}</div></div></div>`;
  }
  const act = o.how === 'full';
  const what = o.box === 'say' ? 'chat' : 'task';
  const row = (s) => {
    const doing = !act ? '' : s.state === 'connected' ? `<button type="button" class="lk" data-act="mcp-do" data-do="reconnect" data-name="${esc(s.name)}">Reconnect</button><button type="button" class="lk" data-act="mcp-do" data-do="disable" data-name="${esc(s.name)}">Turn off</button>` : s.state === 'failed' ? `<button type="button" class="lk" data-act="mcp-do" data-do="reconnect" data-name="${esc(s.name)}">Reconnect</button>` : s.state === 'off' ? `<button type="button" class="lk" data-act="mcp-do" data-do="enable" data-name="${esc(s.name)}">Turn on</button>` : '';
    const link = s.state === 'sign-in' && s.where === 'claude.ai' ? '<a class="lk" href="https://claude.ai/settings/connectors" target="_blank" rel="noopener">Open claude.ai</a>' : '';
    return `<div class="srv"><span class="dotc${s.state === 'connected' ? '' : s.state === 'off' || s.state === 'pending' ? ' off' : ' bad'}"></span><span class="n">${esc(s.name.replace(/^claude\.ai /, ''))}${s.where === 'claude.ai' ? '<span class="tag">claude.ai</span>' : ''}</span><span class="w">${esc(SERVER_WORDS[s.state](s))}</span>${doing}${link}</div>`;
  };
  return `<div class="scrim" data-act="close-overlay"><div class="dlg" style="width:560px;max-height:80vh" role="dialog" aria-label="Connectors and MCP servers"><div class="dlg-hd"><span style="flex:1">Connectors and MCP servers</span><button type="button" class="ib sm" data-act="close-overlay" data-force aria-label="Close">${ic('x', 15)}</button></div><div class="srvs"><div class="srv-note">${o.loading ? 'Asking Claude Code, and waiting for each to connect…' : o.error ? esc(o.error) : !o.servers.length ? `This ${what} has no MCP servers.` : `What a session in this ${what}’s folder reaches right now.${act ? ` A change is typed into the ${what} as /mcp, and shows there.` : ''}`}</div>${o.servers.map(row).join('')}</div></div></div>`;
}

// ---------- a session's files, and finding in a conversation ----------
const files = createFiles({ S, render, copy, instead: (session, path) => {
  const f = sentFor(S.threads.get(session)?.made, path);
  if (!f) return false;
  S.overlay = null;
  preview.open({ name: f.name, url: sentUrl(session, f.use, f.n), size: f.size, image: f.kind === 'image' });
  render();
  return true;
} });
const preview = createPreview({ S, render, copy, picture: (f) => { S.lightbox = { list: [f], i: 0, from: document.activeElement }; drawLightbox(); } });
// The files of the chat shown, or of the task beside it; where there is no folder to read, the dialog says why.
function openFiles(inTask, path = null, line = null) {
  const t = inTask && S.route.task ? taskByRef(S.route.task) : null;
  const session = t ? t.session_id : current()?.chat?.session_id;
  const why = t && !readable(t) ? `This task runs on ${t.machine}, so its files can’t be opened from here.` : !session ? `This ${t ? 'task' : 'chat'} hasn’t started yet, so it has no folder to show.` : null;
  files.open({ session, why, path, line });
}
// The conversation ⌘F searches: the task beside the chat when it was last used (or is all that shows), else the chat.
function findTarget(sid = null) {
  const t = S.route.pane === 'tasks' && S.route.task ? taskByRef(S.route.task) : null;
  // On a narrow window the tasks panel lies over the chat: a find bar under it would not be seen.
  const covered = matchMedia('(max-width: 900px)').matches && !$('#pan').hidden;
  const chat = !covered && !S.route.pages && !$('#main').hidden && current()?.chat?.session_id ? { sid: current().chat.session_id, feed: $('#feed'), cols: [$('#col'), $('#shells')], host: $('#main') } : null;
  const task = t?.session_id && !$('#pan').hidden ? { sid: t.session_id, feed: $('#tfeed'), cols: [$('#tcol'), $('#tshells')], host: $('#pan') } : null;
  if (sid) return [chat, task].find((x) => x?.sid === sid) ?? null;
  return (S.inPan && task) || chat || task;
}
// Everything older than what the page holds of a conversation, asked for at once.
async function loadAll(sid) {
  for (let tries = 0; tries < 4; tries++) {
    const th = S.threads.get(sid);
    if (!th) return false;
    if (!th.more || !th.items?.length) return true;
    const first = th.items[0].id;
    const d = await fetch(`/api/thread?session=${sid}&before=${encodeURIComponent(first)}&all=1`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const now = S.threads.get(sid);
    if (!d?.items) return false;
    if (!now || now.epoch !== d.epoch || now.items[0]?.id !== first) continue;
    S.threads.set(sid, { ...now, items: [...d.items, ...now.items], more: false });
    render();
  }
  return false;
}
// ⌘F opens the folded work that holds the words, and folds it again when the search is over.
const foundOpen = new Set();
async function revealFound(sid, q) {
  const d = q.trim().length > 1 ? await fetch(`/api/find?session=${sid}&q=${encodeURIComponent(q)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null) : null;
  const want = new Set(d?.runs ?? []);
  let changed = false;
  for (const id of foundOpen) if (!want.has(id)) { foundOpen.delete(id); S.open.delete(id); changed = true; }
  for (const id of want) if (!S.open.has(id)) { foundOpen.add(id); S.open.add(id); changed = true; }
  if (changed) render();
}
function foldFound() {
  if (!foundOpen.size) return;
  for (const id of foundOpen) S.open.delete(id);
  foundOpen.clear();
  render();
}
const find = createFind({ target: findTarget, loadAll, busy: () => Boolean(S.overlay || S.layer || S.lightbox), reveal: revealFound, done: foldFound });

// ---------- pins and reading aloud (web/marks.js) ----------
const msgItem = (msg) => {
  const sid = msg.closest('#tfeed') ? taskByRef(S.route.task)?.session_id : current()?.chat?.session_id;
  return (sid ? S.threads.get(sid)?.items.find((i) => i.id === msg.dataset.mid) : null) ?? null;
};
function pinMessage(sid, msg) {
  const it = msgItem(msg);
  if (!it) return;
  pins.toggle(sid, { id: it.id, text: it.cmd ? `/${it.cmd.name}` : it.text ?? it.command ?? '', at: it.at });
  render();
}
function readAloud(msg) {
  const r = reader.toggle(msg.dataset.mid, msgItem(msg)?.text ?? '');
  if (r !== 'reading' && r !== 'stopped') trouble(r);
}
async function jumpToPin(sid, id) {
  const there = () => [...document.querySelectorAll(`#col [data-mid="${CSS.escape(id)}"], #tcol [data-mid="${CSS.escape(id)}"]`)].find((el) => el.offsetParent);
  if (!there()) await loadAll(sid);
  const el = there();
  if (el) el.scrollIntoView({ block: 'center' });
  else trouble('That message couldn’t be found in the conversation.');
}

// ---------- the side chat (web/side.js) ----------
function sideTarget(box) {
  if (box === 'tsay') {
    const t = S.route.pane === 'tasks' && S.route.task ? taskByRef(S.route.task) : null;
    return t?.session_id ? { sid: t.session_id, who: { ref: S.route.task }, name: t.name || 'Task' } : null;
  }
  const c = S.route.pages ? null : current();
  return c?.chat?.session_id ? { sid: c.chat.session_id, who: { channel: c.name }, name: c.everything ? 'Everything' : `#${c.name}` } : null;
}
const side = createSide({
  target: sideTarget,
  shown: () => ['say', 'tsay'].map((box) => sideTarget(box)?.sid).filter(Boolean),
  ask: (body) => post('side', body, { quiet: true }),
  md: (text) => bubbles(text, (x) => x).map((b) => b.html).join(''),
  host: () => $('#app'),
});
function openSide(box, question = '') {
  if (!side.open(box, question)) trouble('There is no session here to ask beside: send it a message first.');
}

// ---------- going anywhere: the switcher, and the keys ----------
const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = MAC ? '⌘' : 'Ctrl ';
// The key the page's shortcuts take. On a Mac only ⌘: Control there edits text (Ctrl+K cuts to the end of the line,
// Ctrl+F and Ctrl+B move along it).
const cmdKey = (e) => (MAC ? e.metaKey : e.ctrlKey || e.metaKey);
// The keys as they are now: with no dictation, the line for it says why.
const keysNow = () => KEYS.map(([what, key]) => (what === 'Talk' && !canTalk() ? [`Talk: ${talkOff()}`, 'off'] : [what, key]));
const KEYS = [
  ['Go to a channel, task or page', `${MOD}K`],
  ['Find in the conversation', `${MOD}F`],
  ['Ask something aside (also /btw)', `${MOD};`],
  ['In Pages: move, open, find', 'arrows, Enter, type'],
  ['Send; while it works, into the turn', 'Enter'],
  ['While it works: queue for after the turn', `${MOD}↵`],
  ['In an empty box: send the queued message now', `${MOD}↵`],
  ['Take the suggested next message', 'Tab'],
  ['Files, folders and agents', '@'],
  ['A new line', 'Shift Enter'],
  ['Skills and commands', '/ at the start of a message'],
  ['Run a shell command', '! at the start of a message'],
  ['Talk', 'hold Space'],
  ['Bring back your last message', '↑ in an empty box'],
  ['Allow, start or send what it asks', `${MOD}Enter, outside a box or in an empty one`],
  ['Pick a question’s option', '1 to 9, outside a box'],
  ['Stop what is running', 'Esc in the message box'],
  ['Open or close the tasks', `${MOD}.`],
  ['New task', `${MOD}Shift O`],
  ['In New task: start and stay there', `${MOD}↵`],
  ['The channel above or below', `${MAC ? '⌥' : 'Alt '}↑↓`],
  ['The task above or below', `${MAC ? '⌥' : 'Alt '}Shift ↑↓`],
  ['Show or hide the channel list', `${MOD}B`],
  ['Rename, resolve, mark unread, copy the link', `${MOD}${MAC ? '⌥' : 'Alt '}R, A, U, L`],
  ['The menu for a message, channel or task', 'right-click, or press and hold'],
  ['Close a menu, dialog, picture or page', 'Esc'],
  ['These keys', `${MOD}/`],
];
// Everywhere there is to go, best match first: channels, then tasks that need you, then the rest.
function places(q) {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const all = [
    ...[everything(), ...openChannels()].filter(Boolean).map((c) => ({ kind: 'channel', name: c.everything ? 'Everything' : c.name, c, to: { channel: c.name }, rank: needCount(c) ? 0 : 2 })),
    ...everyTask().filter((t) => !t.superseded_by && (!t.dismissed || words.length)).map((t) => ({ kind: 'task', name: t.name || 'Task', t, to: { channel: t.channel, pane: 'tasks', task: refOf(t) }, rank: t.dismissed ? 5 : needs(t) ? 1 : 3 })),
    ...(words.length ? allChannels().filter((c) => c.archived_at && !c.everything).map((c) => ({ kind: 'channel', name: c.name, c, to: { channel: c.name }, rank: 5, gone: true })) : []),
    ...(words.length ? S.pg.list : []).map((a) => ({ kind: 'page', name: a.title, a, to: pagesHref({ inn: null, art: a.art }), rank: 4 })),
  ];
  const hit = (p) => { const hay = `${p.name} ${p.t ? `#${p.t.channel}` : p.a ? `#${p.a.from?.channel ?? ''} page` : ''}`.toLowerCase(); return words.every((w) => hay.includes(w)); };
  const starts = (p) => (words.length && p.name.toLowerCase().startsWith(words[0]) ? 0 : 1);
  const out = all.filter(hit).sort((a, b) => starts(a) - starts(b) || a.rank - b.rank).slice(0, 40);
  return out;
}
// What is typed can be a new task's brief. It comes last, so Enter on a search opens what was found.
const asTask = (q) => (q.trim() && openChannels().length + (everything() ? 1 : 0) ? [{ kind: 'new', name: q.trim() }] : []);
// The switcher's rows: places by name, what was said inside conversations, then a new task.
const switchRows = (q) => [...places(q), ...(S.found?.q === q.trim() ? S.found.hits ?? [] : []).map((h) => ({ kind: 'hit', h })), ...asTask(q)];
function lookInside(q) {
  const words = q.trim();
  clearTimeout(lookInside.timer);
  if (words.length < 3) { S.found = null; return; }
  if (S.found?.q === words) return;
  S.found = { q: words, hits: null };
  lookInside.timer = setTimeout(() => {
    const done = (d) => { if (S.found?.q !== words) return; S.found = { q: words, ...d }; if (S.layer?.kind === 'switch') drawLayer(); };
    fetch(`/api/search?q=${encodeURIComponent(words)}`).then((r) => r.json()).then((d) => done(d.hits ? d : { hits: [], error: d.error ?? 'That search didn’t work.' })).catch(() => done({ hits: [], error: `Channels on ${where()} didn’t answer.` }));
  }, 250);
}
const hitTitle = (h) => { const t = h.ref ? taskByRef(h.ref) : null; return t ? `${t.name || 'Task'} · #${h.channel}` : h.channel === EVERYTHING ? 'Everything' : `#${h.channel}`; };
function drawLayer() {
  const L = S.layer;
  const el = $('#layer');
  if (!L) { el.innerHTML = ''; return; }
  if (L.kind === 'keys') {
    el.innerHTML = `<div class="scrim top" data-act="layer-close"><div class="dlg" style="width:460px" role="dialog" aria-modal="true" aria-label="Keys"><div class="dlg-hd"><span style="flex:1">Keys</span><button class="ib sm" data-act="layer-close" data-force aria-label="Close">${ic('x', 15)}</button></div><div class="keys">${keysNow().map(([what, key]) => `<div><span>${esc(what)}</span><kbd>${esc(key)}</kbd></div>`).join('')}</div></div></div>`;
    el.querySelector('[data-force]').focus();
    return;
  }
  const list = places(L.q);
  const found = S.found?.q === L.q.trim() ? S.found : null;
  L.i = Math.max(0, Math.min(L.i, switchRows(L.q).length - 1));
  const row = (p, i) => p.kind === 'new' ? `<button class="sw-row${i === L.i ? ' on' : ''}" role="option" aria-selected="${i === L.i}" data-act="layer-pick" data-i="${i}"><span class="st">${ic('plus', 15)}</span><span class="n">New task: ${esc(p.name)}</span></button>` : `<button class="sw-row${i === L.i ? ' on' : ''}" role="option" aria-selected="${i === L.i}" data-act="layer-pick" data-i="${i}">${p.kind === 'channel' ? chi(p.c, 20) : p.kind === 'page' ? `<span class="st" style="display:inline-flex;color:var(--acc-ink)">${ic('file', 16)}</span>` : ringOf(p.t)}<span class="n">${p.kind === 'channel' && !p.c.everything ? '#' : ''}${esc(p.name)}</span>${p.kind === 'task' ? `<span class="w"><span class="${stateClass(p.t)}">${stateWords(p.t)}</span> · #${esc(p.t.channel)}</span>` : p.kind === 'page' ? `<span class="w">Page · #${esc(p.a.from?.channel ?? '')}</span>` : needCount(p.c) ? `<span class="w need">${needCount(p.c)} need${needCount(p.c) === 1 ? 's' : ''} you</span>` : ''}</button>`;
  const had = el.querySelector('#sw-q');
  if (!had) {
    el.innerHTML = `<div class="scrim top" data-act="layer-close"><div class="dlg goto" role="dialog" aria-modal="true" aria-label="Go to a channel, task or page"><input id="sw-q" placeholder="Go to a channel, task or page, or search what was said…" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="sw-list"><div class="sw-list" id="sw-list" role="listbox"></div><div class="kbd"><span>↑↓ to move</span><span>Enter to open</span><span>Esc to close</span></div></div></div>`;
    el.querySelector('#sw-q').focus();
  }
  const last = list.length + (found?.hits?.length ?? 0);
  el.querySelector('#sw-list').innerHTML = `${list.length ? list.map(row).join('') : `<div class="sw-none">Nothing called “${esc(L.q.trim())}”.</div>`}${hitRows(found, { from: list.length, on: L.i, title: hitTitle })}${asTask(L.q).map((p) => row(p, last)).join('')}`;
  el.querySelector('.sw-row.on')?.scrollIntoView({ block: 'nearest' });
}
function openLayer(kind) {
  closeMenu();
  S.layer = kind === 'keys' ? { kind } : { kind: 'switch', q: '', i: 0 };
  S.layerFrom = document.activeElement;
  $('#layer').innerHTML = '';
  drawLayer();
}
function closeLayer({ back = true } = {}) {
  if (!S.layer) return;
  S.layer = null;
  drawLayer();
  if (back) (S.layerFrom?.isConnected ? S.layerFrom : $('#say'))?.focus?.();
}
function pickPlace(i) {
  const p = switchRows(S.layer?.q ?? '')[i];
  if (!p) return;
  closeLayer({ back: false });
  if (p.kind === 'new') { openNewTask({ text: p.name }); return; }
  if (p.kind === 'hit') { openHit(p.h); return; }
  go(p.to);
  const box = p.kind === 'task' ? 'tsay' : 'say';
  if (boxOpen(box)) $(`#${box}`).focus();
}

// Goes to a message found by searching: a chat's by its link, a task's by reading back to it first.
async function openHit(h) {
  if (!h.ref) { S.mDone = null; go({ channel: h.channel, pane: null, task: null, m: h.id }); return; }
  go({ channel: h.channel, pane: 'tasks', task: h.ref });
  const sid = taskByRef(h.ref)?.session_id;
  if (!sid) return;
  await loadRun(sid, { from: h.id });
  S.tanchor = { sid, id: h.id, off: 80 };
  render();
}

// ---------- the newest messages, when you have scrolled away from them ----------
// How many of a conversation's pieces are below what was last read at its end.
function drawJump(feedId, colId, key) {
  const feed = $(`#${feedId}`);
  const btn = $(`#${feedId}-jump`);
  if (!feed || !btn) return;
  const n = $(`#${colId}`).childElementCount;
  const J = S.jump[feedId] ?? (S.jump[feedId] = { key: null, read: 0 });
  if (J.key !== key || nearBottom(feed)) { J.key = key; J.read = n; }
  const away = !feed.hidden && feed.scrollHeight - feed.scrollTop - feed.clientHeight > 240;
  const more = Math.max(0, n - J.read);
  btn.hidden = !away;
  btn.classList.toggle('new', more > 0);
  btn.innerHTML = `${ic('down', 14)}<span>${more > 0 ? 'New messages' : 'Latest'}</span>`;
}

// ---------- what only the terminal drew: /status, /permissions, /memory, /hooks, /plugin, /add-dir ----------
const VIEWS = [['status', 'Status'], ['permissions', 'Permissions'], ['memory', 'Memory'], ['hooks', 'Hooks'], ['plugins', 'Plugins']];
const SCREENS = { usage: 'usage', diff: 'diff', status: 'status', permissions: 'permissions', 'allowed-tools': 'permissions', memory: 'memory', hooks: 'hooks', plugin: 'plugins', 'add-dir': 'permissions' };
function screenOf(words) {
  const m = /^\/([a-z-]+)(?:\s+(.*))?$/.exec(words);
  const form = m && Object.hasOwn(SCREENS, m[1]) ? SCREENS[m[1]] : null;
  // Only /add-dir takes words here: the folder it asks for.
  if (!form || (m[2] && m[1] !== 'add-dir')) return null;
  return { form, arg: m[1] === 'add-dir' ? `+dir ${m[2] ?? ''}` : '' };
}
const SCOPES = { local: 'This folder, only you', project: 'This folder, shared', user: 'Everywhere', managed: 'Set by your organization' };
const claudeQuery = (o, extra = {}) => new URLSearchParams({ ...(o.who.ref ? { ref: o.who.ref } : { channel: o.who.channel }), view: o.view, ...extra });
function openClaude(who, view, arg = '') {
  const dir = arg.startsWith('+dir');
  S.overlay = { kind: 'claude', who, view, loading: true, d: null, error: null, addDir: dir, value: dir ? arg.slice(5) : '' };
  render();
  loadClaude();
}
async function loadClaude(extra = {}) {
  const o = S.overlay;
  const d = await fetch(`/api/claude?${claudeQuery(o, extra)}`).then((r) => r.json()).catch(() => ({ error: 'No answer.' }));
  const now = S.overlay;
  if (now?.kind !== 'claude' || now.view !== o.view) return;
  S.overlay = { ...now, loading: false, d: d.error ? null : d, error: d.error ?? null, saved: now.saved };
  render();
  // The MCP servers take a while to say: the rest of /status doesn't wait for them.
  if (o.view === 'status' && !d.error) {
    const who = new URLSearchParams(o.who.ref ? { ref: o.who.ref } : { channel: o.who.channel });
    fetch(`/api/mcp?${who}`).then((r) => r.json()).then((m) => (m.error ? { error: m.error } : { servers: m.servers ?? [] }), () => ({ error: 'No answer.' }))
      .then((mcp) => { if (S.overlay?.kind === 'claude' && S.overlay.view === 'status') { S.overlay = { ...S.overlay, mcp }; render(); } });
  }
  if (now.addDir) $('#cc-value')?.focus();
}
async function claudeDo(path, data) {
  const o = S.overlay;
  const r = await post(path, { ...o.who, ...data }, { quiet: true });
  if (S.overlay?.kind !== 'claude' || S.overlay.view !== o.view) return false;
  if (r.error) { S.overlay = { ...S.overlay, error: r.error }; render(); return false; }
  return true;
}
const kv = (k, v) => (v ? `<span class="help">${esc(k)}</span><span>${esc(v)}</span>` : '');
function claudeBody(o) {
  const d = o.d;
  if (o.view === 'status') {
    const t = o.who.ref ? taskByRef(o.who.ref) : null;
    return `${statusHtml(statusSections(d, o.mcp, t && t.machine !== S.data?.machine ? t.machine : where()))}<span class="help">Plan limits and what this session has used are under /usage.</span>`;
  }
  if (o.view === 'permissions') {
    const LIST = { allow: 'allow', ask: 'ask', deny: 'deny', additionalDirectories: 'folder' };
    const boxes = d.files.map((f) => {
      const rows = Object.keys(LIST).flatMap((list) => f[list].map((value) => `<div class="cc-rule"><span class="mono">${esc(value)}</span><span class="help">${LIST[list]}</span>${f.scope === 'managed' ? '' : `<button type="button" class="ib sm" data-act="cc-remove" data-scope="${f.scope}" data-list="${list}" data-value="${esc(value)}" aria-label="Remove ${esc(value)}">${ic('x', 14)}</button>`}</div>`));
      return !rows.length && !f.error && !f.mode ? '' : `<div class="cc-box"><b>${SCOPES[f.scope]}</b>${f.mode ? `<span class="help">Starts in ${esc(f.mode)} mode</span>` : ''}${f.error ? `<span class="warn-tx">${esc(f.path)}: ${esc(f.error)}</span>` : ''}${rows.join('')}</div>`;
    }).join('');
    const opt = (v, label) => `<option value="${v}"${o.as === v ? ' selected' : ''}>${label}</option>`;
    return `${boxes || '<span class="help">No rules yet: Claude Code asks before anything its permission mode doesn’t allow.</span>'}
<form class="two" data-form="claude-rule"><div class="fld"><label for="cc-value">${o.addDir ? 'Folder it may also work in' : 'Rule or folder'}</label><input id="cc-value" name="value" class="mono" value="${esc(o.value ?? '')}" placeholder="${o.addDir ? '~/projects/other' : 'Bash(npm test:*)'}" autocomplete="off" spellcheck="false" required></div>
<div class="fld"><label for="cc-as">Add as</label><select id="cc-as" name="as">${o.addDir ? '' : `${opt('local allow', 'Allow · this folder, only you')}${opt('local ask', 'Ask · this folder, only you')}${opt('local deny', 'Deny · this folder, only you')}${opt('project allow', 'Allow · this folder, shared')}${opt('user allow', 'Allow · everywhere')}${opt('user deny', 'Deny · everywhere')}`}${opt('local additionalDirectories', 'Folder · for this folder')}${opt('user additionalDirectories', 'Folder · everywhere')}</select></div><button class="btn pri cc-add">Add</button></form>`;
  }
  if (o.view === 'memory') {
    return `<div class="fld"><label for="cc-file">File</label><select id="cc-file">${d.files.map((f) => `<option value="${esc(f.path)}"${f.path === d.path ? ' selected' : ''}>${esc(f.label)}${f.there ? '' : ' (not there yet)'}</option>`).join('')}</select><span class="help">${esc(d.path)}</span></div>
<form data-form="claude-memory" class="fld"><label for="cc-text">What it says</label><textarea id="cc-text" name="text" class="mono" spellcheck="false">${esc(d.text)}</textarea><div class="btns"><button class="btn pri">Save</button><span class="help" role="status">${o.saved ? 'Saved. A session reads it when it starts.' : ''}</span></div></form>`;
  }
  if (o.view === 'hooks') {
    return `${d.problems.map((p) => `<span class="warn-tx">${esc(p)}</span>`).join('')}${d.hooks.length ? d.hooks.map((h) => `<div class="cc-box"><b>${esc(h.event)}${h.matcher ? ` · ${esc(h.matcher)}` : ''}</b><span class="mono">${esc(h.run)}</span><span class="help">${SCOPES[h.scope]}</span></div>`).join('') : '<span class="help">No hooks in the settings files here.</span>'}<span class="help">Hooks are changed in the settings files: ask the chat to change one. A plugin’s own hooks aren’t listed.</span>`;
  }
  return `${d.plugins.length ? d.plugins.map((p) => `<div class="cc-rule"><button type="button" class="sw${p.enabled ? ' on' : ''}" role="switch" aria-checked="${p.enabled}" aria-label="${esc(p.name)}" data-act="cc-plugin" data-id="${esc(p.id)}" ${o.busy ? 'disabled' : ''}></button><span class="cc-name"><b>${esc(p.name)}</b><span class="help">${esc([p.from, p.version].filter(Boolean).join(' · '))}</span></span></div>`).join('') : '<span class="help">No plugins are installed.</span>'}<span class="help">A change reaches a session when it next starts.</span>${pluginFind(o)}`;
}
// Installing one, from the marketplaces already added.
function pluginFind(o) {
  const found = o.finding ? '<span class="help" role="status">Looking…</span>' : o.found && !o.found.length ? `<span class="help" role="status">Nothing to install matches “${esc(o.q)}”. A marketplace is added in a terminal: claude plugin marketplace add.</span>` : (o.found ?? []).map((p) => `<div class="cc-rule"><span class="cc-name"><b>${esc(p.name)}</b><span class="help">${esc([p.from, p.installs ? `${p.installs.toLocaleString('en-US')} installs` : ''].filter(Boolean).join(' · '))}</span><span class="help">${esc(p.about)}</span></span><button type="button" class="btn" data-act="cc-install" data-id="${esc(p.id)}" ${o.busy ? 'disabled' : ''}>${o.installing === p.id ? 'Installing…' : 'Install'}</button></div>`).join('');
  return `<form data-form="cc-find" class="fld"><label for="cc-find">Add a plugin</label><div class="btns"><input id="cc-find" name="q" class="in" style="flex:1;width:auto" value="${esc(o.q ?? '')}" placeholder="Search what can be installed" autocomplete="off"><button class="btn">Search</button></div></form>${o.installed ? `<span class="help" role="status">Installed ${esc(o.installed)}. A session has it when it next starts.</span>` : ''}${found}`;
}
function claudeHtml(o) {
  const what = o.who.ref ? 'task' : 'chat';
  return `<div class="scrim" data-act="close-overlay"><div class="dlg cc-dlg" role="dialog" aria-label="Claude Code in this ${what}"><div class="dlg-hd"><span style="flex:1">Claude Code in this ${what}</span><button type="button" class="ib sm" data-act="close-overlay" data-force aria-label="Close">${ic('x', 15)}</button></div>
<div class="seg cc-tabs" role="tablist">${VIEWS.map(([v, label]) => `<button type="button" role="tab" aria-selected="${v === o.view}" class="${v === o.view ? 'on' : ''}" data-act="cc-tab" data-view="${v}">${label}</button>`).join('')}</div>
<div class="dlg-bd cc-bd">${o.error ? `<span class="warn-tx" role="alert">${esc(o.error)}</span>` : ''}${o.loading ? '<span class="help">Looking…</span>' : o.d ? claudeBody(o) : ''}</div></div></div>`;
}

// ---------- routines ----------
const ROUTINE_TONE = { broken: 'warn-tx', failed: 'warn-tx', failing: 'warn-tx', unreported: 'warn-tx', undelivered: 'warn-tx', waiting: 'need-tx', missed: 'need-tx', late: 'need-tx', overdue: 'need-tx' };
const stamp = (iso) => { const t = Date.parse(iso ?? ''); return Number.isFinite(t) ? new Date(t).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''; };
const RUN_WORDS = { queued: 'waiting', delivered: 'running', ok: 'ok', failed: 'failed', unreported: 'no report', undelivered: 'undelivered', missed: 'missed', cancelled: 'cancelled' };
const runLine = (x) => `<span class="mut">${esc(stamp(x.due_at ?? x.queued_at ?? x.ended_at))}</span><span class="${x.state === 'ok' ? 'ok-tx' : x.state === 'queued' || x.state === 'delivered' || x.state === 'missed' ? 'need-tx' : x.state === 'cancelled' ? 'mut' : 'warn-tx'}">${esc(RUN_WORDS[x.state] ?? x.state)}${x.duration_min != null ? ` · ${x.duration_min} min` : ''}</span><span>${esc(x.note ?? x.error ?? (x.state === 'queued' ? x.waiting?.why ?? 'for the chat' : x.state === 'delivered' ? 'waiting for the chat’s report' : ''))}${x.trigger?.kind === 'manual' ? ' <span class="mut">(run now)</span>' : ''}</span>`;
function routineHistoryHtml(o, r) {
  const h = o.runs;
  if (!h || h.name !== r.name) return '<div class="rt-runs"><span class="mut">Looking…</span></div>';
  if (h.error) return `<div class="rt-runs"><span class="warn-tx">${esc(h.error)}</span></div>`;
  if (!h.list.length) return '<div class="rt-runs"><span class="mut">It hasn’t run yet.</span></div>';
  return `<div class="rt-runs"><div class="rt-grid">${h.list.map(runLine).join('')}</div>${h.all || h.list.length < 8 ? '' : `<button type="button" class="lk" data-act="routine-history" data-name="${esc(r.name)}" data-all>Show earlier runs</button>`}</div>`;
}
function routinesHtml(o) {
  const c = channelNamed(o.channel);
  const list = c?.routines ?? [];
  const row = (r) => `<div class="rt${r.enabled ? '' : ' off'}"><div class="rt-top"><button type="button" class="sw${r.enabled ? ' on' : ''}" role="switch" aria-checked="${r.enabled}" aria-label="${esc(r.name)} ${r.enabled ? 'on' : 'off'}" data-act="routine-switch" data-name="${esc(r.name)}"></button>
<div class="rt-what"><b>${esc(r.name)}</b><span class="help">${esc(r.label)}${r.next_at ? ` · next ${esc(stamp(r.next_at))}` : ''}</span><span class="help ${ROUTINE_TONE[r.status?.state] ?? ''}">${esc(r.status?.words ?? '')}</span></div>
<button type="button" class="btn" data-act="routine-run" data-name="${esc(r.name)}">${o.ran === r.name ? 'Queued' : 'Run now'}</button></div>
<div class="rt-more"><button type="button" class="lk" data-act="routine-history" data-name="${esc(r.name)}" aria-expanded="${o.history === r.name}">History</button><button type="button" class="lk" data-act="routine-edit" data-name="${esc(r.name)}">Edit</button></div>${o.history === r.name ? routineHistoryHtml(o, r) : ''}</div>`;
  const stale = S.data?.timer?.stale && list.some((r) => r.enabled && r.schedule !== 'manual');
  return `<div class="scrim" data-act="close-overlay"><div class="dlg rt-dlg" role="dialog" aria-label="Routines"><div class="dlg-hd"><span style="flex:1">Routines in ${c?.everything ? 'Everything' : esc(o.channel)}</span><button type="button" class="ib sm" data-act="close-overlay" data-force aria-label="Close">${ic('x', 15)}</button></div>
<div class="dlg-bd rt-list">${stale ? `<div class="rt-warn" role="alert">Routines aren’t running on ${esc(where())}: the timer hasn’t checked in since ${esc(stamp(S.data.timer.last_tick_at))}. Install channels again to put it back.</div>` : ''}${o.error ? `<span class="warn-tx" role="alert">${esc(o.error)}</span>` : ''}${list.length ? list.map(row).join('') : '<span class="help">No routines yet. A routine asks this chat something on a schedule.</span>'}</div>
<div class="dlg-ft"><span class="help" style="flex:1">Runs arrive in this chat while ${esc(where())} is on.</span><button type="button" class="btn pri" data-act="routine-new">New routine</button></div></div></div>`;
}
function routineFormHtml(o) {
  const f = o.form;
  const p = f.parts;
  const opt = (v, label, now) => `<option value="${v}"${v === now ? ' selected' : ''}>${label}</option>`;
  return `<div class="scrim" data-act="close-overlay"><form class="dlg" style="width:520px" data-form="routine" role="dialog" aria-label="${f.was ? 'Edit routine' : 'New routine'}"><div class="dlg-hd"><span style="flex:1">${f.was ? 'Edit routine' : 'New routine'}</span></div>
<div class="dlg-bd"><div class="fld"><label for="rt-n">Name</label><input id="rt-n" name="name" value="${esc(f.name)}" autocomplete="off" required maxlength="80" placeholder="morning-orders"></div>
<div class="two"><div class="fld"><label for="rt-kind">When</label><select id="rt-kind" name="kind">${[['weekdays', 'Weekdays'], ['daily', 'Every day'], ['weekly', 'Weekly'], ['hourly', 'Every hour'], ['cron', 'Cron line'], ['manual', 'Only when I run it']].map(([v, l]) => opt(v, l, p.kind)).join('')}</select></div>
<div class="fld" data-for="weekdays daily weekly"><label for="rt-time">At</label><input id="rt-time" name="time" type="time" value="${esc(p.time)}"></div>
<div class="fld" data-for="hourly"><label for="rt-min">At minute</label><input id="rt-min" name="minute" type="number" min="0" max="59" value="${p.minute}"></div>
<div class="fld" data-for="weekly"><label for="rt-day">On</label><select id="rt-day" name="day">${[['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']].map(([v, l]) => opt(v, l, p.day)).join('')}</select></div>
<div class="fld" data-for="cron"><label for="rt-cron">Cron line</label><input id="rt-cron" name="cron" value="${esc(p.cron)}" placeholder="0 9 1 * *" autocomplete="off" spellcheck="false"></div></div>
<span class="help" id="rt-next"></span>
<div class="fld"><label for="rt-prompt">What should the chat do?</label><textarea id="rt-prompt" name="prompt" required style="min-height:120px">${esc(f.prompt)}</textarea></div>${o.error ? `<span class="warn-tx" role="alert">${esc(o.error)}</span>` : ''}</div>
<div class="dlg-ft">${f.was ? `<button type="button" class="btn ghost warn-tx" data-act="routine-delete" style="margin-right:auto">${f.sure ? 'Delete for good' : 'Delete'}</button>` : ''}<button type="button" class="btn" data-act="routine-back">Cancel</button><button class="btn pri" ${f.busy ? 'disabled' : ''}>${f.busy ? 'Saving…' : 'Save'}</button></div></form></div>`;
}
const routineForm = () => $('#over form[data-form="routine"]');
// What the form says now, kept before anything redraws it.
function readRoutine() {
  const el = routineForm()?.elements;
  if (!el || !S.overlay?.form) return null;
  return { ...S.overlay.form, name: el.name.value, prompt: el.prompt.value, parts: { kind: el.kind.value, time: el.time.value, day: el.day.value, minute: el.minute.value, cron: el.cron.value } };
}
let previewing = 0;
// The fields the chosen kind takes, and the schedule's next times under them (or what is wrong with it).
function drawRoutineForm() {
  const form = routineForm();
  if (!form) return;
  const kind = form.elements.kind.value;
  for (const el of form.querySelectorAll('[data-for]')) el.hidden = !el.dataset.for.split(' ').includes(kind);
  clearTimeout(drawRoutineForm.timer);
  drawRoutineForm.timer = setTimeout(async () => {
    const now = readRoutine();
    const n = ++previewing;
    if (!now) return;
    const spec = scheduleSpec(now.parts);
    const p = spec === 'cron ' ? { error: 'Five fields: minute, hour, day of month, month, weekday.' } : await fetch(`/api/routine-preview?${new URLSearchParams({ schedule: spec })}`).then((r) => r.json()).catch(() => null);
    const at = $('#rt-next');
    if (!at || n !== previewing) return;
    at.className = p?.error ? 'warn-tx' : 'help';
    at.textContent = !p ? '' : p.error ? p.error : p.manual ? 'It runs only when you press Run now.' : `Next: ${p.next.map(stamp).join(', ')}`;
  }, 200);
}
function openRoutine(r) {
  S.overlay = { ...S.overlay, error: null, form: { was: r?.name ?? null, name: r?.name ?? '', prompt: r?.prompt ?? '', parts: scheduleParts(r?.schedule) } };
  render();
  drawRoutineForm();
  $(r ? '#rt-prompt' : '#rt-n')?.focus();
}
async function routineDo(path, data) {
  const o = S.overlay;
  const r = await post(path, { channel: o.channel, ...data }, { quiet: true });
  if (S.overlay?.kind === 'routines') { S.overlay = { ...S.overlay, error: r.error ?? null }; render(); }
  return !r.error;
}
async function loadRuns(name, all = false) {
  const channel = S.overlay.channel;
  const d = await fetch(`/api/routine-runs?${new URLSearchParams({ channel, name, ...(all ? { all: '1' } : {}) })}`).then((r) => r.json()).catch(() => ({ error: 'No answer.' }));
  if (S.overlay?.kind !== 'routines' || S.overlay.history !== name) return;
  S.overlay = { ...S.overlay, runs: { name, all, list: d.runs ?? [], error: d.error ?? null } };
  render();
}

const ACTS = {
  ...pushActs,
  'cc-tab': (el) => openClaude(S.overlay.who, el.dataset.view),
  'cc-remove': async (el) => { if (await claudeDo('claude-permission', { scope: el.dataset.scope, list: el.dataset.list, value: el.dataset.value, remove: true })) loadClaude(); },
  'cc-install': async (el) => {
    S.overlay = { ...S.overlay, busy: true, installing: el.dataset.id, installed: null, error: null };
    render();
    const ok = await claudeDo('claude-plugin', { id: el.dataset.id, install: true });
    if (S.overlay?.kind !== 'claude') return;
    S.overlay = { ...S.overlay, busy: false, installing: null };
    if (!ok) { render(); return; }
    S.overlay = { ...S.overlay, installed: el.dataset.id.split('@')[0], found: (S.overlay.found ?? []).filter((p) => p.id !== el.dataset.id) };
    loadClaude();
  },
  'cc-plugin': async (el) => {
    S.overlay = { ...S.overlay, busy: true, error: null };
    render();
    const ok = await claudeDo('claude-plugin', { id: el.dataset.id, on: el.getAttribute('aria-checked') !== 'true' });
    if (S.overlay?.kind !== 'claude') return;
    S.overlay = { ...S.overlay, busy: false };
    if (ok) loadClaude(); else render();
  },
  // The button says it was taken at once; the foot then follows the update as the list tells it.
  'update-now': async (el) => { el.disabled = true; el.textContent = 'Starting…'; if (!(await post('update-now', {}))) { el.disabled = false; el.textContent = 'Try again'; } },
  routines: () => { const c = current(); if (!c) return; S.overlay = { kind: 'routines', channel: c.name }; render(); },
  'routine-new': () => openRoutine(null),
  'routine-edit': (el) => { const r = channelNamed(S.overlay.channel)?.routines.find((x) => x.name === el.dataset.name); if (r) openRoutine(r); },
  'routine-back': () => { S.overlay = { ...S.overlay, form: null, error: null }; render(); },
  // The switch flips at once; refused, it flips back and the dialog says why.
  'routine-switch': (el) => {
    const { name } = el.dataset;
    const on = el.getAttribute('aria-checked') !== 'true';
    const channel = S.overlay.channel;
    hoping(H.switching(channel, name, on), 'routine-switch', { channel, name, on }, { fail: (error) => { if (S.overlay?.kind === 'routines') { S.overlay = { ...S.overlay, error }; render(); } else trouble(error); } });
  },
  // "Queued" at once; refused, the button is back with why.
  'routine-run': async (el) => {
    const name = el.dataset.name;
    S.overlay = { ...S.overlay, ran: name, error: null };
    render();
    if (!(await routineDo('routine-run', { name }))) { if (S.overlay?.ran === name) { S.overlay = { ...S.overlay, ran: null }; render(); } return; }
    if (S.overlay.history === name) loadRuns(name);
    setTimeout(() => { if (S.overlay?.ran === name) { S.overlay = { ...S.overlay, ran: null }; render(); } }, 4000);
  },
  'routine-history': (el) => {
    const name = el.dataset.name;
    const all = el.dataset.all != null;
    S.overlay = { ...S.overlay, history: S.overlay.history === name && !all ? null : name, runs: all ? S.overlay.runs : null };
    render();
    if (S.overlay.history) loadRuns(name, all);
  },
  'routine-delete': async () => {
    const f = readRoutine();
    if (!f.sure) { S.overlay = { ...S.overlay, form: { ...f, sure: true } }; render(); drawRoutineForm(); return; }
    S.overlay = { ...S.overlay, form: { ...f, busy: true } };
    if (await routineDo('routine-remove', { name: f.was })) { S.overlay = { ...S.overlay, form: null }; render(); } else { S.overlay = { ...S.overlay, form: { ...f, sure: false } }; render(); drawRoutineForm(); }
  },
  'slash-pick': (el) => pickSlash(el.dataset.box, findCmd(el.dataset.box, el.dataset.name)),
  slash: (el) => {
    const box = el.dataset.box;
    const ta = $(`#${box}`);
    ta.focus();
    if (S.slash?.box === box) { S.slashShut = ta.value; shutSlash(box); return; }
    S.slashShut = null;
    if (!ta.value) { ta.value = '/'; grow(ta); slashInput(box); return; }
    if (SLASH.test(ta.value)) { slashInput(box); return; }
    S.slash = { box, q: '', i: 0, browse: true };
    loadCommands(box);
    drawSlash(box);
  },
  ctl: (el) => { const { box, open } = el.dataset; if (S.mpick?.box === box && S.mpick.menu === open) { S.mpick = null; render(); } else if (open !== 'model' || canPick(box)) openCtl(box, open); },
  'model-pick': (el) => setPick(el.dataset.box, el.dataset.box === 'say' ? 'chat-model' : 'task-model', { model: el.dataset.value }),
  'mode-pick': (el) => setPick(el.dataset.box, 'session-set', { mode: el.dataset.value }),
  'effort-pick': (el) => setPick(el.dataset.box, 'session-set', { effort: el.dataset.value }),
  'ctl-compact': (el) => { const { box } = el.dataset; S.mpick = null; render(); if (box === 'say') say('/compact', []); else tell(S.route.task, '/compact', []); },
  'mcp-do': (el) => {
    const o = S.overlay;
    if (o?.kind !== 'mcp') return;
    const words = `/mcp ${el.dataset.do} ${el.dataset.name}`;
    S.overlay = null;
    if (o.box === 'say') say(words); else tell(S.route.task, words);
  },
  'job-stop': (el) => { el.disabled = true; post('job-stop', { session: el.dataset.sid, job: el.dataset.job }).then((ok) => { if (!ok) el.disabled = false; setTimeout(() => pollWork({ now: true }), 400); }); },
  'work-toggle': (el) => {
    const { key } = el.dataset;
    const apart = /:(todos|finished)$/;
    S.workOpen[key] = el.getAttribute('aria-expanded') !== 'true';
    // One job is open at a time.
    if (S.workOpen[key] && !apart.test(key)) { const sid = key.split(':')[0]; for (const k of Object.keys(S.workOpen)) if (k !== key && k.startsWith(`${sid}:`) && !apart.test(k)) S.workOpen[k] = false; }
    render();
    pollWork({ now: true });
  },
  'work-clear': (el) => { try { localStorage.setItem(`cleared:${el.dataset.sid}`, String(Date.now())); } catch { /* storage is off: it stays */ } render(); },
  think: (el) => { const id = `think:${el.dataset.sid}`; if (S.open.has(id)) S.open.delete(id); else S.open.add(id); render(); },
  'shell-stop': (el) => post('shell-stop', { id: el.dataset.id }),
  'shell-retry': (el) => post('shell-retry', { id: el.dataset.id }),
  'shell-dismiss': (el) => post('shell-dismiss', { id: el.dataset.id }),
  'shell-key': (el) => post('shell-input', { id: el.dataset.id, key: el.dataset.key }),
  'cmds-pick': (el) => { const { box, name } = el.dataset; S.overlay = null; render(); editAgain(box, `/${name} `); },
  'code-copy': (el) => copy(el.closest('.code').querySelector('pre').textContent),
  'pre-copy': (el) => copy(el.parentElement.querySelector('pre').textContent),
  files: (el) => openFiles(el.dataset.in === 'task'),
  'open-file': (el) => openFiles(Boolean(el.closest('#pan')), el.dataset.path, Number(el.dataset.line) || null),
  // A message that ended on an error goes back in its box, to be sent again.
  retry: (el) => editAgain(el.dataset.box, quoted(el.dataset.text).text),
  'send-again': (el) => { el.disabled = true; if (el.dataset.box === 'say') say(el.dataset.text); else tell(S.route.task, el.dataset.text); },
  'limit-wait': async (el) => { el.disabled = true; if (!(await post('limit-wait', { ...boxTarget(el.dataset.box), on: el.dataset.on === '1' }))) el.disabled = false; },
  'layer-close': (el, e) => { if (el.dataset.force != null || e.target === el) closeLayer(); },
  'layer-pick': (el) => pickPlace(Number(el.dataset.i)),
  switcher: () => openLayer('switch'),
  keys: () => openLayer('keys'),
  jump: (el) => { const f = $(`#${el.dataset.feed}`); f.scrollTop = f.scrollHeight; },
  attach: (el) => $(`#${el.dataset.box}-file`).click(),
  'att-open': (el) => {
    const a = (S.atts.get(keyOf(el.dataset.box)) ?? []).find((x) => x.key === el.dataset.key);
    if (!a) return;
    const name = a.name === 'Pasted text' ? 'pasted-text.txt' : a.name;
    // A picture that hasn't gone yet can be marked up where it is looked at.
    if (a.kind === 'image') { S.lightbox = { list: [{ name, url: a.url ?? fileUrl(a), mark: { box: el.dataset.box, key: a.key } }], i: 0, from: document.activeElement }; drawLightbox(); return; }
    preview.open({ name, blob: a.blob ?? null, url: a.blob ? null : fileUrl(a), image: false });
  },
  // The marked picture takes the place of the one it was drawn on.
  'zoom-mark': () => {
    const f = S.lightbox?.list[S.lightbox.i];
    if (!f?.mark) return;
    const { box, key } = f.mark;
    const from = S.lightbox.from;
    openMarkup({
      host: $('#lightbox'),
      url: f.url,
      name: f.name,
      done: (blob) => {
        const k = keyOf(box);
        const list = S.atts.get(k) ?? [];
        const at = list.findIndex((x) => x.key === key);
        if (at < 0 || !blob) return;
        K.setAtts(k, list.filter((x) => x.key !== key));
        addFiles(box, [new File([blob], markedName(f.name), { type: 'image/png' })]);
      },
      close: () => { S.lightbox = null; drawLightbox(); from?.focus?.(); },
    });
  },
  outputs: (el) => { S.overlay = { kind: 'outputs', session: el.dataset.session }; render(); },
  'att-remove': (el) => { const key = keyOf(el.dataset.box); K.setAtts(key, (S.atts.get(key) ?? []).filter((a) => a.key !== el.dataset.key)); render(); },
  'reply-cancel': (el) => { K.setReply(keyOf(el.dataset.box), null); render(); $(`#${el.dataset.box}`).focus(); },
  mic: (el) => { if (S.voice) S.voice.stop(); else startVoice(el.dataset.box); },
  mics: (el) => micMenu(el),
  'msg-reply': (el) => { const msg = el.closest('.msg'); msgItems(msg, msg).find((i) => i && i.label === 'Reply to this message')?.run(); },
  'msg-copy': (el) => { copy(wordsOf(el.closest('.msg'))); },
  'msg-pin': (el) => pinMessage(el.dataset.sid, el.closest('.msg')),
  'msg-speak': (el) => readAloud(el.closest('.msg')),
  pins: (el) => { const { sid } = el.dataset; const r = el.getBoundingClientRect(); openMenu(r.left, r.bottom + 4, pins.of(sid).map((p) => ({ icon: 'pin', label: p.title, run: () => jumpToPin(sid, p.id) }))); },
  'inf-copy': (el) => { copy(el.dataset.text); },
  'msg-more': (el) => { const msg = el.closest('.msg'); const r = el.getBoundingClientRect(); openMenu(r.left, r.bottom + 4, msgItems(msg, msg)); },
  zoom: (el) => {
    const all = [...el.closest('.msg').querySelectorAll('.thumb')].map((b) => ({ url: b.dataset.url, name: b.dataset.name }));
    S.lightbox = { list: all, i: Math.max(0, all.findIndex((f) => f.url === el.dataset.url)), from: el };
    drawLightbox();
  },
  'zoom-step': (el) => zoomStep(Number(el.dataset.d)),
  'zoom-close': (el, e) => { if (el.dataset.force != null || e.target === el || e.target.dataset?.ground != null) { const from = S.lightbox?.from; S.lightbox = null; drawLightbox(); from?.focus?.(); } },
  'diff-open': (el) => openDiff(el.dataset.session, { runs: el.dataset.runs ? el.dataset.runs.split(',') : null, file: el.dataset.file ?? null, cwd: S.threads.get(el.dataset.session)?.cwd ?? null }),
  'diff-tab': (el) => { if (S.overlay?.kind === 'diff') { S.overlay.tab = el.dataset.tab; render(); } },
  fold: (el) => { const id = el.dataset.id; if (S.open.has(id)) S.open.delete(id); else S.open.add(id); render(); },
  pill: (el) => say(el.dataset.text),
  archived: () => { S.archivedOpen = !S.archivedOpen; render(); },
  restore: () => { const c = current(); if (c) hoping(H.archiving(c.name, false), 'channel-restore', { channel: c.name }); },
  'edit-channel': async () => {
    const c = current();
    if (!c) return;
    loadPush();
    // What it said when last opened shows at once (and can be edited); what the server says now replaces it, unless
    // it was edited meanwhile.
    const had = described.get(c.id);
    S.overlay = { kind: 'edit-channel', was: c.name, name: c.name, icon: c.icon ?? '', description: had?.description ?? '', loading: !had, ...(had ? { had: had.description, notify: had.notify, notifyWas: had.notify } : {}) };
    render();
    if (had) $('#ec-desc')?.focus();
    const [d, n] = await Promise.all([
      fetch(`/api/describe?channel=${encodeURIComponent(c.name)}`).then((r) => r.json()).catch(() => ({})),
      can('notify') ? fetch(`/api/notify?channel=${encodeURIComponent(c.name)}`).then((r) => r.json()).catch(() => ({})) : {},
    ]);
    if (S.overlay?.kind !== 'edit-channel' || S.overlay.was !== c.name || S.overlay.busy) return;
    const now = { description: (d.text ?? '').trimEnd(), notify: n.text ?? '' };
    if (d.text == null && had) return;
    described.set(c.id, now);
    const desc = $('#ec-desc');
    const note = $('#ec-notify');
    if (had && ((desc && desc.value !== had.description) || (note && note.value !== had.notify))) return;
    S.overlay = { ...S.overlay, loading: false, description: now.description, had: now.description, notify: now.notify, notifyWas: now.notify };
    render();
    if (!had) $('#ec-desc')?.focus();
  },
  resolved: () => { S.resolvedOpen = !S.resolvedOpen; render(); },
  'new-channel': () => { S.overlay = { kind: 'new-channel' }; render(); $('#nc-name')?.focus(); },
  'channel-menu': (el) => { const c = current(); if (c) menuUnder(el, channelItems(c.name, { head: true })); },
  'new-task': () => openNewTask(),
  'new-task-more': () => { const i = $('#addbox input'); const text = i.value.trim(); i.value = ''; addDraft(''); openNewTask({ text: text || null }); },
  'new-task-talk': () => { const i = $('#addbox input'); const text = i.value.trim(); i.value = ''; addDraft(''); openNewTask({ text: text || null, talk: true }); },
  'nt-close': (el, e) => { if (el.dataset.force != null || (e.target === el && S.pressedGround)) closeNewTask(); },
  'nt-went': (el) => { const to = el.dataset.href; closeNewTask(); go(to); },
  pages: () => { S.overlay = S.overlay?.kind === 'pages' ? null : { kind: 'pages' }; render(); if (S.overlay) loadArts(); },
  // A click on the dimmed ground closes a dialog; a drag that began inside it and ended outside doesn't.
  'close-overlay': (el, e) => { if (el.dataset.force != null || (e.target === el && S.pressedGround)) { S.overlay = null; render(); } },
  // The page moves on at once; a refused archive puts the channel back in the list, and says why.
  archive: () => { const c = current(); S.overlay = null; if (!c) return; const h = H.archiving(c.name); h.put(S.data); go({ channel: (everything() ?? openChannels().find((x) => x.name !== c.name))?.name ?? c.name }); hoping(h, 'channel-archive', { channel: c.name }); },
  resolve: (el) => resolveTask(el.dataset.ref),
  approve: async (el) => {
    const { ref, decision } = el.dataset;
    if (told.has(ref) && told.get(ref).key === (S.reads.get(ref)?.key ?? null)) return;
    const p = S.reads.get(ref)?.summary?.prompt;
    const mine = { key: S.reads.get(ref)?.key ?? null, words: p ? answeredWords({ ...p, kind: p.plan ? 'permission' : p.kind }, { decision }) : decision === 'allow' ? 'Allowed' : 'Denied', took: false };
    told.set(ref, mine);
    render();
    const r = await post('task-approve', { ref, decision }, { quiet: true });
    if (told.get(ref) !== mine) return;
    if (r.error) { told.delete(ref); trouble(r.error, { pan: true }); return; }
    mine.took = true;
    render();
  },
  choose: (el) => {
    const ref = el.dataset.ref;
    const qs = questionsOf(S.reads.get(ref)?.summary);
    const p = pickOf(ref);
    p.step = Math.max(0, Math.min(p.step, qs.length - 1));
    const label = el.dataset.label;
    if (qs[p.step].multi) { const had = p.answers[p.step] ?? []; p.answers[p.step] = had.includes(label) ? had.filter((x) => x !== label) : [...had, label]; } else p.answers[p.step] = label;
    S.picks.set(ref, p);
    render();
  },
  answer: async (el) => {
    const ref = el.dataset.ref;
    const qs = questionsOf(S.reads.get(ref)?.summary);
    const p = pickOf(ref);
    p.step = Math.max(0, Math.min(p.step, qs.length - 1));
    if (!p.answers[p.step]?.length) return;
    if (p.step + 1 < qs.length) { p.step++; S.picks.set(ref, p); render(); return; }
    const said = p.answers.map((a) => (Array.isArray(a) ? a.join(', ') : a));
    const words = qs.length > 1 ? said.map((a, i) => `${i + 1}. ${a}`).join('\n') : said[0];
    const mine = { key: S.reads.get(ref)?.key ?? null, words: `You answered: ${said.join(' · ')}`, took: false };
    told.set(ref, mine);
    await tell(ref, words);
    // A refused message is put back in the box: then the question is back too.
    if (told.get(ref) === mine) { if (S.route.task === ref && $('#tsay').value === words) told.delete(ref); else mine.took = true; }
    render();
  },
  'ask-allow': (el) => reply(el.dataset.id, { decision: 'allow' }),
  'ask-always': (el) => reply(el.dataset.id, { decision: 'always' }),
  'ask-plan': (el) => reply(el.dataset.id, { decision: 'allow', mode: el.dataset.mode }),
  'ask-deny': (el) => reply(el.dataset.id, { decision: 'deny', ...(noteOf(el.dataset.id) ? { said: noteOf(el.dataset.id) } : {}) }),
  'ask-note': (el) => { const id = el.dataset.id; askStateOf(id).note = true; render(); document.getElementById(`ty-${id}:note`)?.focus(); },
  'ask-submit': (el) => { const p = askOf(el.dataset.id); if (p) reply(p.id, { decision: 'allow', content: formValues(p, S.typed) }); },
  'ask-pick': (el) => {
    const p = askOf(el.dataset.id);
    if (!p) return;
    const state = askStateOf(p.id);
    const step = Math.min(state.step, p.questions.length - 1);
    const label = el.dataset.label;
    state.skipped[step] = false;
    if (p.questions[step].multi) {
      const had = state.answers[step] ?? [];
      state.answers[step] = had.includes(label) ? had.filter((x) => x !== label) : [...had, label];
    } else {
      // A pick takes the place of words typed for it.
      state.answers[step] = label;
      delete S.typed[`${p.id}:own:${step}`];
      const own = document.getElementById(`ty-${p.id}:own:${step}`);
      if (own) own.value = '';
    }
    render();
  },
  'ask-back': (el) => { const state = askStateOf(el.dataset.id); state.step = Math.max(0, state.step - 1); render(); },
  'ask-skip': async (el) => { const p = askOf(el.dataset.id); if (!p) return; const state = askStateOf(p.id); state.skipped[state.step] = true; await stepOn(p, state); },
  'ask-next': async (el) => { const p = askOf(el.dataset.id); if (!p) return; const state = askStateOf(p.id); if (!answerOf(p, state, S.typed, state.step)) return; state.skipped[state.step] = false; await stepOn(p, state); },
  'task-menu': (el) => menuUnder(el, taskItems(S.route.task, { head: true })),
  'task-rename': (el) => { const t = taskByRef(el.dataset.ref); S.overlay = { kind: 'rename-task', ref: el.dataset.ref, name: t?.name ?? '' }; render(); const i = $('#rt-name'); i?.focus(); i?.select(); },
  // The task shows in the channel it goes to at once; if the move is refused, it is back where it was, and so is the page.
  'task-move': (el) => { const { ref, channel } = el.dataset; const h = H.moving(ref, channel); S.overlay = null; h.put(S.data); go({ channel, pane: 'tasks', task: ref }, { replace: true }); hoping(h, 'task-move', { ref, channel }, { pan: true }); },
  'task-stop': () => { if (S.route.task) post('task-stop', { ref: S.route.task }); },
  stop: () => { const c = current(); if (c) post('chat-stop', { channel: c.name }); },
  'q-now': (el) => { el.disabled = true; post('queue-now', { session: el.dataset.sid, uuid: el.dataset.uuid }).then((ok) => { if (!ok) el.disabled = false; }); },
  'q-edit': (el) => takeBack(el, true),
  'ob-back': (el) => { const e = outbox.take(el.dataset.oid); if (e) { putBack(e, null); syncPending(); render(); } },
  'ob-again': (el) => { outbox.again(el.dataset.oid); syncPending(); render(); },
  'q-remove': (el) => takeBack(el, false),
  'run-bg': (el) => { el.disabled = true; post('run-background', { session: el.dataset.sid, use: el.dataset.use }).then((ok) => { el.disabled = false; if (ok) setTimeout(() => pollWork({ now: true }), 500); }); },
  'mention-pick': (el) => pickMention(el.dataset.box, Number(el.dataset.i)),
};

// A message box: what goes with the message above its words, and under them the buttons to attach, talk and send.
const boxHtml = (box, label, model, stop, stopAct) => `<form class="cmp" data-form="${box}" data-box="${box}"><div id="${box}-pop"></div><div id="${box}-top"></div><div id="${box}-arg"></div><textarea id="${box}" rows="1" aria-label="${label}" enterkeyhint="send"></textarea><div class="cmp-ft"><button type="button" class="ib" data-act="attach" data-box="${box}" aria-label="Attach files or images" title="Attach files or images (or paste, or drop them)">${ic('plus', 17)}</button><button type="button" class="ib" id="${box}-sl" data-act="slash" data-box="${box}" aria-label="Skills and commands" title="Skills and commands (or type / at the start)">${ic('slash', 16)}</button><button type="button" class="mdl ctl" id="${box}-mode" data-act="ctl" data-open="mode" data-box="${box}" aria-haspopup="listbox" title="Permission mode" hidden></button><input type="file" id="${box}-file" data-box="${box}" multiple hidden><span class="vstat" id="${box}-v" hidden><span class="wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><span>Listening</span><span class="vhint"></span></span><span class="sp"></span><button type="button" class="mdl ctl" id="${box}-ctx" data-act="ctl" data-open="context" data-box="${box}" aria-haspopup="listbox" aria-label="Context" hidden></button><button type="button" class="mdl ctl" id="${box}-use" data-act="ctl" data-open="usage" data-box="${box}" aria-haspopup="listbox" aria-label="Usage limits" hidden></button><button type="button" class="mdl" id="${model}" data-act="ctl" data-open="model" data-box="${box}" aria-haspopup="listbox" aria-label="Model and effort" hidden></button><button type="button" class="stopb" id="${stop}" data-act="${stopAct}" hidden><span class="sq"></span>Stop</button><button type="button" class="ib" id="${box}-mic" data-act="mic" data-box="${box}" aria-label="Talk" title="Talk (or hold Space in an empty box)">${ic('mic', 16)}</button><button type="button" class="ib micpick" id="${box}-pick" data-act="mics" data-box="${box}" aria-label="Choose microphone" aria-haspopup="menu">${ic('down', 12)}</button><button class="send" aria-label="Send" title="Send">${ic('up', 16)}</button></div></form>`;

function start() {
  $('#app').innerHTML = `<nav class="side" id="side" aria-label="Channels"></nav>
<main class="main" id="main"><header class="hd" id="hd"></header><div id="conn"></div><div class="feed" id="feed"><div class="col" id="col"></div><div class="col shells" id="shells"></div></div><div class="jump-at"><button class="jump" id="feed-jump" data-act="jump" data-feed="feed" hidden></button></div><div id="above" style="padding:0 24px;display:flex;flex-direction:column"></div>
<div class="cmp-wrap" id="cmp">${boxHtml('say', 'Message', 'model', 'stop', 'stop')}</div></main>
<main class="pgs" id="pgs" aria-label="Pages" hidden><div class="pgs-hd"><span class="ttl">Pages</span><label class="find">${ic('search', 14)}<input id="pg-q" placeholder="Find a page" aria-label="Find a page" autocomplete="off" spellcheck="false"></label></div><div class="pchips" id="pg-chips"></div><div class="pgs-sc"><div class="pg-off" id="pg-off" role="status" hidden></div><div class="pgs-bd" id="pg-bd"></div><div id="pg-none" hidden></div></div></main>
<section class="art" id="art" aria-label="Page" hidden><div class="art-hd" id="art-hd"></div><div class="art-bd" id="art-bd"></div></section>
<aside class="pan" id="pan" aria-label="Tasks" hidden><div id="pan-top"></div><div class="pan-feed" id="tfeed" hidden><div class="col" id="tcol"></div><div class="col shells" id="tshells"></div></div><div class="jump-at"><button class="jump" id="tfeed-jump" data-act="jump" data-feed="tfeed" hidden></button></div><div id="pan-dock"></div><form class="addbox" id="addbox" data-form="add-task" hidden><input name="brief" placeholder="Add a task…" aria-label="Add a task" autocomplete="off"><button type="button" class="ib sm" id="add-talk" data-act="new-task-talk" aria-label="Say the task" title="Say the task" hidden>${ic('mic', 15)}</button><button type="button" class="ib sm" data-act="new-task-more" aria-label="Files, folder, model and mode" title="Files, folder, model and mode">${ic('sliders', 15)}</button></form><div class="cmp-wrap" id="pan-cmp" hidden>${boxHtml('tsay', 'Message this task', 'tmodel', 'tstop', 'task-stop')}</div></aside>
<div id="newtask"></div><div id="over"></div><div id="layer"></div><div id="lightbox"></div><div id="menu"></div><div id="tipl" class="tipl" role="status" hidden></div>`;
  const app = $('#app');
  Object.assign(ACTS, files.acts, preview.acts);
  // Which conversation was last used, for ⌘F.
  for (const ev of ['pointerdown', 'focusin']) app.addEventListener(ev, (e) => { if (e.target.closest?.('.findbar')) return; S.inPan = Boolean(e.target.closest?.('#pan')); }, true);
  app.addEventListener('click', (e) => {
    if (Date.now() - (S.pressedLong ?? 0) < 700) { e.preventDefault(); return; } // the click that ends a long press
    const item = e.target.closest('[data-menu]');
    if (item) { const it = S.menu?.items[Number(item.dataset.menu)]; closeMenu(); it?.run(); return; }
    if (closeMenu() && !e.target.closest('[data-act="msg-more"]')) return;
    // A link to an artifact, wherever it is (its card, the channel's list, a message that names it): the page opens
    // beside the conversation when it can be drawn here, else claude.ai opens in a window beside this one.
    const link = e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey ? e.target.closest('a[href^="https://claude.ai/"]') : null;
    const artId = link ? ARTLINK.exec(link.getAttribute('href'))?.[1] : null;
    if (artId && !link.closest('.art')) {
      const a = artOf(artId);
      const inTask = Boolean(link.closest('#pan')) && S.route.task;
      if (a?.page) { e.preventDefault(); if (S.overlay?.kind === 'outputs') S.overlay = null; go({ pane: inTask ? 'tasks' : null, task: inTask ? S.route.task : null, art: artId }); return; }
      if (a) { markSeen(a); if (S.route.pages) render(); }
      if (sideWindow(link.href)) { e.preventDefault(); if (S.overlay?.kind === 'pages') { S.overlay = null; render(); } return; }
    }
    const down = e.target.closest('a[download]');
    if (down && saveFar(down)) { e.preventDefault(); return; }
    const nav = e.target.closest('[data-nav]');
    if (nav && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) { e.preventDefault(); go(nav.getAttribute('href')); return; }
    const el = e.target.closest('[data-act]');
    if (el && ACTS[el.dataset.act]) { if ((el.tagName === 'BUTTON' && el.type !== 'submit') || el.getAttribute('href') === '#') e.preventDefault(); ACTS[el.dataset.act](el, e); return; }
    if (S.overlay?.kind === 'pages') { S.overlay = null; render(); }
  });
  app.addEventListener('mousedown', (e) => {
    S.pressedGround = Boolean(e.target.classList?.contains('scrim'));
    // A press in the / menu or the model picker leaves the keyboard in the message box.
    if (e.target.closest?.('.pop.slash, .pop.models, [data-act="slash"], [data-act="ctl"]')) e.preventDefault();
    else if (S.mpick) { S.mpick = null; render(); }
  });
  app.addEventListener('focusout', (e) => { if (e.target.matches?.('#say, #tsay, #nsay')) { shutSlash(e.target.id); shutMention(e.target.id); } });
  // Reading back to the end of a chat opened at one message goes back to following it.
  let placing = null;
  $('#feed').addEventListener('scroll', () => {
    if (S.route.m && S.mDone === S.route.m && nearBottom($('#feed')) && Date.now() - (S.mAt ?? 0) > 800) go({ pane: S.route.pane, task: S.route.task, art: S.route.art }, { replace: true });
    wantOlder();
    placing ??= setTimeout(() => { placing = null; keepPlace(); }, 150);
  }, { passive: true });
  let tplacing = null;
  $('#tfeed').addEventListener('scroll', () => {
    wantOlder();
    tplacing ??= setTimeout(() => { tplacing = null; keepPlace(S.route.task ? taskByRef(S.route.task)?.session_id : null, $('#tfeed')); }, 150);
  }, { passive: true });
  // A conversation not held yet is asked for as the pointer goes down on its channel or task, so it is often there by
  // the time the click lands; until it is, its column says it is opening (never the conversation shown before).
  app.addEventListener('pointerdown', (e) => {
    const a = e.target.closest?.('a[data-channel], a.task[data-ref]');
    if (!a) return;
    const t = a.dataset.ref ? taskByRef(a.dataset.ref) : null;
    const sid = a.dataset.channel ? channelNamed(a.dataset.channel)?.chat?.session_id : readable(t) ? t.session_id : null;
    if (sid && !S.threads.has(sid)) loadRun(sid);
  }, { passive: true });
  app.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target.dataset.form;
    if (form === 'say' || form === 'tsay' || form === 'nsay') { askToTell(); submit(form); }
    if (form === 'shell-in') {
      const input = e.target.elements.text;
      const text = input.value;
      input.value = ''; // an answer, hidden or not, doesn't stay in the page
      await post('shell-input', { id: e.target.dataset.id, text });
    }
    if (form === 'add-task') {
      const c = current();
      const inp = e.target.elements.brief;
      const v = inp.value.trim();
      if (!c || !v) return;
      // The box empties at once and the task's row shows "Starting…"; refused, the words are back, with why.
      inp.value = '';
      inp.focus();
      startTask(c.name, { channel: c.name, brief: v }, (error) => { const now = $('#addbox input'); if (now && !now.value) now.value = v; trouble(error); });
    }
    if (form === 'rename-task') { const ref = S.overlay?.ref; const name = e.target.elements.name.value.trim(); S.overlay = null; render(); if (ref && name) renameTask(ref, name); }
    if (form === 'claude-rule') {
      const [scope, list] = e.target.elements.as.value.split(' ');
      const value = e.target.elements.value.value.trim();
      S.overlay = { ...S.overlay, value, as: `${scope} ${list}`, error: null };
      if (await claudeDo('claude-permission', { scope, list, value })) { S.overlay = { ...S.overlay, value: '' }; loadClaude(); }
    }
    if (form === 'cc-find') {
      const q = e.target.elements.q.value.trim();
      S.overlay = { ...S.overlay, q, found: null, finding: Boolean(q), installed: null, error: null };
      render();
      if (!q) return;
      const d = await fetch(`/api/claude?${claudeQuery(S.overlay, { q })}`).then((r) => r.json()).catch(() => ({ error: 'No answer.' }));
      if (S.overlay?.kind !== 'claude' || S.overlay.view !== 'plugins' || S.overlay.q !== q) return;
      S.overlay = { ...S.overlay, finding: false, found: d.found ?? null, error: d.error ?? null };
      render();
      return;
    }
    if (form === 'claude-memory') {
      const o = S.overlay;
      const text = e.target.elements.text.value;
      S.overlay = { ...o, d: { ...o.d, text }, error: null };
      if (await claudeDo('claude-memory', { file: o.d.path, text, was: o.d.text })) { S.overlay = { ...S.overlay, saved: true }; loadClaude({ file: o.d.path }); }
    }
    if (form === 'routine') {
      const f = readRoutine();
      const name = routineSlug(f.name);
      if (f.busy) return;
      if (!name) { S.overlay = { ...S.overlay, form: f, error: 'Give it a name: letters and numbers.' }; render(); drawRoutineForm(); return; }
      S.overlay = { ...S.overlay, form: { ...f, name, busy: true }, error: null };
      render();
      drawRoutineForm();
      const data = { name: f.was ?? name, schedule: scheduleSpec(f.parts), prompt: f.prompt, ...(f.was ? { rename: name } : {}) };
      const ok = await routineDo(f.was ? 'routine-edit' : 'routine-add', data);
      if (S.overlay?.kind !== 'routines') return;
      S.overlay = { ...S.overlay, form: ok ? null : { ...f, name, busy: false } };
      render();
      drawRoutineForm();
    }
    if (form === 'edit-channel') {
      const o = S.overlay;
      const f = e.target.elements;
      const name = f.name.value.trim().toLowerCase();
      const icon = f.icon.value.trim();
      const description = f.description.value.trimEnd();
      const notify = f.notify ? f.notify.value.trim() : null;
      if (o.busy || o.loading) return;
      // The dialog closes at once and the sidebar and header show the new name and icon; what was typed is saved behind.
      // If any of it is refused, the dialog opens again with what was typed and why (what did save stays saved).
      const now = { ...o, name, icon, description, ...(notify == null ? {} : { notify }), busy: false, error: null };
      const c = channelNamed(o.was);
      const change = { ...(icon !== (o.iconWas ?? o.icon ?? '') ? { icon: icon || null } : {}), ...(name && name !== o.was ? { name } : {}) };
      const h = c && Object.keys(change).length ? hopes.add(H.channelSet(c.id, change)) : null;
      S.overlay = null;
      if (h) restate();
      if (change.name) go({ channel: name }, { replace: true }); else render();
      const fail = (error) => {
        if (h) { hopes.drop(h); restate(); }
        if (change.name && S.route.channel === name) go({ channel: o.was }, { replace: true });
        if (!S.overlay) S.overlay = { ...now, error };
        render();
      };
      // The name goes last: the others are filed under the old one.
      if (icon !== (now.iconWas ?? o.icon ?? '')) { const r = await post('channel-icon', { channel: o.was, icon }, { quiet: true }); if (r.error) return fail(r.error); now.iconWas = icon; }
      if (description !== (now.had ?? '')) { const r = await post('channel-describe', { channel: o.was, text: description }, { quiet: true }); if (r.error) return fail(r.error); now.had = description; }
      if (notify != null && notify !== (now.notifyWas ?? '')) { const r = await post('channel-notify', { channel: o.was, text: notify }, { quiet: true }); if (r.error) return fail(r.error); now.notifyWas = notify; }
      if (change.name) {
        const r = await post('channel-rename', { channel: o.was, name }, { quiet: true });
        if (r.error) return fail(r.error);
      }
      if (c) described.set(c.id, { description, notify: notify ?? described.get(c.id)?.notify ?? '' });
      if (h) { hopes.took(h); setTimeout(() => { restate(); render(); }, H.LATE + 50); }
    }
    if (form === 'new-channel') {
      if (S.overlay?.busy) return;
      const name = e.target.elements.name.value.trim().toLowerCase();
      const description = e.target.elements.description.value.trim();
      // The dialog closes and the channel shows at once, "creating…"; refused, the dialog is back with the words and why.
      const from = location.pathname + location.search;
      const h = H.creating(name);
      h.put(S.data);
      go({ channel: name });
      hoping(h, 'channel-create', { name, description }, { fail: (error) => {
        if (S.route.channel === name) go(from, { replace: true });
        if (!S.overlay) { S.overlay = { kind: 'new-channel', name, description, error }; render(); $('#nc-name')?.focus(); } else trouble(error);
      } });
    }
  });
  // On the document: Escape works wherever the keyboard is, and when it is nowhere.
  document.addEventListener('keydown', (e) => {
    // keyCode 229 is Safari's Enter that accepts an IME's suggestion: it is still composing.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && e.target.matches?.('#nsay') && !S.slash && !S.mention) { e.preventDefault(); if (e.metaKey || e.ctrlKey) startNewTask({ stay: true }); else startNewTask(); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && e.target.matches?.('#say, #tsay')) { e.preventDefault(); if (e.metaKey || e.ctrlKey) queueKey(e.target.id); else e.target.form.requestSubmit(); }
    if (e.key === 'Escape' && S.overlay) {
      const opener = S.overlay.kind === 'pages' ? '[data-act="pages"]' : null;
      S.overlay = null;
      render();
      if (opener) $(opener)?.focus();
    }
  });
  app.addEventListener('change', (e) => { if (e.target.dataset?.nt) pickNewTask(e.target.dataset.nt, e.target.value); });
  // "/" first in the quick add box is a skill: it carries on in the dialog, which lists them.
  app.addEventListener('input', (e) => { if (e.target.matches('#addbox input') && e.target.value === '/') { e.target.value = ''; openNewTask({ text: '/' }); } });
  app.addEventListener('input', (e) => { if (e.target.matches('#addbox input')) addDraft(e.target.value); });
  app.addEventListener('input', (e) => {
    if (!e.target.matches('#say, #tsay, #nsay')) return;
    if (e.target.id === 'nsay' && S.nt && (S.nt.error || S.nt.started)) { S.nt = { ...S.nt, error: null, started: null }; drawNewTask(); }
    grow(e.target);
    saveDraft(e.target.id);
    slashInput(e.target.id);
    mentionInput(e.target.id);
    if (S.notes[e.target.id]) note(e.target.id, null);
  });
  app.addEventListener('input', (e) => { if (e.target.id === 'sw-q' && S.layer) { S.layer.q = e.target.value; S.layer.i = 0; lookInside(S.layer.q); drawLayer(); } });
  for (const id of ['feed', 'tfeed']) $(`#${id}`).addEventListener('scroll', () => drawJump(id, id === 'feed' ? 'col' : 'tcol', id === 'feed' ? current()?.id ?? null : S.route.task ?? null), { passive: true });
  for (const ev of ['input', 'change']) app.addEventListener(ev, (e) => { if (e.target.closest?.('form[data-form="routine"]') && e.target.name !== 'prompt' && e.target.name !== 'name') drawRoutineForm(); });
  app.addEventListener('change', (e) => { if (e.target.id === 'cc-file' && S.overlay?.kind === 'claude') { S.overlay = { ...S.overlay, saved: false, error: null }; loadClaude({ file: e.target.value }); } });
  app.addEventListener('change', (e) => { if (e.target.matches('input[type=file][data-box]')) { addFiles(e.target.dataset.box, [...e.target.files]); e.target.value = ''; } });
  app.addEventListener('focusin', (e) => { if (e.target.matches('#say, #tsay')) S.lastBox = e.target.id; });
  const boxFor = (target) => (S.nt ? 'nsay' : target?.matches?.('#say, #tsay') ? target.id : target?.closest?.('#pan') && boxOpen('tsay') ? 'tsay' : boxOpen(S.lastBox) ? S.lastBox : 'say');
  // Paste: files and pictures become attachments, and so does a text too long to read in the box.
  document.addEventListener('paste', (e) => {
    // Pictures and files pasted into the quick add box go with a task: the dialog takes them.
    if (e.target.matches?.('#addbox input') && e.clipboardData?.files?.length) { const files = [...e.clipboardData.files]; const text = e.target.value; e.preventDefault(); e.target.value = ''; openNewTask({ text: text || null }); addFiles('nsay', files); return; }
    const inBox = e.target.matches?.('#say, #tsay, #nsay');
    if (!inBox && e.target.matches?.('input, textarea, [contenteditable]')) return;
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length) { e.preventDefault(); addFiles(boxFor(e.target), files); return; }
    const text = e.clipboardData?.getData('text/plain') ?? '';
    const lines = text.split('\n').length;
    if (inBox && (text.length > 6000 || lines > 80)) { e.preventDefault(); addFiles(e.target.id, [new File([text], 'pasted-text.txt', { type: 'text/plain' })], { label: 'Pasted text', sub: `${lines} line${lines === 1 ? '' : 's'}` }); }
  });
  // Drop: files dragged anywhere over the chat go to its box, over the task panel to the task's.
  const dragBox = (e) => ([...(e.dataTransfer?.types ?? [])].includes('Files') ? (S.nt ? 'nsay' : e.target.closest?.('#addbox') ? 'add' : e.target.closest?.('#pan') && boxOpen('tsay') ? 'tsay' : boxOpen('say') ? 'say' : null) : null);
  // Where there is no message box to take them, the pointer says no, and the browser doesn't open a file in place of the app.
  const filesDragged = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  document.addEventListener('dragover', (e) => {
    if (!filesDragged(e)) return;
    e.preventDefault();
    const box = dragBox(e);
    if (!box) { e.dataTransfer.dropEffect = 'none'; return; }
    if (box === 'add') return;
    if (S.dropBox !== box) { S.dropBox = box; render(); }
  });
  document.addEventListener('dragleave', (e) => { if (S.dropBox && !e.relatedTarget) { S.dropBox = null; render(); } });
  document.addEventListener('drop', (e) => { if (!filesDragged(e)) return; e.preventDefault(); const box = dragBox(e); if (!box) return; S.dropBox = null; const dropped = [...e.dataTransfer.files]; if (box === 'add') { openNewTask(); addFiles('nsay', dropped); return; } addFiles(box, dropped); });
  // A menu for what is under the pointer: by right-click, or by pressing and holding (a finger, or the mouse).
  document.addEventListener('contextmenu', (e) => {
    if (e.shiftKey) return; // the browser's own menu
    const items = menuFor(e.target);
    if (!items) return;
    e.preventDefault();
    if (S.menu && Date.now() - S.menu.at < 400) return; // the long press already opened it
    S.pt = { x: e.clientX, y: e.clientY };
    openMenu(e.clientX, e.clientY, items);
  });
  let press = null;
  const letGo = () => { if (press) { clearTimeout(press.timer); press = null; } };
  document.addEventListener('pointerdown', (e) => {
    S.pt = { x: e.clientX, y: e.clientY };
    letGo();
    if (e.button !== 0 || e.target.closest('button, .acts, [data-menu]')) return;
    if (!e.target.closest('.msg[data-mid], .side a.row[data-channel], a.task[data-ref]')) return;
    const target = e.target;
    press = { x: e.clientX, y: e.clientY, timer: setTimeout(() => {
      press = null;
      const items = menuFor(target);
      if (!items) return;
      S.pressedLong = Date.now();
      openMenu(S.pt.x, S.pt.y, items);
    }, 520) };
  });
  document.addEventListener('pointermove', (e) => { if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 8) letGo(); });
  for (const name of ['pointerup', 'pointercancel', 'dragstart']) document.addEventListener(name, (e) => { if (press) letGo(); else if (name === 'pointerup' && S.pressedLong && Date.now() - S.pressedLong < 5000 && e.pointerType === 'mouse') S.pressedLong = Date.now(); });
  document.addEventListener('scroll', letGo, true);
  for (const name of ['wheel', 'touchmove']) document.addEventListener(name, (e) => { if (!e.target.closest?.('.pop')) closeMenu(); }, { passive: true });
  addEventListener('resize', closeMenu);
  addEventListener('blur', () => { letGo(); if (S.voice?.held) S.voice.stop(); });
  // Icon buttons say what they are when the pointer rests on them.
  app.addEventListener('mouseover', (e) => { const el = e.target.closest?.('[aria-label]:not([title])'); if (el && el.matches('.ib, a.ib, .send')) el.title = el.getAttribute('aria-label'); });
  // Hold Space to talk: in an empty message box, or with the keyboard nowhere. Let go to finish.
  let space = null;
  document.addEventListener('keyup', (e) => {
    if (e.code !== 'Space') return;
    if (space) { clearTimeout(space.timer); space = null; }
    if (S.voice?.held) S.voice.stop();
  });
  const spaceDown = (e) => {
    if (S.voice?.held || space) { e.preventDefault(); return true; }
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || S.overlay || S.menu || S.lightbox || S.voice || !canTalk()) return false;
    const t = e.target;
    const inBox = t.matches?.('#say, #tsay, #nsay');
    if (inBox ? t.value !== '' : t !== document.body && Boolean(t.closest?.('input, textarea, select, button, a, [contenteditable], [role="menuitem"], [role="menuitemradio"]'))) return false;
    const box = inBox ? t.id : boxFor(null);
    if (!boxOpen(box)) return false;
    e.preventDefault();
    space = { timer: setTimeout(() => { space = null; startVoice(box, true); }, 280) };
    return true;
  };
  // ⌘↵ allows or goes on and a number picks, in the form above a message box: never while something is being typed.
  const askKey = (e) => {
    if (e.repeat || e.isComposing || e.altKey || e.shiftKey || S.overlay || S.nt || S.menu || S.layer || S.lightbox) return false;
    const t = e.target;
    const typing = Boolean(t.matches?.('input:not([type=checkbox]), textarea, select, [contenteditable]'));
    const emptyBox = Boolean(t.matches?.('#say, #tsay')) && !t.value;
    const enter = e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (!typing || emptyBox);
    const digit = /^[1-9]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !typing;
    if (!enter && !digit) return false;
    // The task's own when the keyboard is in its panel, else the chat's, else the one on screen.
    const shown = (sel) => { const el = $(sel); return el && !el.closest('[hidden]') ? el : null; };
    const dock = t.closest?.('#pan') ? shown('#pan-dock .dock') : shown('#above .dock') ?? shown('#pan-dock .dock');
    const hit = dock?.querySelector(enter ? '[data-go]' : `[data-pick="${e.key}"]`);
    if (!hit) return false;
    e.preventDefault();
    e.stopImmediatePropagation();
    hit.click();
    return true;
  };
  // A box in such a form: kept as it is typed, and Enter in a one-line one goes on.
  for (const ev of ['input', 'change']) app.addEventListener(ev, (e) => { const key = e.target.dataset?.typed; if (key == null) return; S.typed[key] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; render(); });
  app.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.metaKey || e.ctrlKey || e.isComposing || e.keyCode === 229 || !e.target.matches?.('input[data-enter]')) return;
    e.preventDefault();
    e.target.closest('.dock')?.querySelector('[data-go]')?.click();
  });
  document.addEventListener('keydown', (e) => {
    // The @ list: as the / menu.
    if (S.mention && e.target.id === S.mention.box && !e.isComposing && e.keyCode !== 229 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const m = S.mention;
      const n = m.error ? 0 : m.items?.length ?? 0;
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); S.mentionShut = e.target.value; shutMention(m.box); return; }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') shutMention(m.box);
      else if (n && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); e.stopImmediatePropagation(); m.i = (Math.min(m.i, n - 1) + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; drawSlash(m.box); return; }
      else if (n && ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab')) { e.preventDefault(); e.stopImmediatePropagation(); pickMention(m.box, Math.min(m.i, n - 1)); return; }
    }
    // Tab or → in an empty box takes the suggested next message.
    if ((e.key === 'Tab' || e.key === 'ArrowRight') && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && e.target.matches?.('#say, #tsay') && !e.target.value) {
      const next = suggestionOf(boxSession(e.target.id).info);
      if (next) { e.preventDefault(); e.stopImmediatePropagation(); editAgain(e.target.id, next); return; }
    }
    if (S.mpick && e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); const box = S.mpick.box; S.mpick = null; render(); $(`#${box}`).focus(); return; }
    // The / menu: arrows move, Enter or Tab picks, Escape closes it and leaves what was typed.
    if (S.slash && e.target.id === S.slash.box && !e.isComposing && e.keyCode !== 229 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const box = S.slash.box;
      const m = slashMatches(box);
      const n = m?.data?.how === 'none' ? 0 : m?.list.length ?? 0;
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); S.slashShut = e.target.value; shutSlash(box); return; }
      if (n && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); e.stopImmediatePropagation(); S.slash.i = (Math.min(S.slash.i, n - 1) + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; S.slash.moved = true; drawSlash(box); return; }
      // A name that only turns up in what another command is for isn't that command: Enter sends what was typed.
      if (n && e.key === 'Enter' && !e.shiftKey && !S.slash.moved && m.q && commandRank(m.list[0], m.q.toLowerCase()) === 5) { S.slashShut = e.target.value; shutSlash(box); }
      else if (n && ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab')) { e.preventDefault(); e.stopImmediatePropagation(); pickSlash(box, m.list[Math.min(S.slash.i, n - 1)]); return; }
    }
    if (S.menu) {
      const items = [...document.querySelectorAll('#menu .mi')];
      const at = items.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeMenu(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus(); return; }
      if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); items[e.key === 'Home' ? 0 : items.length - 1]?.focus(); return; }
      if (e.key === 'Tab') { e.preventDefault(); return; }
      // The letter beside a line picks it.
      const lettered = e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey ? S.menu.items.find((i) => i.key === e.key.toUpperCase() && i.run) : null;
      if (lettered) { e.preventDefault(); e.stopImmediatePropagation(); closeMenu(); lettered.run(); return; }
    }
    if (S.lightbox) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); const from = S.lightbox.from; S.lightbox = null; drawLightbox(); from?.focus?.(); return; }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); zoomStep(e.key === 'ArrowLeft' ? -1 : 1); return; }
    }
    if (S.layer) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeLayer(); return; }
      if (S.layer.kind === 'switch') {
        const n = switchRows(S.layer.q).length;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (n) { S.layer.i = (S.layer.i + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; drawLayer(); } return; }
        if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); e.stopImmediatePropagation(); pickPlace(S.layer.i); return; }
      }
      if (e.key === 'Tab') { e.preventDefault(); return; }
    }
    if (S.nt && e.key === 'Escape' && !S.overlay && !S.menu && !S.lightbox && !S.voice) { e.preventDefault(); e.stopImmediatePropagation(); closeNewTask(); return; }
    if (S.nt && cmdKey(e) && ['k', '/', '.'].includes(e.key)) { e.preventDefault(); return; }
    if (!S.overlay && !S.nt && !S.layer && !S.lightbox && !S.menu && moveKey(e)) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    if (askKey(e)) return;
    if (cmdKey(e) && !e.altKey && !e.shiftKey) {
      if (e.key === 'k') { e.preventDefault(); if (S.layer?.kind === 'switch') closeLayer(); else if (!S.overlay && !S.lightbox) openLayer('switch'); return; }
      if (e.key === '/') { e.preventDefault(); if (S.layer?.kind === 'keys') closeLayer(); else if (!S.overlay && !S.lightbox) openLayer('keys'); return; }
      if (e.key === ';' && !S.overlay && !S.layer && !S.lightbox) { e.preventDefault(); if (side.isOpen) side.close(); else openSide(boxFor(e.target)); return; }
      if (e.key === '.' && current() && !S.overlay && !S.layer) { e.preventDefault(); go({ pane: S.route.pane === 'tasks' ? null : 'tasks' }); return; }
    }
    if (e.key === 'Escape' && e.target.matches?.('#say, #tsay') && !S.overlay && !S.menu && !S.voice && !S.lightbox && !$(`#${e.target.id === 'say' ? 'stop' : 'tstop'}`).hidden) { e.preventDefault(); $(`#${e.target.id === 'say' ? 'stop' : 'tstop'}`).click(); return; }
    if (S.voice && e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); S.voice.cancel(); return; }
    if (S.route.pages && !S.nt && !S.overlay && !S.menu && !S.layer && !S.lightbox && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const q = $('#pg-q');
      const typing = e.target === q;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (typing && q.value) { q.value = ''; S.pg.q = ''; render(); } else if (typing) q.blur(); else if (S.route.art) go(pagesHref()); else if (S.pg.q) { q.value = ''; S.pg.q = ''; render(); }
        return;
      }
      if (e.key === 'Enter' && (typing || e.target === document.body) && !e.isComposing) { e.preventDefault(); if (typing) q.blur(); pagesOpen(); return; }
      if ((e.key === 'ArrowDown' && typing) || (/^Arrow/.test(e.key) && !e.target.matches?.('input, textarea'))) { e.preventDefault(); if (typing) q.blur(); pagesMove(e.key); return; }
      if (!typing && (e.key === '/' || (e.key.length === 1 && e.key !== ' ' && e.target === document.body))) { if (e.key === '/') e.preventDefault(); q.focus(); return; }
    }
    // Escape closes the page that is open, when nothing else is in the way and you aren't writing.
    if (e.key === 'Escape' && S.route.art && !S.nt && !S.overlay && !S.menu && !S.layer && !S.lightbox && !e.target.matches?.('textarea, input')) { e.preventDefault(); go({ pane: S.route.pane, task: S.route.task, m: S.route.m }); return; }
    if (e.code === 'Space' && spaceDown(e)) return;
    // Up in an empty box brings back the last thing you said there, to change and send again.
    // ↑ in an empty box brings back the last message sent, and again the one before; ↓ comes forward.
    const recalling = S.recall?.box === e.target.id && e.target.value === S.recall.text;
    if ((e.key === 'ArrowUp' || (e.key === 'ArrowDown' && recalling)) && e.target.matches?.('#say, #tsay') && (!e.target.value || recalling)) {
      const inTask = e.target.id === 'tsay';
      const t = inTask ? taskByRef(S.route.task) : null;
      const th = inTask ? (t?.session_id ? S.threads.get(t.session_id) : null) : (current()?.chat?.session_id ? S.threads.get(current().chat.session_id) : null);
      const mine = (th?.items ?? []).filter((i, idx, all) => (i.t === 'me' && !(inTask && i.id === th.brief)) || (i.t === 'relay' && i.via === 'panel'));
      const words = mine.map((i) => quoted(i.text ?? '').text).filter(Boolean).reverse();
      const n = (recalling ? S.recall.n : -1) + (e.key === 'ArrowUp' ? 1 : -1);
      if (n >= words.length || (n < 0 && !recalling)) return;
      e.preventDefault();
      if (n < 0) { e.target.value = ''; grow(e.target); saveDraft(e.target.id); S.recall = null; return; }
      editAgain(e.target.id, words[n]);
      S.recall = { box: e.target.id, n, text: e.target.value };
      return;
    }
    // Typing with the keyboard nowhere goes to the message box.
    if (e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey && e.target === document.body && !S.overlay && !S.nt && !S.lightbox) { const box = boxFor(null); if (boxOpen(box)) $(`#${box}`).focus(); }
  }, true);
  $('#pg-q').addEventListener('input', (e) => { S.pg.q = e.target.value; S.pg.sel = null; drawPages(); });
  new ResizeObserver(sizePages).observe($('#pg-bd'));
  loadPages();
  setInterval(() => { if (!document.hidden) loadPages(); }, 15_000); // a page some other channel's task published shows up, and marks the sidebar
  addEventListener('popstate', () => { S.route = readRoute(); S.overlay = null; routed(); });
  addEventListener('keydown', () => { S.typedAt = Date.now(); }, true);
  addEventListener('input', () => { S.typedAt = Date.now(); }, true);
  document.addEventListener('visibilitychange', freshen);
  // A network that went and came back (or a computer that slept) can leave the stream dead without saying so: it is
  // opened again at once. Only a page served from another computer needs the network at all.
  const again = () => { S.source?.close(); S.source = null; S.sourceKey = ''; connect(); };
  addEventListener('online', () => { S.noNet = false; again(); outbox.wake(); render(); });
  // Another tab of this browser sent, or settled, a message.
  addEventListener('storage', (e) => { if (e.key === OB.OUTBOX.key) { outbox.seen(); outbox.pump(); } });
  addEventListener('offline', () => { if (!HERE) { S.noNet = true; S.offline = true; render(); } });
  let hiddenAt = null;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (hiddenAt && Date.now() - hiddenAt > 5 * 60_000) again();
    hiddenAt = null;
  });
  startPush({ open: (to) => go(to) });
  S.route = readRoute();
  // The page came with the list and the conversations its address shows: they are drawn before anything is asked.
  let came = null;
  try { came = JSON.parse(document.getElementById('boot')?.textContent || 'null'); } catch { /* it asks instead */ }
  if (came?.state) {
    S.data = takeState(JSON.stringify(came.state));
    S.hash = came.hash ?? '';
    for (const t of came.threads ?? []) { S.threads.set(t.session, t); sawArts(t, false); }
    // A chat that was being read further back opens where it was, not at its end.
    const sid = current()?.chat?.session_id;
    const th = sid ? S.threads.get(sid) : null;
    let at = null;
    try { at = sid && !S.route.m ? JSON.parse(sessionStorage.getItem(`at:${sid}`) ?? 'null') : null; } catch { /* it opens at its end */ }
    if (at?.id && th && (th.items.some((i) => i.id === at.id) || th.more)) {
      S.anchor = { sid, id: at.id, off: Number(at.off) || 0 };
      if (!th.items.some((i) => i.id === at.id)) {
        $('#feed').style.visibility = 'hidden';
        const done = () => { if (S.anchor?.sid === sid) { S.anchor = null; $('#feed').style.visibility = ''; const f = $('#feed'); f.scrollTop = f.scrollHeight; } };
        loadRun(sid, { from: at.id }).then((d) => { if (!d?.items?.some((i) => i.id === at.id)) done(); });
        setTimeout(done, 2500);
      }
    }
  }
  const tsid = S.route.task ? taskByRef(S.route.task)?.session_id : null;
  try { const at = tsid ? JSON.parse(sessionStorage.getItem(`at:${tsid}`) ?? 'null') : null; if (at?.id) S.tanchor = { sid: tsid, id: at.id, off: Number(at.off) || 0 }; } catch { /* it opens at its end */ }
  K.load(); // what went with each message box before the page went: files, a reply
  if (S.data) K.prune(keptAlive);
  // What was on its way when this page last closed carries on; what waited over a day is put back, never sent by itself.
  const old = outbox.start();
  for (const e of old) putBack(e, null);
  if (old.length) trouble(`${old.length === 1 ? 'A message' : `${old.length} messages`} written over a day ago never went, so ${old.length === 1 ? 'it is' : 'they are'} back in the message box, not sent.`);
  syncPending();
  if (S.data) resumeStarts();
  connect();
  routed();
  reopenNt();
  loadUsage();
  setInterval(() => { if (!document.hidden) loadUsage(); }, 120_000);
  setInterval(pollWork, 1000);
  setInterval(() => { for (const el of document.querySelectorAll('[data-since]')) el.textContent = elapsed(el.dataset.since); }, 1000);
  setInterval(() => { settlePending(); render(); }, 5000); // ages move on, and a message that never landed stops waiting
}

start();
