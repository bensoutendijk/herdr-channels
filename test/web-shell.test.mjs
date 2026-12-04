// `!` commands from the web app: seen as they print, typed to, stopped, and handed to the session when they end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { createShellHost, createTerm, startShell } from '../bin/shell.mjs';
import { createShellRuns } from '../bin/web-shell.mjs';
import { createFar } from '../bin/far.mjs';
import { parseThread, shellWords } from '../bin/web.mjs';

const until = async (is, ms = 8000) => { const end = Date.now() + ms; while (!is()) { if (Date.now() > end) throw new Error('never happened'); await new Promise((done) => setTimeout(done, 20)); } };
// A command run to its end, with what it printed at each moment; `answer` types to it once its words appear.
function run(command, { answer = null, stopAt = null, ...opts } = {}) {
  let handle;
  const term = createTerm({ reply: (s) => handle.write(s) });
  const seen = [];
  const modes = [];
  let answered = false;
  return new Promise((done) => {
    handle = startShell(command, tmpdir(), {
      ...opts,
      onData: (s) => {
        term.write(s);
        seen.push({ at: Date.now(), text: term.text() });
        if (answer && !answered && answer[0].test(term.text())) { answered = true; setTimeout(() => handle.write(answer[1]), 150); }
        if (stopAt?.test(term.text())) handle.stop();
      },
      onMode: (m) => modes.push(m),
      onExit: ({ code }) => done({ code, text: term.text(), seen, modes }),
    });
  });
}

test('output is seen as it is printed, from stdout and stderr, long before the command ends', async () => {
  const began = Date.now();
  const r = await run('echo first; sleep 1; echo second >&2');
  assert.equal(r.text, 'first\nsecond');
  assert.ok(r.seen[0].at - began < 900, 'the first line came before the command ended');
  assert.equal(r.seen[0].text, 'first');
  assert.equal(r.code, 0);
});

test('a question without a new line shows, and the answer typed reaches it', async () => {
  const r = await run('printf "Continue? [y/N] "; read a; echo got=$a', { answer: [/Continue/, 'y\r'] });
  assert.equal(r.seen[0].text, 'Continue? [y/N]');
  assert.equal(r.text, 'Continue? [y/N] y\ngot=y');
});

test('a password is not echoed, so it is neither shown nor kept, and the page is told it is hidden', async () => {
  const r = await run('stty -echo; printf "Password: "; read p; stty echo; echo; echo length ${#p}', { answer: [/Password/, 'hunter2\r'] });
  assert.equal(r.text, 'Password:\nlength 7');
  assert.ok(r.modes.some((m) => m.echo === false));
});

test('stop ends a command, one that ignores being asked as well', async () => {
  const asked = await run('echo go; sleep 60', { stopAt: /go/ });
  assert.equal(asked.code, 130);
  const stubborn = await run('trap "" INT HUP TERM; echo go; sleep 60', { stopAt: /go/ });
  assert.equal(stubborn.code, 137);
});

test('with no pseudo-terminal the output still comes as it goes, and a command that reads gets nothing', async () => {
  const r = await run('echo one; cat; echo two', { python: '/nowhere/python3' });
  assert.equal(r.text, 'one\ntwo');
  assert.deepEqual(r.modes.map((m) => m.pty), [false]);
});

test('a rewritten line is rewritten, colour is dropped, and a code cut in two is still a code', () => {
  const term = createTerm();
  term.write('start\r\n\x1b[32m 10%\x1b[0m\r 55%\r\x1b[');
  term.write('K100% done\x1b]0;a title\x07\r\n');
  assert.equal(term.text(), 'start\n100% done');
  // Two bars redrawn in place, as docker and npm do.
  term.write('a 1\nb 1\n\x1b[2Aa 2\x1b[K\nb 2\x1b[K\n');
  assert.equal(term.text(), 'start\n100% done\na 2\nb 2');
});

test('a program that asks where the cursor is gets an answer, and a full-screen one is noticed', () => {
  const said = [];
  const term = createTerm({ reply: (s) => said.push(s) });
  term.write('ab\x1b[6n');
  assert.deepEqual(said, ['\x1b[1;3R']);
  term.write('\x1b[?1049h');
  assert.equal(term.full, true);
});

test('long output keeps its start and its end, and says what was left out', () => {
  const term = createTerm({ keep: 50, head: 5 });
  for (let i = 0; i < 500; i++) term.write(`line ${i}\n`);
  const all = term.text().split('\n');
  assert.equal(all[0], 'line 0');
  assert.equal(all.at(-1), 'line 499');
  assert.ok(all.some((l) => /^… \d+ lines left out …$/.test(l)));
  assert.ok(term.snapshot().lines.length <= 50);
  const cut = term.text(60);
  assert.match(cut, /characters left out/);
  assert.match(cut, /line 499$/);
});

// A command that does what the test tells it to.
function fake() {
  const f = { typed: [], stopped: false, on: null };
  f.start = (command, on) => { f.on = on; return { write: (s) => f.typed.push(s), stop: () => { f.stopped = true; }, kill: () => { f.stopped = true; } }; };
  return f;
}

