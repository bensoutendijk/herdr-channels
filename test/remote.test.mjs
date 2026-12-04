// Tasks on other computers (bin/remote.mjs): this end, and `channels worker serve` as the far end, a process of its
// own with its own home and store, reached through a fake adapter that is nothing but a transport.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { createFar, FAR_FEATURES } from '../bin/far.mjs';
import { createApp } from '../bin/web.mjs';
import { mirrorTask, workerOps } from '../bin/remote.mjs';

const cli = fileURLToPath(new URL('../bin/channels.mjs', import.meta.url));
const ID = '7d1f3c2a-5b6e-4f80-9a1b-2c3d4e5f6a7b';

// One call: a `worker serve` on the far home, one line in, one line out.
const ADAPTER = (farEnv) => `import { spawnSync } from 'node:child_process';
const far = ${JSON.stringify(farEnv)};
export default function createBackend({ machine, version }) {
  return {
    id: 'fake',
    features: ['machines'],
    async machines() { return [{ name: machine, connected: true }, { name: 'far', connected: true }, { name: 'off', connected: false }]; },
    async call(name, op, args) {
      if (name !== 'far') throw new Error(name + ' is offline');
      const r = spawnSync(process.execPath, [${JSON.stringify(cli)}, 'worker', 'serve'], { encoding: 'utf8', input: JSON.stringify({ id: 1, op, args }) + '\\n', env: { ...process.env, ...far }, timeout: 30000 });
      const m = JSON.parse(r.stdout.trim().split('\\n').pop() || 'null');
      if (!m) throw new Error('no answer: ' + r.stderr);
      if (!m.ok) throw new Error(m.error);
      return m.result;
    },
  };
}
`;

function setup(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'channels-remote-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const side = (name) => {
    const home = join(root, name);
    mkdirSync(join(home, 'projects'), { recursive: true });
    return { home, dir: join(home, 'store'), env: { HOME: home, CHANNELS_DIR: join(home, 'store'), CHANNELS_PROJECTS: join(home, 'projects'), CHANNELS_MACHINE: name, CHANNELS_UPDATE_CHECK: 'off', CHANNELS_JUDGE: 'off', CHANNELS_ADAPTER: '' } };
  };
  const hub = side('studio');
  const far = side('far');
  const adapter = join(root, 'adapter.mjs');
  writeFileSync(adapter, ADAPTER(far.env));
  const run = (args, input) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', input, env: { ...process.env, ...hub.env, CHANNELS_ADAPTER: adapter }, timeout: 60000 });
  const ok = (args, input) => { const r = run(args, input); assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`); return r.stdout; };
  // A finished background task on the far computer, as Claude Code records it.
  const job = (state) => {
    const dir = join(far.home, '.claude', 'jobs', 'aaaa0001');
    mkdirSync(dir, { recursive: true });
    const transcript = join(far.home, '.claude', 'projects', 'p', `${ID}.jsonl`);
    mkdirSync(join(far.home, '.claude', 'projects', 'p'), { recursive: true });
    const line = (o) => JSON.stringify({ sessionId: ID, cwd: join(far.home, 'projects'), timestamp: new Date().toISOString(), ...o });
    writeFileSync(transcript, `${line({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'count the files' } })}\n${line({ type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: state.output?.result ?? 'Counting.' }] } })}\n`);
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ sessionId: ID, name: 'Count files', cwd: join(far.home, 'projects'), linkScanPath: transcript, updatedAt: new Date().toISOString(), ...state }));
    writeFileSync(join(dir, 'timeline.jsonl'), '{}\n');
  };
  const store = () => JSON.parse(readFileSync(join(hub.dir, 'channels.json'), 'utf8'));
  const list = () => JSON.parse(ok(['list', '--json']));
  const tick = () => { rmSync(join(hub.dir, 'remote.json'), { force: true }); ok(['tick']); };
  return { hub, far, run, ok, job, store, list, tick };
}

test('a task on another computer is filed, listed where it stands, read, and its files are fetched', (t) => {
  const { far, ok, job, list, tick, store } = setup(t);
  job({ state: 'done', detail: 'counted', output: { result: 'There are 12 files.' } });
  ok(['create', 'storefront']);
  assert.match(ok(['file', 'storefront', `far/${ID}`]), new RegExp(`Filed far/${ID} into #storefront: Count files`));
  tick();
  const out = list();
  assert.deepEqual(out.machines, [{ name: 'far', connected: true }, { name: 'off', connected: false }]);
  const [row] = out.channels[0].tasks;
  assert.equal(row.id, `far/${ID}`);
  assert.equal(row.standing, 'ready');
  assert.equal(row.state, 'done');
  assert.equal(row.job, 'aaaa0001');
  assert.equal(store().channels[0].tasks[0].job, 'aaaa0001');

  const read = JSON.parse(ok(['read', `far/${ID}`, '--json']));
  assert.equal(read.summary.machine, 'far');
  assert.equal(read.summary.last_agent_message, 'There are 12 files.');

  const got = JSON.parse(ok(['transcript', `far/${ID}`, '--from', '0']));
  assert.match(gunzipSync(Buffer.from(got.gz, 'base64')).toString(), /count the files/);
  const put = JSON.parse(ok(['task-put', `far/${ID}`, 'abcdef012345-note.txt'], 'hello'));
  assert.equal(readFileSync(put.path, 'utf8'), 'hello');
  assert.ok(put.path.startsWith(far.dir));
  const sh = JSON.parse(ok(['task-shell', `far/${ID}`, '-'], 'echo from $PWD'));
  assert.equal(sh.out.trim(), `from ${join(far.home, 'projects')}`);

  // The far store is a mirror of that task alone.
  const mirror = JSON.parse(readFileSync(join(far.dir, 'channels.json'), 'utf8'));
  assert.equal(mirror.channels[0].mirror, true);
  assert.equal(mirror.channels[0].tasks[0].machine, 'far');

  assert.match(ok(['rename-task', `far/${ID}`, 'Count', 'again']), /Count again/);
  assert.equal(store().channels[0].tasks[0].name, 'Count again');
  assert.match(ok(['dismiss', `far/${ID}`]), /Dismissed/);
  assert.ok(JSON.parse(readFileSync(join(far.dir, 'channels.json'), 'utf8')).channels[0].tasks[0].dismissed_at);
});

