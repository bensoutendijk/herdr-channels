// Sending while a session works: a message kept for the turn's end, taken back or sent now, a command left in the
// background, and the "@" list. The host runs against a fake of the Agent SDK's `query`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHost } from '../bin/host/host.mjs';
import { mentionList } from '../bin/web-mention.mjs';
import { queueAction, queuedView } from '../bin/web-queue.mjs';
import { parseArgs } from '../bin/channels.mjs';
import { ACTIONS, attachments, relayOf, UPLOAD } from '../bin/web.mjs';
import { mentionAt, mentionHtml, mentionPut } from '../web/mention.js';
import { newUuid, queueHint, queueHtml, stripOf, suggestionOf, waits } from '../web/queue.js';

const ID = '7d1f3c2a-5b6e-4f80-9a1b-2c3d4e5f6a7b';
const until = async (f, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 5)); }
  throw new Error('never came');
};
const tick = () => new Promise((r) => setTimeout(r, 25));

function fakeSdk() {
  const sessions = [];
  const query = ({ prompt, options }) => {
    const out = [];
    let wake = null;
    let over = false;
    const s = {
      options, pushed: [], interrupted: 0, cancelled: [], backgrounded: [], ready: true,
      say(m) { out.push(m); wake?.(); },
      state(state) { s.say({ type: 'system', subtype: 'session_state_changed', state }); },
      life(i, state) { s.say({ type: 'command_lifecycle', command_uuid: s.pushed[i].uuid, state }); },
      take(i) { s.life(i, 'started'); s.state('running'); },
      done(i) { s.life(i, 'completed'); s.say({ type: 'result', subtype: 'success', result: 'ok' }); s.state('idle'); },
    };
    (async () => { for await (const m of prompt) s.pushed.push(m); over = true; wake?.(); })();
    sessions.push(s);
    const q = (async function* () {
      for (;;) {
        while (out.length) yield out.shift();
        if (over) return;
        await new Promise((r) => { wake = r; });
      }
    })();
    return Object.assign(q, {
      interrupt: async () => { s.interrupted += 1; },
      cancelAsyncMessage: async (uuid) => { s.cancelled.push(uuid); return true; },
      backgroundTasks: async (use) => { s.backgrounded.push(use); return s.ready; },
      close: () => { over = true; wake?.(); },
    });
  };
  return { sessions, query: async () => query, last: () => sessions.at(-1) };
}

// A host with one session whose first turn is under way.
async function running(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'channels-sending-')));
  const sdk = fakeSdk();
  const host = createHost({ dir: join(root, 'store'), home: root, env: () => ({ PATH: '/usr/bin:/bin' }), query: sdk.query, backgroundMs: 40, live: () => new Map(), kill: async () => false });
  t.after(() => { host.stop(); rmSync(root, { recursive: true, force: true }); });
  host.register(ID, { name: 'chat', spec: { cwd: root, claude: '/usr/bin/true' } });
  host.send(ID, { uuid: 'u1', text: 'Go.' });
  const s = await until(() => sdk.last()?.pushed.length && sdk.last());
  s.take(0);
  await until(() => host.summary(ID).state === 'running');
  return { host, s };
}
const texts = (s) => s.pushed.map((m) => m.message.content);

test('a message left for the turn’s end is held, listed, and sent once the turn is over', async (t) => {
  const { host, s } = await running(t);
  assert.equal(s.options.promptSuggestions, true);
  host.send(ID, { uuid: 'q1', text: 'Then the tests.', later: true });
  host.send(ID, { uuid: 'q2', text: 'And the docs.', later: true });
  host.send(ID, { uuid: 'n1', text: '[task notice] done', from: 'other' });
  await tick();
  assert.deepEqual(texts(s), ['Go.']);
  assert.deepEqual(host.summary(ID).queued.map((q) => [q.uuid, q.later]), [['q1', true], ['q2', true]]);
  s.done(0);
  await until(() => s.pushed.length === 3);
  assert.deepEqual(texts(s).slice(1), ['Then the tests.', 'And the docs.'], 'before anything that isn’t the person’s');
});

test('a queued message, and one handed over but not yet read, can be taken back', async (t) => {
  const { host, s } = await running(t);
  host.send(ID, { uuid: 'q1', text: 'Later.', later: true });
  host.send(ID, { uuid: 'u2', text: 'Mid-turn.' });
  await until(() => s.pushed.length === 2);
  assert.deepEqual(await host.takeBack(ID, 'q1'), { ok: true, text: 'Later.' });
  assert.deepEqual(s.cancelled, [], 'it never reached the session');
  assert.deepEqual(await host.takeBack(ID, 'u2'), { ok: true, text: 'Mid-turn.' });
  assert.deepEqual(s.cancelled, ['u2']);
  assert.deepEqual(host.summary(ID).queued, []);
  await assert.rejects(host.takeBack(ID, 'u1'), /already been read/);
  s.done(0);
  await tick();
  assert.equal(s.pushed.length, 2);
});

