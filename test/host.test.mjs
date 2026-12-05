// The session host (bin/host/): messages journalled and delivered in their turn, what a session asks answered, and
// everything brought back after the host is killed. The Agent SDK is stood in for by a fake `query`, so no test needs
// Claude Code or an account; what the real one does is in docs/programmatic-sessions-research.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkoutOf, createHost, lostWords, RESUMED } from '../bin/host/host.mjs';
import { hostClient, HostGone } from '../bin/host/client.mjs';
import { killLeft, startedAt, alive } from '../bin/host/procs.mjs';
import { serveHost } from '../bin/host/server.mjs';
import { readJournal, socketPath } from '../bin/host/store.mjs';

const ID = '7d1f3c2a-5b6e-4f80-9a1b-2c3d4e5f6a7b';
const until = async (test_, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = test_(); if (v) return v; await new Promise((r) => setTimeout(r, 5)); }
  throw new Error('never came');
};
const tick = () => new Promise((r) => setTimeout(r, 20));

// A fake `query`: records what it was given and pushed, and says only what a test makes it say.
function fakeSdk() {
  const sessions = [];
  const query = ({ prompt, options }) => {
    const out = [];
    let wake = null;
    let over = false;
    let failure = null;
    const s = {
      options,
      pushed: [],
      interrupted: 0,
      closed: false,
      say(m) { out.push(m); wake?.(); },
      state(state) { s.say({ type: 'system', subtype: 'session_state_changed', state }); },
      take(i = s.pushed.length - 1) { const u = s.pushed[i].uuid; s.say({ type: 'command_lifecycle', command_uuid: u, state: 'started' }); s.state('running'); },
      done(i = s.pushed.length - 1) { s.say({ type: 'command_lifecycle', command_uuid: s.pushed[i].uuid, state: 'completed' }); s.say({ type: 'result', subtype: 'success', result: 'ok' }); s.state('idle'); },
      background(tasks) { s.say({ type: 'system', subtype: 'background_tasks_changed', tasks }); },
      die(message = 'exit 1') { failure = new Error(message); over = true; wake?.(); },
      ask(tool, input, id = 'toolu_1') { return options.canUseTool(tool, input, { toolUseID: id, signal: new AbortController().signal }); },
    };
    (async () => {
      for await (const m of prompt) s.pushed.push(m);
      over = true;
      s.closed = true;
      wake?.();
    })();
    sessions.push(s);
    const q = (async function* () {
      for (;;) {
        while (out.length) yield out.shift();
        if (failure) throw failure;
        if (over) return;
        await new Promise((r) => { wake = r; });
      }
    })();
    return Object.assign(q, {
      interrupt: async () => { s.interrupted += 1; },
      setModel: async (m) => { s.model = m; },
      stopTask: async (id) => { s.stopped = id; },
      askSideQuestion: async (question, o) => { s.aside = { question, options: o }; return question === 'nothing' ? null : { response: `about ${question}` }; },
      initializationResult: async () => ({ commands: [{ name: 'compact' }] }),
      close: () => { over = true; wake?.(); },
    });
  };
  return { sessions, query: async () => query, last: () => sessions.at(-1) };
}

function setup(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'channels-host-')));
  const hosts = [];
  t.after(() => { for (const h of hosts) h.stop(); rmSync(root, { recursive: true, force: true }); });
  const dir = join(root, 'store');
  const cwd = join(root, 'projects');
  mkdirSync(cwd, { recursive: true });
  const sdk = fakeSdk();
  const make = (more = {}) => {
    const h = createHost({ dir, home: root, env: () => ({ PATH: '/usr/bin:/bin' }), query: sdk.query, againMs: 5, heldMs: 5, live: () => new Map(), kill: async () => false, ...more });
    hosts.push(h);
    return h;
  };
  const spec = (more = {}) => ({ cwd, claude: '/usr/bin/true', permissionMode: 'auto', append: 'Be brief.', ...more });
  const transcript = (text) => { const d = join(root, '.claude', 'projects', 'p'); mkdirSync(d, { recursive: true }); writeFileSync(join(d, `${ID}.jsonl`), text); };
  return { root, dir, sdk, make, spec, transcript, journal: () => readJournal(dir).sessions[ID] };
}

