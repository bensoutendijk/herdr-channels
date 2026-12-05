// The web app: a transcript as the items a conversation is drawn from, the text those become, and the server that
// turns the page's requests into `channels` commands for this computer only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { ACTIONS, allowed, attachments, chatAnswer, createApp, jobsLive, parseThread, pictureOf, runOf, settleJobs, shellRun, shellWords, stuckOf, uploadName, withFiles, promptView, relayOf, stepDetail, stepOf, stepsLine } from '../bin/web.mjs';
import { chatSettings } from '../bin/channels.mjs';
import { commandsDialog, exportName, jobsDialog, pageCommand, replyAt, transcriptMarkdown } from '../web/commands.js';
import { createLimitWaits, resetOf, WAIT } from '../bin/limit-wait.mjs';
import { age, blockHtml, blocksOf, codeHtml, esc, inline, linker, promptOptions, quoted, quoteOf, routineSlug, running, scheduleParts, scheduleSpec, waitsOf } from '../web/text.js';
import { downsampler, joinWords, listen, listMics, micName, openMic, unheard } from '../web/voice.js';
import { decisionFor, hold } from '../bin/prompts.mjs';

const SID = 'e350c233-7594-4135-b290-406b603cb84b';
const REF = `studio/${SID}`;
const line = (o) => JSON.stringify(o);
const user = (text, extra = {}) => line({ type: 'user', uuid: `u${Math.random()}`, timestamp: '2026-01-05T10:00:00.000Z', origin: { kind: 'human' }, message: { content: text }, ...extra });
const said = (...content) => line({ type: 'assistant', uuid: `a${Math.random()}`, timestamp: '2026-01-05T10:00:05.000Z', message: { content } });
const use = (id, name, input) => ({ type: 'tool_use', id, name, input });
const result = (id, text, extra = {}) => line({ type: 'user', uuid: `r${id}`, timestamp: '2026-01-05T10:00:06.000Z', message: { content: [{ type: 'tool_result', tool_use_id: id, content: text, ...extra }] } });
const turnEnd = line({ type: 'system', subtype: 'turn_duration' });

test('a chat transcript becomes what was said, the work between folded, and the tasks it started', () => {
  const text = [
    line({ type: 'agent-name', agentName: '#storefront' }),
    line({ type: 'attachment', attachment: { type: 'model', identity: { marketingName: 'Opus' } } }),
    '{"type":"api-request-blob","message":{"content":[{"type":"text","text":"never drawn"}]}}',
    user('Add pickup to checkout.'),
    said({ type: 'thinking', thinking: 'hm' }, use('t1', 'Bash', { command: 'channels start storefront -', description: 'Start the task' })),
    result('t1', `Started ${REF} in #storefront (/tmp/projects)`),
    said(use('t2', 'Read', { file_path: '/a/b/src/cart.ts' }), use('t3', 'Bash', { command: 'false' })),
    result('t3', 'exit 1', { is_error: true }),
    said({ type: 'text', text: 'Started. I will bring you its questions.' }),
    turnEnd,
    line({ type: 'queue-operation', operation: 'enqueue', content: 'x' }),
    user(`<channel source="tasks" notice="n-1" task="${REF}">\nTask "pickup" (${REF}) needs you: asks: Skip the step?\n</channel>`, { origin: { kind: 'channel', server: 'tasks' }, isMeta: true }),
    user('<system-reminder>ignore</system-reminder>', { isMeta: true, origin: undefined }),
    said({ type: 'text', text: 'It asks whether to skip the step.' }),
    line({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'a helper talking' }] } }),
    turnEnd,
    '{"type":"assistant","message":{"content":[{"type":"text","text":"half a li',
  ].join('\n');
  const th = parseThread(text);
  assert.equal(th.title, '#storefront');
  assert.equal(th.model, 'Opus');
  assert.equal(th.working, false);
  assert.deepEqual(th.items.map((i) => i.t), ['me', 'steps', 'started', 'steps', 'ai', 'notice', 'ai']);
  assert.equal(th.items[2].ref, REF);
  assert.equal(th.items[2].channel, 'storefront');
  assert.equal(th.items[3].line, 'Ran a command, read cart.ts');
  assert.equal(th.items[3].steps[1].failed, true);
  assert.equal(th.items[3].steps[0].what, 'src/cart.ts');
  assert.equal(th.items[5].task, REF);
  assert.match(th.items[5].text, /needs you/);
});

test('a turn is under way from the moment something is said until the turn ends', () => {
  assert.equal(parseThread([user('hello')].join('\n')).working, true);
  assert.equal(parseThread([user('hello'), said({ type: 'text', text: 'hi' })].join('\n')).working, true);
  assert.equal(parseThread([user('hello'), said({ type: 'text', text: 'hi' }), turnEnd].join('\n')).working, false);
  assert.equal(parseThread([user('hello'), turnEnd, line({ type: 'queue-operation', operation: 'enqueue' })].join('\n')).working, true);
});

test('a task transcript shows a relayed message with who passed it on, and a question it put', () => {
  const th = parseThread([
    user('The brief.'),
    user('<channel source="channel">\n#storefront chat — Skip the step\n</channel>', { origin: { kind: 'channel', server: 'channel' }, isMeta: true }),
    said(use('q1', 'AskUserQuestion', { questions: [{ question: 'Which carrier?', options: [{ label: 'UPS', description: 'One account' }, { label: 'Both' }] }] })),
  ].join('\n'));
  assert.deepEqual(th.items.map((i) => i.t), ['me', 'relay', 'asked']);
  // Once answered, what was picked shows as the person's own message.
  const answered = parseThread([
    said(use('q1', 'AskUserQuestion', { questions: [{ question: 'Which carrier?', options: [{ label: 'UPS' }] }] })),
    line({ type: 'user', uuid: 'r1', timestamp: '2026-01-05T10:00:06.000Z', toolUseResult: { questions: [{ question: 'Which carrier?' }], answers: { 'Which carrier?': 'UPS' } }, message: { content: [{ type: 'tool_result', tool_use_id: 'q1', content: 'Your questions have been answered.' }] } }),
  ].join('\n'));
  assert.deepEqual(answered.items.map((i) => [i.t, i.text ?? null]), [['asked', null], ['me', 'UPS']]);
  assert.deepEqual({ via: th.items[1].via, channel: th.items[1].channel, text: th.items[1].text }, { via: 'answer', channel: 'storefront', text: 'Skip the step' });
  assert.deepEqual(th.items[2].questions[0].options.map((o) => o.label), ['UPS', 'Both']);
});

test('only the newest items are kept, and the page is told there were more', () => {
  const th = parseThread(Array.from({ length: 30 }, (_, i) => user(`m${i}`)).join('\n'), { keep: 10 });
  assert.equal(th.items.length, 10);
  assert.equal(th.more, true);
  assert.equal(th.items[9].text, 'm29');
});

test('a run of steps is named by the kind of work it was', () => {
  const steps = [stepOf('Bash', { command: 'ls' }), stepOf('Bash', { command: 'pwd' }), stepOf('Edit', { file_path: '/x/y/z.ts' }), stepOf('mcp__github__get_me', {})];
  assert.equal(stepsLine(steps), 'Ran 2 commands, edited z.ts, used github · get_me');
  assert.equal(stepOf('mcp__github__get_me').what, 'github · get_me');
});

test('the server answers this computer only', () => {
  const req = (method, host, origin) => ({ method, headers: { host, ...(origin ? { origin } : {}) } });
  assert.equal(allowed(req('GET', 'localhost:4780'), 4780), true);
  assert.equal(allowed(req('GET', '127.0.0.1:4780'), 4780), true);
  assert.equal(allowed(req('POST', 'localhost:4780', 'http://localhost:4780'), 4780), true);
  assert.equal(allowed(req('GET', 'evil.example'), 4780), false, 'a name that resolves here is not this computer');
  assert.equal(allowed(req('GET', 'localhost:9999'), 4780), false);
  assert.equal(allowed(req('POST', 'localhost:4780'), 4780), false, 'a change needs a page of ours behind it');
  assert.equal(allowed(req('POST', 'localhost:4780', 'https://evil.example'), 4780), false);
  assert.equal(allowed(req('GET', 'localhost:4780', 'https://evil.example'), 4780), false);
});

test('what the page asks becomes channels words, and anything else is refused', () => {
  assert.deepEqual(ACTIONS['task-send']({ ref: REF, text: ' Skip it ' }), { args: ['send', REF, '--by', 'user', '-'], input: 'Skip it' });
  assert.deepEqual(ACTIONS['task-approve']({ ref: REF, decision: 'allow' }).args, ['approve', REF, 'allow']);
  assert.deepEqual(ACTIONS['task-approve']({ ref: REF, decision: 'whatever' }).args, ['approve', REF, 'deny']);
  assert.deepEqual(ACTIONS['task-start']({ channel: 'storefront', brief: 'Fix it' }), { args: ['start', 'storefront', '--json', '-'], input: 'Fix it' });
  assert.deepEqual(ACTIONS['channel-create']({ name: 'ops', description: 'Servers' }).args, ['create', 'ops', '--description', 'Servers']);
  assert.throws(() => ACTIONS['task-send']({ ref: '--all', text: 'x' }), /isn’t a task/);
  assert.throws(() => ACTIONS['task-send']({ ref: REF, text: '   ' }), /Nothing to send/);
  assert.throws(() => ACTIONS['channel-create']({ name: '--icon' }), /isn’t a channel name/);
  assert.throws(() => ACTIONS['channel-archive']({ channel: 'a b' }), /isn’t a channel/);
});

