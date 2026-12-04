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
import { attachments, relayOf, UPLOAD } from '../bin/web.mjs';
import { mentionAt, mentionHtml, mentionPut } from '../web/mention.js';
import { queueHint, queueHtml, suggestionOf, unreadOf } from '../web/queue.js';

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
  const html = queueHtml({ sid: ID, box: 'say', info });
  assert.match(html, /1 message queued/);
  assert.match(html, /&lt;b&gt;later/);
  assert.match(html, /data-act="q-remove"/);
  const shown = { text: 'now ' };
  assert.equal(unreadOf(info, [shown]).of.get(shown).uuid, 'u2');
  assert.deepEqual(unreadOf(info, []).more.map((q) => q.uuid), ['u2']);
  assert.deepEqual(unreadOf(info, [], [{ t: 'me', text: 'now', at: new Date().toISOString() }]).more, []);
  assert.match(queueHint(info, { working: true, mod: '⌘' }), /sends the queued message now/);
  assert.equal(queueHint({}, { working: true, mod: '⌘' }), null, 'no host that can hold one');
  assert.equal(suggestionOf({ suggestion: 'go on', working: true }), null);
  assert.equal(suggestionOf({ suggestion: 'go on' }), 'go on');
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