test('a question aside is answered by the session and adds nothing to what it is given', async (t) => {
  const { sdk, make, spec, journal } = setup(t);
  const host = make();
  host.register(ID, { name: '#shop', tag: { kind: 'chat' }, spec: spec() });
  const history = [{ question: 'a', response: 'b' }];
  assert.deepEqual(await host.side(ID, { question: 'the folder?', history }), { answer: 'about the folder?' });
  assert.deepEqual(sdk.last().aside, { question: 'the folder?', options: { history } });
  assert.deepEqual([sdk.last().pushed, journal().queue], [[], []]);
  await assert.rejects(host.side(ID, { question: 'nothing' }), /nothing in this conversation/);
  await assert.rejects(host.side(ID, { question: ' ' }), /Nothing to ask/);
});

test('a message is journalled before the answer, then given to a new session labelled as the person’s', async (t) => {
  const { sdk, make, spec, journal } = setup(t);
  const host = make();
  host.register(ID, { name: '#shop', tag: { kind: 'chat' }, spec: spec({ pathPrefix: ['/opt/bin'], env: { CHANNELS_DIR: '/s' } }) });
  host.send(ID, { uuid: 'u1', text: 'Add pickup.' });
  assert.deepEqual(journal().queue.map((i) => [i.uuid, i.text, i.from]), [['u1', 'Add pickup.', 'person']], 'on disk already');
  const s = await until(() => sdk.last()?.pushed.length && sdk.last());
  assert.deepEqual([s.pushed[0].uuid, s.pushed[0].message.content, s.pushed[0].origin], ['u1', 'Add pickup.', { kind: 'human' }]);
  assert.equal(s.options.sessionId, ID);
  assert.equal(s.options.resume, undefined);
  assert.equal(s.options.permissionMode, 'auto');
  assert.deepEqual(s.options.systemPrompt, { type: 'preset', preset: 'claude_code', append: 'Be brief.' });
  assert.equal(s.options.env.PATH, '/opt/bin:/usr/bin:/bin');
  assert.equal(s.options.env.CHANNELS_DIR, '/s');
  assert.equal(s.options.env.CLAUDE_CODE_ARTIFACT, '1');
  assert.equal(s.options.env.CLAUDE_CODE_ENABLE_TODO_TOOLS, '1', 'a session with no terminal keeps a to-do list too');
  assert.equal(s.options.env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS, '1');
  s.take();
  await until(() => host.summary(ID).state === 'running');
  assert.equal(journal().queue.length, 1, 'kept until the turn has taken it');
  s.done();
  await until(() => host.summary(ID).state === 'idle' && !journal().queue.length);
  // The same message again is once.
  host.send(ID, { uuid: 'u2', text: 'Again.' });
  host.send(ID, { uuid: 'u2', text: 'Again.' });
  await until(() => s.pushed.length === 2);
  await tick();
  assert.equal(s.pushed.length, 2);
});

test('a turn is timed from the message that starts it, never from the turn before', async (t) => {
  const { sdk, make, spec } = setup(t);
  const host = make();
  host.register(ID, { name: 'chat', spec: spec() });
  assert.equal(host.summary(ID).turnAt, null);
  host.send(ID, { uuid: 'u1', text: 'Go.' });
  const sent = host.summary(ID).turnAt;
  assert.ok(sent, 'known from the send, before the session has it');
  const s = await until(() => sdk.last()?.pushed.length && sdk.last());
  s.take();
  await until(() => host.summary(ID).state === 'running');
  assert.equal(host.summary(ID).turnAt, sent);
  s.done();
  await until(() => host.summary(ID).state === 'idle');
  assert.equal(host.summary(ID).turnAt, null);
  await new Promise((r) => setTimeout(r, 15));
  host.send(ID, { uuid: 'u2', text: 'Again.' });
  const next = host.summary(ID).turnAt;
  assert.ok(next > sent);
  await until(() => s.pushed.length === 2);
  s.take();
  await until(() => host.summary(ID).state === 'running');
  assert.equal(host.summary(ID).turnAt, next);
});

