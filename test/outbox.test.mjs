// A message sent from the web page arrives once, whatever interrupts it: the page's outbox (web/outbox.js), the web
// server's ledger of ids (bin/web-sent.mjs), and the session host's memory of the uuids it took (bin/host/host.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as OB from '../web/outbox.js';
import { MAYBE, createSentLedger, sentId } from '../bin/web-sent.mjs';

const T0 = 1_000_000;
const msg = (id, key = 'ch_1', extra = {}) => ({ id: `${id}-0000-aaaa`, kind: 'chat', key, path: 'chat-send', data: { channel: 'demo', text: id }, text: id, ...extra });
const memStore = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, `${v}`), removeItem: (k) => m.delete(k), m }; };

test('what an answer means: taken, no answer (tried again), maybe sent, or refused', () => {
  assert.equal(OB.outcome({ status: 200, body: { ok: true } }), 'accepted');
  for (const status of [0, 408, 502, 503, 504]) assert.equal(OB.outcome({ status }), 'retry', `status ${status}`);
  assert.equal(OB.outcome({ status: 409, body: { maybe: true, error: MAYBE } }), 'maybe');
  assert.equal(OB.outcome({ status: 409, body: { error: 'That was already answered.' } }), 'refused');
  assert.equal(OB.outcome({ status: 422, body: { error: 'No.' } }), 'refused');
  assert.equal(OB.outcome({ status: 400 }), 'refused');
});

test('an entry moves from new to sending to waiting (with backoff) to taken; a refusal takes it out', () => {
  let l = OB.add([], msg('a'), T0);
  assert.equal(l[0].state, 'new');
  l = OB.begin(l, l[0].id, 'tab1', T0);
  assert.deepEqual([l[0].state, l[0].lease], ['sending', { tab: 'tab1', until: T0 + OB.OUTBOX.leaseMs }]);
  l = OB.settle(l, l[0].id, 'retry', { now: T0, why: 'The host is restarting.' });
  assert.deepEqual([l[0].state, l[0].tries, l[0].next, l[0].why], ['waiting', 1, T0 + OB.OUTBOX.firstMs, 'The host is restarting.']);
  l = OB.settle(l, l[0].id, 'retry', { now: T0 });
  assert.equal(l[0].next, T0 + 2 * OB.OUTBOX.firstMs, 'twice as long');
  assert.equal(OB.backoff(50), OB.OUTBOX.maxMs, 'never longer than the cap');
  l = OB.settle(l, l[0].id, 'accepted', { now: T0 + 9 });
  assert.deepEqual([l[0].state, l[0].acceptedAt], ['accepted', T0 + 9]);
  assert.deepEqual(OB.settle(OB.add([], msg('b')), 'b-0000-aaaa', 'refused'), []);
  const m = OB.settle(OB.add([], msg('c')), 'c-0000-aaaa', 'maybe', { why: MAYBE });
  assert.equal(m[0].state, 'maybe');
  const again = OB.again(m, 'c-0000-aaaa', T0);
  assert.notEqual(again[0].id, 'c-0000-aaaa', 'sent again on purpose under a new id');
  assert.equal(again[0].state, 'new');
});

test('one conversation’s messages go in the order written; others don’t wait on it', () => {
  let l = [msg('a'), msg('b'), msg('c', 'ch_2')].reduce((x, e) => OB.add(x, e, T0), []);
  assert.deepEqual(OB.due(l, { now: T0, tab: 't' }).map((e) => e.text), ['a', 'c']);
  l = OB.settle(OB.begin(l, 'a-0000-aaaa', 't', T0), 'a-0000-aaaa', 'retry', { now: T0 });
  assert.deepEqual(OB.due(l, { now: T0, tab: 't' }).map((e) => e.text), ['c'], 'b waits behind a, which waits for its next try');
  assert.deepEqual(OB.due(l, { now: T0 + OB.OUTBOX.firstMs, tab: 't' }).map((e) => e.text), ['a', 'c']);
  l = OB.settle(l, 'a-0000-aaaa', 'accepted', { now: T0 });
  assert.deepEqual(OB.due(l, { now: T0, tab: 't' }).map((e) => e.text), ['b', 'c'], 'a taken: b goes');
  // Maybe sent: what comes after it waits for the person.
  const m = OB.settle(OB.add(OB.add([], msg('x')), msg('y')), 'x-0000-aaaa', 'maybe');
  assert.deepEqual(OB.due(m, { now: T0, tab: 't' }), []);
  // In flight in this tab: not sent again meanwhile.
  assert.deepEqual(OB.due(OB.add([], msg('z')), { now: T0, tab: 't', busy: new Set(['z-0000-aaaa']) }), []);
});

