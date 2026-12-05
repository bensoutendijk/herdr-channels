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
import { LOCAL } from '../bin/channels.mjs';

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
  // One of the web app's own requests, answered there by the app's code over its mirror.
  writeFileSync(join(far.home, 'projects', 'notes.txt'), 'twelve\n');
  const web = JSON.parse(ok(['task-web', `far/${ID}`, '-'], JSON.stringify({ method: 'GET', path: 'files/read', query: { session: ID, path: 'notes.txt' } })));
  assert.equal(JSON.parse(gunzipSync(Buffer.from(web.gz, 'base64'))).text, 'twelve\n');

  // The far store is a mirror of that task alone.
  const mirror = JSON.parse(readFileSync(join(far.dir, 'channels.json'), 'utf8'));
  assert.equal(mirror.channels[0].mirror, true);
  assert.equal(mirror.channels[0].tasks[0].machine, 'far');

  assert.match(ok(['rename-task', `far/${ID}`, 'Count', 'again']), /Count again/);
  assert.equal(store().channels[0].tasks[0].name, 'Count again');
  assert.match(ok(['dismiss', `far/${ID}`]), /Dismissed/);
  assert.ok(JSON.parse(readFileSync(join(far.dir, 'channels.json'), 'utf8')).channels[0].tasks[0].dismissed_at);
});