test('sending a queued message now stops the turn and sends that one alone', async (t) => {
  const { host, s } = await running(t);
  host.send(ID, { uuid: 'q1', text: 'First.', later: true });
  host.send(ID, { uuid: 'q2', text: 'Second.', later: true });
  await host.sendNow(ID, 'q2');
  await until(() => s.pushed.length === 2);
  await tick();
  assert.equal(s.interrupted, 1);
  assert.deepEqual(texts(s), ['Go.', 'Second.']);
  assert.deepEqual(host.summary(ID).queued.map((q) => [q.uuid, q.later]), [['q1', true], ['q2', false]]);
});

test('a command is moved to the background, asked again until Claude Code will take it', async (t) => {
  const { host, s } = await running(t);
  await host.background(ID, 'toolu_1');
  assert.deepEqual(s.backgrounded, ['toolu_1']);
  s.ready = false;
  await assert.rejects(host.background(ID, 'toolu_2'), /already finished/);
  assert.ok(s.backgrounded.length > 2);
});

test('the suggested next message is the session’s until it works again', async (t) => {
  const { host, s } = await running(t);
  s.done(0);
  s.say({ type: 'prompt_suggestion', suggestion: 'run the tests' });
  await until(() => host.summary(ID).suggestion === 'run the tests');
  host.send(ID, { uuid: 'u2', text: 'No.' });
  assert.equal(host.summary(ID).suggestion, null);
});

test('the page is given a queued message’s own words, and an old host is said to be one', async () => {
  const parts = { relayOf, attachments, upload: UPLOAD };
  const h = { queued: [{ uuid: 'q1', at: 'now', later: true, text: '#shop panel — add a test' }] };
  assert.deepEqual(queuedView(h, parts), [{ uuid: 'q1', at: 'now', later: true, text: 'add a test', files: [] }]);
  const host = { takeBack: async () => ({ text: '#shop panel — add a test' }), sendNow: async () => {} };
  const deps = { host, hosted: new Map([[ID, {}]]), parts };
  assert.match((await queueAction('queue-take', { session: ID, uuid: 'q1' }, { ...deps, protocol: 2 })).body.error, /old version/);
  assert.deepEqual((await queueAction('queue-take', { session: ID, uuid: 'q1' }, { ...deps, protocol: 3 })).body, { ok: true, text: 'add a test', files: [] });
  assert.equal((await queueAction('queue-now', { session: 'x', uuid: 'q1' }, { ...deps, protocol: 3 })).code, 400);
});

test('the queue and the unread messages as the page draws them', () => {
  const info = { working: true, queued: [{ uuid: 'q1', later: true, text: '<b>later</b>', files: [] }, { uuid: 'u2', later: false, text: 'now', at: new Date().toISOString() }] };
  const rows = stripOf({ info });
  assert.deepEqual(rows.map((r) => [r.uuid, r.later]), [['q1', true], ['u2', false]], 'the unread one is in the strip too, not up in the conversation');
  const html = queueHtml({ sid: ID, box: 'say', rows, working: true });
  assert.match(html, /2 messages waiting/);
  assert.match(html, /Not read yet/);
  assert.match(html, /&lt;b&gt;later/);
  assert.match(html, /data-act="q-remove"/);
  assert.match(queueHtml({ sid: ID, box: 'say', rows: rows.slice(0, 1), working: true }), /1 message queued<span>Goes when this turn ends/);
  assert.doesNotMatch(queueHtml({ sid: ID, box: 'say', rows, working: true, can: false }), /data-act/, 'nothing to click where no host here can take it back');
  assert.deepEqual(stripOf({ info, items: [{ t: 'me', text: 'now', at: new Date().toISOString() }] }).map((r) => r.uuid), ['q1'], 'read: in the conversation now');
  assert.deepEqual(stripOf({ info, hidden: new Set(['q1']) }).map((r) => r.uuid), ['u2'], 'one being taken back is gone at once');
  assert.match(queueHint(info, { working: true, mod: '⌘' }), /sends the queued message now/);
  assert.equal(queueHint({}, { working: true, mod: '⌘' }), null, 'no host that can hold one');
  assert.equal(suggestionOf({ suggestion: 'go on', working: true }), null);
  assert.equal(suggestionOf({ suggestion: 'go on' }), 'go on');
});

