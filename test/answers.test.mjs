// A held prompt's form kept through a reload, and its answer sent once (web/answers.js, bin/web-answered.mjs).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { answeredAfter, answeredBefore, createAnswered, pruneAnswered } from '../bin/web-answered.mjs';
import { createAnswers, GONE, goneNow, KEEP, outcome, pack, prune, unpack, wordsOf } from '../web/answers.js';
import { askHtml } from '../web/ask.js';

const T = 1_800_000_000_000;
const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, `${v}`), m }; };
const page = () => ({ asks: new Map(), typed: {}, picks: new Map(), data: null });

test('what a form holds is kept by prompt, and comes back as it was', () => {
  const asks = new Map([['p1', { step: 1, answers: ['Green'], skipped: [false], note: false }], ['p2', { step: 0, answers: [], skipped: [], note: false }]]);
  const typed = { 'p1:own:1': 'autumn, actually', 'p3:note': 'not that file', 'p3:f:ok': false, 'p4:own:0': '' };
  const picks = new Map([['studio/s1', { key: 'k1', step: 1, answers: ['A'] }], ['studio/s2', { key: 'k2', step: 0, answers: [] }]]);
  const kept = pack({ asks, typed, picks, sending: new Map(), sidOf: (id) => (id === 'p1' ? 'sid-1' : null), now: T });
  assert.deepEqual(Object.keys(kept.prompts).sort(), ['p1', 'p3'], 'an untouched form and an empty box are not kept');
  assert.equal(kept.prompts.p1.sid, 'sid-1');
  assert.deepEqual(Object.keys(kept.picks), ['studio/s1']);
  const back = unpack(JSON.parse(JSON.stringify(kept)), T + 1000);
  assert.deepEqual(back.asks.get('p1'), asks.get('p1'));
  assert.deepEqual(back.typed, { 'p1:own:1': 'autumn, actually', 'p3:note': 'not that file', 'p3:f:ok': false });
  assert.deepEqual(back.picks.get('studio/s1'), { key: 'k1', step: 1, answers: ['A'] });
});

test('what is kept is bounded: old prompts go, only the newest few stay, a cursor only for a while', () => {
  const prompts = Object.fromEntries(Array.from({ length: KEEP.max + 5 }, (_, i) => [`p${i}`, { at: T - i * 1000, typed: { [`p${i}:note`]: 'x' } }]));
  prompts.old = { at: T - KEEP.ageMs - 1, typed: { 'old:note': 'x' } };
  const k = prune({ prompts, picks: {}, gone: [{ id: 'g', at: T - KEEP.goneMs - 1 }], focus: { key: 'p0:note', at: T - KEEP.focusMs - 1 } }, T);
  assert.equal(Object.keys(k.prompts).length, KEEP.max);
  assert.ok(k.prompts.p0 && !k.prompts.old && !k.prompts[`p${KEEP.max + 1}`]);
  assert.deepEqual(k.gone, []);
  assert.equal(k.focus, null);
  assert.deepEqual(unpack(null, T).asks.size, 0, 'nothing kept is nothing');
  assert.deepEqual(unpack({ prompts: 'junk' }, T).typed, {});
});

test('a prompt keeps its time until what it holds changes', () => {
  const asks = new Map([['p1', { step: 1, answers: ['Green'], skipped: [], note: false }]]);
  const one = pack({ asks, typed: {}, picks: new Map(), sending: new Map(), now: T });
  assert.equal(pack({ asks, typed: {}, picks: new Map(), sending: new Map(), prev: one, now: T + 5000 }).prompts.p1.at, T);
  assert.equal(pack({ asks, typed: { 'p1:own:1': 'w' }, picks: new Map(), sending: new Map(), prev: one, now: T + 5000 }).prompts.p1.at, T + 5000);
});

test('the words typed for a prompt are its own answers, its note and its form text', () => {
  assert.equal(wordsOf({ 'p1:own:0': 'red ', 'p1:own:1': ' ', 'p1:note': 'why', 'p1:f:name': 'Ann', 'p1:f:ok': true, 'p1:f:tags:a': true, 'p2:note': 'other' }, 'p1'), 'red\nwhy\nAnn');
  assert.equal(wordsOf({}, 'p1'), '');
});

test('an answer sent comes to done, gone, kept for later, or an error said', () => {
  assert.equal(outcome(200, { ok: true }), 'done');
  assert.equal(outcome(200, { ok: true, already: true }), 'done');
  assert.equal(outcome(409, { gone: true }), 'gone');
  assert.equal(outcome(409, { going: true }), 'kept');
  for (const s of [0, 502, 503, 504]) assert.equal(outcome(s, {}), 'kept');
  assert.equal(outcome(422, { error: 'Answer each of its questions.' }), 'error');
});