test('the person’s words go mid-turn; anything else waits until the session is idle, one at a time', async (t) => {
  const { sdk, make, spec } = setup(t);
  const host = make();
  host.register(ID, { name: 'chat', spec: spec() });
  host.send(ID, { uuid: 'u1', text: 'Go.' });
  const s = await until(() => sdk.last()?.pushed.length && sdk.last());
  s.take();
  await tick();
  host.send(ID, { uuid: 'n1', text: '[task notice] one finished', from: 'other' });
  host.send(ID, { uuid: 'n2', text: '[task notice] two finished', from: 'other' });
  host.send(ID, { uuid: 'u2', text: 'Also say PLUM.' });
  await until(() => s.pushed.length === 2);
  assert.equal(s.pushed[1].uuid, 'u2');
  assert.equal(host.summary(ID).waiting, 2);
  s.say({ type: 'command_lifecycle', command_uuid: 'u2', state: 'completed' });
  s.done(0);
  await until(() => s.pushed.length === 3);
  await tick();
  assert.equal(s.pushed.length, 3, 'the second notice waits for the first one’s turn');
  assert.deepEqual([s.pushed[2].uuid, s.pushed[2].origin], ['n1', undefined]);
  s.take();
  s.done();
  await until(() => s.pushed.length === 4 && s.pushed[3].uuid === 'n2');
});

test('a permission and a question come out as requests and take their answers back', async (t) => {
  const { sdk, make, spec } = setup(t);
  const host = make();
  host.register(ID, { name: 'chat', spec: spec({ readable: ['/s/uploads'] }) });
  host.send(ID, { text: 'Go.' });
  const s = await until(() => sdk.last()?.pushed.length && sdk.last());
  s.take();
  const allowed_ = s.ask('Read', { file_path: '/s/uploads/abc.png' }, 'r0');
  assert.deepEqual(await allowed_, { behavior: 'allow', updatedInput: { file_path: '/s/uploads/abc.png' } }, 'a file the person attached needs no asking');
  const first = s.ask('Bash', { command: 'rm x' });
  const q = s.ask('AskUserQuestion', { questions: [{ question: 'Which?', options: [] }] }, 'toolu_2');
  await until(() => host.summary(ID).requests.length === 2);
  assert.deepEqual(host.summary(ID).requests.map((r) => [r.id, r.kind, r.tool]), [['toolu_1', 'permission', 'Bash'], ['toolu_2', 'question', 'AskUserQuestion']]);
  host.answer(ID, 'toolu_1', { behavior: 'deny', message: 'No.' });
  host.answer(ID, 'toolu_2', { behavior: 'allow', updatedInput: { answers: { 'Which?': 'Red' } } });
  assert.deepEqual(await first, { behavior: 'deny', message: 'No.' });
  assert.deepEqual((await q).updatedInput.answers, { 'Which?': 'Red' });
  assert.equal(host.summary(ID).requests.length, 0);
  assert.throws(() => host.answer(ID, 'toolu_1', { behavior: 'allow' }), /already answered/);
});

test('a host that starts again resumes a turn that was under way, says what happened, and sends what was never taken', async (t) => {
  const { sdk, make, spec, transcript, journal } = setup(t);
  const first = make();
  first.register(ID, { name: 'chat', spec: spec() });
  first.send(ID, { uuid: 'u1', text: 'Run it.' });
  const s = await until(() => sdk.last()?.pushed.length && sdk.last());
  s.take();
  s.background([{ task_id: 'bg1', description: 'dev server', task_type: 'local_bash' }]);
  await until(() => journal().background.length === 1);
  first.send(ID, { uuid: 'u2', text: 'Also say PLUM.' });
  await until(() => s.pushed.length === 2);
  first.stop(); // killed: nothing is tidied
  transcript('{"uuid":"u1"}\n');
  const second = make();
  await second.start();
  const again = await until(() => sdk.sessions.length === 2 && sdk.last().pushed.length === 3 && sdk.last());
  assert.equal(again.options.resume, ID);
  assert.deepEqual(again.pushed.map((m) => m.message.content), [RESUMED, lostWords([{ description: 'dev server' }]), 'Also say PLUM.']);
  assert.equal(again.pushed[0].origin, undefined, 'the host’s words are never labelled the person’s');
});

test('a turn the person stopped is not brought back, and an idle session isn’t opened at start', async (t) => {
  const { sdk, make, spec, transcript } = setup(t);
  const first = make();
  first.register(ID, { name: 'chat', spec: spec() });
  first.send(ID, { uuid: 'u1', text: 'Run it.' });
  const s = await until(() => sdk.last()?.pushed.length && sdk.last());
  s.take();
  await tick();
  await first.interrupt(ID);
  assert.equal(s.interrupted, 1);
  first.stop();
  transcript('{"uuid":"u1"}\n');
  const second = make();
  await second.start();
  await tick();
  assert.equal(sdk.sessions.length, 1);
});