test('two tabs: one being sent by another tab is left to it, until that tab is gone a while', () => {
  const l = OB.begin(OB.add([], msg('a'), T0), 'a-0000-aaaa', 'other', T0);
  assert.deepEqual(OB.due(l, { now: T0 + 1000, tab: 'me' }), []);
  assert.equal(OB.due(l, { now: T0 + OB.OUTBOX.leaseMs, tab: 'me' }).length, 1, 'its lease ran out');
  assert.equal(OB.due(l, { now: T0 + 1000, tab: 'other' }).length, 1, 'the same tab after a reload sends it again at once');
});

test('found at load: a day old and never sent is put back, not sent; taken ones are pruned after a while', () => {
  const day = OB.OUTBOX.staleMs;
  let l = OB.add(OB.add([], msg('old'), T0), msg('new'), T0 + day);
  assert.deepEqual(OB.stale(l, T0 + day + 1).map((e) => e.text), ['old']);
  l = OB.settle(l, 'new-0000-aaaa', 'accepted', { now: T0 + day });
  assert.equal(OB.stale(l, T0 + 3 * day).length, 1, 'a taken one is never put back');
  assert.deepEqual(OB.prune(l, T0 + day + OB.OUTBOX.keepMs).map((e) => e.text), ['old'], 'taken, and long since');
  const many = Array.from({ length: OB.OUTBOX.max + 20 }, (_, i) => OB.settle(OB.add([], msg(`m${String(i).padStart(3, '0')}`), T0), `m${String(i).padStart(3, '0')}-0000-aaaa`, 'accepted', { now: T0 })[0]);
  assert.equal(OB.prune([...many, ...OB.add([], msg('keep'))], T0).length, OB.OUTBOX.max);
  assert.ok(OB.prune([...many, ...OB.add([], msg('keep'))], T0).some((e) => e.text === 'keep'), 'never one not sent yet');
});

test('what is drawn: the chat’s messages, the line under one that waits, and nothing for a held one once taken', () => {
  let l = [msg('a'), msg('b', 'ch_1', { later: true }), msg('c', 'r/1', { kind: 'task', path: 'task-send' })].reduce((x, e) => OB.add(x, e, T0), []);
  l = OB.settle(l, 'b-0000-aaaa', 'accepted', { now: T0 });
  const s = OB.shown(l);
  assert.deepEqual([...s.keys()], ['ch_1', 'r/1']);
  assert.deepEqual(s.get('ch_1').map((e) => e.text), ['a']);
  const waiting = OB.settle(l, 'a-0000-aaaa', 'retry', { now: T0 })[0];
  assert.match(OB.capHtml(waiting, { box: 'say', where: 'studio' }), /Not sent yet: Channels on studio didn’t answer · trying again · <button[^>]*data-act="ob-back"[^>]*>Take back/);
  assert.equal(OB.going(waiting), false, 'not drawn as working');
  assert.equal(OB.capHtml(l[0], { box: 'say', where: 'studio' }), null, 'on its way as usual: the usual line');
  const maybe = OB.settle(l, 'a-0000-aaaa', 'maybe', { why: MAYBE })[0];
  assert.match(OB.capHtml(maybe, { box: 'say', where: 'studio' }), /may already have been sent.*ob-again.*Send again.*ob-back/);
  assert.deepEqual(OB.parse('nonsense'), []);
  assert.deepEqual(OB.parse(JSON.stringify([{ id: 'x' }, ...l])).length, 3, 'what isn’t an entry is left out');
});

test('the outbox: kept before it is sent, sent once, tried again by itself, and a refusal hands it back', async () => {
  const storage = memStore();
  let now = T0;
  const timers = [];
  const answers = [];
  const sent = [];
  const told = [];
  const send = async (path, data) => { sent.push(data.id); return answers.shift() ?? { status: 200, body: { ok: true } }; };
  const make = (tab) => OB.createOutbox({ storage, tab, send, done: (e, how) => told.push([e.text, how]), now: () => now, timer: (f, ms) => timers.push({ f, at: now + ms }) });
  const ob = make('t1');
  answers.push({ status: 0 });
  ob.add(msg('a'));
  assert.equal(OB.parse(storage.getItem(OB.OUTBOX.key))[0].state, 'sending', 'on disk before the answer');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(told, [['a', 'retry']]);
  assert.equal(ob.list()[0].state, 'waiting');
  // A reload: another outbox over the same storage, the same tab.
  const again = make('t1');
  assert.deepEqual(again.start(), []);
  await new Promise((r) => setImmediate(r));
  assert.equal(sent.length, 1, 'not before its next try');
  now += OB.OUTBOX.firstMs;
  timers.at(-1).f();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent, ['a-0000-aaaa', 'a-0000-aaaa'], 'the same id each time');
  assert.equal(again.list()[0].state, 'accepted');
  answers.push({ status: 422, body: { error: 'That would end the session.' } });
  again.add(msg('b'));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(told.at(-1), ['b', 'refused']);
  assert.deepEqual(again.list().map((e) => e.text), ['a']);
  // Taken back while it waits: gone from the outbox, not sent.
  answers.push({ status: 503 });
  again.add(msg('c', 'ch_9'));
  await new Promise((r) => setImmediate(r));
  assert.equal(again.take('c-0000-aaaa').text, 'c');
  assert.deepEqual(again.list().map((e) => e.text), ['a']);
});

