// Every request the page makes about a task, asked of a task on this computer and of one on another: a real web app
// server, session hosts that only record what they are told (served over the real socket), and for the other computer
// the real `channels worker serve` over a second store, reached through an adapter that is nothing but a transport.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createFar, FAR_FEATURES } from '../bin/far.mjs';
import { createApp, farHost } from '../bin/web.mjs';
import { serveHost } from '../bin/host/server.mjs';
import { hostClient } from '../bin/host/client.mjs';
import { hostDir, socketPath } from '../bin/host/store.mjs';

const cli = fileURLToPath(new URL('../bin/channels.mjs', import.meta.url));
const NEAR = '1a1a1a1a-1111-4111-8111-111111111111';
const AWAY = '2b2b2b2b-2222-4222-8222-222222222222';
const MODELS = [{ value: 'opus', displayName: 'Opus', supportedEffortLevels: ['low', 'high'] }, { value: 'sonnet', displayName: 'Sonnet' }];
const SAID = { commands: [{ name: 'compact', builtin: true }, { name: 'ship', description: 'Ship it' }], models: MODELS, agents: [] };

// A `claude` that answers what the app asks of it, and nothing else.
const CLAUDE = `#!${process.execPath}
const a = process.argv.slice(2).join(' ');
if (a === '--version') console.log('9.9.9 (Claude Code)');
else if (a.startsWith('auth status')) console.log('{"loggedIn":true}');
else if (a.startsWith('plugin list')) console.log('[{"id":"tool@shop","enabled":true,"scope":"user"}]');
else if (a.startsWith('plugin ')) console.log('ok');
else {
  let buf = '';
  process.stdin.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
    process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: m.request.subtype === 'mcp_status' ? { mcpServers: [] } : ${JSON.stringify(SAID)} } }) + '\\n'); } });
  process.stdin.on('end', () => process.exit(0));
}
`;

// A session host that does nothing but say how its one session stands and record what it is told.
function fakeHost(id) {
  const calls = [];
  const state = { session: { id, state: 'idle', live: true, mode: 'default', model: 'opus', context: { percentage: 12 }, requests: [], queued: [], suggestion: null, queue: [], waiting: 0 } };
  const did = (name, answer = () => ({ ok: true })) => async (...args) => { calls.push([name, ...args]); return answer(...args); };
  const listeners = new Set();
  const emit = (event) => { for (const f of listeners) f(event); };
  // What the turn is writing and doing, changed as a runner changes it.
  const turn = { partial: '', progress: null };
  const work = ({ partial, progress }) => {
    Object.assign(turn, { partial, progress });
    if (state.session.state !== 'working') { state.session.state = 'working'; emit({ type: 'session', session: state.session }); }
    emit({ type: 'partial', id, text: partial });
    emit({ type: 'progress', id, ...progress });
  };
  const idle = () => {
    Object.assign(turn, { partial: '', progress: null });
    state.session.state = 'idle';
    emit({ type: 'partial', id, text: '' });
    emit({ type: 'session', session: state.session });
  };
  const host = {
    draining: false,
    list: () => [state.session],
    // The server over the socket listens once, for every stream it serves.
    on: (f) => { listeners.add(f); return () => listeners.delete(f); },
    partial: () => turn.partial,
    progress: () => turn.progress,
    register: did('register'),
    send: did('send'),
    takeBack: did('takeBack', () => ({ text: 'held words' })),
    sendNow: did('sendNow'),
    background: did('background'),
    interrupt: did('interrupt'),
    answer: did('answer'),
    setModel: did('setModel'),
    setMode: did('setMode'),
    setEffort: did('setEffort'),
    stopJob: did('stopJob'),
    ask: did('ask', (_, what) => (what === 'context' ? { percentage: 12, totalTokens: 12, maxTokens: 100, categories: [{ name: 'Messages', tokens: 12 }] } : { session: { total_cost_usd: 1 } })),
    side: did('side', () => ({ answer: 'aside' })),
    forget: did('forget'),
    rest: did('rest'),
  };
  return { host, state, calls, work, idle, said: (name) => calls.filter((c) => c[0] === name).map((c) => c.slice(1)) };
}