test('a claude that keeps dying is given up on after a few tries, and the person writing again tries once more', async (t) => {
  const { sdk, make, spec, transcript } = setup(t);
  const host = make();
  host.register(ID, { name: 'chat', spec: spec() });
  host.send(ID, { uuid: 'u1', text: 'Run it.' });
  transcript('{"uuid":"u1"}\n');
  for (let n = 1; n <= 4; n++) {
    const s = await until(() => sdk.sessions.length === n && sdk.last().pushed.length && sdk.last());
    s.take(0);
    await tick();
    s.die();
  }
  await until(() => host.summary(ID).failed);
  assert.equal(sdk.sessions.length, 4);
  assert.match(host.summary(ID).failed, /brought back 3 times/);
  host.send(ID, { uuid: 'u9', text: 'Try again.' });
  await until(() => sdk.sessions.length === 5 && sdk.last().pushed.some((m) => m.uuid === 'u9'));
  assert.equal(host.summary(ID).failed, null);
});

test('a session another process holds is waited for, never opened twice', async (t) => {
  const { sdk, make, spec } = setup(t);
  let held = true;
  const host = make({ live: () => (held ? new Map([[ID, { pid: process.pid }]]) : new Map()) });
  host.register(ID, { name: 'chat', spec: spec() });
  host.send(ID, { uuid: 'u1', text: 'Hello.' });
  await until(() => host.summary(ID).blocked);
  assert.match(host.summary(ID).blocked, /open somewhere else/);
  assert.equal(sdk.sessions.length, 0);
  held = false;
  await until(() => sdk.last()?.pushed.length === 1);
});

test('a changed spec is taken up once the session is idle, in the same conversation', async (t) => {
  const { sdk, make, spec, transcript } = setup(t);
  const host = make();
  host.register(ID, { name: 'chat', spec: spec() });
  host.send(ID, { uuid: 'u1', text: 'Go.' });
  const s = await until(() => sdk.last()?.pushed.length && sdk.last());
  s.take();
  await tick();
  transcript('{"uuid":"u1"}\n');
  host.register(ID, { name: 'chat', spec: spec({ append: 'New instructions.' }) });
  await tick();
  assert.equal(s.closed, false, 'not mid-turn');
  s.done();
  await until(() => s.closed);
  host.send(ID, { uuid: 'u2', text: 'Next.' });
  const t2 = await until(() => sdk.sessions.length === 2 && sdk.last().pushed.length && sdk.last());
  assert.equal(t2.options.systemPrompt.append, 'New instructions.');
  assert.equal(t2.options.resume, ID);
});

test('a session left running across a Claude Code update takes its next message on the new program', async (t) => {
  const { root, sdk, make, spec, transcript } = setup(t);
  const claude = join(root, 'claude');
  writeFileSync(claude, '#!/bin/sh\n', { mode: 0o755 });
  const host = make();
  host.register(ID, { name: 'chat', spec: spec({ claude }) });
  host.send(ID, { uuid: 'u1', text: 'Go.' });
  const s = await until(() => sdk.last()?.pushed.length && sdk.last());
  s.take();
  s.done();
  transcript('{"uuid":"u1"}\n');
  await tick();
  host.send(ID, { uuid: 'u2', text: 'Same program: same process.' });
  await until(() => s.pushed.length === 2);
  s.take();
  s.done();
  await tick();
  writeFileSync(claude, '#!/bin/sh\n# newer\n');
  assert.equal(s.closed, false, 'nothing ends until there is something to say');
  host.send(ID, { uuid: 'u3', text: 'Next.' });
  const t2 = await until(() => sdk.sessions.length === 2 && sdk.last().pushed.length && sdk.last());
  assert.equal(s.closed, true);
  assert.equal(t2.options.resume, ID);
  assert.deepEqual(t2.pushed.map((m) => m.uuid), ['u3']);
});

test('an asked-for stop takes no new turn and ends once every turn and background job has', async (t) => {
  const { sdk, make, spec, journal } = setup(t);
  const host = make();
  host.register(ID, { name: 'chat', spec: spec() });
  host.send(ID, { uuid: 'u1', text: 'Go.' });
  const s = await until(() => sdk.last()?.pushed.length && sdk.last());
  s.take();
  s.background([{ task_id: 'bg1', description: 'build' }]);
  await tick();
  let ended = false;
  const done = host.drain({ pollMs: 5 }).then(() => { ended = true; });
  host.send(ID, { uuid: 'u2', text: 'After the update.' });
  s.done(0);
  await tick();
  assert.equal(ended, false, 'a background job is still running');
  assert.equal(s.pushed.length, 1, 'no new turn');
  s.background([]);
  await done;
  assert.deepEqual(journal().queue.map((i) => i.uuid), ['u2'], 'and what came in meanwhile is kept for the next start');
});