// The session host, as one that runs the chat of #storefront.
function fakeHost() {
  const sent = [];
  return {
    sent,
    running: async () => true,
    status: async () => ({ protocol: 2, sessions: [{ id: SID, state: 'idle', live: true, requests: [], queue: [], waiting: 0 }] }),
    watch: () => () => {},
    send: async (id, m) => { sent.push([id, m.text]); return { ok: true }; },
  };
}
const HOSTED_LIST = `${JSON.stringify({ machine: 'studio', channels: [{ id: 'ch_1', name: 'storefront', chat: { session_id: SID, runs_on: 'host' }, tasks: [] }] })}\n`;

async function serving(t, { run, host = null }) {
  const home = mkdtempSync(join(tmpdir(), 'web-'));
  const root = join(home, 'web');
  mkdirSync(root);
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>Channels</title>');
  writeFileSync(join(root, 'app.js'), 'export {}');
  const projects = join(home, '.claude', 'projects', '-tmp');
  mkdirSync(projects, { recursive: true });
  writeFileSync(join(projects, `${SID}.jsonl`), [user('The brief.'), said({ type: 'text', text: 'Done.' }), turnEnd].join('\n'));
  const dir = join(home, 'store');
  const app = createApp({ run, host, home, root, port: 0, dir });
  await new Promise((done) => app.listen(0, '127.0.0.1', done));
  const { port } = app.address();
  // The app checks the port it was told: tell it the one it got.
  app.close();
  const real = createApp({ run, host, home, root, port, dir });
  await new Promise((done) => real.listen(port, '127.0.0.1', done));
  t.after(() => { real.close(); real.closeAllConnections?.(); rmSync(home, { recursive: true, force: true }); });
  const at = `http://127.0.0.1:${port}`;
  const post = (path, body) => fetch(`${at}/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: at }, body: JSON.stringify(body) });
  return { at, post, dir };
}

test('the server gives the list, a conversation, and the page at every address', async (t) => {
  const calls = [];
  const { at } = await serving(t, { run: async (args) => { calls.push(args); return { code: 0, out: '{"machine":"studio","channels":[]}\n', err: '' }; } });
  assert.deepEqual(await (await fetch(`${at}/api/state`)).json(), { machine: 'studio', channels: [] });
  assert.deepEqual(calls[0], ['list', '--all', '--json']);
  const th = await (await fetch(`${at}/api/thread?session=${SID}`)).json();
  assert.deepEqual(th.items.map((i) => i.t), ['me', 'ai']);
  assert.equal((await (await fetch(`${at}/api/thread?session=11111111-2222-3333-4444-555555555555`)).json()).missing, true);
  assert.equal((await fetch(`${at}/api/thread?session=../../etc`)).status, 400);
  assert.match(await (await fetch(`${at}/c/storefront?pane=tasks`)).text(), /<title>Channels/);
  assert.equal((await fetch(`${at}/app.js`)).headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal((await fetch(`${at}/missing.js`)).status, 404);
  assert.equal((await fetch(`${at}/missing.png`)).status, 404);
  assert.equal((await fetch(`${at}/..%2f..%2fetc%2fpasswd.txt`)).status, 404);
});

test('what the command refuses reaches the person, and a chat with no host says it can’t be reached', async (t) => {
  const ran = [];
  const { post } = await serving(t, {
    run: async (args, o) => { ran.push({ args, input: o?.input }); return args[0] === 'send' ? { code: 1, out: '', err: 'It is working: wait for its turn.' } : { code: 0, out: '{}', err: '' }; },
  });
  const chat = await post('chat-send', { channel: 'storefront', text: 'Hello there' });
  assert.equal(chat.status, 422);
  assert.match((await chat.json()).error, /be reached from here/);
  const no = await post('task-send', { ref: REF, text: 'Skip it' });
  assert.equal(no.status, 422);
  assert.match((await no.json()).error, /wait for its turn/);
  assert.deepEqual(ran.find((r) => r.args[0] === 'send'), { args: ['send', REF, '--by', 'user', '-'], input: 'Skip it' });
  assert.equal((await post('rm-rf', {})).status, 404);
  assert.equal((await post('chat-send', { channel: 'a b', text: 'x' })).status, 400);
  assert.equal((await post('chat-send', { channel: 'storefront', text: '  ' })).status, 400);
});

test('a message is cut into bubbles, with a lead-in kept on what it introduces', () => {
  assert.deepEqual(blocksOf('One.\n\nTwo.\n\nThese change:\n\n- a\n- b\n\n```\nx\n\ny\n```'), ['One.', 'Two.', 'These change:\n- a\n- b', '```\nx\n\ny\n```']);
});

test('what a session wrote can never become markup of its own', () => {
  assert.equal(esc('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(inline('<b>hi</b> `<i>` **bold**'), '&lt;b&gt;hi&lt;/b&gt; <code class="c">&lt;i&gt;</code> <b>bold</b>');
  assert.doesNotMatch(inline('[x](javascript:alert(1))'), /href/);
  assert.match(inline('see [docs](https://example.com/a?b=1) and https://example.org/x.'), /href="https:\/\/example.com\/a\?b=1"[^>]*>docs<\/a> and <a[^>]*href="https:\/\/example.org\/x"[^>]*>example.org\/x<\/a>\./);
  assert.match(blockHtml('| a | b |\n|---|---|\n| 1 | <2> |').html, /<td>&lt;2&gt;<\/td>/);
  assert.equal(blockHtml('```\n<script>\n```').html, codeHtml('<script>'));
  assert.match(codeHtml('<script>', 'js'), /<span>js<\/span>.*<pre>&lt;script&gt;<\/pre>/);
  assert.equal(blockHtml('1. one\n2. two').html, '<ol><li>one</li><li>two</li></ol>');
});

test('tasks and channels a message names become links, and a short id beside a name goes', () => {
  const tasks = [{ ref: REF, name: 'pick a word' }, { ref: 'studio/aaaaaaaa-7594-4135-b290-406b603cb84b', name: 'fix' }];
  const make = () => linker({ tasks, channels: ['storefront'], taskHtml: (t) => `[T:${t.name}]`, channelHtml: (n) => `[C:${n}]` });
  const run = (text) => { const l = make(); return { html: inline(text, l.link), seen: [...l.seen] }; };
  assert.equal(run('I started the pick a word task (studio/e350c233) in #storefront.').html, 'I started the [T:pick a word] task in [C:storefront].');
  assert.equal(run(`Task "pick a word" (${REF}) needs you.`).html, 'Task [T:pick a word] needs you.');
  assert.equal(run('Look at studio/aaaaaaaa now.').html, 'Look at [T:fix] now.');
  assert.equal(run('The **fix** is in; a quick fix would not link, nor #nowhere.').html, 'The [T:fix] is in; a quick fix would not link, nor #nowhere.');
  assert.deepEqual(run('about pick a word').seen, [REF]);
  assert.equal(run('`pick a word` in code stays').html, '<code class="c">pick a word</code> in code stays');
});

test('a held question gives its options, and a time its age', () => {
  assert.deepEqual(promptOptions(['Which one?', '   - alpha: Choose alpha.', '   - beta']), [{ question: 'Which one?', options: [{ label: 'alpha', description: 'Choose alpha.' }, { label: 'beta', description: '' }] }]);
  assert.equal(promptOptions(['1. First?', '   - a', '2. Second?', '   - b']).length, 2);
  const now = Date.parse('2026-01-05T12:00:00Z');
  assert.deepEqual(['2026-01-05T11:59:50Z', '2026-01-05T11:40:00Z', '2026-01-05T07:00:00Z', '2026-01-01T12:00:00Z'].map((t) => age(t, now)), ['just now', '20m', '5h', '4d']);
});

const question = { v: 1, id: 'aaaaaaaaaaaa', session_id: SID, kind: 'question', tool: 'AskUserQuestion', digest: 'd', asked_at: '2026-01-05T10:00:00.000Z', pid: process.pid, input: { questions: [{ question: 'Which carrier?', options: [{ label: 'UPS', description: 'Cheaper' }, { label: 'Both' }] }, { question: 'Which days?', multiSelect: true, options: [{ label: 'Mon' }, { label: 'Tue' }] }] } };
const permission = { v: 1, id: 'bbbbbbbbbbbb', session_id: SID, kind: 'permission', tool: 'Bash', digest: 'd', asked_at: '2026-01-05T10:00:00.000Z', pid: process.pid, input: { command: 'rm -rf build', description: 'Clear the build' } };

test('a chat is started with the hook that brings what waits for it', () => {
  const { hooks } = chatSettings('/tmp/store', 'ch_1');
  assert.match(hooks.UserPromptSubmit[0].hooks[0].command, /^CHANNELS_DIR='\/tmp\/store' .* pending 'ch_1' --hook$/);
});

test('a chat\'s held prompt is drawn from its record, and the page\'s answer becomes the hook\'s', () => {
  const v = promptView(question);
  assert.deepEqual(v.questions[1], { question: 'Which days?', multi: true, options: [{ label: 'Mon', description: '' }, { label: 'Tue', description: '' }] });
  assert.equal(promptView(permission).lines[0], 'Permission to run: rm -rf build (Clear the build)');
  assert.deepEqual(chatAnswer(question, { answers: ['UPS', 'Mon, Tue'] }), { decision: 'answer', answers: { 'Which carrier?': 'UPS', 'Which days?': 'Mon, Tue' } });
  assert.deepEqual(chatAnswer(question, { said: '1. UPS 2. Mondays' }).answers, { 'Which carrier?': 'UPS', 'Which days?': 'Mondays' });
  assert.throws(() => chatAnswer(question, { answers: ['UPS'] }), /Nothing to answer/);
  assert.deepEqual(chatAnswer(permission, { decision: 'allow' }), { decision: 'allow' });
  assert.deepEqual(chatAnswer(permission, { decision: 'deny', said: ' Use trash instead ' }), { decision: 'deny', said: 'Use trash instead' });
  assert.deepEqual(chatAnswer(permission, { said: 'no' }), { decision: 'deny', said: 'no' }, 'words alone never allow');
});

test('the list carries what a chat waits on, and an answer reaches its hook', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'web-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'prompts'));
  writeFileSync(join(dir, 'prompts', `${permission.id}.json`), JSON.stringify(permission));
  const home = mkdtempSync(join(tmpdir(), 'web-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, 'web'));
  const list = JSON.stringify({ machine: 'studio', channels: [{ id: 'ch_1', name: 'storefront', chat: { session_id: SID }, tasks: [] }] });
  const probe = createApp({ dir, run: async () => ({ code: 0, out: list, err: '' }), home, root: join(home, 'web'), port: 0 });
  await new Promise((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address();
  probe.close();
  const app = createApp({ dir, run: async () => ({ code: 0, out: list, err: '' }), home, root: join(home, 'web'), port });
  await new Promise((done) => app.listen(port, '127.0.0.1', done));
  t.after(() => { app.close(); app.closeAllConnections?.(); });
  const at = `http://127.0.0.1:${port}`;
  const state = await (await fetch(`${at}/api/state`)).json();
  assert.equal(state.chat_prompts[SID].kind, 'permission');
  // Stand in for the hook: take the answer file, say it was applied.
  const answerFile = join(dir, 'prompts', `${permission.id}.answer.json`);
  const hook = setInterval(() => {
    if (!existsSync(answerFile)) return;
    const a = JSON.parse(readFileSync(answerFile, 'utf8'));
    writeFileSync(join(dir, 'prompts', `${permission.id}.result`), a.decision === 'allow' && a.digest === 'd' ? 'applied' : 'refused');
    rmSync(answerFile);
    rmSync(join(dir, 'prompts', `${permission.id}.json`));
  }, 50);
  t.after(() => clearInterval(hook));
  const post = (body) => fetch(`${at}/api/chat-answer`, { method: 'POST', headers: { 'content-type': 'application/json', origin: at }, body: JSON.stringify(body) });
  assert.equal((await post({ id: 'cccccccccccc', decision: 'allow' })).status, 409);
  assert.equal((await post({ id: permission.id, decision: 'allow' })).status, 200);
  assert.equal((await (await fetch(`${at}/api/state`)).json()).chat_prompts, undefined);
});

