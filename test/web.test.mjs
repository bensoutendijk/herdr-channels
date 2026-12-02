// The web app: a transcript as the items a conversation is drawn from, the text those become, and the server that
// turns the page's requests into `channels` commands for this computer only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACTIONS, allowed, createApp, parseThread, stepOf, stepsLine } from '../bin/web.mjs';
import { age, blockHtml, blocksOf, esc, inline, linker, promptOptions } from '../web/text.js';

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
  assert.equal(th.items[3].line, 'Ran a command, read a file');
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
  assert.deepEqual({ via: th.items[1].via, text: th.items[1].text }, { via: '#storefront chat', text: 'Skip the step' });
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
  assert.equal(stepsLine(steps), 'Ran 2 commands, edited a file, used a tool');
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
  assert.deepEqual(ACTIONS['task-start']({ channel: 'storefront', brief: 'Fix it' }), { args: ['start', 'storefront', '-'], input: 'Fix it' });
  assert.deepEqual(ACTIONS['channel-create']({ name: 'ops', description: 'Servers' }).args, ['create', 'ops', '--description', 'Servers']);
  assert.throws(() => ACTIONS['task-send']({ ref: '--all', text: 'x' }), /isn't a task/);
  assert.throws(() => ACTIONS['task-send']({ ref: REF, text: '   ' }), /Nothing to send/);
  assert.throws(() => ACTIONS['channel-create']({ name: '--icon' }), /isn't a channel name/);
  assert.throws(() => ACTIONS['channel-archive']({ channel: 'a b' }), /isn't a channel/);
});

async function serving(t, { run, hc = async () => ({ code: 0, out: '❯ \n', err: '' }) }) {
  const home = mkdtempSync(join(tmpdir(), 'web-'));
  const root = join(home, 'web');
  mkdirSync(root);
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>Channels</title>');
  writeFileSync(join(root, 'app.js'), 'export {}');
  const projects = join(home, '.claude', 'projects', '-tmp');
  mkdirSync(projects, { recursive: true });
  writeFileSync(join(projects, `${SID}.jsonl`), [user('The brief.'), said({ type: 'text', text: 'Done.' }), turnEnd].join('\n'));
  const app = createApp({ run, hc, home, root, port: 0 });
  await new Promise((done) => app.listen(0, '127.0.0.1', done));
  const { port } = app.address();
  // The app checks the port it was told: tell it the one it got.
  app.close();
  const real = createApp({ run, hc, home, root, port });
  await new Promise((done) => real.listen(port, '127.0.0.1', done));
  t.after(() => { real.close(); real.closeAllConnections?.(); rmSync(home, { recursive: true, force: true }); });
  const at = `http://127.0.0.1:${port}`;
  const post = (path, body) => fetch(`${at}/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: at }, body: JSON.stringify(body) });
  return { at, post };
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
  assert.equal((await fetch(`${at}/..%2f..%2fetc%2fpasswd.txt`)).status, 404);
});

test('a message to a chat starts it when needed, waits for its prompt, and types into its terminal', async (t) => {
  const ran = [];
  const typed = [];
  const { post } = await serving(t, {
    run: async (args, o) => { ran.push({ args, input: o?.input }); return args[0] === 'chat' ? { code: 0, out: '{"address":"t7","started":true}\n', err: '' } : args[0] === 'send' ? { code: 1, out: '', err: 'It is working: wait for its turn.' } : { code: 0, out: '{}', err: '' }; },
    hc: async (args) => { typed.push(args); return { code: 0, out: '❯ \n', err: '' }; },
  });
  assert.equal((await post('chat-send', { channel: 'storefront', text: 'Hello there' })).status, 200);
  assert.deepEqual(ran[0].args, ['chat', 'storefront', '--bg', '--json']);
  assert.deepEqual(typed, [['read', 't7'], ['send', 't7', 'Hello there']]);
  assert.equal((await post('chat-stop', { channel: 'storefront' })).status, 200);
  assert.deepEqual(typed.at(-1), ['interrupt', 't7']);
  // What the command refuses reaches the person in its own words.
  const no = await post('task-send', { ref: REF, text: 'Skip it' });
  assert.equal(no.status, 422);
  assert.match((await no.json()).error, /wait for its turn/);
  assert.deepEqual(ran.find((r) => r.args[0] === 'send'), { args: ['send', REF, '--by', 'user', '-'], input: 'Skip it' });
  assert.equal((await post('rm-rf', {})).status, 404);
  assert.equal((await post('chat-send', { channel: 'a b', text: 'x' })).status, 400);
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
  assert.equal(blockHtml('```\n<script>\n```').html, '<pre>&lt;script&gt;</pre>');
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
  assert.deepEqual(['2026-01-05T11:59:50Z', '2026-01-05T11:40:00Z', '2026-01-05T07:00:00Z', '2026-01-01T12:00:00Z'].map((t) => age(t, now)), ['now', '20m', '5h', '4d']);
});