function transcriptOf(cwd, sent) {
  const rec = (o) => JSON.stringify({ timestamp: '2026-01-05T10:00:00.000Z', cwd, ...o });
  return `${[
    rec({ type: 'user', uuid: 'u1', origin: { kind: 'human' }, message: { content: 'The brief.' } }),
    rec({ type: 'assistant', uuid: 'a1', message: { content: [{ type: 'tool_use', id: 'toolu_edit', name: 'Edit', input: { file_path: join(cwd, 'notes.txt'), old_string: 'one', new_string: 'two' } }] } }),
    rec({ type: 'user', uuid: 'r1', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_edit', content: 'ok' }] }, toolUseResult: { filePath: join(cwd, 'notes.txt'), structuredPatch: [{ oldStart: 1, newStart: 1, lines: ['-one', '+two'] }] } }),
    rec({ type: 'assistant', uuid: 'a2', message: { content: [{ type: 'tool_use', id: 'toolu_send', name: 'SendUserFile', input: { files: [sent] } }] } }),
    rec({ type: 'user', uuid: 'r2', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_send', content: 'sent' }] }, toolUseResult: { attachments: [{ path: sent, size: 6, isImage: false }] } }),
    rec({ type: 'assistant', uuid: 'a3', message: { content: [{ type: 'text', text: 'Done with it.' }] } }),
  ].join('\n')}\n`;
}

