import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPush, encrypt, publicEndpoint, vapidHeader, vapidKeys } from '../bin/web-push.mjs';
import { createWatch } from '../bin/web-push-events.mjs';
import { createApp } from '../bin/web.mjs';
import { whyNot } from '../web/push.js';

const b64 = (buf) => Buffer.from(buf).toString('base64url');
const un = (s) => Buffer.from(s, 'base64url');

// RFC 8291, section 5 and appendix A.
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  privateKey: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  keys: { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

test('a message is encrypted as RFC 8291’s example is', () => {
  assert.equal(b64(encrypt(RFC.plaintext, RFC.keys, { salt: un(RFC.salt), privateKey: RFC.privateKey })), RFC.body);
});

// A browser's side: its keys, and reading what was sent to them.
function browser(endpoint) {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  const hmac = (k, ...d) => createHmac('sha256', k).update(Buffer.concat(d.map((x) => Buffer.from(x)))).digest();
  const read = (body) => {
    const salt = body.subarray(0, 16);
    const theirs = body.subarray(21, 21 + body[20]);
    const ikm = hmac(hmac(auth, ecdh.computeSecret(theirs)), 'WebPush: info\0', ecdh.getPublicKey(), theirs, [1]);
    const prk = hmac(salt, ikm);
    const d = createDecipheriv('aes-128-gcm', hmac(prk, 'Content-Encoding: aes128gcm\0', [1]).subarray(0, 16), hmac(prk, 'Content-Encoding: nonce\0', [1]).subarray(0, 12));
    const sealed = body.subarray(21 + body[20]);
    d.setAuthTag(sealed.subarray(-16));
    const plain = Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
    return JSON.parse(plain.subarray(0, -1).toString('utf8'));
  };
  return { read, subscription: { endpoint, keys: { p256dh: b64(ecdh.getPublicKey()), auth: b64(auth) } } };
}

test('the server says who it is with a signed token for the push service’s own origin', () => {
  const keys = vapidKeys();
  const header = vapidHeader('https://push.example.net/send/abc', keys, { now: 0 });
  const [, jwt, k] = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(header);
  assert.equal(k, keys.publicKey);
  const [head, claims, sig] = jwt.split('.');
  const { d, ...pub } = keys.jwk;
  assert.ok(verify('sha256', Buffer.from(`${head}.${claims}`), { key: createPublicKey({ key: pub, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, un(sig)));
  assert.deepEqual(JSON.parse(un(claims)), { aud: 'https://push.example.net', exp: 43200, sub: 'mailto:channels@example.com' });
});

test('only a push service by a public https name is posted to', () => {
  assert.ok(publicEndpoint('https://fcm.googleapis.com/fcm/send/abc'));
  assert.ok(publicEndpoint('https://web.push.apple.com/abc'));
  for (const bad of ['http://push.example.net/a', 'https://localhost/a', 'https://127.0.0.1/a', 'https://[::1]/a', 'https://router/a', 'https://box.local/a', 'https://u:p@push.example.net/a', 'nonsense']) assert.equal(publicEndpoint(bad), false, bad);
});

const chat = (more = {}) => ({ id: 'ch_1', name: 'storefront', chat: { session_id: 's1' }, tasks: [], routines: [], notify: '', ...more });
const data = (c, more = {}) => ({ channels: [c], ...more });
const task = (more = {}) => ({ id: 'studio/t1', session_id: 't1', name: 'Checkout fix', standing: 'working', ...more });

test('what is news: a finish, a question once, a routine, a task', () => {
  const watch = createWatch();
  const working = { s1: { working: true } };
  const idle = { s1: { working: false } };
  const r = (state, at) => ({ name: 'digest', status: { state, at } });
  assert.deepEqual(watch(data(chat({ tasks: [task()], routines: [r('running', 'a')] }), { hosted: working })), []);
  // The host not answering says nothing.
  assert.deepEqual(watch(data(chat({ tasks: [task()], routines: [r('running', 'a')] }), { hosted: { s1: { down: true } } })), []);
  const done = watch(data(chat({ tasks: [task({ standing: null, said: { kind: 'done', at: 'b', text: 'secret words' } })], routines: [r('running', 'a')] }), { hosted: idle }));
  assert.deepEqual(done.map((e) => [e.category, e.title]), [['replies', '#storefront replied'], ['code', 'Checkout fix finished']]);
  assert.equal(done[1].url, '/c/storefront?pane=tasks&task=studio%2Ft1');
  assert.ok(!JSON.stringify(done).includes('secret words'));
  const asks = watch(data(chat({ tasks: [task({ standing: 'needs' })], routines: [r('failed', 'c')] }), { hosted: idle, chat_prompts: { s1: { id: 'p1', lines: ['rm -rf'] } } }));
  assert.deepEqual(asks.map((e) => [e.category, e.title]), [['routines', 'Routine digest didn’t go through'], ['asks', '#storefront needs you'], ['asks', 'Checkout fix needs you']]);
  assert.ok(!JSON.stringify(asks).includes('rm -rf'));
  // Still asking: not told again, and neither is a prompt that comes and goes for the same wait.
  const same = (prompt) => data(chat({ tasks: [task({ standing: 'needs' })], routines: [r('failed', 'c')] }), { hosted: idle, chat_prompts: { s1: { id: 'p1' }, ...(prompt ? { t1: { id: prompt } } : {}) } });
  assert.deepEqual(watch(same('q1')), []);
  assert.deepEqual(watch(same(null)), []);
  assert.deepEqual(watch(same('q1')), []);
  assert.deepEqual(watch(same('q2')).map((e) => e.title), ['Checkout fix needs you']);
});

test('a channel’s rules hold: only questions and failures when it says so, or in quiet hours', () => {
  for (const notify of ['only when blocked or failed', 'quiet 00:00-23:59']) {
    const watch = createWatch();
    const at = new Date(2026, 0, 1, 12);
    watch(data(chat({ notify, tasks: [task(), task({ id: 'studio/t2', session_id: 't2', name: 'Two' })] }), { hosted: { s1: { working: true } } }), at);
    const out = watch(data(chat({ notify, tasks: [task({ said: { kind: 'done', at: 'b' } }), task({ id: 'studio/t2', session_id: 't2', name: 'Two', said: { kind: 'failed', at: 'b' } })] }), { hosted: { s1: { working: false } } }), at);
    assert.deepEqual(out.map((e) => e.title), ['Two failed'], notify);
  }
});

function fakeService() {
  const got = [];
  let status = 201;
  const fetch = async (url, o) => { got.push({ url, ...o }); return { status }; };
  return { got, fetch, answer: (s) => { status = s; } };
}

test('sent while no page is looked at, by what each browser asked for; a dead subscription is dropped', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'push-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const service = fakeService();
  let now = 1000;
  const push = createPush({ dir, fetch: service.fetch, now: () => now });
  const b = browser('https://push.example.net/a');
  push.subscribe({ subscription: b.subscription, categories: { replies: false } });
  assert.equal(statSync(join(dir, 'push.json')).mode & 0o777, 0o600);
  assert.equal(push.status(b.subscription.endpoint).categories.replies, false);
  let n = 0;
  const step = () => push.look(data(chat({ tasks: [task({ said: { kind: 'done', at: `${n++}` } })] }), { hosted: { s1: { working: n % 2 === 1 } } }));
  await step();
  push.presence('page1', true);
  await step();
  assert.equal(service.got.length, 0, 'a page is in view');
  push.presence('page1', false);
  await step();
  assert.equal(service.got.length, 1, 'the task, not the reply it turned off');
  const [sent] = service.got;
  assert.equal(sent.headers['content-encoding'], 'aes128gcm');
  assert.match(sent.headers.authorization, /^vapid t=/);
  assert.deepEqual(b.read(sent.body), { title: 'Checkout fix finished', body: '#storefront', tag: 'task:studio/t1', url: '/c/storefront?pane=tasks&task=studio%2Ft1' });
  // A page that stopped saying it is looked at (its computer slept) doesn't hold messages back for good.
  push.presence('page1', true);
  now += 61_000;
  service.answer(410);
  await step();
  assert.equal(service.got.length, 2);
  assert.equal(push.watching(), false);
  assert.equal(JSON.parse(readFileSync(join(dir, 'push.json'), 'utf8')).subscriptions.length, 0);
});

test('the server takes a subscription, sends a test through it, and forgets it', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'push-web-'));
  const root = join(home, 'web');
  mkdirSync(root);
  writeFileSync(join(root, 'index.html'), '<!doctype html><head></head><title>Channels</title>');
  writeFileSync(join(root, 'app.js'), 'export {}');
  writeFileSync(join(root, 'sw.js'), '// worker');
  const service = fakeService();
  const port = await new Promise((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => done(p)); }); });
  const run = async () => ({ code: 0, out: '{"machine":"studio","channels":[]}\n', err: '' });
  const app = createApp({ run, home, root, port, dir: join(home, 'store'), pushing: { fetch: service.fetch } });
  await new Promise((done) => app.listen(port, '127.0.0.1', done));
  t.after(() => { app.close(); app.closeAllConnections?.(); rmSync(home, { recursive: true, force: true }); });
  const at = `http://127.0.0.1:${port}`;
  const post = async (path, body, origin = at) => { const r = await fetch(`${at}/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body) }); return { code: r.status, ...(await r.json()) }; };
  const { key } = await (await fetch(`${at}/api/push`)).json();
  assert.equal(un(key).length, 65);
  const b = browser('https://push.example.net/b');
  assert.equal((await post('push-subscribe', { subscription: b.subscription }, 'https://elsewhere.example.net')).code, 403);
  assert.equal((await post('push-subscribe', { subscription: { ...b.subscription, endpoint: 'https://127.0.0.1/x' } })).code, 400);
  assert.equal((await post('push-subscribe', { subscription: b.subscription })).on, true);
  assert.equal((await post('push-status', { endpoint: b.subscription.endpoint })).on, true);
  assert.equal((await post('push-presence', { page: 'p', visible: true })).code, 200);
  assert.equal((await post('push-test', { endpoint: b.subscription.endpoint })).code, 200);
  assert.equal(b.read(service.got[0].body).body, 'Notifications reach this browser.');
  assert.equal((await post('push-unsubscribe', { endpoint: b.subscription.endpoint })).on, false);
  assert.equal((await post('push-test', { endpoint: b.subscription.endpoint })).code, 502);
  // The worker is served for itself, never loaded by the page, and caches nothing.
  assert.ok(!(await (await fetch(`${at}/`)).text()).includes('sw.js'));
  assert.equal((await fetch(`${at}/sw.js`)).headers.get('cache-control'), 'no-cache');
  assert.ok(!/addEventListener\('fetch'|caches\./.test(readFileSync(new URL('../web/sw.js', import.meta.url), 'utf8')));
});

test('where push can’t work, the settings say why', () => {
  const nav = { serviceWorker: {}, userAgent: 'Chrome' };
  const ok = { isSecureContext: true, navigator: nav, PushManager: {}, Notification: { permission: 'default' } };
  assert.equal(whyNot(ok), '');
  assert.match(whyNot({ ...ok, isSecureContext: false }), /secure address/);
  assert.match(whyNot({ ...ok, Notification: { permission: 'denied' } }), /blocks notifications/);
  assert.match(whyNot({ ...ok, PushManager: undefined }), /can’t receive/);
  assert.match(whyNot({ ...ok, PushManager: undefined, navigator: { userAgent: 'Version/18 Safari/605' } }), /add Channels to the Dock/);
});