test('a prompt is gone once the list lacks it for a while; a far one, or one with its host down, is waited for', () => {
  const seen = new Set(['p1']);
  const missing = new Map();
  const ids = new Map([['p1', 's1'], ['p2', 's2'], ['p3', 's3'], ['p4', 'far']]);
  const args = { ids, listed: new Set(['p2']), seen, missing, down: (sid) => sid === 's3', far: (sid) => sid === 'far' };
  assert.deepEqual(goneNow({ ...args, now: T }), [], 'not on the first list without it');
  assert.deepEqual(goneNow({ ...args, now: T + GONE.quietMs }), ['p1']);
  assert.ok(seen.has('p2'));
  assert.deepEqual(goneNow({ ...args, now: T + GONE.farMs }), ['p1', 'p4'], 'a task on another computer is listed late');
  assert.ok(!missing.has('p3'), 'with its host down nothing is said of it');
});

test('the form waits while its answer goes, and says why it didn’t', () => {
  const p = { id: 'p1', kind: 'permission', tool: 'Bash', command: 'ls', lines: [] };
  const html = askHtml(p, { who: 'The chat', busy: true, line: { text: 'Sending…' } });
  assert.ok(!/<button class="btn/.test(html) && /<button disabled class="btn/.test(html));
  assert.match(html, /<div class="ask-line" role="status">Sending…<\/div><\/div>$/);
  assert.match(askHtml(p, { who: 'The chat', line: { text: 'Not sent', bad: true } }), /class="ask-line bad" role="alert"/);
});

// The keeper as the page runs it, with a fake server.
function keeper({ storage = memory(), answers = [] } = {}) {
  const S = page();
  const sent = [];
  let clock = T;
  const fetcher = async (url, o) => {
    sent.push(JSON.parse(o.body));
    const a = answers.shift() ?? { status: 200, body: { ok: true } };
    if (a.status === 0) throw new TypeError('Failed to fetch');
    return { status: a.status, json: async () => a.body };
  };
  const A = createAnswers({ S, render: () => {}, sidOf: (id) => Object.entries(S.data?.chat_prompts ?? {}).find(([, p]) => p.id === id)?.[0] ?? null, storage, fetcher, now: () => clock });
  return { S, A, sent, storage, tick: (ms) => { clock += ms; } };
}

test('a reload puts the form back: step, picks, typed words', () => {
  const storage = memory();
  const one = keeper({ storage });
  one.S.asks.set('p1', { step: 1, answers: ['Green'], skipped: [false], note: false });
  one.S.typed['p1:own:1'] = 'autumn, actually';
  one.A.save();
  const two = keeper({ storage });
  assert.deepEqual(two.S.asks.get('p1').answers, ['Green']);
  assert.equal(two.S.asks.get('p1').step, 1);
  assert.equal(two.S.typed['p1:own:1'], 'autumn, actually');
});

test('an answer that got no reply is kept, said, and goes again with the same id; once taken the form goes', async () => {
  const { S, A, sent, tick } = keeper({ answers: [{ status: 0 }, { status: 200, body: { ok: true, already: true } }] });
  S.data = { chat_prompts: { s1: { id: 'p1' } } };
  S.asks.set('p1', { step: 1, answers: ['Green', 'Winter'], skipped: [], note: false });
  await A.send('p1', { id: 'p1', answers: ['Green', 'Winter'] });
  assert.match(A.line('p1').text, /^Not sent: Channels didn’t answer\. Your answer is kept; try again\./);
  assert.equal(A.busy('p1'), false, 'its buttons work again');
  assert.ok(S.asks.has('p1'));
  A.settle(S.data);
  assert.equal(sent.length, 1, 'not again at once');
  tick(GONE.retryMs);
  A.settle(S.data);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(sent.length, 2);
  assert.equal(sent[0].aid, sent[1].aid);
  assert.ok(!S.asks.has('p1'));
  assert.equal(A.line('p1'), null);
});

test('an answer on its way when the page ended goes again after the reload', async () => {
  const storage = memory();
  const one = keeper({ storage, answers: [{ status: 503, body: { error: 'down' } }] });
  one.S.data = { chat_prompts: { s1: { id: 'p1' } } };
  await one.A.send('p1', { id: 'p1', decision: 'allow' });
  const two = keeper({ storage });
  two.S.data = { chat_prompts: { s1: { id: 'p1' } } };
  two.A.settle(two.S.data);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(two.sent.length, 1);
  assert.equal(two.sent[0].aid, one.sent[0].aid);
  assert.equal(two.sent[0].decision, 'allow');
});

test('a prompt gone before its answer went says what was typed, once, by its box', async () => {
  const { S, A, tick } = keeper({ answers: [{ status: 409, body: { gone: true } }] });
  S.data = { chat_prompts: { s1: { id: 'p1' } } };
  S.typed['p1:note'] = 'use the other file';
  A.settle(S.data);
  S.data = { chat_prompts: {} };
  A.settle(S.data);
  tick(GONE.quietMs);
  A.settle(S.data);
  assert.equal(S.typed['p1:note'], undefined);
  assert.match(A.goneHtml('s1'), /no longer waiting.*use the other file/);
  assert.equal(A.goneHtml('s2'), '');
  // Answered elsewhere while this page sent its own: said too.
  S.data = { chat_prompts: { s1: { id: 'p2' } } };
  S.typed['p2:own:0'] = 'blue-ish';
  await A.send('p2', { id: 'p2', answers: ['blue-ish'] });
  assert.match(A.goneHtml('s1'), /blue-ish/);
});

