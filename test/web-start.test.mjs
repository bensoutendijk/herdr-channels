// Starting work and finding it in the web app: the New task dialog's choices, pins and unread marks, search inside
// conversations, moving by key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ACTIONS, createApp, parseThread } from '../bin/web.mjs';
import { createMarks } from '../bin/web-marks.mjs';
import { createSearch, snippet } from '../bin/web-search.mjs';
import { finished, hitRows, neighbour, pinnedFirst } from '../web/finding.js';
import { keepPicks, lastPicks, noteHtml, optionsHtml, settled, startData, startedRef } from '../web/newtask.js';

const SID = '0f1e2d3c-4b5a-4968-8776-655443322110';
const line = (type, content, id) => JSON.stringify({ type, uuid: id, timestamp: '2026-01-05T10:00:00.000Z', message: { role: type, content } });

test('the New task dialog’s picks become start’s own options, and nothing else is taken', () => {
  assert.deepEqual(ACTIONS['task-start']({ channel: 'storefront', brief: 'Fix it', repo: 'toy', model: 'opus', mode: 'plan', effort: 'high', machine: 'laptop' }).args,
    ['start', 'storefront', '--machine', 'laptop', '--repo', 'toy', '--model', 'opus', '--permission-mode', 'plan', '--effort', 'high', '--json', '-']);
  assert.throws(() => ACTIONS['task-start']({ channel: 'storefront', brief: 'x', repo: '..' }), /isn’t a folder/);
  assert.throws(() => ACTIONS['task-start']({ channel: 'storefront', brief: 'x', model: '--all' }), /isn’t a model/);
  assert.throws(() => ACTIONS['task-start']({ channel: 'storefront', brief: 'x', effort: 'lots' }), /isn’t an effort/);
});

test('only what was picked is sent, and a pick that is no longer offered goes back to the default', () => {
  const opts = { machine: 'studio', folders: ['toy'], harness: 'claude', effort: true, machines: [{ name: 'laptop', connected: true }], models: [{ value: 'opus', name: 'Opus', efforts: ['low', 'high'] }] };
  const nt = { opts, machine: '', folder: '', model: '', mode: '', effort: '' };
  assert.deepEqual(startData(nt, { channel: 'storefront', brief: 'b', files: [] }), { channel: 'storefront', brief: 'b', files: [] });
  assert.deepEqual(startData({ ...nt, folder: 'toy', model: 'opus', effort: 'high', mode: 'plan' }, { channel: 'c', brief: 'b', files: [] }), { channel: 'c', brief: 'b', files: [], repo: 'toy', model: 'opus', mode: 'plan', effort: 'high' });
  // Effort is set by this computer's host: not offered or sent for another's task.
  assert.equal(startData({ ...nt, machine: 'laptop', effort: 'high' }, { channel: 'c', brief: 'b', files: [] }).effort, undefined);
  const s = settled({ ...nt, folder: 'gone', model: 'gone', machine: 'gone' });
  assert.equal(settled({ ...nt, model: 'opus', effort: 'max' }).effort, '');
  assert.deepEqual([s.folder, s.model, s.effort, s.machine], ['', '', '', '']);
  assert.match(optionsHtml(nt, [{ name: 'a' }]), /Folder[\s\S]*Permissions/);
  assert.match(optionsHtml({ opts: { basic: true } }, []), /words alone/);
  assert.match(noteHtml({ machine: 'laptop', opts, files: 1 }, '⌘'), /can’t go with a task on another computer/);
  const store = new Map();
  const ls = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  keepPicks(ls, 'c', { ...nt, folder: 'toy' });
  assert.equal(lastPicks(ls, 'c').folder, 'toy');
  assert.deepEqual(startedRef('{"channel":"c","machine":"studio","session_id":"abc","name":"N"}'), { ref: 'studio/abc', name: 'N', channel: 'c' });
  assert.equal(startedRef('Started it.'), null);
});

test('pins and unread marks are kept beside the store, and only for chats and tasks', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'marks-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const marks = createMarks(dir);
  assert.deepEqual(marks.read(), {});
  marks.set(`task:studio/${SID}`, { pinned: true });
  marks.set(`task:studio/${SID}`, { unread: true });
  marks.set('channel:ch_1', { pinned: true });
  assert.deepEqual(createMarks(dir).read(), { [`task:studio/${SID}`]: { pinned: true, unread: true }, 'channel:ch_1': { pinned: true } });
  marks.set('channel:ch_1', { pinned: false });
  assert.deepEqual(Object.keys(marks.read()), [`task:studio/${SID}`]);
  assert.throws(() => marks.set('__proto__', { pinned: true }), /isn’t a chat or a task/);
});