// The web app and `worker serve` answer the list, a far task's calls and a read in their own process (inProcess): what
// they get is what the command prints, without a node start or loading the adapter again for each.
const IN_PROCESS = (cli) => `
import * as C from ${JSON.stringify(cli)};
const deps = C.defaultDeps();
const spawned = [];
const run = C.inProcess({ dir: C.channelsDir(deps.home), deps, run: async (args) => { spawned.push(args[0]); return { code: 0, out: 'spawned', err: '' }; } });
const [ref, input] = JSON.parse(process.argv[1]);
const out = {};
for (let i = 0; i < 2; i++) out.list = (await run(['list', '--all', '--json'])).out;
out.read = (await run(['read', ref, '--json'])).out;
out.transcript = (await run(['transcript', ref, '--from', '0'])).out;
out.web = (await run(['task-web', ref, '-'], { input })).out;
out.wrong = await run(['task-web', 'far/not-a-session!', '-'], { input });
out.other = (await run(['create', 'x'])).out;
// A message for a task here is the command's: only one for a task filed on another computer is sent from here.
out.sendHere = (await run(['send', '0a1b2c3d-1111-4111-8111-111111111111', '--by', 'user', '-'], { input: 'hi' })).out;
out.spawned = spawned;
console.log(JSON.stringify(out));
`;
test('what the web app asks over and over is answered in its own process, as the command answers it', (t) => {
  const { hub, far, ok, job, tick } = setup(t);
  job({ state: 'done', detail: 'counted', output: { result: 'There are 12 files.' } });
  ok(['create', 'storefront']);
  ok(['file', 'storefront', `far/${ID}`]);
  tick();
  writeFileSync(join(far.home, 'projects', 'notes.txt'), 'twelve\n');
  const input = JSON.stringify({ method: 'GET', path: 'files/read', query: { session: ID, path: 'notes.txt' } });
  const adapter = join(hub.home, '..', 'adapter.mjs');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', IN_PROCESS(cli), JSON.stringify([`far/${ID}`, input])], { encoding: 'utf8', env: { ...process.env, ...hub.env, CHANNELS_ADAPTER: adapter }, timeout: 60000 });
  assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout.trim().split('\n').pop());
  const same = (a, b) => assert.deepEqual(JSON.parse(a), JSON.parse(b));
  same(got.list, ok(['list', '--all', '--json']));
  same(got.read, ok(['read', `far/${ID}`, '--json']));
  same(got.transcript, ok(['transcript', `far/${ID}`, '--from', '0']));
  assert.equal(JSON.parse(gunzipSync(Buffer.from(JSON.parse(got.web).gz, 'base64'))).text, 'twelve\n');
  // What goes wrong is said as the command says it; anything else is the command, started.
  assert.equal(got.wrong.code, 1);
  assert.match(got.wrong.err, /isn't a session id/);
  assert.equal(got.other, 'spawned');
  assert.equal(got.sendHere, 'spawned');
  assert.deepEqual(got.spawned, ['create', 'send']);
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

test('what is done to a task on another computer is done by this code there: stop, answers, settings, commands, files', async (t) => {
  const { hub, far, job } = setup(t);
  job({ state: 'done', detail: 'counted', output: { result: 'There are 12 files.' } });
  writeFileSync(join(far.home, 'projects', 'notes.txt'), 'twelve\n');
  mirrorTask(far.dir, { id: 'c1', name: 'storefront' }, { session_id: ID, runs_on: 'host', name: 'Count files' });
  const did = [];
  const held = [{ id: 'req-1', kind: 'permission', tool: 'Bash', input: { command: 'rm -rf build' }, asked_at: new Date().toISOString(), suggestions: [{ type: 'addRules', behavior: 'allow', rules: [{ toolName: 'Bash', ruleContent: 'rm:*' }] }] }];
  const session = { id: ID, state: 'running', queue: [], mode: 'default', requests: held };
  const client = {
    running: async () => true,
    status: async () => ({ protocol: 2, sessions: [session] }),
    interrupt: async (id) => { did.push(['interrupt', id]); },
    answer: async (id, request, result) => { did.push(['answer', request, result.behavior, result.updatedPermissions?.[0]?.destination]); held.length = 0; },
    mode: async (id, mode) => { did.push(['mode', mode]); session.mode = mode; },
    stopJob: async (id, j) => { did.push(['stop-job', j]); },
    ask: async () => ({ percentage: 40, totalTokens: 80_000, maxTokens: 200_000, categories: [] }),
  };
  const env = { ...process.env, ...far.env, CHANNELS_MACHINE: LOCAL };
  const deps = { home: far.home, projects: join(far.home, 'projects'), claude: 'claude', run: async (_cmd, args) => { const r = spawnSync(process.execPath, args, { encoding: 'utf8', env, timeout: 30_000 }); return { code: r.status, out: r.stdout, err: r.stderr }; } };
  const ops = workerOps({ dir: far.dir, deps, client, log: () => {} });

  // This end: a store that lists the task, and a command that carries the calls to the far end.
  let old = false;
  const list = { machine: 'studio', channels: [{ id: 'c1', name: 'storefront', chat: null, tasks: [{ id: `far/${ID}`, machine: 'far', session_id: ID, name: 'Count files', runs_on: 'host', standing: 'working' }] }] };
  const answer = (o) => ({ code: 0, out: JSON.stringify(o), err: '' });
  const run = async (args, { input } = {}) => {
    if (args[0] === 'list') return answer(list);
    if (args[0] === 'transcript') { const out = await ops.transcript({ id: ID, from: Number(args[3]) }); if (old) delete out.host; return answer(out); }
    if (args[0] === 'task-web') {
      if (old) return { code: 1, out: '', err: 'This computer’s channels is too old to web.' };
      return answer(await ops.web({ ...JSON.parse(input), id: ID }));
    }
    return { code: 2, out: '', err: `unknown ${args[0]}` };
  };
  const probe = createServer();
  await new Promise((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  mkdirSync(hub.dir, { recursive: true });
  const app = createApp({ dir: hub.dir, home: hub.home, port, far: createFar({ dir: hub.dir, run, features: FAR_FEATURES }), run, log: () => {} });
  await new Promise((done) => app.listen(port, '127.0.0.1', done));
  t.after(() => { app.closeAllConnections(); app.close(); });
  const at = `http://127.0.0.1:${port}`;
  const get = async (path) => (await fetch(`${at}/api/${path}`)).json();
  const post = (path, data) => fetch(`${at}/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: at }, body: JSON.stringify(data) });

  // Opened, it brings how its host holds it and the whole of what it asks.
  await get(`thread?session=${ID}`);
  const state = await get('state');
  assert.equal(state.hosted[ID].where, 'far');
  assert.equal(state.hosted[ID].mode, 'default');
  assert.deepEqual([state.chat_prompts[ID].command, state.chat_prompts[ID].always], ['rm -rf build', ['Bash(rm:*)']]);

  assert.equal((await post('chat-answer', { id: 'req-1', decision: 'always' })).status, 200);
  assert.equal((await post('task-stop', { ref: `far/${ID}` })).status, 200);
  assert.equal((await post('job-stop', { session: ID, job: 'b1' })).status, 200);
  assert.equal((await post('session-set', { ref: `far/${ID}`, mode: 'plan' })).status, 200);
  assert.deepEqual(did, [['answer', 'req-1', 'allow', 'session'], ['interrupt', ID], ['stop-job', 'b1'], ['mode', 'plan']]);
  // The page has its answer before the far end is read back: the list says so a moment later.
  let mode = null;
  for (let i = 0; i < 50 && mode !== 'plan'; i++) { mode = (await get('state')).hosted[ID].mode; if (mode !== 'plan') await new Promise((done) => setTimeout(done, 20)); }
  assert.equal(mode, 'plan');

  assert.equal((await get(`context?ref=far/${ID}`)).percentage, 40);
  assert.equal((await get(`commands?ref=far/${ID}`)).how, 'full');
  assert.equal((await get(`files/read?session=${ID}&path=notes.txt`)).text, 'twelve\n');
  assert.match((await get(`files/read?session=${ID}&path=../../../etc/hosts`)).error, /outside|There’s no/);
  assert.equal((await get(`changes?session=${ID}`)).git.why, 'This folder isn’t a git repository.');

  // A computer on an older channels is answered in words, and its edits are still listed from the conversation.
  old = true;
  const no = await post('task-stop', { ref: `far/${ID}` });
  assert.ok(no.status >= 400);
  assert.match((await no.json()).error, /far runs an older channels/);
  assert.match((await get(`files/list?session=${ID}`)).error, /older channels/);
  // What its commands were is kept a while, and given at once; asked again behind, it isn't changed by a refusal.
  assert.equal((await get(`commands?ref=far/${ID}`)).how, 'full');
  assert.match((await get(`mcp?ref=far/${ID}`)).why, /older channels/);
  const changes = await get(`changes?session=${ID}`);
  assert.match(changes.git.why, /older channels/);
  assert.deepEqual(changes.edits, []);
});