const rig = {};
before(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'channels-webtask-')));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), CLAUDE);
  chmodSync(join(bin, 'claude'), 0o755);
  const relaySock = join('/tmp', `channels-webtask-${process.pid}.sock`);
  const side = (name) => {
    const home = join(root, name);
    const project = join(home, 'projects', 'shop');
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, 'notes.txt'), `two on ${name}\n`);
    writeFileSync(join(project, 'out.txt'), `${name}\n`);
    execFileSync('git', ['init', '-q', project]);
    return { home, project, dir: join(home, 'store'), env: { HOME: home, SHELL: '/bin/sh', PATH: `${bin}:${process.env.PATH}`, CHANNELS_DIR: join(home, 'store'), CHANNELS_PROJECTS: join(home, 'projects'), CHANNELS_MACHINE: name, CHANNELS_CLAUDE: join(bin, 'claude'), CHANNELS_UPDATE_CHECK: 'off', CHANNELS_JUDGE: 'off', CHANNELS_ADAPTER: '', CHANNELS_NO_DELIVER: '1' } };
  };
  const hub = side('studio');
  const far = side('far');
  const adapter = join(root, 'adapter.mjs');
  // The other computer can't be reached while the file DOWN is there.
  const down = join(root, 'DOWN');
  writeFileSync(adapter, `import { connect } from 'node:net';
import { existsSync } from 'node:fs';
const down = () => existsSync(${JSON.stringify(down)});
export default function createBackend({ machine }) {
  return {
    id: 'fake', features: ['machines'],
    async machines() { return [{ name: machine, connected: true }, { name: 'far', connected: !down() }]; },
    call(name, op, args) {
      if (down()) return Promise.reject(new Error(name + ' is offline'));
      return new Promise((done, fail) => {
        const s = connect(${JSON.stringify(relaySock)});
        let buf = '';
        s.on('error', fail);
        s.on('data', (d) => { buf += d; });
        s.on('end', () => { const m = JSON.parse(buf); if (m.ok) done(m.result); else fail(new Error(m.error)); });
        s.write(JSON.stringify({ op, args }) + '\\n');
      });
    },
  };
}
`);
  hub.env.CHANNELS_ADAPTER = adapter;
  // The other computer's `worker serve`, kept running, as a transport keeps it.
  const worker = spawn(process.execPath, [cli, 'worker', 'serve'], { env: { ...process.env, ...far.env }, stdio: ['pipe', 'pipe', 'ignore'] });
  const waiting = new Map();
  let n = 0;
  createInterface({ input: worker.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.end(l); waiting.delete(m.id); });
  // How often the other computer was asked what a turn is doing, and whether it answers as one on an older channels.
  const turn = { asked: 0, older: false };
  const relay = createServer((s) => createInterface({ input: s }).once('line', (l) => {
    const m = JSON.parse(l);
    if (m.op === 'web' && m.args.path === 'turn') {
      turn.asked += 1;
      if (turn.older) { s.end(JSON.stringify({ ok: false, error: 'This computer’s channels is too old to web.' })); return; }
    }
    const id = ++n;
    waiting.set(id, s);
    worker.stdin.write(`${JSON.stringify({ ...m, id })}\n`);
  }));
  await new Promise((done) => relay.listen(relaySock, done));

  const run = (env) => (args, { input } = {}) => new Promise((done) => {
    const kid = execFile(process.execPath, [cli, ...args], { env: { ...process.env, ...env }, timeout: 60_000, maxBuffer: 32 * 1024 * 1024 }, (err, out, errOut) => done({ code: err ? err.code ?? 1 : 0, out, err: errOut }));
    kid.stdin.end(input ?? '');
  });
  const hosts = {};
  for (const [name, at, id] of [['near', hub, NEAR], ['away', far, AWAY]]) {
    const r = await run(at.env)(['create', 'storefront']);
    assert.equal(r.code, 0, r.err);
    const h = fakeHost(id);
    mkdirSync(hostDir(at.dir), { recursive: true });
    h.server = serveHost({ host: h.host, socket: socketPath(at.dir) });
    await h.server.listen();
    hosts[name] = h;
    mkdirSync(join(at.home, '.claude', 'projects', 'p'), { recursive: true });
    writeFileSync(join(at.home, '.claude', 'projects', 'p', `${id}.jsonl`), transcriptOf(at.project, join(at.project, 'out.txt')));
  }
  const task = (machine, id, name) => ({ machine, session_id: id, job: null, name, how: 'filed', added_at: new Date().toISOString(), runs_on: 'host', dismissed_at: null, repo: null });
  const storeFile = join(hub.dir, 'channels.json');
  const store = JSON.parse(readFileSync(storeFile, 'utf8'));
  const channel = store.channels.find((c) => c.name === 'storefront');
  channel.tasks.push(task('studio', NEAR, 'Near task'), task('far', AWAY, 'Far task'));
  writeFileSync(storeFile, JSON.stringify(store));
  // The other computer's mirror, as `states` makes it.
  const farStore = join(far.dir, 'channels.json');
  const there = JSON.parse(readFileSync(farStore, 'utf8'));
  there.channels = [{ ...channel, mirror: true, tasks: [task('far', AWAY, 'Far task')] }];
  writeFileSync(farStore, JSON.stringify(there));

  const hubRun = run(hub.env);
  const make = (port) => createApp({
    dir: hub.dir, home: hub.home, port, run: hubRun, host: hostClient(hub.dir), far: createFar({ dir: hub.dir, run: hubRun, features: FAR_FEATURES }),
    ask: async (cwd, wants) => Object.fromEntries(wants.map((w) => [w, w === 'mcp_status' ? { mcpServers: [] } : w === 'get_usage' ? {} : SAID])),
    sh: async () => ({ code: 0, out: '[]', err: '' }),
  });
  const probe = make(0);
  await new Promise((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address();
  probe.close();
  const app = make(port);
  await new Promise((done) => app.listen(port, '127.0.0.1', done));
  const at = `http://127.0.0.1:${port}`;
  const get = async (path) => { const r = await fetch(`${at}/api/${path}`); const text = await r.text(); let body = text; if (`${r.headers.get('content-type')}`.startsWith('application/json')) body = JSON.parse(text); return { status: r.status, body, headers: r.headers }; };
  const post = async (path, data) => { const r = await fetch(`${at}/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: at }, body: JSON.stringify(data) }); return { status: r.status, body: await r.json() }; };
  Object.assign(rig, {
    at, get, post, turns: () => turn.asked, older: (is) => { turn.older = is; }, down, hubRun, hub,
    kinds: [
      { kind: 'here', ref: `studio/${NEAR}`, id: NEAR, side: hub, h: hosts.near, where: 'studio', file: join(hub.home, '.claude', 'projects', 'p', `${NEAR}.jsonl`) },
      { kind: 'on another computer', ref: `far/${AWAY}`, id: AWAY, side: far, h: hosts.away, where: 'far', file: join(far.home, '.claude', 'projects', 'p', `${AWAY}.jsonl`) },
    ],
    close: () => { app.close(); app.closeAllConnections?.(); worker.kill(); relay.close(); hosts.near.server.close(); hosts.away.server.close(); rmSync(relaySock, { force: true }); rmSync(root, { recursive: true, force: true }); },
  });
  // The page opens both: the far one's conversation is mirrored here.
  await get('state');
  await get(`thread?session=${AWAY}`);
});
after(() => rig.close?.());

const until = async (fn, ms = 15_000) => { const end = Date.now() + ms; for (;;) { const r = await fn(); if (r) return r; if (Date.now() > end) throw new Error('never'); await new Promise((done) => setTimeout(done, 100)); } };
// Both kinds, one after the other.
const both = (name, fn) => test(name, async (t) => { for (const k of rig.kinds) await t.test(k.kind, () => fn(k)); });
const q = (o) => new URLSearchParams(o).toString();

both('its conversation, steps, changes, search and what it sent', async (k) => {
  const { get } = rig;
  const th = (await get(`thread?session=${k.id}`)).body;
  assert.deepEqual(th.items.map((i) => i.t), ['me', 'steps', 'files', 'ai']);
  const steps = await get(`steps?${q({ session: k.id, id: th.items[1].id })}`);
  assert.equal(steps.status, 200, JSON.stringify(steps.body));
  const changes = (await get(`changes?session=${k.id}`)).body;
  assert.equal(changes.edits.length, 1);
  // Its own git is read (an empty repository says so), not the line that the folder is elsewhere.
  assert.equal(changes.git.why, 'This repository has no commit yet.');
  assert.deepEqual((await get(`find?session=${k.id}&q=two`)).body.runs, [th.items[1].id]);
  assert.ok((await get('search?q=brief')).body.hits.some((h) => h.ref === k.ref));
  const file = await get(`sent?session=${k.id}&use=toolu_send&n=0`);
  assert.equal(file.body, `${k.where}\n`);
});

both('its folder: list, find, read, download and @ names', async (k) => {
  const { get } = rig;
  const s = { session: k.id };
  assert.ok((await get(`files/list?${q(s)}`)).body.entries.some((e) => e.name === 'notes.txt'));
  assert.ok(JSON.stringify((await get(`files/find?${q({ ...s, q: 'note' })}`)).body).includes('notes.txt'));
  assert.equal((await get(`files/read?${q({ ...s, path: 'notes.txt' })}`)).body.text, `two on ${k.where}\n`);
  const down = await get(`files/download?${q({ ...s, path: 'notes.txt' })}`);
  assert.equal(down.status, 200, JSON.stringify(down.body));
  assert.equal(down.body, `two on ${k.where}\n`);
  assert.match(down.headers.get('content-disposition'), /^attachment; filename="notes.txt"/);
  const at = (await get(`mention?${q({ ref: k.ref, q: 'not' })}`)).body;
  assert.deepEqual(at.items?.map((i) => i.insert), ['@notes.txt'], JSON.stringify(at));
});

both('its commands, settings, context and usage', async (k) => {
  const { get, post } = rig;
  const ref = { ref: k.ref };
  const cmds = (await get(`commands?${q(ref)}`)).body;
  assert.equal(cmds.how, 'full', JSON.stringify(cmds));
  assert.equal(cmds.models.length, 2);
  assert.deepEqual((await get(`mcp?${q(ref)}`)).body.servers, []);
  for (const view of ['status', 'permissions', 'memory', 'hooks', 'plugins']) {
    const d = (await get(`claude?${q({ ...ref, view })}`)).body;
    assert.equal(d.error, undefined, view);
    assert.equal(d.cwd, k.side.project, view);
  }
  assert.equal((await get(`context?${q(ref)}`)).body.percentage, 12);
  assert.equal((await get(`session-usage?${q(ref)}`)).body.session.total_cost_usd, 1);
  const added = await post('claude-permission', { ...ref, scope: 'local', list: 'allow', value: 'Bash(ls)' });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.match(readFileSync(join(k.side.project, '.claude', 'settings.local.json'), 'utf8'), /Bash\(ls\)/);
  const memory = (await get(`claude?${q({ ...ref, view: 'memory' })}`)).body;
  const saved = await post('claude-memory', { ...ref, file: memory.path ?? memory.files[0].path, text: `on ${k.where}\n`, was: memory.text });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
});

both('stop, model, mode, effort, a side question and a background job', async (k) => {
  const { post } = rig;
  const ok = async (path, data) => { const r = await post(path, data); assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.body)}`); return r.body; };
  await ok('task-stop', { ref: k.ref });
  assert.deepEqual(k.h.said('interrupt').at(-1), [k.id]);
  await ok('task-model', { ref: k.ref, model: 'Sonnet' });
  assert.deepEqual(k.h.said('setModel').at(-1), [k.id, 'sonnet']);
  await ok('session-set', { ref: k.ref, mode: 'plan' });
  assert.deepEqual(k.h.said('setMode').at(-1), [k.id, 'plan']);
  await ok('session-set', { ref: k.ref, effort: 'high' });
  assert.deepEqual(k.h.said('setEffort').at(-1), [k.id, 'high']);
  assert.equal((await ok('side', { ref: k.ref, question: 'what?' })).answer, 'aside');
  await ok('job-stop', { session: k.id, job: 'bg1' });
  assert.deepEqual(k.h.said('stopJob').at(-1), [k.id, 'bg1']);
});

