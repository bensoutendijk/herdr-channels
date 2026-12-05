// The web app over another command's store (`channels web --command …`): tasks on that store's other machines read
// through the command, as a mirror of each transcript, and the app answers under the address a forward serves it at.
// A store on this computer never takes any of these paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createFar, FAR, FAR_FEATURES } from '../bin/far.mjs';
import { allowed, createApp } from '../bin/web.mjs';

const SID = 'e350c233-7594-4135-b290-406b603cb84b';
const REF = `desk/${SID}`;
const line = (o) => JSON.stringify(o);
const user = (text) => line({ type: 'user', uuid: `u${Math.random()}`, timestamp: '2026-01-05T10:00:00.000Z', origin: { kind: 'human' }, cwd: '/work/shop', message: { content: text } });
const said = (...content) => line({ type: 'assistant', uuid: `a${Math.random()}`, timestamp: '2026-01-05T10:00:05.000Z', message: { content } });
const gz = (s) => gzipSync(Buffer.from(s)).toString('base64');
const ok = (o) => ({ code: 0, out: `${JSON.stringify(o)}\n`, err: '' });

// A stand-in for a hub's command: the desk machine's files, and what was asked of it.
function hub({ list = null, features = FAR_FEATURES } = {}) {
  const h = { transcript: '', files: new Map(), calls: [], down: false, put: [], sent: [] };
  h.run = async (args, { input } = {}) => {
    h.calls.push(args.join(' '));
    const [cmd, ref, a, b] = args;
    if (cmd === 'list') return { code: 0, out: list ?? '{}', err: '' };
    if (cmd === 'capabilities') return ok({ features });
    if (cmd === 'send') { h.sent.push(`${input}`); return { code: 0, out: 'Sent', err: '' }; }
    if (h.down) return { code: 1, out: '', err: 'desk\'s client isn\'t connected.' };
    if (cmd === 'transcript') {
      let from = Number(b);
      const all = Buffer.from(h.transcript);
      if (from > all.length) from = 0;
      const to = Math.min(all.length, from + (h.chunk ?? all.length));
      return ok({ from, to, size: all.length, gz: to > from ? gzipSync(all.subarray(from, to)).toString('base64') : '' });
    }
    if (cmd === 'task-file') return ok(h.files.has(a) ? { size: h.files.get(a).length, gz: gz(h.files.get(a)) } : { gone: true });
    if (cmd === 'task-put') { h.put.push([a, `${input}`]); return ok({ path: `/desk/uploads/${a}` }); }
    if (cmd === 'task-shell') return ok({ out: `ran ${input}\n`, err: '' });
    // A machine that runs it to its end, whichever way it is asked.
    if (cmd === 'task-shell-live') return ok({ out: `ran ${JSON.parse(input).command}\n`, err: '' });
    return { code: 2, out: '', err: `unknown ${cmd} ${ref}` };
  };
  return h;
}

test('a transcript on another machine is mirrored by its new bytes only, and started over when it was written again', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'far-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const h = hub();
  let now = 1_000_000;
  const far = createFar({ dir, run: h.run, features: FAR_FEATURES, now: () => now });
  h.transcript = 'one\ntwo\n';
  h.chunk = 3; // several rounds for one pass
  await far.sync(REF);
  assert.equal(readFileSync(far.have(REF), 'utf8'), 'one\ntwo\n');
  assert.equal(far.fileOf(REF), join(dir, 'far', 'desk', `${SID}.jsonl`));
  // Asked again at once: nothing is run.
  const n = h.calls.length;
  await far.sync(REF);
  assert.equal(h.calls.length, n);
  now += FAR.syncMs;
  h.transcript += 'three\n';
  await far.sync(REF);
  assert.equal(h.calls.at(-2), `transcript ${REF} --from 8`);
  assert.equal(readFileSync(far.have(REF), 'utf8'), 'one\ntwo\nthree\n');
  // The file was written again, shorter: the mirror starts over.
  now += FAR.syncMs;
  h.transcript = 'new\n';
  await far.sync(REF);
  assert.equal(readFileSync(far.have(REF), 'utf8'), 'new\n');
  // The machine is away: the mirror stays, the trouble is said, and it isn't asked again for a while.
  now += FAR.syncMs;
  h.down = true;
  await far.sync(REF);
  assert.match(far.troubleOf(REF), /isn't connected/);
  assert.equal(readFileSync(far.have(REF), 'utf8'), 'new\n');
  const m = h.calls.length;
  now += FAR.syncMs;
  await far.sync(REF);
  assert.equal(h.calls.length, m);
  now += FAR.restMs;
  h.down = false;
  await far.sync(REF);
  assert.equal(far.troubleOf(REF), null);
});