test('a message sent into a turn, or kept for its end, is in the strip the moment it is sent, and once', () => {
  const steer = { uuid: 'p1', text: 'Also the docs.', steer: true, sending: true, files: [] };
  const later = { uuid: 'p2', text: 'Then push.', later: true, sending: false, files: [] };
  const idle = { uuid: 'p3', text: 'Hi.', files: [] };
  const none = { working: true, queued: [] };
  // Before the host lists them: the page's own rows, saying how far they have got.
  const rows = stripOf({ info: none, pending: [steer, later, idle] });
  assert.deepEqual(rows.map((r) => [r.uuid, r.state, r.later]), [['p1', 'sending', false], ['p2', null, true]], 'one sent to a session at rest is in the conversation instead');
  assert.match(queueHtml({ sid: ID, box: 'say', rows, working: true }), /Sending…/);
  // The host's entries take their place: by the page's uuid, or by the words when the host gave it another.
  const listed = { working: true, queued: [{ uuid: 'p1', text: 'Also the docs.', later: false, at: new Date().toISOString() }, { uuid: 'h9', text: 'Then push.', later: true }] };
  const after = stripOf({ info: listed, pending: [{ ...steer, sending: false }, later] });
  assert.deepEqual(after.map((r) => [r.uuid, Boolean(r.mine)]), [['p1', true], ['h9', true]]);
  assert.deepEqual(stripOf({ info: listed, pending: [later], nowing: new Set(['h9']) }).find((r) => r.uuid === 'h9').state, 'now');
  // Sent to a session that looked at rest, but the host says it waits behind a turn after all: in the strip, once.
  const busy = { working: true, queued: [{ uuid: 'p3', text: 'Hi.', later: false, at: new Date().toISOString() }] };
  assert.deepEqual(stripOf({ info: busy, pending: [idle] }).map((r) => [r.uuid, r.mine === idle]), [['p3', true]]);
  assert.deepEqual(stripOf({ info: { working: true, queued: [] }, pending: [idle] }), [], 'not listed: it stays in the conversation');
  // A host that can't hold one (a terminal task): the page's own still shows, with nothing to click.
  assert.deepEqual(stripOf({ info: null, pending: [steer] }).map((r) => r.uuid), ['p1']);
});

test('the page’s own id for a message goes with it to a task, and nothing else does', () => {
  const U = '0b5e6c7d-1a2b-4c3d-8e4f-5a6b7c8d9e0f';
  assert.deepEqual(ACTIONS['task-send']({ ref: `studio/${ID}`, text: 'Go.', uuid: U }).args, ['send', `studio/${ID}`, '--by', 'user', '--uuid', U, '-']);
  assert.deepEqual(ACTIONS['task-send']({ ref: `studio/${ID}`, text: 'Go.', uuid: '--json' }).args, ['send', `studio/${ID}`, '--by', 'user', '-']);
  assert.equal(parseArgs(['send', 'x', '--uuid', U, '-']).opts.uuid, U);
});

test('a sent message waits for its conversation by what came after it, not by another computer’s clock', () => {
  const at = Date.parse('2026-12-04T10:00:00Z');
  const p = { text: 'Go on.', at, after: 'a1' };
  const ahead = new Date(at + 3000).toISOString(); // the far computer's clock runs ahead
  const th = { working: false, items: [{ id: 'm0', t: 'me', text: 'Start.', at: ahead }, { id: 'a1', t: 'ai', text: 'Done.', at: ahead }] };
  assert.equal(waits(p, th, 60_000, at + 100), true, 'the reply it came after is no answer to it');
  assert.equal(waits({ ...p, after: undefined }, th, 60_000, at + 100), false, 'by the clock alone it looked answered');
  assert.equal(waits(p, { ...th, items: [...th.items, { id: 'm2', t: 'me', text: 'Go on.', at: ahead }] }, 60_000, at + 100), false, 'the conversation has it');
  assert.equal(waits(p, { ...th, items: [...th.items, { id: 'a2', t: 'ai', text: 'Ok.', at: ahead }] }, 60_000, at + 100), false, 'a turn after it ended');
  assert.equal(waits({ ...p, after: null }, { working: true, items: [] }, 60_000, at + 100), true);
  assert.equal(waits(p, th, 60_000, at + 61_000), false, 'not forever');
  const u = newUuid();
  assert.match(u, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(newUuid(), u);
});

test('"@" lists files, folders and agents, and writes the pick into the box', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'channels-mention-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'cart.js'), '');
  writeFileSync(join(root, 'read me.md'), '');
  const agents = [{ name: 'reviewer', description: 'Reads diffs' }];
  const names = async (q) => (await mentionList(root, q, { agents })).items.map((i) => i.insert);
  assert.deepEqual(await names(''), ['@src/', '@"read me.md"', '@agent-reviewer']);
  assert.deepEqual(await names('src/'), ['@src/cart.js']);
  assert.equal((await names('cart'))[0], '@src/cart.js');
  assert.deepEqual(await names('review'), ['@agent-reviewer']);
  await assert.rejects(names('../'), /outside/);

  assert.deepEqual(mentionAt('look at @src/ca', 15), { start: 8, q: 'src/ca' });
  assert.equal(mentionAt('mail me@example.com', 19), null);
  assert.deepEqual(mentionPut('see @ca now', 7, 4, { kind: 'file', insert: '@src/cart.js' }), { value: 'see @src/cart.js now', caret: 17 });
  assert.deepEqual(mentionPut('@s', 2, 0, { kind: 'dir', insert: '@src/' }), { value: '@src/', caret: 5 });
  assert.match(mentionHtml({ box: 'say', q: 'zz', i: 0, items: [] }), /No file, folder or agent/);
});