both('a message, a slash command and a queued one reach its session', async (k) => {
  const { post } = rig;
  const last = () => k.h.said('send').at(-1)?.[1];
  const hello = await post('task-send', { ref: k.ref, text: 'hello there' });
  assert.equal(hello.status, 200, JSON.stringify(hello.body));
  assert.match(last().text, /hello there$/);
  const slash = await post('task-send', { ref: k.ref, text: '/compact' });
  assert.equal(slash.status, 200, JSON.stringify(slash.body));
  assert.equal(last().text, '/compact');
  const later = await post('task-send', { ref: k.ref, text: 'after this', later: true });
  assert.equal(later.status, 200, JSON.stringify(later.body));
  assert.match(last().text, /after this$/);
  assert.equal(last().later, true);
});

both('what waits is shown, taken back, sent now; a command is left in the background', async (k) => {
  const { get, post } = rig;
  k.h.state.session.queued = [{ uuid: 'aaaaaaaa-1111-4111-8111-111111111111', at: new Date().toISOString(), later: true, text: '#storefront panel — held words' }];
  k.h.state.session.suggestion = 'run the tests';
  const info = await until(async () => { await get(`thread?session=${k.id}`); const h = (await get('state')).body.hosted?.[k.id]; return h?.queued?.length ? h : null; });
  assert.deepEqual(info.queued.map((x) => [x.text, x.later]), [['held words', true]]);
  assert.equal(info.suggestion, 'run the tests');
  const uuid = info.queued[0].uuid;
  const took = await post('queue-take', { session: k.id, uuid });
  assert.equal(took.body.text, 'held words', JSON.stringify(took.body));
  assert.equal((await post('queue-now', { session: k.id, uuid })).status, 200);
  assert.deepEqual(k.h.said('sendNow').at(-1), [k.id, uuid]);
  assert.equal((await post('run-background', { session: k.id, use: 'toolu_x' })).status, 200);
  assert.deepEqual(k.h.said('background').at(-1), [k.id, 'toolu_x']);
  k.h.state.session.queued = [];
});