test('the outbox works with storage off, and says so', async () => {
  const storage = { getItem() { throw new Error('off'); }, setItem() { throw new Error('off'); }, removeItem() {} };
  const ob = OB.createOutbox({ storage, tab: 't', send: async () => ({ status: 200, body: {} }) });
  ob.add(msg('a'));
  assert.equal(ob.off, true);
  assert.equal(ob.list().length, 1);
});

test('a new task’s id stays with its brief: the same brief again is the same start', () => {
  const s = memStore();
  const a = OB.startId(s, 'new', 'Add pickup');
  assert.equal(OB.startId(s, 'new', 'Add pickup'), a);
  assert.notEqual(OB.startId(s, 'new', 'Add pickup times'), a);
  OB.startDone(s, 'new');
  assert.notEqual(OB.startId(s, 'new', 'Add pickup times'), a);
});

test('the server’s ledger: done once, a repeat gets the same answer, one in flight is waited for, a refusal may go again', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sent-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'web-sent.json');
  const L = createSentLedger({ file });
  let n = 0;
  let open;
  const go = () => new Promise((done) => { n += 1; open = () => done({ code: 200, body: { ok: true, hosted: true } }); });
  const id = '6a42d6f2-2d9a-4e47-8bcb-ca548737955c';
  assert.equal(sentId(id), id);
  assert.equal(sentId('x'), null);
  const first = L.once(id, { path: 'chat-send' }, go);
  const second = L.once(id, { path: 'chat-send' }, go);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).ids[id].state, 'going', 'on disk before it is sent');
  open();
  assert.deepEqual(await first, { code: 200, body: { ok: true, hosted: true } });
  assert.deepEqual(await second, { code: 200, body: { ok: true, hosted: true } });
  assert.equal(n, 1);
  // The server starts again: still once.
  const L2 = createSentLedger({ file });
  assert.deepEqual(await L2.once(id, { path: 'chat-send' }, go), { code: 200, body: { ok: true, hosted: true, again: true } });
  assert.equal(n, 1);
  // Refused: forgotten, so it may be sent again.
  const no = 'aaaaaaaa-2d9a-4e47-8bcb-ca548737955c';
  assert.equal((await L2.once(no, { path: 'chat-send' }, async () => ({ code: 422, body: { error: 'No.' } }))).code, 422);
  assert.equal(L2.get(no), null);
  assert.equal((await L2.once(no, { path: 'chat-send' }, async () => ({ code: 200, body: { ok: true } }))).code, 200);
  // A server that stopped mid-send: sent again only where that can't send twice.
  const cut = 'bbbbbbbb-2d9a-4e47-8bcb-ca548737955c';
  const safe = 'cccccccc-2d9a-4e47-8bcb-ca548737955c';
  const L3 = createSentLedger({ file });
  L3.once(cut, { path: 'task-start' }, () => new Promise(() => {}));
  L3.once(safe, { path: 'chat-send', safe: true }, () => new Promise(() => {}));
  const L4 = createSentLedger({ file });
  assert.deepEqual(await L4.once(cut, { path: 'task-start' }, go), { code: 409, body: { error: MAYBE, maybe: true } });
  const went = L4.once(safe, { path: 'chat-send', safe: true }, go);
  open();
  assert.equal((await went).code, 200);
  assert.equal(n, 2, 'only the safe one went again');
  // A throw is an answer too, and not kept.
  assert.equal((await L4.once('dddddddd-2d9a', { path: 'chat-send' }, async () => { throw new Error('Gone.'); })).code, 400);
});

test('the ledger is bounded by count and by age', async () => {
  let t = T0;
  const L = createSentLedger({ now: () => t, max: 5, keepMs: 1000 });
  for (let i = 0; i < 8; i++) await L.once(`id${i}-aaaa-bbbb`, { path: 'chat-send' }, async () => ({ code: 200, body: {} }));
  assert.equal(L.size, 5);
  t += 2000;
  await L.once('late-aaaa-bbbb', { path: 'chat-send' }, async () => ({ code: 200, body: {} }));
  assert.equal(L.size, 1);
});