test('forgetting a session ends its process first, and not while it works', async (t) => {
  const { sdk, make, spec, journal } = setup(t);
  const host = make();
  host.register(ID, { name: 'chat', spec: spec() });
  host.send(ID, { text: 'Go.' });
  const s = await until(() => sdk.last()?.pushed.length && sdk.last());
  s.take();
  await tick();
  assert.deepEqual(await host.forget(ID), { busy: true });
  s.done();
  await until(() => host.summary(ID).state === 'idle');
  assert.deepEqual(await host.forget(ID), { ok: true });
  assert.equal(s.closed, true);
  assert.equal(journal(), undefined);
});

test('what a host left running is ended with its children, and a reused pid is left alone', async (t) => {
  const child = spawn('/bin/sh', ['-c', 'sleep 30 & echo $!; wait'], { stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } });
  const grandchild = Number(await new Promise((r) => child.stdout.once('data', (d) => r(`${d}`.trim()))));
  const started = startedAt(child.pid);
  assert.ok(started);
  assert.equal(await killLeft({ pid: child.pid, started: 'Thu Jan  1 00:00:00 1970' }), false);
  assert.equal(alive(child.pid), true);
  assert.equal(await killLeft({ pid: child.pid, started }), true);
  await until(() => !alive(grandchild));
});

test('the socket API: calls, the stream of events, and a plain answer when no host runs', async (t) => {
  const { dir, sdk, make, spec } = setup(t);
  const client = hostClient(dir);
  await assert.rejects(client.status(), HostGone);
  const host = make();
  mkdirSync(join(dir, 'host'), { recursive: true });
  const server = serveHost({ host, socket: socketPath(dir), about: { code: 'abc' }, partialMs: 1 });
  await server.listen();
  const events = [];
  const stop = client.watch((e) => events.push(e));
  t.after(() => { stop(); server.close(); });
  assert.equal((await client.status()).code, 'abc');
  await client.register(ID, { name: 'chat', spec: spec() });
  await client.send(ID, { uuid: 'u1', text: 'Hi.' });
  const s = await until(() => sdk.last()?.pushed.length && sdk.last());
  s.take();
  s.say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hel' } }, parent_tool_use_id: null });
  s.say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'lo' } }, parent_tool_use_id: null });
  await until(() => events.some((e) => e.type === 'partial' && e.text === 'Hello'));
  assert.equal(events[0].type, 'hello');
  assert.ok(events.some((e) => e.type === 'session' && e.session.state === 'running'));
  assert.deepEqual((await client.ask(ID, 'init')).commands, [{ name: 'compact' }]);
  await client.model(ID, 'opus');
  assert.equal(s.model, 'opus');
  await assert.rejects(client.answer(ID, 'nope', { behavior: 'allow' }), /already answered/);
  assert.equal((readFileSync(join(dir, 'host', 'journal.json'), 'utf8').match(/"opus"/g) ?? []).length, 1);
});

// Issue #136: a resume Claude Code refuses ends the process before it takes anything.
test('a session last inside a worktree is resumed from its checkout; a new one starts where it was told', async (t) => {
  const { root, sdk, make, spec, transcript } = setup(t);
  const repo = join(root, 'projects', 'app');
  const inside = join(repo, '.claude', 'worktrees', 'feat', 'x', 'web');
  mkdirSync(inside, { recursive: true });
  assert.equal(checkoutOf(inside), repo);
  assert.equal(checkoutOf(repo), repo);
  const host = make();
  host.register(ID, { spec: spec({ cwd: inside }) });
  host.send(ID, { uuid: 'u1', text: 'Start.' });
  assert.equal((await until(() => sdk.last()?.pushed.length && sdk.last())).options.cwd, inside, 'a first start is where it was asked for');
  host.stop();
  transcript('{}\n');
  const next = make();
  await next.start();
  next.send(ID, { uuid: 'u2', text: 'On.' });
  const s = await until(() => sdk.sessions.length > 1 && sdk.last());
  assert.equal(s.options.resume, ID);
  assert.equal(s.options.cwd, repo);
});