both('a permission prompt is shown and allowed for good', async (k) => {
  const { get, post } = rig;
  const id = `req-${k.where}`;
  k.h.state.session.requests = [{ id, kind: 'permission', tool: 'Bash', input: { command: 'ls' }, asked_at: new Date().toISOString(), suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'ls' }], behavior: 'allow', destination: 'session' }] }];
  const held = await until(async () => { await get(`thread?session=${k.id}`); return (await get('state')).body.chat_prompts?.[k.id]; });
  assert.equal(held.id, id);
  assert.ok(held.always?.length);
  const r = await post('chat-answer', { id, decision: 'always' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [session, request, result] = k.h.said('answer').at(-1);
  assert.deepEqual([session, request, result.behavior, result.updatedPermissions.length], [k.id, id, 'allow', 1]);
  k.h.state.session.requests = [];
});

both('a shell command runs in its folder and it is handed what was printed', async (k) => {
  const { post } = rig;
  const n = k.h.said('send').length;
  const r = await post('task-send', { ref: k.ref, text: '!cat notes.txt' });
  assert.ok(r.body.shell, JSON.stringify(r.body));
  const [, sent] = await until(async () => k.h.said('send')[n]);
  assert.equal(sent.text, `<bash-input>cat notes.txt</bash-input>\n<bash-stdout>two on ${k.where}\n</bash-stdout><bash-stderr></bash-stderr>`);
});