test('search finds what was said, not what tools printed, with the word marked', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'search-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'a.jsonl');
  writeFileSync(file, [line('user', 'Where is the zebrafinch kept?', 'u1'), line('assistant', [{ type: 'text', text: 'The zebrafinch is in the aviary.' }], 'a1'), line('user', [{ type: 'tool_result', tool_use_id: 'x', content: 'heron' }], 'u2')].join('\n'));
  const search = createSearch({ parse: (text) => parseThread(text) });
  const [hit] = search.find('zebrafinch AVIARY', [{ file, channel: 'storefront', ref: null }]);
  assert.equal(hit.channel, 'storefront');
  assert.equal(hit.who, 'ai');
  assert.equal(hit.snippet[1], 'zebrafinch');
  assert.deepEqual(search.find('heron', [{ file }]), []);
  assert.deepEqual(search.find('  ', [{ file }]), []);
  assert.deepEqual(snippet('one two three', 'two'), ['one ', 'two', ' three']);
  assert.match(hitRows({ hits: [], unread: 2 }, { from: 0, on: 0, title: () => '' }), /Nothing said[\s\S]*2 tasks on other computers/);
});

test('lists put the pinned first and wrap round by key; a chat whose turn ended is noticed', () => {
  assert.deepEqual(pinnedFirst([1, 2, 3], (n) => n === 3), [3, 1, 2]);
  assert.equal(neighbour(['a', 'b'], 'b', 1), 'a');
  assert.equal(neighbour(['a', 'b'], null, -1), 'b');
  assert.equal(neighbour([], 'a', 1), null);
  const at = (working) => ({ channels: [{ name: 'c', chat: { session_id: SID } }], hosted: { [SID]: { working } } });
  assert.deepEqual(finished(at(true), at(false)), ['c']);
  assert.deepEqual(finished(at(false), at(false)), []);
});

test('the server keeps marks in the list it gives, searches conversations, and says what a new task can be told', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'web-start-'));
  const root = join(home, 'web');
  const folders = join(home, 'projects');
  mkdirSync(join(folders, 'toy'), { recursive: true });
  mkdirSync(root);
  writeFileSync(join(root, 'index.html'), '<title>Channels</title>');
  writeFileSync(join(root, 'app.js'), 'export {}');
  const transcripts = join(home, '.claude', 'projects', '-tmp');
  mkdirSync(transcripts, { recursive: true });
  writeFileSync(join(transcripts, `${SID}.jsonl`), line('user', 'About the zebrafinch.', 'u1'));
  const list = JSON.stringify({ machine: 'studio', channels: [{ id: 'ch_1', name: 'storefront', chat: { session_id: SID }, tasks: [{ machine: 'laptop', session_id: '11111111-2222-3333-4444-555555555555', name: 'far' }] }] });
  const run = async (args) => ({ code: 0, err: '', out: args[0] === 'start-options' ? JSON.stringify({ machine: 'studio', root: folders, folders: ['toy'], harness: 'claude', mode: 'auto', effort: true, machines: [] }) : list });
  const dir = join(home, 'store');
  mkdirSync(dir);
  const make = (port) => createApp({ dir, run, home, root, port, ask: async () => ({ initialize: { models: [{ value: 'opus', displayName: 'Opus' }], commands: [] } }) });
  const probe = make(0);
  await new Promise((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address();
  probe.close();
  const app = make(port);
  await new Promise((done) => app.listen(port, '127.0.0.1', done));
  t.after(() => { app.close(); app.closeAllConnections?.(); rmSync(home, { recursive: true, force: true }); });
  const at = `http://127.0.0.1:${port}`;
  const get = async (path) => (await fetch(`${at}/api/${path}`)).json();
  const post = (path, body) => fetch(`${at}/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: at }, body: JSON.stringify(body) });

  assert.equal((await post('mark', { key: 'channel:ch_1', pinned: true })).status, 200);
  assert.deepEqual((await get('state')).marks, { 'channel:ch_1': { pinned: true } });
  assert.equal((await post('mark', { key: 'nope', pinned: true })).status, 422);

  const found = await get('search?q=zebrafinch');
  assert.deepEqual(found.hits.map((h) => [h.channel, h.ref, h.id]), [['storefront', null, 'u1']]);
  assert.equal(found.unread, 1);

  const opts = await get('start-options?channel=storefront&folder=toy');
  assert.deepEqual([opts.folders, opts.cwd, opts.models.map((m) => m.value), opts.root], [['toy'], join(folders, 'toy'), ['opus'], undefined]);
  assert.equal((await get('start-options?channel=storefront&folder=..%2F..')).cwd, null);

  const far = await post('task-start', { channel: 'storefront', brief: 'x', machine: 'laptop', files: ['abcdefabcdef-a.png'] });
  assert.equal(far.status, 422);
  assert.match((await far.json()).error, /another computer/);
});