test('the chat hears a far task finish, and not what a store from elsewhere had already shown', (t) => {
  const { hub, ok, job, store, tick, list } = setup(t);
  job({ state: 'working', detail: 'counting' });
  ok(['create', 'storefront']);
  ok(['file', 'storefront', `far/${ID}`]);
  // As for a task the chat asked something of: its end is the chat's to hear.
  const asked = store();
  asked.channels[0].tasks[0].asked = { via: 'send', at: new Date(Date.now() - 60_000).toISOString() };
  writeFileSync(join(hub.dir, 'channels.json'), JSON.stringify(asked));
  const listen = () => ok(['listen', 'storefront', '--once']);
  tick();
  listen();
  assert.equal(list().channels[0].tasks[0].standing, 'working');

  job({ state: 'done', detail: 'counted', output: { result: 'There are 12 files.' } });
  tick();
  listen();
  const [task] = store().channels[0].tasks;
  assert.equal(task.told.kind, 'done');
  assert.ok(task.gate, 'the gate decided on it');
  assert.equal(task.asked, null);
  assert.match(task.said.text, /12 files/);

  // A record that never kept what the chat was told: nothing is news the first time.
  const s = store();
  const x = s.channels[0].tasks[0];
  delete x.told; x.unread = null; x.said = null;
  writeFileSync(join(hub.dir, 'channels.json'), JSON.stringify(s));
  tick();
  listen();
  assert.equal(store().channels[0].tasks[0].unread, null);
  assert.equal(store().channels[0].tasks[0].told.kind, 'done');
});

test('another computer is refused plainly when no adapter reaches it, and an offline one keeps what was seen', (t) => {
  const { run, ok } = setup(t);
  ok(['create', 'storefront']);
  const r = run(['start', 'storefront', '--machine', 'nowhere', 'do it']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--machine is studio, far, off/);
  const off = run(['read', `off/${ID}`]);
  assert.equal(off.status, 1);
  assert.match(off.stderr, /off is offline/);
});

test('the web app of this command reads a far task’s conversation through the backend', async (t) => {
  const { hub, ok, job, run, tick } = setup(t);
  job({ state: 'done', detail: 'counted', output: { result: 'There are 12 files.' } });
  ok(['create', 'storefront']);
  ok(['file', 'storefront', `far/${ID}`]);
  tick();
  const far = createFar({ dir: hub.dir, features: FAR_FEATURES, run: async (args) => { const r = run(args); return { code: r.status, out: r.stdout, err: r.stderr }; } });
  const run2 = async (args) => { const r = run(args); return { code: r.status, out: r.stdout, err: r.stderr }; };
  // The app answers only the address it was told it listens on: learn a free one first.
  const probe = createServer();
  await new Promise((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  const app = createApp({ dir: hub.dir, home: hub.home, port, far, run: run2 });
  await new Promise((done) => app.listen(port, '127.0.0.1', done));
  t.after(() => { app.closeAllConnections(); app.close(); });
  const get = async (path) => (await fetch(`http://127.0.0.1:${port}${path}`)).json();
  assert.equal((await get('/api/state')).far, true);
  const thread = await get(`/api/thread?session=${ID}`);
  assert.match(JSON.stringify(thread), /There are 12 files/);
});

test('a session-host task’s transcript comes with whether it is working, as its own host says', async (t) => {
  const { far, job } = setup(t);
  job({ state: 'done', detail: 'counted' });
  mirrorTask(far.dir, { id: 'c1', name: 'storefront' }, { session_id: ID, runs_on: 'host' });
  let state = 'idle';
  const ops = workerOps({ dir: far.dir, deps: { home: far.home }, client: { status: async () => ({ sessions: [{ id: ID, state, queue: [] }] }) } });
  assert.equal((await ops.transcript({ id: ID, from: 0 })).working, false);
  state = 'busy';
  assert.equal((await ops.transcript({ id: ID, from: 0 })).working, true);
});