both('the limit wait, pins, rename, seen and resolve are this task’s', async (k) => {
  const { get, post } = rig;
  k.h.state.session.limit = { resetsAt: Math.floor(Date.now() / 1000) + 3600 };
  await until(async () => { await get(`thread?session=${k.id}`); return (await get('state')).body.hosted?.[k.id]?.limit; });
  const wait = await post('limit-wait', { ref: k.ref, on: true });
  assert.equal(wait.status, 200, JSON.stringify(wait.body));
  assert.ok((await get('state')).body.limit_waits[`task:${k.ref}`]);
  assert.equal((await post('limit-wait', { ref: k.ref, on: false })).status, 200);
  assert.equal((await post('mark', { key: `task:${k.ref}`, pinned: true })).status, 200);
  assert.ok((await get('state')).body.marks[`task:${k.ref}`].pinned);
  assert.equal((await get(`task?ref=${k.ref}`)).status, 200);
  assert.equal((await post('task-rename', { ref: k.ref, name: `Renamed ${k.where}` })).status, 200);
  assert.equal((await post('task-seen', { ref: k.ref })).status, 200);
  assert.equal((await post('task-dismiss', { ref: k.ref })).status, 200);
});

const upload = async (name, bytes) => (await fetch(`${rig.at}/api/upload?name=${name}`, { method: 'POST', headers: { origin: rig.at, 'content-type': 'application/octet-stream' }, body: bytes })).json();

both('files attached to a message are where the task can read them, held for later too', async (k) => {
  const { post } = rig;
  for (const later of [false, true]) {
    const up = await upload('shot.png', `png ${k.where} ${later}`);
    const n = k.h.said('send').length;
    const r = await post('task-send', { ref: k.ref, text: 'look', files: [up.id], ...(later ? { later } : {}) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const [, sent] = await until(async () => k.h.said('send')[n]);
    const path = /\[Attached image: ([^\]]+)\]/.exec(sent.text)[1];
    assert.equal(readFileSync(path, 'utf8'), `png ${k.where} ${later}`);
    assert.equal(Boolean(sent.later), later);
  }
});

both('a picture in its folder is drawn, and what runs beside it is told, a helper’s own commands too', async (k) => {
  const { get, post } = rig;
  writeFileSync(join(k.side.project, 'dot.png'), `dot ${k.where}`);
  assert.equal((await get(`files/raw?${q({ session: k.id, path: 'dot.png' })}`)).body, `dot ${k.where}`);
  const tasks = join(k.side.home, 'tasks');
  mkdirSync(tasks, { recursive: true });
  writeFileSync(join(tasks, 'bg1.output'), `printed on ${k.where}\n`);
  writeFileSync(join(tasks, 'bg9.output'), `helper’s on ${k.where}\n`);
  const at = new Date().toISOString();
  const rec = (o) => `${JSON.stringify({ timestamp: at, cwd: k.side.project, uuid: `u${Math.random()}`, ...o })}\n`;
  const call = (id, name, input) => rec({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
  const answered = (id, content, more = {}) => rec({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] }, ...more });
  const left = (id) => `Command running in background with ID: ${id}. Output is being written to: ${join(tasks, `${id}.output`)}. You will be notified when it completes.`;
  appendFileSync(k.file, rec({ type: 'user', origin: { kind: 'human' }, message: { content: 'go on' } })
    + call('t_bg', 'Bash', { command: 'sleep 99', description: 'wait', run_in_background: true }) + answered('t_bg', left('bg1'))
    + call('t_agent', 'Agent', { description: 'helper', run_in_background: true }) + answered('t_agent', 'launched', { toolUseResult: { isAsync: true, agentId: 'h1' } }));
  const subs = join(dirname(k.file), k.id, 'subagents');
  mkdirSync(subs, { recursive: true });
  writeFileSync(join(subs, 'agent-h1.meta.json'), JSON.stringify({ toolUseId: 't_agent', description: 'helper' }));
  const side = (o) => rec({ isSidechain: true, ...o });
  writeFileSync(join(subs, 'agent-h1.jsonl'), side({ type: 'user', message: { content: 'go' } })
    + side({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'make', description: 'build', run_in_background: true } }] } })
    + side({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'b1', content: left('bg9') }] } }));
  const jobs = await until(async () => { await get(`thread?session=${k.id}`); const d = (await get(`jobs?session=${k.id}&open=bg1`)).body; return d.jobs.h1?.subs && d.jobs.bg1?.out ? d : null; });
  assert.equal(jobs.jobs.bg1.out, `printed on ${k.where}\n`);
  assert.deepEqual(jobs.jobs.h1.subs.map((s) => [s.id, s.doing]), [['bg9', `helper’s on ${k.where}`]]);
  assert.equal(jobs.unseen, undefined);
  assert.equal((await post('job-stop', { session: k.id, job: 'bg9' })).status, 200);
  assert.deepEqual(k.h.said('stopJob').at(-1), [k.id, 'bg9']);
});