test('a running command tells the pages what changed, says when it is asking, and is handed over when it ends', async () => {
  const f = fake();
  const told = [];
  const given = [];
  const runs = createShellRuns({ emit: (name, d) => told.push([name, d]), words: shellWords, flushMs: 5, quietMs: 30 });
  const id = runs.start({ key: 'chat:shop', command: 'login', start: f.start, give: async (t) => { given.push(t); } });
  f.on.onData('Your number is 42\r\n');
  await until(() => told.some(([, d]) => d.lines?.includes('Your number is 42')));
  assert.equal(runs.busy(), true);
  f.on.onData('Role? ');
  await until(() => told.at(-1)[1].waiting === true);
  runs.input(id, { text: 'admin' });
  runs.input(id, { key: 'down' });
  assert.deepEqual(f.typed, ['admin\r', '\x1b[B']);
  assert.throws(() => runs.input(id, { key: 'nonsense' }), /isn’t a key/);
  f.on.onData('\r\nbad\r\n');
  f.on.onExit({ code: 2, note: null });
  await until(() => given.length === 1);
  assert.equal(given[0], '<bash-input>login</bash-input>\n<bash-stdout>Your number is 42\nRole?\nbad\n</bash-stdout><bash-stderr>Exit code 2</bash-stderr>');
  assert.equal(runs.busy(), false);
  assert.equal(runs.all()[0].state, 'sent');
  // The conversation reads it as a command that failed.
  const items = parseThread(JSON.stringify({ type: 'user', uuid: 'u1', timestamp: '2026-01-05T10:00:00.000Z', origin: { kind: 'human' }, message: { content: given[0] } })).items;
  assert.deepEqual(items.map((i) => [i.t, i.command, i.failed, i.out.endsWith('bad\nExit code 2')]), [['shell', 'login', true, true]]);
  runs.close();
});

test('one the session didn’t take stays, to be tried again or put away; a stopped one says so', async () => {
  const f = fake();
  let down = true;
  const given = [];
  const gone = [];
  const runs = createShellRuns({ emit: (name, d) => { if (name === 'shell-gone') gone.push(d.id); }, words: shellWords, flushMs: 5 });
  const id = runs.start({ key: 'task:desk/abc', command: 'tail -f log', start: f.start, give: async (t) => { if (down) throw new Error('The chat has a dialog open.'); given.push(t); } });
  runs.stop(id);
  assert.equal(f.stopped, true);
  f.on.onExit({ code: 130, note: null });
  await until(() => runs.all()[0].state === 'unsent');
  assert.equal(runs.all()[0].why, 'The chat has a dialog open.');
  assert.throws(() => runs.input(id, { text: 'x' }), /has ended/);
  down = false;
  runs.retry(id);
  await until(() => given.length === 1);
  assert.match(given[0], /<bash-stderr>Stopped before it finished\.<\/bash-stderr>$/);
  runs.dismiss(id);
  assert.deepEqual(gone, [id]);
});

test('a command on another machine is seen as it runs there, typed to, and stopped', async () => {
  // A store whose command keeps the command on the task's machine, as bin/shell.mjs does it.
  const host = createShellHost();
  const asked = [];
  const store = async (args, { input }) => {
    asked.push(args.join(' '));
    return { code: 0, out: `${JSON.stringify(await host.call(JSON.parse(input), { cwd: tmpdir() }))}\n`, err: '' };
  };
  const far = createFar({ dir: tmpdir(), run: store, features: ['task-shell-live'] });
  let out = '';
  let ended = null;
  const handle = far.startShell('desk/e350c233-7594', 'echo hello; printf "name: "; read n; echo hi $n; sleep 60', { onData: (s) => { out += s; }, onExit: (e) => { ended = e; } });
  await until(() => /name: /.test(out));
  assert.equal(ended, null);
  handle.write('ben\r');
  await until(() => /hi ben/.test(out));
  handle.stop();
  await until(() => ended);
  assert.equal(ended.code, 130);
  assert.ok(asked.every((a) => a === 'task-shell-live desk/e350c233-7594 -'));
  host.close();
});

test('a machine that can only answer at the end says so, and a run nobody asks after is stopped', async () => {
  const store = async () => ({ code: 0, out: '{"out":"done\\n","err":""}\n', err: '' });
  const seen = [];
  for (const features of [['task-shell'], ['task-shell', 'task-shell-live']]) {
    const far = createFar({ dir: tmpdir(), run: store, features });
    let out = '';
    await new Promise((done) => far.startShell('desk/e350c233-7594', 'ls', { onData: (s) => { out += s; }, onMode: (m) => seen.push([m.pty, m.live]), onExit: done }));
    assert.equal(out, 'done\n');
  }
  assert.deepEqual(seen, [[false, false], [false, false]]);

  let now = 0;
  let killed = false;
  const host = createShellHost({ start: () => ({ write() {}, stop() {}, kill() { killed = true; } }), leaseMs: 50, now: () => now });
  const { run: id } = await host.call({ command: 'sleep 999' }, { cwd: '/' });
  now = 1000;
  await until(() => host.size() === 0);
  assert.equal(killed, true);
  assert.deepEqual(await host.call({ run: id, from: 0 }), { gone: true });
});
