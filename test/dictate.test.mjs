import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { createDictation, OFF } from '../bin/dictate.mjs';
import { createApp } from '../bin/web.mjs';

const FAKE = fileURLToPath(new URL('./fake-claude-dictate.mjs', import.meta.url));
// A dictation whose Claude Code is the stand-in, behaving as `how.now` says.
const rig = (how, more = {}) => {
  const started = [];
  const changes = [];
  const d = createDictation({
    bin: 'claude', cwd: tmpdir(), version: async () => how.version ?? '1.0.0', onChange: (s) => changes.push(s),
    spawner: (bin, args, o) => { started.push(args.join(' ')); return spawn(process.execPath, [FAKE, ...args], { ...o, env: { ...process.env, FAKE_DICTATE: how.now } }); },
    ...more,
  });
  return { d, started, changes };
};
const second = Buffer.alloc(32000);

test('a Claude Code that keeps dictation for its own apps leaves it off, and is asked again only when it changes', async () => {
  const how = { now: 'closed', version: '2.1.337' };
  let t = 1_000_000;
  const { d, started, changes } = rig(how, { now: () => t });
  assert.deepEqual(await d.look(), { on: false, why: OFF.closed });
  assert.deepEqual(await d.begin(), { error: OFF.closed });
  assert.equal(started.length, 1);
  assert.match(started[0], /^-p --input-format stream-json/);
  // The same version is not started again, however long it has been.
  t += 24 * 3600_000;
  await d.look();
  assert.equal(started.length, 1);
  // A new version that answers turns it on by itself, and the page is told.
  how.now = 'open';
  how.version = '2.2.0';
  t += 11 * 60_000;
  assert.deepEqual(await d.look(), { on: true, why: null });
  assert.deepEqual(changes, [{ on: false, why: OFF.closed }, { on: true, why: null }]);
  d.close();
});

test('a dictation is started, fed sound two seconds at a time, and stopped with all its words', async () => {
  const { d } = rig({ now: 'open' });
  const begun = await d.begin();
  assert.equal(begun.done, false);
  assert.match(begun.id, /^[0-9a-f-]{36}$/);
  // Five seconds in one piece: the stand-in refuses more than two seconds a request. An odd byte is left off.
  const heard = await d.audio(begun.id, Buffer.concat([second, second, second, second, second, Buffer.alloc(1)]));
  assert.deepEqual(heard, { text: 'word word word word word', interim: '', done: false });
  assert.deepEqual(await d.audio(begun.id, Buffer.alloc(100)), { text: 'word word word word word', interim: 'wo', done: false });
  assert.deepEqual(await d.stop(begun.id), { text: 'word word word word word', interim: '', done: true });
  assert.equal(d.live(), 0);
  // What comes after it is over is told so, not left hanging.
  assert.equal((await d.audio(begun.id, second)).done, true);
  // Thrown away, and left alone too long: both end, and their Claude Code with them.
  const other = await d.begin();
  assert.deepEqual(d.cancel(other.id), { text: '', interim: '', done: true });
  const { d: quick } = rig({ now: 'open' }, { idleMs: 30 });
  const left = await quick.begin();
  await new Promise((done) => setTimeout(done, 80));
  assert.deepEqual([quick.live(), (await quick.audio(left.id, second)).done], [0, true]);
  d.close();
});

test('why there is no dictation is said in words: no Claude.ai sign-in, or no Claude Code that answers', async () => {
  assert.deepEqual(await rig({ now: 'signedout' }).d.look(), { on: false, why: OFF.not_signed_in });
  const none = createDictation({ bin: 'claude', cwd: tmpdir(), version: async () => null, spawner: () => { throw new Error('spawn claude ENOENT'); } });
  assert.deepEqual(await none.look(), { on: false, why: OFF.silent });
});

test('the page is told whether there is dictation, and sends its sound to the server', async (t) => {
  const run = async () => ({ code: 0, out: JSON.stringify({ machine: 'studio', channels: [] }), err: '' });
  const serve = async (dictation) => {
    // The app checks the port it was told: it is told the one a first listen got.
    const first = createApp({ run, home: tmpdir(), port: 0 });
    await new Promise((done) => first.listen(0, '127.0.0.1', done));
    const { port } = first.address();
    await new Promise((done) => first.close(done));
    const app = createApp({ run, home: tmpdir(), port, dictation });
    await new Promise((done) => app.listen(port, '127.0.0.1', done));
    t.after(() => { app.close(); app.closeAllConnections?.(); });
    const at = `http://127.0.0.1:${port}`;
    return { ask: async (path, init = {}) => (await fetch(`${at}/api/${path}`, { method: 'POST', ...init, headers: { origin: at, ...init.headers } })).json(), get: async (path) => (await fetch(`${at}/api/${path}`)).json() };
  };
  const fake = (now) => ({ bin: 'claude', cwd: tmpdir(), version: async () => '1.0.0', spawner: (bin, args, o) => spawn(process.execPath, [FAKE, ...args], { ...o, env: { ...process.env, FAKE_DICTATE: now } }) });

  const open = await serve(fake('open'));
  const begun = await open.ask('dictate/start');
  assert.equal(typeof begun.id, 'string');
  assert.deepEqual((await open.get('version')).dictation, { on: true, why: null });
  const heard = await open.ask(`dictate/audio?id=${begun.id}`, { headers: { 'content-type': 'application/octet-stream' }, body: Buffer.concat([second, second]) });
  assert.equal(heard.text, 'word word');
  assert.deepEqual(await open.ask(`dictate/stop?id=${begun.id}`), { text: 'word word', interim: '', done: true });

  const closed = await serve(fake('closed'));
  assert.deepEqual(await closed.ask('dictate/start'), { error: OFF.closed });
  assert.deepEqual((await closed.get('version')).dictation, { on: false, why: OFF.closed });

  const none = await serve(null);
  assert.deepEqual((await none.get('version')).dictation, { on: false, why: OFF.nowhere });
  assert.equal((await none.ask('dictate/start')).error, OFF.nowhere);
});