test('a task whose computer can’t be reached is said so: never read from this computer’s disk by that one’s paths', async () => {
  const { get, down, hubRun, hub } = rig;
  const away = rig.kinds[1];
  const row = async () => (await get('state')).body.channels.flatMap((c) => c.tasks).find((t) => t.session_id === away.id);
  rmSync(join(hub.dir, 'remote.json'), { force: true });
  assert.equal((await hubRun(['look-far'])).code, 0);
  const was = await row();
  assert.equal(was.reach.connected, true);
  assert.ok(was.reach.heard_at);
  writeFileSync(down, '');
  try {
    rmSync(join(hub.dir, 'remote.json'), { force: true });
    assert.equal((await hubRun(['look-far'])).code, 0);
    const now = await row();
    assert.equal(now.reach.connected, false);
    // What runs beside it there isn't asked for (the list says it is away), and its output files, which name paths
    // on that computer, are not read here: the page is told it can't see them.
    const jobs = (await get(`jobs?session=${away.id}&open=bg1`)).body;
    assert.equal(jobs.unseen, 'far');
    assert.equal(jobs.jobs.bg1, undefined);
    assert.equal(jobs.jobs.h1, undefined);
  } finally { rmSync(down, { force: true }); }
  rmSync(join(hub.dir, 'remote.json'), { force: true });
  assert.equal((await hubRun(['look-far'])).code, 0);
  assert.equal((await row()).reach.connected, true);
  // Back: it is asked again, and answers.
  const jobs = await until(async () => { const d = (await get(`jobs?session=${away.id}`)).body; return d.unseen ? null : d; });
  assert.equal(jobs.jobs.bg1?.out, undefined);
});

both('moved to another channel, it is still the same session', async (k) => {
  const { get, post } = rig;
  await post('channel-create', { name: 'other' });
  const moved = await post('task-move', { ref: k.ref, channel: 'other' });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal((await get(`commands?${q({ ref: k.ref })}`)).body.how, 'full');
  const n = k.h.said('send').length;
  assert.equal((await post('task-send', { ref: k.ref, text: 'still you' })).status, 200);
  assert.match((await until(async () => k.h.said('send')[n]))[1].text, /still you$/);
});

// The events a page is sent while it shows one conversation.
async function watching(session) {
  const stop = new AbortController();
  const got = [];
  const r = await fetch(`${rig.at}/api/events?thread=${session}`, { signal: stop.signal });
  (async () => {
    let buf = '';
    for await (const chunk of r.body) {
      buf += Buffer.from(chunk).toString('utf8');
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const lines = buf.slice(0, i).split('\n');
        buf = buf.slice(i + 2);
        const name = lines.find((l) => l.startsWith('event: '))?.slice(7);
        const data = lines.find((l) => l.startsWith('data: '))?.slice(6);
        if (name && data) got.push({ name, data: JSON.parse(data) });
      }
    }
  })().catch(() => {});
  const last = (name) => got.filter((e) => e.name === name && e.data.session === session).at(-1)?.data;
  return { last, close: () => stop.abort() };
}
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const writing = (partial) => ({ partial, progress: { phase: 'writing', tokens: 1, thought: '', since: 1 } });