// Every claude made from now on ends at once, as one whose resume is refused does.
const dying = (sdk, message, stop = () => false) => {
  let seen = 0;
  const t = setInterval(() => { while (seen < sdk.sessions.length) { const s = sdk.sessions[seen++]; if (!stop()) s.die(message); } }, 1);
  t.unref();
  return () => clearInterval(t);
};

test('a start that keeps failing is given up: the error shown, the message kept, a new message tries again', async (t) => {
  const { sdk, make, spec, journal } = setup(t);
  const host = make();
  host.register(ID, { spec: spec() });
  let mended = false;
  t.after(dying(sdk, 'Claude Code returned an error result: Error: The worktree refused. Error: The worktree refused.', () => mended));
  host.send(ID, { uuid: 'u1', text: 'Go on.' });
  await until(() => journal().failed);
  await tick();
  assert.equal(sdk.sessions.length, 4, 'and no more');
  assert.equal(journal().failed, 'It didn’t start, 4 times in a row: The worktree refused. Its messages are kept; send one to try again.');
  assert.ok(journal().failedAt);
  assert.deepEqual(journal().queue.map((i) => i.uuid), ['u1']);
  assert.equal(host.quiet(), true, 'nothing holds an update back');
  mended = true;
  host.send(ID, { uuid: 'u2', text: 'Now?' });
  const s = await until(() => sdk.sessions.length === 5 && sdk.last().pushed.length === 2 && sdk.last());
  assert.deepEqual(s.pushed.map((p) => p.uuid), ['u1', 'u2']);
  assert.equal(journal().failed, null);
});

test('while a failed start is tried again the session says it is stalled; dismissed, nothing more is tried', async (t) => {
  const { sdk, make, spec, journal } = setup(t);
  const host = make({ againMs: 40 });
  host.register(ID, { spec: spec() });
  host.send(ID, { uuid: 'u1', text: 'Go on.' });
  await until(() => sdk.sessions.length === 1 && sdk.last().pushed.length);
  sdk.last().die();
  await until(() => host.summary(ID).stalled);
  const since = new Date(Date.now() + 1).toISOString();
  await host.rest(ID, { since });
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(sdk.sessions.length, 1);
  assert.deepEqual([host.summary(ID).off, host.summary(ID).stalled, journal().queue.length, host.quiet()], [true, false, 1, true]);
  // Nor by a host that starts again.
  host.stop();
  const next = make();
  await next.start();
  await tick();
  assert.equal(sdk.sessions.length, 1);
  // The person writing again is a new try, and the same dismissal heard again doesn't stop it.
  next.send(ID, { uuid: 'u2', text: 'Back.' });
  await until(() => sdk.sessions.length === 2 && sdk.last().pushed.length === 2);
  await next.rest(ID, { since });
  assert.equal(next.summary(ID).off, false);
});

test('waiting for another program to let a session go ends too', async (t) => {
  const { sdk, make, spec, journal } = setup(t);
  const host = make({ live: () => new Map([[ID, { pid: process.pid }]]), heldForMs: 30 });
  host.register(ID, { spec: spec() });
  host.send(ID, { uuid: 'u1', text: 'Go on.' });
  await until(() => journal().failed);
  assert.match(journal().failed, /open somewhere else .*stayed open too long/);
  assert.deepEqual([journal().queue.length, sdk.sessions.length], [1, 0]);
});

test('the channel’s chat writes to a task mid-turn too, and never as the person', async (t) => {
  const { sdk, make, spec, journal } = setup(t);
  const host = make();
  host.register(ID, { name: 'task', spec: spec() });
  host.send(ID, { uuid: 'u1', text: 'Go.' });
  const s = await until(() => sdk.last()?.pushed.length && sdk.last());
  s.take();
  await tick();
  host.send(ID, { uuid: 'c1', text: '#shop chat (another session, not your user) — Also say PLUM.', from: 'chat' });
  await until(() => s.pushed.length === 2);
  assert.deepEqual([s.pushed[1].uuid, s.pushed[1].origin], ['c1', undefined], 'handed over at once, with no human mark');
  assert.equal(journal().queue.find((i) => i.uuid === 'c1').from, 'chat');
  // It is not the person's to take back or send now, and not among what they see waiting.
  assert.deepEqual(host.summary(ID).queued.map((q) => q.uuid), []);
  await assert.rejects(host.takeBack(ID, 'c1'), /already been read/);
  assert.throws(() => host.send(ID, { text: 'x', from: 'someone' }), /the person, the chat or something else/);
});