test('a command that can\'t hand transcripts over reads nothing from other machines', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'far-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const h = hub();
  const far = createFar({ dir, run: h.run, features: ['seen'] });
  assert.equal(far.reads, false);
  await far.sync(REF);
  assert.deepEqual(h.calls, []);
  await assert.rejects(() => far.put(REF, 'x', Buffer.from('x')), /can't be attached/);
  await assert.rejects(() => far.shell(REF, 'ls'), /can't run/);
});

async function serving(t, h, { features = FAR_FEATURES, origins = [] } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'far-web-'));
  const root = join(home, 'web');
  const dir = join(home, 'store');
  mkdirSync(root);
  mkdirSync(dir);
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>Channels</title>');
  const make = (port) => createApp({ run: h.run, home, root, port, dir, origins, features, far: createFar({ dir, run: h.run, features }), promptDir: null });
  const probe = make(0);
  await new Promise((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address();
  probe.close();
  const app = make(port);
  await new Promise((done) => app.listen(port, '127.0.0.1', done));
  t.after(() => { app.close(); app.closeAllConnections?.(); rmSync(home, { recursive: true, force: true }); });
  const at = `http://127.0.0.1:${port}`;
  const post = (path, body) => fetch(`${at}/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: at }, body: JSON.stringify(body) });
  return { at, post, dir, port };
}
const LIST = JSON.stringify({ machine: 'server', channels: [{ id: 'ch_1', name: 'storefront', chat: null, tasks: [{ id: REF, machine: 'desk', session_id: SID, name: 'Cart badge', standing: 'ready' }] }] });

test('a task on another machine shows its conversation, takes a file and a shell command, and says when its machine is away', async (t) => {
  const h = hub({ list: LIST });
  h.transcript = `${[user('The brief.'), said({ type: 'text', text: 'Done on the desk.' }), line({ type: 'system', subtype: 'turn_duration' })].join('\n')}\n`;
  const { at, post, dir } = await serving(t, h);
  const state = await (await fetch(`${at}/api/state`)).json();
  assert.deepEqual(state.web, { features: FAR_FEATURES, far: true });
  const th = await (await fetch(`${at}/api/thread?session=${SID}`)).json();
  assert.equal(th.away, 'desk');
  assert.deepEqual(th.items.map((i) => [i.t, i.text]), [['me', 'The brief.'], ['ai', 'Done on the desk.']]);
  assert.ok(!th.unreached);

  // A file attached to a message for it is put on its machine, and the message names it there.
  const up = await (await fetch(`${at}/api/upload?name=shot.png`, { method: 'POST', headers: { origin: at, 'content-type': 'image/png' }, body: 'png' })).json();
  assert.equal((await post('task-send', { ref: REF, text: 'look', files: [up.id] })).status, 200);
  assert.deepEqual(h.put, [[up.id, 'png']]);
  assert.equal(h.sent.at(-1), `look\n\n[Attached image: /desk/uploads/${up.id}]`);
  assert.ok(existsSync(join(dir, 'uploads', up.id)));

  // A shell command runs in its folder on its machine, and it is handed what was printed.
  assert.equal((await post('task-send', { ref: REF, text: '!git status' })).status, 200);
  for (let i = 0; i < 200 && !h.sent.at(-1).startsWith('<bash'); i++) await new Promise((done) => setTimeout(done, 10));
  assert.equal(h.sent.at(-1), '<bash-input>git status</bash-input>\n<bash-stdout>ran git status\n</bash-stdout><bash-stderr></bash-stderr>');
});

test('a machine that is away: the conversation as it was last read, or a line saying so', async (t) => {
  const h = hub({ list: LIST });
  h.down = true;
  const { at } = await serving(t, h);
  const th = await (await fetch(`${at}/api/thread?session=${SID}`)).json();
  assert.deepEqual([th.away, th.unreached, th.missing], ['desk', true, true]);
});

test('a page a task on another machine published is drawn from its file there', async (t) => {
  const h = hub({ list: LIST });
  h.files.set('/work/shop/page.html', '<title>Cart badge: before and after</title><h1>hi</h1>');
  h.transcript = `${[
    user('Publish it.'),
    said({ type: 'tool_use', id: 'toolu_1', name: 'Artifact', input: { file_path: 'page.html' } }),
    line({ type: 'user', uuid: 'r1', cwd: '/work/shop', timestamp: '2026-01-05T10:00:06.000Z', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'Published page.html at https://claude.ai/artifact/abc123XYZ (Version 1)' }] } }),
  ].join('\n')}\n`;
  const { at, dir } = await serving(t, h);
  const th = await (await fetch(`${at}/api/thread?session=${SID}`)).json();
  const card = th.items.find((i) => i.t === 'artifact');
  assert.deepEqual([card.art, card.page, card.title], ['abc123XYZ', true, 'Cart badge: before and after']);
  assert.match(readFileSync(join(dir, 'artifacts', 'abc123XYZ', 'index.html'), 'utf8'), /<h1>hi<\/h1>/);
  assert.ok(h.calls.includes(`task-file ${REF} /work/shop/page.html`));
  // The channel's pages list it, with the task it came from; nothing is fetched twice.
  const n = h.calls.filter((c) => c.startsWith('task-file')).length;
  const pages = await (await fetch(`${at}/api/artifacts?channel=storefront`)).json();
  assert.deepEqual(pages.artifacts.map((a) => [a.art, a.page, a.from.ref]), [['abc123XYZ', true, REF]]);
  assert.equal(h.calls.filter((c) => c.startsWith('task-file')).length, n);
});

test('behind a forward of the person\'s own, the app answers under that address too, and only that', () => {
  const origins = ['https://server.example.ts.net:4780'];
  const req = (host, origin, method = 'GET') => ({ method, headers: { host, ...(origin ? { origin } : {}) } });
  assert.equal(allowed(req('server.example.ts.net:4780'), 4780, { origins }), true);
  assert.equal(allowed(req('server.example.ts.net:4780', origins[0], 'POST'), 4780, { origins }), true);
  assert.equal(allowed(req('127.0.0.2:4780'), 4780, { origins }), true);
  assert.equal(allowed(req('server.example.ts.net:4780', 'https://evil.example', 'POST'), 4780, { origins }), false);
  assert.equal(allowed(req('evil.example:4780'), 4780, { origins }), false);
  assert.equal(allowed(req('server.example.ts.net:4780', null, 'POST'), 4780, { origins }), false);
  // Without a forward nothing changes: this computer's names only.
  assert.equal(allowed(req('server.example.ts.net:4780'), 4780), false);
  assert.equal(allowed(req('127.0.0.2:4780'), 4780), false);
  assert.equal(allowed(req('localhost:4780'), 4780), true);
  // The standard port needs no number in the name.
  assert.equal(allowed(req('server.example.ts.net'), 4780, { origins: ['https://server.example.ts.net'] }), true);
});

const webAnswer = (o) => ok({ code: 200, type: 'application/json', gz: gz(JSON.stringify(o)) });
const until = async (ok, what) => { for (let i = 0; i < 100 && !(await ok()); i++) await new Promise((done) => setTimeout(done, 10)); assert.ok(await ok(), what); };

test('a change to a far task is answered as soon as its machine has, and its transcript is read back behind the answer', async (t) => {
  const h = hub({ list: LIST });
  h.transcript = `${user('The brief.')}\n`;
  let release = null;
  let changed = false;
  const run = h.run;
  h.run = async (args, o) => {
    if (args[0] === 'task-web') { changed = true; return webAnswer({ ok: true }); }
    // Reading it back is slow: the page doesn't wait for that.
    if (args[0] === 'transcript' && changed) await new Promise((done) => { release = done; });
    return run(args, o);
  };
  const { at, post } = await serving(t, h);
  await (await fetch(`${at}/api/thread?session=${SID}`)).json();
  const r = await Promise.race([post('task-stop', { ref: REF }), new Promise((done) => setTimeout(() => done('waited'), 2000))]);
  assert.notEqual(r, 'waited', 'the stop is answered without waiting for the transcript');
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
  await until(() => Boolean(release), 'the transcript is read back behind the answer');
  release();
});

test('a far task’s commands are given at once from its last answer and asked again behind it; a failed answer isn’t kept', async (t) => {
  const h = hub({ list: LIST });
  h.transcript = `${user('The brief.')}\n`;
  let n = 0;
  let hold = null;
  const run = h.run;
  h.run = async (args, o) => {
    if (args[0] !== 'task-web') return run(args, o);
    const { path } = JSON.parse(o.input);
    n += 1;
    const mine = n;
    if (hold) await hold;
    if (path === 'commands') return webAnswer({ how: 'full', commands: [{ name: `c${mine}` }], models: [] });
    return webAnswer({ error: 'The host is busy.' });
  };
  const { at } = await serving(t, h);
  const get = async (path) => (await fetch(`${at}/api/${path}`)).json();
  const name = async () => (await get(`commands?ref=${REF}`)).commands[0].name;
  assert.equal(await name(), 'c1', 'the first is waited for');
  // Its machine is slow now: the kept answer comes at once, and the newer one is asked for behind it.
  let go;
  hold = new Promise((done) => { go = done; });
  const t0 = Date.now();
  assert.equal(await name(), 'c1');
  assert.ok(Date.now() - t0 < 1000, 'not waited for');
  hold = null;
  go();
  await until(async () => (await name()) !== 'c1', 'the next opening has the newer answer');
  // What says something went wrong is asked again each time.
  const before = n;
  assert.equal((await get(`context?ref=${REF}`)).error, 'The host is busy.');
  assert.equal((await get(`context?ref=${REF}`)).error, 'The host is busy.');
  assert.equal(n, before + 2);
});
