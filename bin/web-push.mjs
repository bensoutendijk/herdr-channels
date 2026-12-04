// Web Push for the web app: what lets a browser be told something while no page of it is open. The server keeps one
// VAPID key pair and the browsers that asked (push.json in the store, readable by its owner only), encrypts each
// message to the browser it goes to (RFC 8291, so the push service in between reads none of it), and sends it
// while no page is being looked at. What is worth a message is bin/web-push-events.mjs; node's own crypto only.
import { createCipheriv, createECDH, createHmac, createPrivateKey, randomBytes, sign } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { CATEGORIES, createWatch } from './web-push-events.mjs';

export const PUSH = { max: 20, ttl: 24 * 60 * 60, seenMs: 60_000, sendMs: 10_000, jwtS: 12 * 60 * 60, title: 80, body: 120 };

const b64 = (buf) => Buffer.from(buf).toString('base64url');
const un = (s) => Buffer.from(`${s}`, 'base64url');
const hmac = (key, ...data) => createHmac('sha256', key).update(Buffer.concat(data.map((d) => Buffer.from(d)))).digest();

// One message as the browser's push service takes it (Content-Encoding: aes128gcm, one record). `keys` are the
// subscription's own; `salt` and `privateKey` (the sender's one-time key) are given by tests only.
export function encrypt(plaintext, keys, { salt = randomBytes(16), privateKey = null } = {}) {
  const theirs = un(keys.p256dh);
  const auth = un(keys.auth);
  const mine = createECDH('prime256v1');
  if (privateKey) mine.setPrivateKey(un(privateKey)); else mine.generateKeys();
  const ours = mine.getPublicKey();
  const ikm = hmac(hmac(auth, mine.computeSecret(theirs)), 'WebPush: info\0', theirs, ours, [1]);
  const prk = hmac(salt, ikm);
  const key = hmac(prk, 'Content-Encoding: aes128gcm\0', [1]).subarray(0, 16);
  const nonce = hmac(prk, 'Content-Encoding: nonce\0', [1]).subarray(0, 12);
  const cipher = createCipheriv('aes-128-gcm', key, nonce);
  const sealed = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(plaintext), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const head = Buffer.alloc(21);
  Buffer.from(salt).copy(head, 0);
  head.writeUInt32BE(4096, 16);
  head.writeUInt8(ours.length, 20);
  return Buffer.concat([head, ours, sealed]);
}

export function vapidKeys() {
  const pair = createECDH('prime256v1');
  pair.generateKeys();
  const pub = pair.getPublicKey();
  const d = Buffer.alloc(32);
  const own = pair.getPrivateKey();
  own.copy(d, 32 - own.length);
  return { publicKey: b64(pub), jwk: { kty: 'EC', crv: 'P-256', x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33)), d: b64(d) } };
}

// The Authorization header that says which server a message is from (RFC 8292).
export function vapidHeader(endpoint, keys, { sub = 'mailto:channels@example.com', now = Date.now() } = {}) {
  const part = (o) => b64(JSON.stringify(o));
  const signed = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + PUSH.jwtS, sub })}`;
  const signature = sign('sha256', Buffer.from(signed), { key: createPrivateKey({ key: keys.jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${signed}.${b64(signature)}, k=${keys.publicKey}`;
}

// A push service's address: https, by a public name. The page hands it over and this server posts to it.
export function publicEndpoint(endpoint) {
  let u;
  try { u = new URL(endpoint); } catch { return false; }
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return u.protocol === 'https:' && !u.username && !isIP(host) && host.includes('.') && !/(^|\.)(localhost|local|internal)\.?$/.test(host) && `${endpoint}`.length <= 2000;
}

const picked = (given) => Object.fromEntries(CATEGORIES.map((c) => [c, given?.[c] !== false]));

