// Notifications with the app closed (Web Push), on the page's side: whether this browser can, turning it on and
// off with what it is told about, the lines in Channel settings, and telling the server while the page is looked at.
import { esc } from './text.js';

export const KINDS = [
  ['replies', 'Finished responses', 'A chat finishes its turn.'],
  ['asks', 'Questions and permissions', 'A chat or a task waits for your answer.'],
  ['routines', 'Scheduled tasks', 'A routine runs, or doesn’t go through.'],
  ['code', 'Code updates', 'A task finishes or fails.'],
];

export const push = { state: 'checking', why: '', note: '', categories: Object.fromEntries(KINDS.map(([k]) => [k, true])), busy: false };

// Why push can't work in this browser, in a line, or '' when it can.
export function whyNot(w = globalThis) {
  if (!w.isSecureContext) return 'Notifications with the app closed need a secure address: open Channels at localhost or at its https address.';
  const nav = w.navigator ?? {};
  if (!nav.serviceWorker || !w.PushManager || !w.Notification) {
    const safari = /Safari/.test(nav.userAgent ?? '') && !/Chrome|Chromium|Edg/.test(nav.userAgent ?? '');
    return safari ? 'Safari only does this for an installed app: add Channels to the Dock (File, Add to Dock), then turn it on there.' : 'This browser can’t receive notifications with the app closed.';
  }
  if (w.Notification.permission === 'denied') return 'This browser blocks notifications from this address. Allow them in its site settings, then open this again.';
  return '';
}

const call = async (path, body) => {
  const r = await fetch(`/api/${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) throw new Error(d.error || 'The server didn’t take it.');
  return d;
};
const subscription = async () => (await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription()) ?? null;
const keyBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const save = (sub) => call('push-subscribe', { subscription: sub.toJSON(), categories: push.categories });
// Set while this browser is subscribed: the server then tells it of what happens while the page is hidden.
export const pushOn = () => { try { return localStorage.getItem('push') === 'on'; } catch { return false; } };
const remember = (on) => { try { localStorage.setItem('push', on ? 'on' : 'off'); } catch { /* asked again next time */ } };
const set = (more) => { Object.assign(push, more); drawPush(); };

async function run(what) {
  if (push.busy) return;
  set({ busy: true, note: '' });
  try { await what(); } catch (err) { set({ note: err.message || 'That didn’t work.' }); }
  set({ busy: false });
}

export async function loadPush() {
  const why = whyNot();
  if (why) { remember(false); set({ state: 'cant', why }); return; }
  try {
    const sub = await subscription();
    const s = sub ? await call('push-status', { endpoint: sub.endpoint }) : (await call('push'), { on: false });
    remember(s.on);
    set({ state: s.on ? 'on' : 'off', categories: s.categories ?? push.categories, note: '' });
  } catch (err) { set({ state: 'cant', why: err.message }); }
}

const toggle = () => run(async () => {
  if (push.state === 'on') {
    const sub = await subscription();
    if (sub) { await call('push-unsubscribe', { endpoint: sub.endpoint }); await sub.unsubscribe(); }
    remember(false);
    set({ state: 'off' });
    return;
  }
  // The browser's own steps (its question, then its push service) can take a while.
  set({ note: 'Turning on: allow notifications if the browser asks…' });
  const within = (p) => Promise.race([p, new Promise((_, fail) => { setTimeout(() => fail(new Error('The browser’s push service didn’t answer, so notifications stay off. Try again.')), 60_000); })]);
  if ((await Notification.requestPermission()) !== 'granted') {
    const why = whyNot();
    set(why ? { state: 'cant', why } : { note: 'The browser wasn’t allowed to show notifications, so they stay off.' });
    return;
  }
  const { key } = await call('push');
  await navigator.serviceWorker.register('/sw.js');
  const reg = await within(navigator.serviceWorker.ready);
  // One made for another server's key (a store started over) can't be used.
  await (await reg.pushManager.getSubscription())?.unsubscribe();
  const sub = await within(reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }));
  await save(sub);
  remember(true);
  set({ state: 'on', note: '' });
});

const pick = (kind) => run(async () => {
  const sub = await subscription();
  if (!sub) { remember(false); set({ state: 'off' }); return; }
  const had = push.categories;
  set({ categories: { ...had, [kind]: !had[kind] } });
  try { await save(sub); } catch (err) { set({ categories: had }); throw err; }
});

const test = () => run(async () => {
  const sub = await subscription();
  await call('push-test', { endpoint: sub?.endpoint ?? '' });
  set({ note: 'Sent. If nothing shows, check this computer’s notification settings for the browser.' });
});

export const pushActs = { 'push-toggle': toggle, 'push-kind': (el) => pick(el.dataset.kind), 'push-test': test };

const row = (act, on, label, help, more = '') => `<div style="display:flex;align-items:center;gap:12px"><span style="flex:1;display:flex;flex-direction:column"><span style="font-size:var(--fs-13)">${label}</span><span class="help">${help}</span></span><button type="button" class="sw${on ? ' on' : ''}" role="switch" aria-checked="${on}" aria-label="${label}" data-act="${act}" ${more}></button></div>`;

export function pushHtml() {
  const head = '<div class="fld" style="gap:10px"><span style="font-size:var(--fs-13);font-weight:500">Notifications on this device</span>';
  if (push.state === 'checking') return `${head}<span class="help">Looking…</span></div>`;
  if (push.state === 'cant') return `${head}<span class="help">${esc(push.why)}</span></div>`;
  const on = push.state === 'on';
  const kinds = on ? `${KINDS.map(([k, label, help]) => row('push-kind', push.categories[k], label, help, `data-kind="${k}"`)).join('')}<div><button type="button" class="btn" data-act="push-test">Send a test</button></div>` : '';
  return `${head}${row('push-toggle', on, 'Notify when Channels is closed', 'For every channel, while no Channels page is in view. Each channel’s rules above apply.')}${kinds}${push.note ? `<span class="help" role="status">${esc(push.note)}</span>` : ''}</div>`;
}

// The lines go into their place in Channel settings by themselves, so what is typed in the dialog stays as it is.
export function drawPush() {
  const el = globalThis.document?.getElementById('ec-push');
  if (!el) return;
  const html = pushHtml();
  if (el.html === html) return;
  const had = el.contains(document.activeElement) ? document.activeElement.dataset : null;
  el.html = html;
  el.innerHTML = html;
  if (had) el.querySelector(`[data-act="${had.act}"]${had.kind ? `[data-kind="${had.kind}"]` : ''}`)?.focus({ preventScroll: true });
}

// `open` takes the app to an address of its own (a notification was pressed).
export function startPush({ open }) {
  const page = Math.random().toString(36).slice(2);
  const say = (is) => fetch('/api/push-presence', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ page, visible: is }), keepalive: true }).catch(() => {});
  const now = () => say(document.visibilityState === 'visible');
  document.addEventListener('visibilitychange', now);
  addEventListener('pagehide', () => say(false));
  addEventListener('pageshow', now);
  setInterval(() => { if (document.visibilityState === 'visible') say(true); }, 20_000);
  now();
  navigator.serviceWorker?.addEventListener('message', (e) => { if (typeof e.data?.open === 'string') open(e.data.open); });
  navigator.serviceWorker?.startMessages?.();
}