test('an archived channel is restored at the bottom of the list, with everything it had', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'web-restore-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = fileURLToPath(new URL('../bin/channels.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env: { ...process.env, CHANNELS_DIR: dir, CHANNELS_MACHINE: 'studio', HOME: dir } });
  for (const name of ['one', 'two', 'three']) assert.equal(run('create', name).status, 0);
  assert.equal(run('archive', 'one').status, 0);
  const names = () => JSON.parse(run('list', '--json').stdout).channels.filter((c) => !c.everything).map((c) => c.name);
  assert.deepEqual(names(), ['two', 'three']);
  assert.match(run('restore', 'one').stdout, /Restored #one/);
  assert.deepEqual(names(), ['two', 'three', 'one']);
  assert.match(run('restore', 'one').stdout, /isn't archived/);
  assert.notEqual(run('restore', 'nowhere').status, 0);
});

test('the page restores a channel and saves its instructions, empty too', () => {
  assert.deepEqual(ACTIONS['channel-restore']({ channel: 'ops' }).args, ['restore', 'ops']);
  assert.deepEqual(ACTIONS['channel-describe']({ channel: 'ops', text: 'Servers.' }), { args: ['describe', 'ops', '--set', '-'], input: 'Servers.' });
  assert.equal(ACTIONS['channel-describe']({ channel: 'ops' }).input, '');
  assert.throws(() => ACTIONS['channel-restore']({ channel: '--all' }), /isn’t a channel/);
});

test('the page can be installed as an app: a manifest, and every icon it names', () => {
  const root = fileURLToPath(new URL('../web/', import.meta.url));
  const m = JSON.parse(readFileSync(join(root, 'manifest.webmanifest'), 'utf8'));
  assert.equal(m.display, 'standalone');
  assert.equal(m.start_url, '/');
  assert.ok(m.icons.some((i) => i.sizes === '192x192') && m.icons.some((i) => i.sizes === '512x512'));
  for (const i of m.icons) {
    const png = readFileSync(join(root, i.src));
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, i.sizes);
  }
  assert.match(readFileSync(join(root, 'index.html'), 'utf8'), /rel="manifest" href="\/manifest\.webmanifest"/);
});

test('a conversation says where it works and which pull requests it names', () => {
  const th = parseThread([
    user('Fix the cart.', { cwd: '/home/me/projects/shop', gitBranch: 'fix-cart' }),
    said(use('b1', 'Bash', { command: 'gh pr create --fill' })),
    result('b1', 'https://github.com/acme/shop/pull/12\n'),
    said({ type: 'text', text: 'Opened https://github.com/acme/shop/pull/12 and it builds on https://github.com/acme/kit/pull/3.' }),
  ].join('\n'));
  assert.equal(th.cwd, '/home/me/projects/shop');
  assert.equal(th.branch, 'fix-cart');
  assert.deepEqual(th.prs.map((p) => `${p.repo}#${p.number}`), ['acme/shop#12', 'acme/kit#3']);
  assert.equal(th.items.find((i) => i.t === 'steps').steps[0].detail, undefined, 'the pushed conversation stays light');
});

test('an opened step carries what it did in full: the command and its output, an edit\'s before and after', () => {
  const th = parseThread([
    said(use('b1', 'Bash', { command: 'npm test', description: 'Run the tests' }), use('e1', 'Edit', { file_path: '/p/src/cart.ts', old_string: 'a = 1', new_string: 'a = 2' })),
    result('b1', '12 passing'),
  ].join('\n'), { detail: true });
  const [run, change] = th.items[0].steps;
  assert.deepEqual(run.detail, { command: 'npm test', out: '12 passing' });
  assert.deepEqual(change.detail, { file: '/p/src/cart.ts', before: 'a = 1', after: 'a = 2' });
  assert.match(stepDetail('Write', { file_path: '/x', content: 'y'.repeat(9000) }).after, /more characters\)$/);
});