// `dir` is the store's folder; `fetch`, `endpointOk` and `now` are a test's.
export function createPush({ dir, log = () => {}, fetch: post = globalThis.fetch, endpointOk = publicEndpoint, now = () => Date.now() }) {
  const file = join(dir, 'push.json');
  let state = null;
  const load = () => {
    if (state) return state;
    let had = null;
    try { had = JSON.parse(readFileSync(file, 'utf8')); } catch (err) { if (err.code !== 'ENOENT') log(`push.json: ${err.message}`); }
    state = { vapid: had?.vapid ?? null, subscriptions: Array.isArray(had?.subscriptions) ? had.subscriptions : [] };
    return state;
  };
  const save = () => {
    mkdirSync(dir, { recursive: true });
    const part = `${file}.${process.pid}.part`;
    writeFileSync(part, `${JSON.stringify(state)}\n`, { mode: 0o600 });
    chmodSync(part, 0o600);
    renameSync(part, file);
  };
  const keys = () => { const s = load(); if (!s.vapid) { s.vapid = vapidKeys(); save(); } return s.vapid; };
  const find = (endpoint) => load().subscriptions.find((s) => s.endpoint === endpoint) ?? null;
  const drop = (endpoint) => { const s = load(); const had = s.subscriptions.length; s.subscriptions = s.subscriptions.filter((x) => x.endpoint !== endpoint); if (s.subscriptions.length !== had) save(); };

  async function sendTo(sub, message, urgency = 'normal') {
    const body = JSON.stringify({ title: `${message.title}`.slice(0, PUSH.title), body: `${message.body ?? ''}`.slice(0, PUSH.body), tag: message.tag, url: message.url ?? '/' });
    try {
      const r = await post(sub.endpoint, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(PUSH.sendMs),
        headers: { authorization: vapidHeader(sub.endpoint, keys(), { sub: sub.from, now: now() }), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: `${PUSH.ttl}`, urgency },
        body: encrypt(body, sub.keys),
      });
      // The browser unsubscribed, or the service forgot it: it is not asked again.
      if (r.status === 404 || r.status === 410) { drop(sub.endpoint); return { error: 'This browser’s subscription has ended. Turn notifications off and on again.' }; }
      if (r.status >= 300) { const why = `The push service answered ${r.status}.`; log(`push: ${why}`); return { error: why }; }
      return { ok: true };
    } catch (err) { log(`push: ${err.message}`); return { error: 'The push service couldn’t be reached.' }; }
  }

  const watch = createWatch();
  const seen = new Map(); // a page → until when it counts as looked at
  const visible = () => { for (const [id, until] of seen) if (until <= now()) seen.delete(id); return seen.size > 0; };
  return {
    publicKey: () => keys().publicKey,
    watching: () => load().subscriptions.length > 0,
    // A page says whether it is being looked at, and says so again while it is.
    presence(page, is) { const id = `${page ?? ''}`.slice(0, 64); if (!is) seen.delete(id); else if (seen.size < 100) seen.set(id, now() + PUSH.seenMs); },
    visible,
    status(endpoint) { const s = find(endpoint); return s ? { on: true, categories: picked(s.categories) } : { on: false, categories: picked() }; },
    subscribe({ subscription, categories }, { from = null } = {}) {
      const { endpoint, keys: k } = subscription ?? {};
      if (!endpointOk(endpoint)) throw new Error('That isn’t a push service’s address.');
      if (un(k?.p256dh ?? '').length !== 65 || un(k?.auth ?? '').length !== 16) throw new Error('That subscription has no keys to encrypt to.');
      keys();
      const s = load();
      s.subscriptions = [...s.subscriptions.filter((x) => x.endpoint !== endpoint), { endpoint, keys: { p256dh: k.p256dh, auth: k.auth }, categories: picked(categories), ...(from ? { from } : {}), added_at: new Date(now()).toISOString() }].slice(-PUSH.max);
      save();
      return { on: true, categories: picked(categories) };
    },
    unsubscribe(endpoint) { drop(endpoint); return { on: false }; },
    async test(endpoint) {
      const s = find(endpoint);
      return s ? sendTo(s, { title: 'Channels', body: 'Notifications reach this browser.', tag: 'test' }, 'high') : { error: 'This browser isn’t subscribed.' };
    },
    // The list as just read. What is news since the last one goes out, unless a page is being looked at.
    async look(data) {
      const events = watch(data, new Date(now()));
      if (!events.length || visible()) return;
      await Promise.all(load().subscriptions.flatMap((s) => events.filter((e) => picked(s.categories)[e.category]).slice(0, 5).map((e) => sendTo(s, e, e.category === 'asks' ? 'high' : 'normal'))));
    },
  };
}