both('while a page shows it, the reply being written, thinking, tokens and compacting are told as they happen', async (k) => {
  const page = await watching(k.id);
  try {
    k.h.work({ partial: 'Half a rep', progress: { phase: 'thinking', tokens: 5, thought: 'Let me see.', since: 1 } });
    await until(async () => page.last('partial')?.text === 'Half a rep' && page.last('progress')?.thought === 'Let me see.');
    assert.equal(page.last('progress').tokens, 5);
    k.h.work(writing('Half a reply, and'));
    await until(async () => page.last('partial')?.text === 'Half a reply, and' && page.last('progress')?.phase === 'writing');
    k.h.work({ partial: '', progress: { phase: 'compacting', tokens: 40, thought: '', since: 3 } });
    await until(async () => page.last('partial')?.text === '' && page.last('progress')?.phase === 'compacting');
    k.h.work(writing('The last words'));
    await until(async () => page.last('partial')?.text === 'The last words');
    k.h.idle();
    await until(async () => page.last('partial')?.text === '' && page.last('progress')?.phase === null);
  } finally { page.close(); k.h.idle(); }
});

test('another computer is asked what a turn is doing only while a page shows the task and it works', async () => {
  const k = rig.kinds[1];
  // How many more times it is asked over two seconds.
  const asked = async () => { await pause(300); const n = rig.turns(); await pause(2000); return rig.turns() - n; };
  // Not working: a page that shows it asks nothing.
  let page = await watching(k.id);
  assert.equal(await asked(), 0);
  k.h.work(writing('Writing'));
  await until(async () => page.last('partial')?.text === 'Writing');
  // The turn ends: asking stops, and nothing watches the host there.
  k.h.idle();
  await until(async () => page.last('partial')?.text === '');
  await pause(2000);
  assert.equal(await asked(), 0);
  // The page goes while it works: the call under way ends by itself, and no other follows.
  k.h.work(writing('Writing again'));
  await until(async () => page.last('partial')?.text === 'Writing again');
  page.close();
  await pause(100);
  k.h.work(writing('Writing again, more'));
  await pause(1500);
  assert.equal(await asked(), 0);
  // It ended unwatched: a page that comes back is not shown the old words.
  k.h.idle();
  page = await watching(k.id);
  await pause(2000);
  assert.ok(!page.last('partial')?.text);
  page.close();
});

test('a computer on an older channels is asked once, and its task shows as it did', async () => {
  const k = rig.kinds[1];
  rig.older(true);
  const before = rig.turns();
  const page = await watching(k.id);
  try {
    k.h.work(writing('Unseen'));
    await until(async () => rig.turns() > before);
    await pause(2500);
    assert.equal(rig.turns() - before, 1);
    assert.equal(page.last('partial'), undefined);
    assert.equal((await rig.get(`thread?session=${k.id}`)).body.working, true);
  } finally { page.close(); k.h.idle(); rig.older(false); }
});

test('a download too big for one answer from another computer says so', async () => {
  const k = rig.kinds[1];
  writeFileSync(join(k.side.project, 'big.bin'), randomBytes(3_000_000));
  const r = await rig.get(`files/download?${q({ session: k.id, path: 'big.bin' })}`);
  assert.equal(r.status, 422);
  assert.equal(r.body.error, 'That file is too big to download from far: about 3 MB compressed is the most from another computer.');
});

test('a computer or a session host that hasn’t updated is answered with a line, not with nothing', async () => {
  // A host from before queueing offers no queue and no suggestion.
  const h = { state: 'idle', queued: [], suggestion: 's', requests: [] };
  assert.deepEqual(['queued' in farHost(h, 2), 'queued' in farHost(h), 'queued' in farHost(h, 3)], [false, false, true]);
  // A computer whose channels doesn't know a request says so, naming it.
  const far = createFar({ dir: tmpdir(), features: ['task-web'], run: async () => ({ code: 1, out: '', err: 'This computer’s channels is too old to web.' }) });
  await assert.rejects(() => far.web(`desk/${AWAY}`, { method: 'POST', path: 'queue-take' }), /desk runs an older channels, so this can’t be done from here until it updates\./);
});