test('the server gives a picture out of a conversation', async (t) => {
  const { at, dir } = await serving(t, { run: async () => ({ code: 0, out: '{"channels":[]}', err: '' }) });
  const data = Buffer.from('png bytes').toString('base64');
  const shot = line({ type: 'user', uuid: 'r1', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_shot', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }] }] } });
  appendFileSync(join(dir, '..', '.claude', 'projects', '-tmp', `${SID}.jsonl`), `\n${said(use('toolu_shot', 'Read', { file_path: '/a.png' }))}\n${shot}\n`);
  const got = await fetch(`${at}/api/picture?session=${SID}&use=toolu_shot&n=0`);
  assert.deepEqual([got.status, got.headers.get('content-type'), await got.text()], [200, 'image/png', 'png bytes']);
  assert.equal((await fetch(`${at}/api/picture?session=${SID}&use=toolu_other&n=0`)).status, 404);
});

test('the server gives one run of steps in full, and says it can’t stop a task the host doesn’t run', async (t) => {
  const { at, post } = await serving(t, { run: async () => ({ code: 0, out: '{}', err: '' }) });
  assert.equal((await fetch(`${at}/api/steps?session=${SID}&id=nope`)).status, 404);
  const stop = await post('task-stop', { ref: REF });
  assert.equal(stop.status, 422);
  assert.match((await stop.json()).error, /can’t be stopped from here/);
});

test('a message into a task loses the line that says how it came, however it was written', () => {
  assert.deepEqual(relayOf('#service-platform panel — Ship it'), { via: 'panel', channel: 'service-platform', text: 'Ship it' });
  assert.deepEqual(relayOf('panel — Ship it'), { via: 'panel', channel: null, text: 'Ship it' });
  // A chat's line from before the marks was sent as the person's words, and still reads so.
  assert.deepEqual(relayOf('#ops chat — Two lines\nhere'), { via: 'answer', channel: 'ops', text: 'Two lines\nhere' });
  assert.deepEqual(relayOf('#ops chat (another session, not your user) — Two lines\nhere'), { via: 'chat', channel: 'ops', text: 'Two lines\nhere' });
  assert.deepEqual(relayOf("#ops answer (your user's own words, passed on by the chat) — Blue"), { via: 'answer', channel: 'ops', text: 'Blue' });
  assert.deepEqual(relayOf("From #ops's chat (another session, not the user): Ship it"), { via: 'chat', channel: 'ops', text: 'Ship it' });
  assert.deepEqual(relayOf("From the user via #ops's chat (their own words, passed on): Ship it"), { via: 'answer', channel: 'ops', text: 'Ship it' });
  assert.deepEqual(relayOf("From the user via #ops's tasks panel: Ship it"), { via: 'panel', channel: 'ops', text: 'Ship it' });
  assert.deepEqual(relayOf('From the user via a channel chat: Ship it'), { via: 'answer', channel: null, text: 'Ship it' });
  assert.equal(relayOf('Ship it — now'), null);
  // Typed in as a plain message (a task woken by it), it is still drawn without the line.
  const th = parseThread([user('The brief.'), user("From the user via #ops's tasks panel: Ship it")].join('\n'));
  assert.deepEqual(th.items.map((i) => [i.t, i.via ?? null, i.text]), [['me', null, 'The brief.'], ['relay', 'panel', 'Ship it']]);
});

test('a message sent mid-turn shows, Stop ends the turn without words of its own, and a late notification starts none', () => {
  const queued = (prompt, origin, extra = {}) => line({ type: 'attachment', uuid: `q${Math.random()}`, timestamp: '2026-01-05T10:00:07.000Z', attachment: { type: 'queued_command', prompt, commandMode: 'prompt', origin, timestamp: '2026-01-05T10:00:07.000Z', ...extra } });
  const th = parseThread([
    user('Walk me through it.'),
    said(use('t1', 'Bash', { command: 'sleep 5' })),
    queued('And check PR #212.', { kind: 'human' }),
    queued('<agent-message from="x">a helper reporting</agent-message>', { kind: 'peer' }, { isMeta: true }),
    line({ type: 'attachment', uuid: 'n1', attachment: { type: 'queued_command', prompt: '<task-notification>done</task-notification>', commandMode: 'task-notification', origin: { kind: 'task-notification' } } }),
    result('t1', ''),
    said({ type: 'text', text: 'Both done.' }),
    turnEnd,
  ].join('\n'));
  assert.deepEqual(th.items.map((i) => [i.t, i.text ?? '']), [['me', 'Walk me through it.'], ['steps', ''], ['me', 'And check PR #212.'], ['ai', 'Both done.']]);
  assert.equal(th.working, false);

  const stopped = parseThread([user('Go on.'), said({ type: 'text', text: 'The gallery task changed 14 files, and' }), user([{ type: 'text', text: '[Request interrupted by user]' }], { origin: undefined })].join('\n'));
  assert.deepEqual(stopped.items.map((i) => i.t), ['me', 'ai', 'stopped']);
  assert.equal(stopped.working, false);

  // A background command that ends after the turn leaves a notification in the queue: nothing is working.
  const late = parseThread([user('Go.'), said({ type: 'text', text: 'Done.' }), turnEnd, line({ type: 'queue-operation', operation: 'enqueue', content: '<task-notification>\n<task-id>b1</task-id></task-notification>' })].join('\n'));
  assert.equal(late.working, false);
  // …and the turn it does start shows as one, from the first thing the session does in it.
  const woke = parseThread([user('Go.'), said({ type: 'text', text: 'Done.' }), turnEnd, said(use('t9', 'Bash', { command: 'ls' }))].join('\n'));
  assert.equal(woke.working, true);
});

test('markdown a session really writes: lists that keep their numbers, code and lists inside items, bold around code', () => {
  const loose = '1. one\n\n2. two\n\n3. three';
  assert.deepEqual(blocksOf(loose), [loose]);
  assert.equal(blockHtml(loose).html, '<ol><li>one</li><li>two</li><li>three</li></ol>');
  assert.equal(blockHtml('2. Use Postgres').html, '<ol start="2"><li>Use Postgres</li></ol>');
  const steps = '1. Install:\n   ```sh\n   npm i\n   ```\n2. Run:\n   ```sh\n   npm test\n   ```';
  assert.equal(blocksOf(steps).length, 1);
  assert.equal(blockHtml(steps).html, `<ol><li>Install:${codeHtml('npm i', 'sh')}</li><li>Run:${codeHtml('npm test', 'sh')}</li></ol>`);
  assert.equal(blockHtml('1. a\n   - sub one\n   - sub two\n2. b').html, '<ol><li>a<ul><li>sub one</li><li>sub two</li></ul></li><li>b</li></ol>');
  assert.deepEqual(blocksOf('para\n\n- a\n- b\n\nafter'), ['para', '- a\n- b', 'after']);
  assert.equal(blockHtml('> one\n> two').html, '<blockquote>one<br>two</blockquote>');
  assert.match(blockHtml('| cmd | what |\n|---|---|\n| `a | b` | x \\| y |').html, /<td><code class="c">a \| b<\/code><\/td><td>x \| y<\/td>/);
  assert.equal(inline('**`npm test`** passes'), '<b><code class="c">npm test</code></b> passes');
  assert.match(inline('[`web/app.js`](https://example.com/a)'), /<a [^>]*href="https:\/\/example\.com\/a"[^>]*><code class="c">web\/app\.js<\/code><\/a>/);
  assert.equal(inline('2 * 3 * 4, *.js and *.css, snake_case_name'), '2 * 3 * 4, *.js and *.css, snake_case_name');
  assert.equal(inline('*yes* and _ok_'), '<i>yes</i> and <i>ok</i>');
  assert.match(inline('see https://en.wikipedia.org/wiki/Foo_(bar).'), /href="https:\/\/en\.wikipedia\.org\/wiki\/Foo_\(bar\)"[^>]*>[^<]*<\/a>\.$/);
  assert.match(inline('<https://example.com/x>'), /^<a [^>]*href="https:\/\/example\.com\/x"/);
});

test('links pick the right task: a one-word name keeps its id as the link, the live one of two namesakes, a channel by its real name', () => {
  const tasks = [{ ref: 'studio/e350c233-1111-2222-3333-444455556666', name: 'deploy' }, { ref: 'studio/aaaa0000-1111-2222-3333-444455556666', name: 'pick a word', live: false }, { ref: 'studio/bbbb0000-1111-2222-3333-444455556666', name: 'pick a word', live: true }];
  const { link } = linker({ tasks, channels: ['storefront'], taskHtml: (x) => `[T:${x.ref.slice(7, 11)}]`, channelHtml: (c) => `[C:${c}]` });
  assert.equal(inline('The deploy task (studio/e350c233) failed. See #Storefront. The pick a word task asks.', link), 'The deploy task [T:e350] failed. See [C:storefront]. The [T:bbbb] task asks.');
  assert.equal(inline('I renamed "old thing" and then "deploy" (studio/e350c233-1111-2222-3333-444455556666) ran', link), 'I renamed &quot;old thing&quot; and then [T:e350] ran');
});

test('a file attached in the page is kept in the store, named in the message, shown again from the conversation, and read without asking', async (t) => {
  const host = fakeHost();
  const { at, post, dir } = await serving(t, { host, run: async () => ({ code: 0, out: HOSTED_LIST, err: '' }) });
  const up = await fetch(`${at}/api/upload?name=${encodeURIComponent('Screen Shot (1).PNG')}`, { method: 'POST', headers: { 'content-type': 'image/png', origin: at }, body: Buffer.from('not really a picture') });
  assert.equal(up.status, 200);
  const file = await up.json();
  assert.match(file.id, /^[0-9a-f]{12}-Screen-Shot-1-\.PNG$/);
  assert.equal(file.kind, 'image');
  const path = join(dir, 'uploads', file.id);
  assert.equal(readFileSync(path, 'utf8'), 'not really a picture');
  // Another site can't put files here, and nothing outside the folder can be asked for.
  assert.equal((await fetch(`${at}/api/upload?name=x.png`, { method: 'POST', headers: { origin: 'https://example.com' }, body: 'x' })).status, 403);
  assert.equal((await fetch(`${at}/api/file/${encodeURIComponent('../channels.json')}`)).status, 404);
  const got = await fetch(`${at}/api/file/${file.id}`);
  assert.equal(got.headers.get('content-type'), 'image/png');
  assert.equal(await got.text(), 'not really a picture');

  assert.equal((await post('chat-send', { channel: 'storefront', text: 'What is this?', files: [file.id] })).status, 200);
  const sent = host.sent[0][1];
  assert.equal(sent, `What is this?\n\n[Attached image: ${path}]`);
  assert.equal((await post('chat-send', { channel: 'storefront', text: 'x', files: ['../../etc/passwd'] })).status, 400);
  assert.equal((await post('chat-send', { channel: 'storefront', text: 'x', files: ['0123456789ab-gone.png'] })).status, 400);

  // The conversation gives the words and the file apart; a path of the person's own stays a name only.
  const th = parseThread([user(sent), user('See [Attached file: /somewhere/notes.txt]')].join('\n'));
  assert.deepEqual(th.items.map((i) => [i.text, i.files]), [['What is this?', [{ kind: 'image', name: 'Screen-Shot-1-.PNG', id: file.id }]], ['See', [{ kind: 'file', name: 'notes.txt', id: null }]]]);
  assert.deepEqual(attachments('no files here'), { text: 'no files here', files: [] });
  assert.equal(withFiles('', [{ kind: 'file', path: '/a/b.txt' }]), '[Attached file: /a/b.txt]');
  assert.equal(uploadName('../../.env'), 'env');
  assert.equal(uploadName(''), 'file');

  // The session's permission hook lets it read an attached file, and only that, without a prompt.
  const deps = { env: {}, dir: join(dir, 'prompts'), sleep: async () => { throw new Error('it waited'); } };
  const ask = (file_path) => hold({ hook_event_name: 'PermissionRequest', session_id: SID, tool_name: 'Read', tool_input: { file_path } }, deps);
  assert.deepEqual(await ask(path), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
  await assert.rejects(ask(join(dir, 'uploads', '..', 'channels.json')), /it waited/);
  await assert.rejects(ask(join(dir, 'channels.json')), /it waited/);
});

test('a reply opens with the words it answers, and spoken words join what was typed', () => {
  assert.equal(quoteOf('  the gallery\n task  '), '> the gallery task');
  assert.deepEqual(quoted('> the gallery task\n\nShip it.'), { quote: 'the gallery task', text: 'Ship it.' });
  assert.deepEqual(quoted('> one\n> two'), { quote: 'one two', text: '' });
  assert.deepEqual(quoted('Ship it.\n> not a reply'), { quote: '', text: 'Ship it.\n> not a reply' });
  assert.equal(joinWords('', ' hello'), 'hello');
  assert.equal(joinWords('Typed so far ', ' and spoken'), 'Typed so far and spoken');
  assert.equal(joinWords('kept', ''), 'kept');
});

// A microphone as openMic gives it: `say(n)` is n samples heard.
const fakeMic = (label, level = 'sound', log = []) => {
  let heard = null;
  return { track: { kind: 'audio', label }, name: label, missing: null, level: () => level, watch: () => {}, tap: (cb) => { heard = cb; return true; }, close: () => log.push(`closed ${label}`), say: (n) => heard?.(new Int16Array(n).fill(7)) };
};
const tick = () => new Promise((done) => setImmediate(done));

test('what the microphone hears goes to Claude Code’s dictation, and its words come back as they settle', async () => {
  const log = [];
  const asked = [];
  const answers = { start: { id: 'd1', text: '', interim: '', done: false }, audio: { text: 'ship the', interim: 'fix', done: false }, stop: { text: 'ship the fix', interim: '', done: true } };
  const send = async (op, more) => { asked.push([op, more.id ?? null, more.pcm?.length ?? null]); return answers[op]; };
  const seen = [];
  const mic = fakeMic('Headset', 'sound', log);
  const h = listen({ send, open: async () => mic, every: 5, onWords: (f, i) => seen.push([f, i]), onEnd: (e) => seen.push(e) });
  await tick();
  // What is said while Claude Code starts is kept, and sent in one piece once it has.
  mic.say(100);
  mic.say(60);
  await new Promise((done) => setTimeout(done, 30));
  assert.deepEqual(asked, [['start', null, null], ['audio', 'd1', 160]]);
  assert.deepEqual(seen, [['ship the', 'fix']]);
  mic.say(40);
  h.stop();
  mic.say(999); // after letting go: not listened to
  await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual(asked.slice(2), [['audio', 'd1', 40], ['stop', 'd1', null]]);
  assert.deepEqual(seen.at(-1), { final: 'ship the fix', error: null, mic: { name: 'Headset', level: 'sound' } });
  assert.deepEqual(log, ['closed Headset']);
  assert.equal(unheard({ name: 'Headset', level: 'silent' }).startsWith('No sound from “Headset”'), true);
  assert.equal(unheard({ name: 'Headset', level: 'sound' }), 'Heard no words from “Headset”.');

  // Thrown away: Claude Code is told, and nothing more is asked of it.
  asked.length = 0;
  const ends = [];
  const h2 = listen({ send, open: async () => fakeMic('Headset'), every: 5, onWords: () => {}, onEnd: (e) => ends.push(e) });
  await new Promise((done) => setTimeout(done, 10));
  h2.cancel();
  await tick();
  assert.deepEqual([ends.map((e) => e.error), asked], [['cancelled'], [['start', null, null], ['cancel', 'd1', null]]]);
});

test('listening that can’t begin or go on says why, and never leaves a microphone open', async () => {
  const log = [];
  const hear = async (open, send) => {
    const ends = [];
    listen({ send, open, every: 5, onWords: () => {}, onEnd: (e) => ends.push(e) });
    await new Promise((done) => setTimeout(done, 20));
    return ends;
  };
  // The browser refuses the microphone; Claude Code refuses the dictation; the server is gone; the browser can't record.
  let ends = await hear(async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); }, async () => assert.fail('asked'));
  assert.deepEqual(ends, [{ final: '', error: 'not-allowed' }]);
  ends = await hear(async () => fakeMic('A', 'sound', log), async () => ({ error: 'Dictation is off for now.' }));
  assert.deepEqual([ends[0].error, log], ['Dictation is off for now.', ['closed A']]);
  ends = await hear(async () => fakeMic('B', 'sound', log), async () => { throw new TypeError('fetch failed'); });
  assert.deepEqual([ends[0].error, log.at(-1)], ['network', 'closed B']);
  ends = await hear(async () => ({ ...fakeMic('C', 'sound', log), tap: () => false }), async () => assert.fail('asked'));
  assert.deepEqual([ends[0].error, log.at(-1)], ['no-capture', 'closed C']);
  // It ends by itself (the time limit, or the service lost) with the words it had.
  ends = await hear(async () => { const m = fakeMic('D', 'sound', log); setTimeout(() => m.say(10), 2); return m; }, async (op) => (op === 'start' ? { id: 'd' } : { text: 'so far', interim: '', done: true, error: 'Claude’s speech service couldn’t be reached. Try again.' }));
  assert.deepEqual([ends[0].final, ends[0].error], ['so far', 'Claude’s speech service couldn’t be reached. Try again.']);
  // Stopped while the microphone was still opening: nothing is asked, and the one opened late is closed.
  let open;
  ends = [];
  const h = listen({ send: async () => assert.fail('asked'), open: () => new Promise((done) => { open = done; }), onWords: () => {}, onEnd: (e) => ends.push(e) });
  h.stop();
  open(fakeMic('Late', 'unknown', log));
  await tick();
  assert.deepEqual([ends.map((e) => e.error), log.at(-1)], [['unstarted'], 'closed Late']);
});

test('sound at the browser’s rate becomes 16 kHz samples, whatever the pieces it comes in', () => {
  const wave = Float32Array.from({ length: 4800 }, (_, i) => Math.sin(i / 20) * 0.5);
  const whole = downsampler(48000)(wave);
  assert.equal(whole.length, 1600);
  const down = downsampler(48000);
  const parts = [down(wave.subarray(0, 1001)), down(wave.subarray(1001, 2500)), down(wave.subarray(2500))];
  assert.deepEqual([...parts.flatMap((p) => [...p])], [...whole]);
  // 44.1 kHz gives as many samples as the time it lasts, and loud sound stays within 16 bits.
  const odd = downsampler(44100);
  let n = 0;
  for (let i = 0; i < 10; i++) n += odd(new Float32Array(4410).fill(2)).length;
  assert.ok(Math.abs(n - 16000) <= 1);
  assert.equal(downsampler(16000)(new Float32Array([2, -2]))[0], 32767);
  assert.equal(downsampler(16000)(new Float32Array([-2]))[0], -32768);
});

test('a picked microphone that went away gives way to the default, and one with a new id is found by name', async () => {
  const devices = [
    { kind: 'audioinput', deviceId: 'default', label: 'Default - Built-in Microphone' },
    { kind: 'audioinput', deviceId: 'built', label: 'Built-in Microphone' },
    { kind: 'audioinput', deviceId: 'new-id', label: 'USB Headset (046d:0a44)' },
    { kind: 'audiooutput', deviceId: 'out', label: 'Speakers' },
  ];
  const md = {
    enumerateDevices: async () => devices,
    getUserMedia: async ({ audio }) => {
      const id = audio.deviceId?.exact ?? 'default';
      const d = devices.find((x) => x.deviceId === id);
      if (!d) throw Object.assign(new Error('gone'), { name: 'OverconstrainedError' });
      const track = { label: d.label };
      return { getAudioTracks: () => [track], getTracks: () => [{ stop() {} }] };
    },
  };
  assert.equal(micName('Default - Built-in Microphone'), 'Built-in Microphone');
  assert.deepEqual(await listMics(md), { fallback: 'Built-in Microphone', mics: [{ id: 'built', label: 'Built-in Microphone' }, { id: 'new-id', label: 'USB Headset' }] });
  const Context = class { constructor() { throw new Error('none here'); } };
  const found = await openMic({ id: 'old-id', label: 'USB Headset' }, { md, Context });
  assert.deepEqual([found.name, found.missing, found.level()], ['USB Headset', null, 'unknown']);
  const gone = await openMic({ id: 'x', label: 'Webcam' }, { md, Context });
  assert.deepEqual([gone.name, gone.missing], ['Built-in Microphone', 'Webcam']);
});

test('what a session runs beside its turn: its to-do list, helpers, a command left running, a workflow', (t) => {
  const res = (id, toolUseResult, text = 'ok') => line({ type: 'user', uuid: `r-${id}`, timestamp: '2026-01-05T10:00:09.000Z', toolUseResult, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
  const note = (id, status) => line({ type: 'attachment', uuid: `n-${id}`, attachment: { type: 'queued_command', commandMode: 'task-notification', origin: { kind: 'task-notification' }, timestamp: '2026-01-05T10:05:00.000Z', prompt: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>x</summary>\n</task-notification>` } });
  const lines = [
    user('Fix the size chart everywhere.'),
    said(use('c1', 'TaskCreate', { subject: 'Find the pages', activeForm: 'Finding the pages' }), use('c2', 'TaskCreate', { subject: 'Fix the chart', activeForm: 'Fixing the chart' })),
    res('c1', { task: { id: '1', subject: 'Find the pages' } }),
    res('c2', { task: { id: '2', subject: 'Fix the chart' } }),
    said(use('u1', 'TaskUpdate', { taskId: '1', status: 'completed' }), use('u2', 'TaskUpdate', { taskId: '2', status: 'in_progress' })),
    said(use('a1', 'Agent', { description: 'Hoodie pages', prompt: 'Fix them' }), use('a2', 'Agent', { description: 'Tee pages', prompt: 'Fix them' }), use('b1', 'Bash', { command: 'npm test', description: 'Run the test suite', run_in_background: true }), use('w1', 'Workflow', { script: "export const meta = { name: 'review-checkout' }" })),
    res('a1', { isAsync: true, status: 'async_launched', agentId: 'aaaa1111', description: 'Hoodie pages' }),
    res('b1', { backgroundTaskId: 'bbbb2222', backgroundOutputPath: '/tmp/x/tasks/bbbb2222.output' }),
    res('w1', { status: 'async_launched', taskId: 'wwww3333', taskType: 'local_workflow', workflowName: 'review-checkout', runId: 'wf_abc-123', summary: 'Review the checkout' }),
  ];
  const th = parseThread(lines.join('\n'));
  assert.deepEqual(th.todos, [{ id: '1', text: 'Find the pages', active: 'Finding the pages', state: 'completed' }, { id: '2', text: 'Fix the chart', active: 'Fixing the chart', state: 'in_progress' }]);
  assert.deepEqual(th.jobs.map((j) => [j.kind, j.id, j.name, j.state, Boolean(j.fg)]), [['agent', 'aaaa1111', 'Hoodie pages', 'running', false], ['agent', 'a2', 'Tee pages', 'running', true], ['command', 'bbbb2222', 'Run the test suite', 'running', false], ['workflow', 'wwww3333', 'review-checkout', 'running', false]]);
  // The list is a list, never steps: the folded line counts only the work.
  const steps = th.items.filter((i) => i.t === 'steps');
  assert.equal(steps.length, 1);
  assert.deepEqual(steps[0].steps.map((x) => [x.verb, x.what, x.job]), [['Asked a helper to', 'Hoodie pages', 'aaaa1111'], ['Asked a helper to', 'Tee pages', 'a2'], ['Ran', 'Run the test suite', 'bbbb2222'], ['Ran the workflow', 'review-checkout', 'wwww3333']]);

  // Each ends when the transcript says so; a helper the turn waited for ends with its result, or with the turn.
  const later = parseThread([...lines, res('a2', { agentId: 'cccc4444', status: 'completed' }), note('aaaa1111', 'completed'), note('bbbb2222', 'failed'), said({ type: 'text', text: 'Done.' }), turnEnd, said(use('d1', 'TaskUpdate', { taskId: '1', status: 'deleted' }))].join('\n'));
  assert.deepEqual(later.jobs.map((j) => [j.id, j.state]), [['aaaa1111', 'done'], ['cccc4444', 'done'], ['bbbb2222', 'failed'], ['wwww3333', 'running']]);
  assert.deepEqual(later.todos.map((x) => x.id), ['2']);
  assert.equal(parseThread([user('Go.'), said(use('a9', 'Agent', { description: 'Lost' })), turnEnd].join('\n')).jobs[0].state, 'stopped');
  const old = parseThread([user('Go.'), said(use('t1', 'TodoWrite', { todos: [{ content: 'One', status: 'completed', activeForm: 'Doing one' }, { content: 'Two', status: 'pending', activeForm: 'Doing two' }] }))].join('\n'));
  assert.deepEqual(old.todos.map((x) => [x.text, x.state]), [['One', 'completed'], ['Two', 'pending']]);

  // How each is going now is read from the files Claude Code keeps beside the transcript.
  const home = mkdtempSync(join(tmpdir(), 'jobs-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const file = join(home, `${SID}.jsonl`);
  const subs = join(home, SID, 'subagents');
  const wf = join(subs, 'workflows', 'wf_abc-123');
  mkdirSync(wf, { recursive: true });
  mkdirSync(join(home, 'tasks'));
  const side = (o) => line({ isSidechain: true, ...JSON.parse(o) });
  writeFileSync(join(subs, 'agent-aaaa1111.meta.json'), JSON.stringify({ description: 'Hoodie pages', toolUseId: 'a1', model: 'haiku' }));
  writeFileSync(join(subs, 'agent-aaaa1111.jsonl'), [side(user('Fix them')), side(said(use('x1', 'Read', { file_path: '/repo/components/SizeChart.tsx' }))), side(result('x1', '…')), side(said({ type: 'text', text: 'Found it.' }, use('x2', 'Edit', { file_path: '/repo/pages/hoodie/zip.tsx', old_string: 'a', new_string: 'b' })))].join('\n'));
  writeFileSync(join(wf, 'agent-r1.meta.json'), JSON.stringify({ description: 'review:cart', workflowPhase: 'Review' }));
  writeFileSync(join(wf, 'agent-r1.jsonl'), [side(user('Review')), side(line({ type: 'assistant', uuid: 'z', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Two findings.' }] } }))].join('\n'));
  writeFileSync(join(wf, 'agent-v1.meta.json'), JSON.stringify({ description: 'verify:cart', workflowPhase: 'Verify' }));
  writeFileSync(join(wf, 'agent-v1.jsonl'), [side(user('Verify')), side(said(use('y1', 'Bash', { command: 'npm test', description: 'Run the cart tests' })))].join('\n'));
  const out = join(home, 'tasks', 'bbbb2222.output');
  writeFileSync(out, 'one\n✓ cart totals (41 ms)\n');
  const jobs = th.jobs.map((j) => (j.kind === 'command' ? { ...j, out } : j));
  const live = jobsLive(file, { jobs }, 'aaaa1111');
  assert.equal(live.aaaa1111.doing, 'Edited hoodie/zip.tsx');
  assert.equal(live.aaaa1111.steps, 2);
  assert.deepEqual(live.aaaa1111.items.map((i) => i.t), ['steps', 'ai', 'steps']);
  assert.deepEqual(live.a2, {});
  assert.equal(live.bbbb2222.doing, '✓ cart totals (41 ms)');
  assert.equal(live.bbbb2222.out, undefined);
  assert.equal(jobsLive(file, { jobs }, 'bbbb2222').bbbb2222.out, 'one\n✓ cart totals (41 ms)\n');
  assert.deepEqual(live.wwww3333, { doing: '1 of 2 helpers done', phases: [{ title: 'Review', agents: [{ id: 'r1', label: 'review:cart', doing: '', steps: 0, state: 'done' }] }, { title: 'Verify', agents: [{ id: 'v1', label: 'verify:cart', doing: 'Ran Run the cart tests', steps: 1, state: 'running' }] }] });
  // A file outside a session's own output folder is never read, whatever a transcript names.
  assert.equal(jobsLive(file, { jobs: jobs.map((j) => (j.kind === 'command' ? { ...j, out: join(home, `${SID}.jsonl`) } : j)) }, 'bbbb2222').bbbb2222.out, '');
});

test('what a session left running drops off when it has ended, however the end is (or is not) written', (t) => {
  const at = (n) => `2026-01-05T10:${String(n).padStart(2, '0')}:00.000Z`;
  const bg = (id, task, n, what = 'Wait for the resend') => [
    line({ type: 'assistant', uuid: `a-${id}`, timestamp: at(n), message: { content: [use(id, 'Bash', { command: 'until check; do sleep 20; done', description: what, run_in_background: true })] } }),
    line({ type: 'user', uuid: `r-${id}`, timestamp: at(n), toolUseResult: { backgroundTaskId: task }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'Command running in background' }] } }),
  ];
  const states = (lines) => Object.fromEntries(parseThread(lines.join('\n')).jobs.map((j) => [j.id, j.state]));
  const start = [user('Go.'), ...bg('b1', 'bone', 1), ...bg('b2', 'btwo', 2)];
  assert.deepEqual(states(start), { bone: 'running', btwo: 'running' });

  // The session stopped it itself: Claude Code writes the tool's answer and no notice.
  const stop = (id, task, extra = {}) => [
    line({ type: 'assistant', uuid: `a-${id}`, timestamp: at(3), message: { content: [use(id, 'TaskStop', { task_id: task })] } }),
    line({ type: 'user', uuid: `r-${id}`, timestamp: at(3), toolUseResult: { message: `Successfully stopped task: ${task}`, task_id: task, task_type: 'local_bash' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'stopped', ...extra }] } }),
  ];
  assert.deepEqual(states([...start, ...stop('s1', 'bone')]), { bone: 'stopped', btwo: 'running' });
  assert.deepEqual(states([...start, ...stop('s1', 'bone', { is_error: true })]), { bone: 'running', btwo: 'running' }); // it couldn't be stopped

  // Its end was queued as the process went down, and never said.
  const queued = line({ type: 'queue-operation', operation: 'enqueue', timestamp: at(4), content: '<task-notification>\n<task-id>btwo</task-id>\n<status>failed</status>\n<summary>x</summary>\n</task-notification>' });
  const q = parseThread([...start, turnEnd, queued].join('\n'));
  assert.deepEqual(q.jobs.map((j) => j.state), ['running', 'failed']);
  assert.equal(q.working, false); // a notice is no one speaking

  // The session was resumed in a new process: Claude Code says so of one command, and it is true of them all.
  const resumed = line({ type: 'user', uuid: 'n1', timestamp: at(9), origin: { kind: 'task-notification' }, message: { role: 'user', content: "<task-notification>\n<task-id>btwo</task-id>\n<status>stopped</status>\n<summary>Background shell command didn't finish before the previous session ended</summary>\n</task-notification>" } });
  assert.deepEqual(states([...start, resumed, ...bg('b3', 'bthree', 10)]), { bone: 'stopped', btwo: 'stopped', bthree: 'running' });

  // The conversation was compacted: what Claude Code then lists as running still is, the rest has ended.
  const compact = line({ type: 'system', subtype: 'compact_boundary', timestamp: at(5) });
  const listed = (task, status = 'running') => line({ type: 'attachment', uuid: `t-${task}`, timestamp: at(5), attachment: { type: 'task_status', taskId: task, taskType: 'local_bash', status } });
  assert.deepEqual(states([...start, compact, listed('btwo')]), { bone: 'stopped', btwo: 'running' });
  assert.deepEqual(states([...start, compact, listed('btwo', 'completed')]), { bone: 'stopped', btwo: 'done' });
  assert.deepEqual(states([...start, compact]), { bone: 'running', btwo: 'running' }); // no list: nothing is known
  assert.deepEqual(states([...start, compact, listed('btwo'), said({ type: 'text', text: 'On.' }), ...bg('b4', 'bfour', 12)]), { bone: 'stopped', btwo: 'running', bfour: 'running' });

  // Nothing written at all: the process the session runs in now started after the command did, or there is none.
  const jobs = () => parseThread(start.join('\n')).jobs;
  assert.deepEqual(settleJobs(jobs(), null).map((j) => j.state), ['running', 'running']); // another machine's: can't say
  assert.deepEqual(settleJobs(jobs(), { alive: true, since: Date.parse(at(0)) }).map((j) => j.state), ['running', 'running']);
  assert.deepEqual(settleJobs(jobs(), { alive: true, since: Date.parse(at(2)) - 30_000 }).map((j) => [j.state, Boolean(j.lost)]), [['stopped', true], ['running', false]]);
  assert.deepEqual(settleJobs(jobs(), { alive: false, since: null }).map((j) => j.state), ['stopped', 'stopped']);
  const home = mkdtempSync(join(tmpdir(), 'run-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  assert.equal(runOf(home, SID), null); // no Claude Code records here
  mkdirSync(join(home, '.claude', 'sessions'), { recursive: true });
  assert.deepEqual(runOf(home, SID), { alive: false, since: null });
  writeFileSync(join(home, '.claude', 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: SID, startedAt: 1234 }));
  assert.deepEqual(runOf(home, SID), { alive: true, since: 1234 });

  // A long wait reads in days, not hundreds of hours.
  const now = Date.parse('2026-01-22T00:00:00.000Z');
  assert.equal(running('2026-01-21T23:59:18.000Z', now), '42s');
  assert.equal(running('2026-01-21T23:54:53.000Z', now), '5m 7s');
  assert.equal(running('2026-01-21T20:55:00.000Z', now), '3h 5m');
  assert.equal(running('2026-01-05T09:10:00.000Z', now), '16d 14h');
  assert.equal(running('nonsense', now), '');
});

test('a message that opens with "!" is a shell command: it is drawn as one, and a task takes it either way', async (t) => {
  // Typed into Claude Code, it is recorded as the command, then what it printed.
  const th = parseThread([user('<bash-input>ls shop</bash-input>'), user('<bash-stdout>README.md\n</bash-stdout><bash-stderr></bash-stderr>'), said({ type: 'text', text: 'One file.' }), turnEnd, user('<bash-input>ls nope</bash-input>'), user('<bash-stdout></bash-stdout><bash-stderr>ls: nope: No such file or directory\n</bash-stderr>'), user('<bash-input>sleep 60</bash-input>')].join('\n'));
  assert.deepEqual(th.items.map((i) => [i.t, i.text, i.out ?? null, Boolean(i.failed)]), [['shell', '!ls shop', 'README.md', false], ['ai', 'One file.', null, false], ['shell', '!ls nope', 'ls: nope: No such file or directory', true], ['shell', '!sleep 60', null, false]]);

  // Run for a session with no terminal, it is handed over whole, and reads back the same.
  const ran = await shellRun('echo one; echo two 1>&2', tmpdir());
  assert.deepEqual(ran, { out: 'one\n', err: 'two\n', code: 0 });
  assert.match((await shellRun('sleep 5', tmpdir(), { ms: 100 })).err, /Stopped after/);
  const words = shellWords('echo one; echo two 1>&2', ran);
  const got = parseThread([user(`<channel source="channel">\n#storefront panel — ${words}\n</channel>`, { origin: { kind: 'channel' } })].join('\n')).items;
  assert.deepEqual(got.map((i) => [i.t, i.command, i.out]), [['shell', 'echo one; echo two 1>&2', 'one\ntwo']]);

  // A task the host doesn't run, with no folder on this computer, says why not.
  const { post } = await serving(t, { run: async () => ({ code: 0, out: '{}', err: '' }) });
  const r = await post('task-send', { ref: REF, text: '!git status' });
  assert.equal(r.status, 422);
  assert.match((await r.json()).error, /works on this computer/);
});

test('a chat’s shell command is run here, seen as it goes, and handed to it when it ends', async (t) => {
  const host = fakeHost();
  const { at, post } = await serving(t, { host, run: async () => ({ code: 0, out: HOSTED_LIST, err: '' }) });
  const events = await fetch(`${at}/api/events`);
  const reader = events.body.getReader();
  t.after(() => reader.cancel().catch(() => {}));
  const r = await (await post('chat-send', { channel: 'storefront', text: '! echo from here' })).json();
  assert.ok(r.shell);
  let seen = '';
  while (!/"state":"sent"/.test(seen)) seen += new TextDecoder().decode((await reader.read()).value);
  assert.match(seen, /event: shell\n/);
  assert.match(seen, /from here/);
  assert.deepEqual(host.sent, [[SID, '<bash-input>echo from here</bash-input>\n<bash-stdout>from here\n</bash-stdout><bash-stderr></bash-stderr>']]);
  assert.equal((await post('shell-input', { id: r.shell, text: 'late' })).status, 422);
});

test('an error that ends a turn is drawn as one, and the turn is over', () => {
  const failed = line({ type: 'assistant', uuid: 'e1', isApiErrorMessage: true, error: 'server_error', timestamp: '2026-01-05T10:00:05.000Z', message: { model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 529 Overloaded.' }] } });
  const th = parseThread([user('say hi'), failed].join('\n'));
  assert.deepEqual(th.items.map((i) => [i.t, i.text, i.kind]), [['me', 'say hi', undefined], ['error', 'API Error: 529 Overloaded.', 'server_error']]);
  assert.equal(th.working, false, 'no end of turn is written after it');
  assert.equal(parseThread([user('say hi'), failed, user('again')].join('\n')).working, true);
});

test('a plan is something to read, and says how it was answered', () => {
  const asked = [user('plan it'), said(use('p1', 'ExitPlanMode', { plan: '# Plan\n\n- one' }))];
  assert.deepEqual(parseThread(asked.join('\n')).items.map((i) => [i.t, i.state]), [['me', undefined], ['plan', 'asked']]);
  assert.equal(parseThread([...asked, result('p1', 'approved')].join('\n')).items[1].state, 'approved');
  assert.equal(parseThread([...asked, result('p1', 'no', { is_error: true })].join('\n')).items[1].state, 'declined');
});

test('approving a plan sends the plan back with the yes, or Claude Code ignores it', () => {
  const record = { id: 'a1b2c3d4e5f6', kind: 'permission', tool: 'ExitPlanMode', input: { plan: '# Plan\n\n- one', planFilePath: '/tmp/p.md' }, asked_at: '2026-01-05T10:00:00.000Z' };
  assert.deepEqual(decisionFor(record, { decision: 'allow' }), { behavior: 'allow', updatedInput: record.input });
  assert.equal(decisionFor(record, { decision: 'deny', said: 'smaller' }).behavior, 'deny');
  const view = promptView(record);
  assert.equal(view.plan, record.input.plan);
  assert.deepEqual(view.lines, ['Permission to start on this plan:', '# Plan', '- one']);
  assert.equal('plan' in promptView({ ...record, tool: 'Bash', input: { command: 'ls' } }), false);
});

test('a picture a tool made or read goes with its run of work, and is read back from the transcript', () => {
  const data = Buffer.from('not really a png').toString('base64');
  const shot = line({ type: 'user', uuid: 'r1', timestamp: '2026-01-05T10:00:06.000Z', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_shot', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }, { type: 'image', source: { type: 'base64', media_type: 'image/svg+xml', data } }] }] } });
  const text = [user('shoot'), said(use('toolu_shot', 'Read', { file_path: '/tmp/a/shot.png' })), shot].join('\n');
  assert.deepEqual(parseThread(text).items[1].pics, [{ use: 'toolu_shot', n: 0, name: 'a/shot.png' }], 'only kinds a page shows');
  assert.deepEqual(pictureOf(text, 'toolu_shot', 0), { type: 'image/png', data: Buffer.from('not really a png') });
  assert.equal(pictureOf(text, 'toolu_shot', 1), null);
  assert.equal(pictureOf(text, 'toolu_other', 0), null);
});

test('what newly waits on the person is told apart by a key that holds while it waits', () => {
  const how = { chatPrompt: (c) => c.prompt ?? null, needs: (t) => t.standing === 'needs', refOf: (t) => t.id };
  const data = { channels: [{ name: 'shop', prompt: { id: 'p1', lines: ['Permission to run: ls'] }, tasks: [{ id: 'm/1', name: 'Badge', standing: 'needs' }, { id: 'm/2', name: 'Totals', unread: 'reply' }, { id: 'm/3', unread: 'reply', dismissed: true }, { id: 'm/4', standing: 'working' }] }, { name: 'old', archived_at: 'x', tasks: [{ id: 'm/9', standing: 'needs' }] }] };
  const waits = waitsOf(data, how);
  assert.deepEqual([...waits.keys()], ['chat:p1', 'needs:m/1', 'new:m/2']);
  assert.deepEqual(waits.get('needs:m/1'), { title: 'Badge needs you', body: '#shop', to: { channel: 'shop', pane: 'tasks', task: 'm/1' } });
  assert.equal(waits.get('chat:p1').title, '#shop needs you');
});

test('a session waiting on what the page cannot draw is told, once it has waited a moment', () => {
  const live = new Map([['a', { status: 'waiting', waitingFor: 'dialog open' }], ['b', { status: 'waiting', waitingFor: 'permission prompt' }], ['c', { status: 'busy' }]]);
  const since = new Map();
  const held = [{ session_id: 'b' }];
  assert.deepEqual(stuckOf(['a', 'b', 'c', 'gone'], live, held, since, { now: 1000 }), {});
  assert.deepEqual(stuckOf(['a', 'b', 'c', 'gone'], live, held, since, { now: 9000 }), { a: 'dialog open' }, 'a held prompt is the page’s to answer');
  live.set('a', { status: 'idle' });
  assert.deepEqual(stuckOf(['a'], live, held, since, { now: 10_000 }), {});
  assert.equal(since.size, 0);
});

test('a recap Claude Code left for the person is drawn', () => {
  const recap = line({ type: 'system', subtype: 'away_summary', uuid: 'a1', content: 'Fixed the cart.\nNext: tests.' });
  assert.equal(parseThread([user('hi'), recap].join('\n')).items[1].text, 'Recap: Fixed the cart. Next: tests.');
});

test('a routine in the dialog: its schedule as fields and back, and what each button asks of the command', async () => {
  const { parseSchedule } = await import('../bin/schedule.mjs');
  for (const raw of ['weekdays 09:00', 'daily 7pm', 'hourly :15', 'weekly fri 16:00', 'cron 0 9 1 * *', 'manual']) {
    const { spec } = parseSchedule(raw);
    assert.equal(scheduleSpec(scheduleParts(spec)), spec);
  }
  assert.equal(scheduleSpec(scheduleParts(null)), 'weekdays 09:00');
  assert.equal(routineSlug('  Morning orders! '), 'morning-orders');
  const { ACTIONS } = await import('../bin/web.mjs');
  assert.deepEqual(ACTIONS['routine-add']({ channel: 'cafe', name: 'ping', schedule: 'manual', prompt: '--yes' }), { args: ['routine', 'add', 'cafe', 'ping', '--schedule', 'manual', '-'], input: '--yes' });
  assert.deepEqual(ACTIONS['routine-edit']({ channel: 'cafe', name: 'ping', rename: 'pong', schedule: 'daily 09:00', prompt: 'hi' }).args, ['routine', 'edit', 'cafe', 'ping', '--schedule', 'daily 09:00', '--rename', 'pong', '--prompt', '-']);
  assert.deepEqual(ACTIONS['routine-switch']({ channel: 'cafe', name: 'ping', on: false }).args, ['routine', 'off', 'cafe', 'ping', '--by', 'you']);
  assert.deepEqual(ACTIONS['channel-notify']({ channel: 'cafe', text: '' }), { args: ['notify', 'cafe', '--set', '-'], input: '' });
  assert.throws(() => ACTIONS['routine-add']({ channel: 'cafe', name: 'ping', schedule: '--on', prompt: 'x' }), /schedule/);
  assert.throws(() => ACTIONS['routine-run']({ channel: 'cafe', name: '--dry-run' }), /routine name/);
});

test('a routine\'s run is one line of the conversation, with its prompt, not a message of yours', async () => {
  const { parseThread } = await import('../bin/web.mjs');
  const R = await import('../bin/routines.mjs');
  const text = R.routineText({ channel: 'cafe', routine: { name: 'morning-ping', prompt: 'Say ready.' }, manual: true, id: 'rt_1@manual-2026-12-03T10:00:00.000Z', now: Date.parse('2026-12-03T10:00:00Z'), report: true });
  const th = parseThread(JSON.stringify({ type: 'user', uuid: 'u1', timestamp: '2026-12-03T10:00:00Z', message: { role: 'user', content: text } }));
  assert.deepEqual(th.items.map((i) => [i.t, i.name, i.why, i.text]), [['routine', 'morning-ping', 'run now', 'Say ready.']]);
  assert.equal(th.working, true);
});


test('commands the page answers itself: which words, what is copied, what is saved', () => {
  assert.deepEqual(pageCommand('/copy 2'), { what: 'copy', name: 'copy', args: '2' });
  assert.equal(pageCommand('/stats').what, 'usage');
  assert.equal(pageCommand('/bashes').what, 'tasks');
  assert.equal(pageCommand('/export', (n) => n === 'export'), null); // the person's own keeps its name
  assert.equal(pageCommand('/compact'), null);
  assert.equal(pageCommand('/copy this\nand that'), null);
  const items = [{ t: 'me', text: 'Add pickup.' }, { t: 'ai', text: 'First.' }, { t: 'steps', line: 'Ran a command', steps: [{}] }, { t: 'ai', text: 'Done.' }, { t: 'error', text: 'Overloaded' }];
  assert.equal(replyAt(items), 'Done.');
  assert.equal(replyAt(items, 2), 'First.');
  assert.equal(replyAt(items, 3), null);
  assert.equal(replyAt(items, 0), null);
  assert.equal(replyAt(items, Number('x')), null);
  assert.equal(transcriptMarkdown(items, '#shop'), '# #shop\n\n## You\n\nAdd pickup.\n\n## Claude\n\nFirst.\n\n> Ran a command\n\nDone.\n\n> It stopped on an error: Overloaded\n');
  assert.equal(exportName('#My shop!'), 'my-shop.md');
  assert.equal(exportName('#'), 'conversation.md');
});

test('the help, skills and background work views', () => {
  const commands = [{ name: 'ship', about: 'Ship <it>', own: true, from: 'user' }, { name: 'compact', about: 'Shorter', own: false }];
  const help = commandsDialog({ box: 'say', commands, keys: [['Send', 'Enter']] });
  assert.match(help, /data-name="compact"/);
  assert.match(help, /Ship &lt;it&gt;/);
  assert.doesNotMatch(commandsDialog({ box: 'say', only: 'skills', commands }), /data-name="compact"/);
  assert.match(commandsDialog({ box: 'say', only: 'skills', commands: [] }), /No skills/);
  const jobs = [{ id: 'a', kind: 'command', name: 'tests', state: 'done' }, { id: 'b', kind: 'agent', name: 'look', state: 'running' }];
  const html = jobsDialog({ sid: 's', jobs, running: new Set(['b']), stoppable: true });
  assert.ok(html.indexOf('look') < html.indexOf('tests'));
  assert.match(html, /data-job="b"/);
  assert.doesNotMatch(html, /data-job="a"/);
  assert.match(jobsDialog({ sid: 's' }), /No background work/);
});

test('when a usage limit is over, and carrying on then', async () => {
  const now = 1_000_000_000_000;
  assert.equal(resetOf({ limit: { resetsAt: now / 1000 + 60 }, now }), now + 60_000);
  assert.equal(resetOf({ limits: [{ percent: 100, resets: new Date(now + 5000).toISOString() }, { percent: 40, resets: new Date(now + 9000).toISOString() }], now }), now + 5000);
  assert.equal(resetOf({ limit: { resetsAt: now / 1000 - 60 }, now }), null);
  assert.equal(resetOf({ now }), null);

  const dir = mkdtempSync(join(tmpdir(), 'waits-'));
  const file = join(dir, 'limit-waits.json');
  let clock = now;
  const sent = [];
  let fail = null;
  const make = () => createLimitWaits({ file, now: () => clock, send: async (w) => { if (fail) throw new Error(fail); sent.push(w.key); } });
  make().add('chat:shop', { channel: 'shop', at: now + 1000 });
  const waits = make(); // kept through a restart
  assert.deepEqual(waits.view(), { 'chat:shop': { at: now + 1000 } });
  await waits.tick();
  assert.deepEqual(sent, []);
  clock = now + 1000 + WAIT.after;
  await waits.tick();
  assert.deepEqual(sent, ['chat:shop']);
  assert.equal(waits.size, 0);
  waits.add('task:a/b', { ref: 'a/b', at: clock });
  fail = 'no host';
  for (let i = 0; i < WAIT.tries + 1; i++) { clock += WAIT.again + WAIT.after; await waits.tick(); }
  assert.equal(waits.view()['task:a/b'].error, 'no host');
  waits.cancel('task:a/b');
  assert.equal(make().size, 0);
  rmSync(dir, { recursive: true, force: true });
});

test('what the chat wrote to a task, and what another session sent by itself, show as theirs and never as the person’s', () => {
  const body = 'Rebase before you push.';
  const th = parseThread([
    user('The brief.'),
    // The chat's own message, idle and mid-turn: no human mark, and the line says whose it is.
    line({ type: 'user', uuid: 'c1', timestamp: '2026-01-05T10:00:01.000Z', message: { content: '#ops chat (another session, not your user) — Use the staging key' } }),
    line({ type: 'attachment', uuid: 'c2', timestamp: '2026-01-05T10:00:02.000Z', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: '#ops chat (another session, not your user) — And tag it' } }),
    // The person's answer, passed on by the chat.
    user("#ops answer (your user's own words, passed on by the chat) — Blue"),
    // Claude Code's own messaging between sessions.
    line({ type: 'user', uuid: 'p1', timestamp: '2026-01-05T10:00:03.000Z', isMeta: true, origin: { kind: 'peer', name: 'reviewer', body }, message: { content: `<cross-session-message from="uds:/tmp/x.sock" from-name="reviewer">${body}</cross-session-message>` } }),
    line({ type: 'attachment', uuid: 'p2', timestamp: '2026-01-05T10:00:04.000Z', attachment: { type: 'queued_command', commandMode: 'prompt', isMeta: true, origin: { kind: 'peer', name: 'reviewer' }, prompt: '<cross-session-message from-name="reviewer">Second one.</cross-session-message>' } }),
  ].join('\n'));
  assert.deepEqual(th.items.map((i) => [i.t, i.via ?? i.name ?? null, i.text]), [
    ['me', null, 'The brief.'],
    ['relay', 'chat', 'Use the staging key'],
    ['relay', 'chat', 'And tag it'],
    ['relay', 'answer', 'Blue'],
    ['peer', 'reviewer', body],
    ['peer', 'reviewer', 'Second one.'],
  ]);
  const md = transcriptMarkdown(th.items);
  assert.match(md, /## The #ops chat \(another session\)\n+Use the staging key/);
  assert.match(md, /## reviewer \(another session\)\n+Rebase before you push\./);
  assert.match(md, /## You\n+Blue/);
});