test('a form whose host isn’t answering is not said gone', () => {
  const { S, A, tick } = keeper();
  S.data = { chat_prompts: { s1: { id: 'p1' } } };
  S.typed['p1:note'] = 'kept';
  A.settle(S.data);
  S.data = { chat_prompts: {}, hosted: { s1: { down: true } } };
  tick(GONE.farMs);
  A.settle(S.data);
  assert.equal(S.typed['p1:note'], 'kept');
});

test('the same prompt asked again under a new id (its session started again) takes what was typed for the old one', () => {
  const { S, A, tick } = keeper();
  const ask = (id) => ({ id, kind: 'permission', tool: 'Bash', command: 'touch x', description: id === 'p1' ? 'Make x' : 'Create x' });
  S.data = { chat_prompts: { s1: ask('p1') } };
  A.settle(S.data);
  S.asks.set('p1', { step: 0, answers: [], skipped: [], note: true });
  S.typed['p1:note'] = 'use y';
  S.data = { chat_prompts: { s1: ask('p2') } };
  A.settle(S.data);
  tick(GONE.quietMs);
  A.settle(S.data);
  assert.equal(S.typed['p2:note'], 'use y');
  assert.equal(S.asks.get('p2').note, true);
  assert.equal(S.typed['p1:note'], undefined);
  assert.equal(A.goneHtml('s1'), '', 'nothing said lost');
  // Something else asked: what was typed is said, not moved.
  S.data = { chat_prompts: { s1: { ...ask('p3'), command: 'rm x' } } };
  A.settle(S.data);
  tick(GONE.quietMs);
  A.settle(S.data);
  assert.equal(S.typed['p3:note'], undefined);
  assert.match(A.goneHtml('s1'), /use y/);
});

test('with storage off the page still works and says what isn’t kept', () => {
  const storage = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  const { S, A } = keeper({ storage });
  assert.equal(A.quiet(), false);
  S.asks.set('p1', { step: 1, answers: ['x'], skipped: [], note: false });
  A.save();
  assert.match(A.line('p1').text, /won’t keep/);
});

test('the server takes an answer once: the same one again is told it went, another is told it was answered', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'answered-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let delivered = 0;
  const deliver = async () => { delivered++; await new Promise((r) => setTimeout(r, 20)); return { code: 200, body: { ok: true } }; };
  const a = createAnswered(dir);
  const [one, two] = await Promise.all([a.once('p1', 'aid-one-1', deliver), a.once('p1', 'aid-one-1', deliver)]);
  assert.equal(delivered, 1, 'the same answer twice at once goes once');
  assert.deepEqual([one.code, two.code], [200, 200]);
  assert.deepEqual((await a.once('p1', 'aid-one-1', deliver)).body, { ok: true, already: true });
  assert.equal((await a.once('p1', 'aid-two-2', deliver)).code, 409);
  assert.equal(delivered, 1);
  // Kept beside the store: a server started again knows it.
  assert.equal((await createAnswered(dir).once('p1', 'aid-one-1', deliver)).code, 200);
  assert.equal(delivered, 1);
});

test('an answer the server was delivering when it ended, found gone after, was that answer', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'answered-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const a = createAnswered(dir);
  // It ends in the middle: the record says it was going.
  a.once('p1', 'aid-one-1', () => new Promise(() => {}));
  await new Promise((r) => setTimeout(r, 0));
  const b = createAnswered(dir);
  assert.deepEqual((await b.once('p1', 'aid-one-1', async () => ({ code: 409, body: { error: 'That was already answered.', gone: true } }))).body, { ok: true, already: true });
  assert.equal((await b.once('p2', 'aid-one-1', async () => ({ code: 409, body: { gone: true } }))).code, 409, 'one never sent is gone');
  // One that failed, plainly, can be sent again.
  let n = 0;
  assert.equal((await b.once('p3', 'aid-thr-3', async () => { n++; return { code: 422, body: { error: 'Answer each of its questions.' } }; })).code, 422);
  assert.equal((await b.once('p3', 'aid-thr-3', async () => { n++; return { code: 200, body: { ok: true } }; })).code, 200);
  assert.equal(n, 2);
});

test('the server’s record is bounded, and its rules are plain', () => {
  const all = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`p${i}`, { aid: 'x', state: 'done', at: T - i }]));
  assert.equal(Object.keys(pruneAnswered(all, T, { max: 3 })).length, 3);
  assert.deepEqual(Object.keys(pruneAnswered({ a: { at: T - 10 }, b: { at: 0 } }, T, { keepMs: 100 })), ['a']);
  assert.equal(answeredBefore({}, new Map(), 'p', 'a'), null);
  assert.equal(answeredBefore({}, new Map([['p', { aid: 'b' }]]), 'p', 'a').body.going, true);
  assert.equal(answeredBefore({ p: { aid: null, state: 'done' } }, new Map(), 'p', null).code, 409, 'an answer with no id of its own is never taken as the same');
  assert.deepEqual(answeredAfter(null, 409, { gone: true }), { code: 409, body: { gone: true } });
});
