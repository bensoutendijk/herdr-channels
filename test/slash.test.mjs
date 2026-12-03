// Slash commands in the web app: the list a session has, what the page does with each, typing one into a session's
// terminal, and how the transcript shows what ran.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askClaude, commandList, NEVER, refusal, modelList, pickerRows, pickModel, promptShown, serverList, slashOf, turnRunning, typeSlash, usageList } from '../bin/slash.mjs';
import { AS_SKILL, createApp, parseThread, relayOf } from '../bin/web.mjs';
import { clearedTo } from '../bin/harness/claude.mjs';

const ANSWER = {
  commands: [
    { name: 'tidy', description: 'Tidy up a paragraph (user)', descriptionEnding: ' (user)', argumentHint: '' },
    { name: 'count', description: 'Count the files (project)', descriptionEnding: ' (project)', argumentHint: '[folder]' },
    { name: 'docs', description: 'Docs (claude.ai sync)', descriptionEnding: ' (claude.ai sync)' },
    { name: 'compact', description: 'Free up context', argumentHint: '<optional instructions>', builtin: true },
    { name: 'clear', description: 'Start a new conversation', builtin: true, aliases: ['reset', 'new'] },
    { name: 'model', description: 'Switch the model', builtin: true },
    { name: 'mcp', description: 'Manage MCP servers', builtin: true },
    { name: 'effort', description: 'Set effort', argumentHint: '<low|high>', builtin: true },
    { name: 'focus', description: 'Focus view', builtin: true },
    { name: 'usage-credits', description: 'Buy credits', builtin: true },
    { name: 'bad name', description: 'not a command' },
  ],
  models: [{ value: 'default', displayName: 'Default (recommended)', description: 'Opus' }, { value: 'haiku', displayName: 'Haiku 5.5', description: 'Fastest' }, { value: 'old', displayName: 'Old', overflow: true }],
};

test('what is typed is a command only when it reads as one', () => {
  assert.deepEqual(slashOf('/compact'), { name: 'compact', args: '' });
  assert.deepEqual(slashOf('  /release-notes v2 now\n'), { name: 'release-notes', args: 'v2 now' });
  assert.deepEqual(slashOf('/plugin:skill a'), { name: 'plugin:skill', args: 'a' });
  assert.equal(slashOf('/tmp/x is full'), null, 'a path is words');
  assert.equal(slashOf('/ what'), null);
  assert.equal(slashOf('see /compact'), null);
});

test('the list is Claude Code’s own, less what has no place outside a terminal', () => {
  const list = commandList(ANSWER);
  const names = list.map((c) => c.name);
  assert.deepEqual(names.slice(0, 7), ['tidy', 'count', 'docs', 'compact', 'model', 'mcp', 'effort'], '/focus, /usage-credits and /clear are left out');
  assert.deepEqual(names.slice(7), ['status', 'permissions', 'memory', 'hooks', 'plugin', 'add-dir'], 'the screens with a view here are offered too');
  assert.deepEqual(commandList({ commands: Object.keys(NEVER).map((name) => ({ name, builtin: true })) }), [], 'nothing that swaps or ends a session is ever listed');
  assert.deepEqual(list[0], { name: 'tidy', aliases: [], about: 'Tidy up a paragraph', hint: '', from: 'user', own: true });
  assert.equal(list[1].hint, '[folder]');
  assert.equal(list[2].from, 'synced');
  assert.equal(list.find((c) => c.name === 'model').form, 'model');
  assert.equal(list.find((c) => c.name === 'mcp').form, 'mcp');
  assert.equal(list.find((c) => c.name === 'effort').arg, true);
  assert.deepEqual(commandList(null), []);
  assert.deepEqual(modelList(ANSWER).map((m) => m.name), ['Default (recommended)', 'Haiku 5.5']);
});

test('MCP servers and limits are put in the page’s words', () => {
  assert.deepEqual(serverList({ mcpServers: [{ name: 'claude.ai Notes', status: 'connected', scope: 'claudeai', tools: [1, 2] }, { name: 'db', status: 'needs-auth', scope: 'user' }, { name: 'x', status: 'disabled' }, { name: 'y', status: 'weird' }] }), [
    { name: 'claude.ai Notes', state: 'connected', tools: 2, where: 'claude.ai' },
    { name: 'db', state: 'sign-in', tools: 0, where: 'user' },
    { name: 'x', state: 'off', tools: 0, where: '' },
    { name: 'y', state: 'failed', tools: 0, where: '' },
  ]);
  assert.deepEqual(usageList({ rate_limits: { limits: [{ kind: 'weekly_all', percent: 41.6, resets_at: '2026-01-09T10:00:00Z' }, { kind: 'weekly_scoped', percent: 140, scope: { model: { display_name: 'Opus' } } }, { kind: 'x' }] } }), [
    { label: 'This week, all models', percent: 42, resets: '2026-01-09T10:00:00Z' },
    { label: 'This week, Opus', percent: 100, resets: null },
  ]);
  assert.deepEqual(usageList({}), []);
});

// A stand-in for the headless Claude Code: answers each control request it is written.
function fakeClaude(answers) {
  const seen = [];
  const spawner = (bin, args, opts) => {
    const kid = new EventEmitter();
    kid.stdin = new PassThrough();
    kid.stdout = new PassThrough();
    kid.kill = () => {};
    seen.push({ bin, args, cwd: opts.cwd });
    let n = 0;
    kid.stdin.on('data', (d) => {
      for (const l of `${d}`.split('\n').filter(Boolean)) {
        const r = JSON.parse(l);
        const a = answers(r.request.subtype, n++);
        kid.stdout.write(`{"type":"system","subtype":"noise"}\n${JSON.stringify({ type: 'control_response', response: { subtype: a ? 'success' : 'error', request_id: r.request_id, response: a } })}\n`);
      }
    });
    return kid;
  };
  return { spawner, seen };
}

test('a headless Claude Code is asked, and MCP servers are waited for', async () => {
  const one = fakeClaude(() => ANSWER);
  assert.deepEqual((await askClaude('claude', '/work', ['initialize'], { spawner: one.spawner })).initialize, ANSWER);
  assert.equal(one.seen[0].cwd, '/work');
  assert.ok(one.seen[0].args.includes('--strict-mcp-config') && one.seen[0].args.includes('--no-session-persistence'), 'no MCP server is started for a list of commands');
  const two = fakeClaude((what, n) => (n === 0 ? { mcpServers: [], connectorsPending: true } : { mcpServers: [{ name: 'a', status: 'connected' }] }));
  const got = await askClaude('claude', '/work', ['mcp_status'], { spawner: two.spawner });
  assert.equal(got.mcp_status.mcpServers[0].name, 'a', 'asked again until the servers have settled');
  assert.ok(!two.seen[0].args.includes('--strict-mcp-config'));
  await assert.rejects(askClaude('claude', '/work', ['initialize'], { spawner: () => { throw new Error('no claude'); } }), /no claude/);
});

const IDLE = 'said\n────\n❯ \n────\n  ⏵⏵ auto mode on';
const PANEL = ' Settings\n ❯ 1. Theme\n   2. Other\n Esc to close';
const BUSY = '❯ /context\n  ⎿  Queued\n────\n❯ Press up to edit queued messages\n────\n  ⏵⏵ auto mode on · esc to interrupt';
const PICKER = ' Select model\n   1. Default (recommended)  Opus 5.5\n ❯ 2. Opus 5.5 ✔  For complex work\n   3. Haiku 5.5  Fastest\n s to use this session only';
// A stand-in terminal: `screens` are what it shows on each read, the last one from then on.
function fakeHc(screens) {
  const calls = [];
  let n = 0;
  const hc = async (args) => { calls.push(args); return args[0] === 'read' ? { code: 0, out: screens[Math.min(n++, screens.length - 1)], err: '' } : { code: 0, out: '', err: '' }; };
  return { hc, calls, keys: () => calls.filter((c) => c[0] === 'keys').map((c) => c.slice(2).join(' ')) };
}

test('a typed command is seen through: run, queued behind a turn, or closed when it drew a screen', async () => {
  assert.equal(promptShown(IDLE), true);
  assert.equal(promptShown(PANEL), false);
  assert.equal(turnRunning(BUSY), true);
  const ran = fakeHc([IDLE]);
  assert.deepEqual(await typeSlash(ran.hc, 'w:1', '/compact', { ms: 1 }), { ok: true });
  assert.deepEqual(ran.calls[0], ['send', 'w:1', '--', '/compact']);
  const queued = fakeHc([BUSY]);
  assert.deepEqual(await typeSlash(queued.hc, 'w:1', '/context', { ms: 1 }), { ok: true, queued: true });
  assert.deepEqual(queued.keys(), [], 'Escape would stop the turn: never pressed while one runs');
  const panel = fakeHc([PANEL, PANEL, PANEL, PANEL, IDLE]);
  const r = await typeSlash(panel.hc, 'w:1', '/config', { tries: 3, ms: 1 });
  assert.equal(r.ok, false);
  assert.match(r.why, /\/config opens a screen that only works in a terminal/);
  assert.deepEqual(panel.keys(), ['escape']);
  const confirm = fakeHc([' Switch model?\n ❯ 1. Yes', IDLE]);
  assert.deepEqual(await typeSlash(confirm.hc, 'w:1', '/model haiku', { ms: 1 }), { ok: true });
  assert.deepEqual(confirm.keys(), ['enter']);
});

test('the model is switched for the session in Claude Code’s own picker', async () => {
  assert.deepEqual(pickerRows(PICKER), [{ n: 1, label: 'Default (recommended)', at: false }, { n: 2, label: 'Opus 5.5', at: true }, { n: 3, label: 'Haiku 5.5', at: false }]);
  const t = fakeHc([IDLE, PICKER, IDLE]);
  assert.deepEqual(await pickModel(t.hc, 'w:1', 'Haiku 5.5', { ms: 1 }), { ok: true });
  assert.deepEqual(t.calls.find((c) => c[0] === 'send'), ['send', 'w:1', '--', '/model']);
  assert.deepEqual(t.keys(), ['down', 's']);
  const up = fakeHc([IDLE, PICKER, IDLE]);
  await pickModel(up.hc, 'w:1', 'Default (recommended)', { ms: 1 });
  assert.deepEqual(up.keys(), ['up', 's']);
  const busy = fakeHc([BUSY]);
  assert.match((await pickModel(busy.hc, 'w:1', 'Haiku 5.5', { ms: 1 })).why, /Wait for this turn/);
  assert.equal(busy.calls.some((c) => c[0] === 'send'), false);
  const none = fakeHc([IDLE, PICKER, PICKER, IDLE]);
  assert.match((await pickModel(none.hc, 'w:1', 'Nope 9', { ms: 1 })).why, /isn’t a model this session offers/);
  assert.deepEqual(none.keys(), ['escape']);
});

const line = (o) => JSON.stringify(o);
const AT = '2026-01-05T10:00:00.000Z';
const user = (text, extra = {}) => line({ type: 'user', uuid: `u${Math.random()}`, timestamp: AT, message: { content: text }, ...extra });
const said = (text) => line({ type: 'assistant', uuid: `a${Math.random()}`, timestamp: AT, message: { content: [{ type: 'text', text }] } });
const cmd = (name, args = '') => `<command-name>/${name}</command-name>\n<command-message>${name}</command-message>\n<command-args>${args}</command-args>`;

test('the transcript shows a command as the person’s, with what it printed under it', () => {
  const th = parseThread([
    user(`<command-message>tidy</command-message>\n<command-name>/tidy</command-name>\n<command-args>teh cat</command-args>`),
    user('Base directory for this skill: /x\n\nTidy it.', { isMeta: true, turnCompanion: true }),
  ].join('\n'));
  assert.deepEqual(th.items.map((i) => [i.t, i.text]), [['me', '/tidy teh cat']]);
  assert.deepEqual(th.items[0].cmd, { name: 'tidy', args: 'teh cat' });
  assert.equal(th.working, true, 'a skill’s turn has begun');

  const local = parseThread([
    user('<local-command-caveat>Caveat: ignore</local-command-caveat>', { isMeta: true }),
    line({ type: 'system', subtype: 'local_command', uuid: 's1', timestamp: AT, content: cmd('model', 'sonnet') }),
    line({ type: 'system', subtype: 'local_command', uuid: 's2', timestamp: AT, content: '<local-command-stdout>Set model to \u001b[1m`Sonnet 5.5`\u001b[22m for this session only</local-command-stdout>' }),
    user(cmd('context'), { rowSource: 'local' }),
    user('<local-command-stdout>Context Usage\n ▓▓░░ 12%</local-command-stdout>', { rowSource: 'local' }),
    user('## Context Usage\n\n**12%** used', { isMeta: true, rowSource: 'local' }),
    user(cmd('reload-skills'), { rowSource: 'local' }),
    user('<local-command-stdout>(no content)</local-command-stdout>', { rowSource: 'local' }),
    line({ type: 'system', subtype: 'informational', level: 'warning', uuid: 'w1', timestamp: AT, content: 'Unknown command: /foo. Did you mean /loop?' }),
    line({ type: 'system', subtype: 'informational', level: 'warning', uuid: 'w2', timestamp: AT, content: 'Args from unknown skill: bar' }),
  ].join('\n'));
  assert.deepEqual(local.items.map((i) => [i.t, i.text]), [
    ['me', '/model sonnet'], ['out', 'Set model to `Sonnet 5.5` for this session only'],
    ['me', '/context'], ['out', '## Context Usage\n\n**12%** used'],
    ['me', '/reload-skills'],
    ['info', 'Unknown command: /foo. Did you mean /loop?'],
  ]);
  assert.equal(local.model, 'Sonnet 5.5', 'the model the command set');
  assert.equal(local.items[3].md, true);
  assert.equal(local.working, false);

  const compacted = parseThread([
    user('Long talk.'), said('Yes.'),
    line({ type: 'system', subtype: 'compact_boundary', uuid: 'c1', timestamp: AT, content: 'Conversation compacted' }),
    user('This session is being continued…', { isCompactSummary: true, isMeta: true }),
    user(cmd('compact', 'keep it short'), { rowSource: 'local' }),
    user('<local-command-stdout>Compacted (ctrl+o to see full summary)</local-command-stdout>', { rowSource: 'local' }),
  ].join('\n'));
  assert.deepEqual(compacted.items.slice(2).map((i) => [i.t, i.text]), [['me', '/compact keep it short'], ['out', 'Conversation compacted']]);
  const auto = parseThread([user('Long talk.'), said('Yes.'), line({ type: 'system', subtype: 'compact_boundary', uuid: 'c1', timestamp: AT })].join('\n'));
  assert.deepEqual(auto.items.at(-1).t, 'info', 'a compaction nobody asked for is a line of its own');
});

test('a skill sent to a task as words reads as the command alone', () => {
  assert.deepEqual(relayOf(`#ops panel — /greet Ada\n\n${AS_SKILL}`), { via: 'panel', channel: 'ops', text: '/greet Ada' });
});

test('a cleared chat is followed to the session it became', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'clear-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, '.claude', 'projects', '-work');
  mkdirSync(dir, { recursive: true });
  const [a, b, c, other] = ['aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000003', 'aaaaaaaa-0000-4000-8000-000000000004'];
  const from = (id, via = 'clear') => `${JSON.stringify({ type: 'derived-from', v: 1, sessions: [{ type: 'claude_code_session', id, via }] })}\n`;
  writeFileSync(join(dir, `${a}.jsonl`), `${user('hello')}\n`);
  assert.equal(clearedTo(home, a), null);
  writeFileSync(join(dir, `${b}.jsonl`), from(a));
  writeFileSync(join(dir, `${other}.jsonl`), from(a, 'fork'));
  assert.equal(clearedTo(home, a), b);
  writeFileSync(join(dir, `${c}.jsonl`), from(b));
  const later = new Date(Date.now() + 5000);
  utimesSync(join(dir, `${c}.jsonl`), later, later);
  assert.equal(clearedTo(home, a), c, 'one /clear after another');
  assert.equal(clearedTo(home, 'not an id'), null);
});

// ---------- the server ----------
const CHAT = 'bbbbbbbb-0000-4000-8000-000000000001';
const TASK = 'bbbbbbbb-0000-4000-8000-000000000002';
const TERM = 'bbbbbbbb-0000-4000-8000-000000000003';
async function serving(t, { screens = [IDLE], features = null, far = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'slash-'));
  const root = join(home, 'web');
  mkdirSync(root);
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>Channels</title>');
  const projects = join(home, '.claude', 'projects', '-work');
  mkdirSync(projects, { recursive: true });
  for (const id of [CHAT, TASK, TERM]) writeFileSync(join(projects, `${id}.jsonl`), [user('Hello.', { cwd: home }), said('Hi.')].join('\n'));
  const list = { machine: 'studio', channels: [{ id: 'ch_1', name: 'ops', chat: { session_id: CHAT }, tasks: [
    { id: `studio/${TASK}`, machine: 'studio', session_id: TASK, terminal: null },
    { id: `studio/${TERM}`, machine: 'studio', session_id: TERM, terminal: 'task-1' },
    { id: `server/${TASK}`, machine: 'server', session_id: 'cccccccc-0000-4000-8000-000000000001', terminal: null },
  ] }] };
  const runs = [];
  const run = async (args, opts = {}) => {
    runs.push({ args, input: opts.input });
    if (args[0] === 'list') return { code: 0, out: `${JSON.stringify(list)}\n`, err: '' };
    if (args[0] === 'chat' && args.includes('--follow')) return { code: 0, out: '{"session_id":"x","changed":true}\n', err: '' };
    if (args[0] === 'chat') return { code: 0, out: '{"address":"w:chat","started":false}\n', err: '' };
    if (args[0] === 'terminal') return { code: 0, out: '{"address":"w:task"}\n', err: '' };
    return { code: 0, out: '', err: '' };
  };
  const term = fakeHc(screens);
  const asks = [];
  const ask = async (cwd, wants) => { asks.push({ cwd, wants }); return { initialize: ANSWER, mcp_status: { mcpServers: [{ name: 'db', status: 'connected', tools: [1] }] }, get_usage: { rate_limits: { limits: [{ kind: 'weekly_all', percent: 10 }] } } }; };
  const make = (port) => createApp({ run, hc: term.hc, home, root, port, dir: join(home, 'store'), ask, chatCwd: home, features });
  const probe = make(0);
  await new Promise((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address();
  probe.close();
  const app = make(port);
  await new Promise((done) => app.listen(port, '127.0.0.1', done));
  t.after(() => { app.close(); app.closeAllConnections?.(); rmSync(home, { recursive: true, force: true }); });
  const at = `http://127.0.0.1:${port}`;
  const post = async (path, body) => { const r = await fetch(`${at}/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: at }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  const get = async (path) => (await fetch(`${at}/api/${path}`)).json();
  return { post, get, runs, term, asks, home };
}

test('the page is told what a chat and each kind of task can run', async (t) => {
  const { get, asks, home } = await serving(t, { features: ['chat-follow', 'task-terminal'] });
  const chat = await get('commands?channel=ops');
  assert.equal(chat.how, 'terminal');
  assert.equal(chat.commands.some((c) => c.name === 'clear'), false, 'a channel is one long conversation');
  assert.deepEqual(chat.models.map((m) => m.name), ['Default (recommended)', 'Haiku 5.5']);
  assert.deepEqual(asks[0], { cwd: home, wants: ['initialize'] });
  await get('commands?channel=ops');
  assert.equal(asks.length, 1, 'asked once, then kept');
  const words = await get(`commands?ref=studio/${TASK}`);
  assert.equal(words.how, 'words');
  assert.deepEqual(words.commands.map((c) => c.name), ['tidy', 'count', 'docs'], 'a task with no terminal: its skills only');
  assert.deepEqual(words.models, []);
  const term = await get(`commands?ref=studio/${TERM}`);
  assert.equal(term.how, 'terminal');
  assert.ok(term.commands.some((c) => c.name === 'compact') && !term.commands.some((c) => c.name === 'clear'), 'a task keeps its conversation');
  const away = await get(`commands?ref=server/${TASK}`);
  assert.equal(away.how, 'none');
  assert.match(away.why, /runs on server/);
  assert.deepEqual((await get('mcp?channel=ops')).servers, [{ name: 'db', state: 'connected', tools: 1, where: '' }]);
  assert.deepEqual((await get('usage')).limits, [{ label: 'This week, all models', percent: 10, resets: null }]);
});

test('words that would swap or end a session are answered, and never typed', async (t) => {
  const { post, term, runs } = await serving(t, { features: ['chat-follow', 'task-terminal'] });
  for (const text of ['/clear', ' /clear ', '/CLEAR', '/reset', '/new', '/clear\nand more', '/resume', '/resume abc', '/continue', '/rewind', '/branch x', '/fork', '/exit', '/quit', '/logout', '/login', '/stop', '/restart', '/background', '/tui classic', '/cd /tmp', 'exit', 'Quit', ':q!']) {
    for (const [path, body] of [['chat-send', { channel: 'ops' }], ['task-send', { ref: `studio/${TERM}` }], ['task-send', { ref: `studio/${TASK}` }], ['task-send', { ref: `server/${TASK}` }]]) {
      const r = await post(path, { ...body, text });
      assert.equal(r.status, 422, `${path} ${JSON.stringify(text)}`);
      assert.match(r.error, /isn’t used in channels|would switch|would end|from here|would move|quits Claude Code/);
    }
  }
  // A file going with it changes nothing: Claude Code would still read the command.
  assert.equal((await post('chat-send', { channel: 'ops', text: '/clear', files: ['0123456789ab-a.txt'] })).status, 422);
  assert.equal((await post('task-start', { channel: 'ops', brief: '/exit' })).status, 422);
  assert.equal(term.calls.filter((c) => c[0] === 'send').length, 0, 'nothing reached a terminal');
  assert.equal(runs.some((r) => r.args[0] === 'send' || r.args[0] === 'start'), false, 'nothing reached a task');
  assert.match((await post('chat-send', { channel: 'ops', text: '/clear' })).error, /^\/clear isn’t used in channels/);
  assert.equal(refusal('how do I exit vim?'), null);
  assert.equal(refusal('/tmp/exit is full'), null);
});

test('a command sent to a chat is typed, and one that can’t run says so', async (t) => {
  const { post, term } = await serving(t, { features: ['chat-follow', 'task-terminal'] });
  assert.equal((await post('chat-send', { channel: 'ops', text: '/compact keep it short' })).ok, true);
  assert.deepEqual(term.calls.find((c) => c[0] === 'send'), ['send', 'w:chat', '--', '/compact keep it short']);
  const sends = () => term.calls.filter((c) => c[0] === 'send').length;
  for (const [text, why] of [['/focus', /only does something in a terminal/], ['/nope x', /isn’t a command this chat can run/], ['/effort', /needs <low\|high>/], ['/mcp', /view of its own/], ['/usage-credits', /opens a browser/]]) {
    const r = await post('chat-send', { channel: 'ops', text });
    assert.equal(r.status, 422, text);
    assert.match(r.error, why);
  }
  assert.equal(sends(), 1, 'nothing was typed for those');
  assert.equal((await post('chat-send', { channel: 'ops', text: '/effort high' })).ok, true);
  assert.equal((await post('chat-send', { channel: 'ops', text: '/tmp/x is full' })).ok, true, 'a path is a message');
});

test('a command that draws a screen anyway is closed, and the person is told', async (t) => {
  const { post, term } = await serving(t, { screens: [PANEL] });
  const r = await post('chat-send', { channel: 'ops', text: '/compact' });
  assert.equal(r.status, 422);
  assert.match(r.error, /opens a screen that only works in a terminal/);
  assert.ok(term.keys().includes('escape'));
});

test('a task takes commands in its terminal, or its skills as words when it has none', async (t) => {
  const { post, term, runs } = await serving(t, { features: ['task-terminal'] });
  assert.equal((await post('task-send', { ref: `studio/${TERM}`, text: '/compact' })).ok, true);
  assert.deepEqual(term.calls.find((c) => c[0] === 'send'), ['send', 'w:task', '--', '/compact']);
  assert.match((await post('task-send', { ref: `studio/${TERM}`, text: '/clear' })).error, /isn’t used in channels/);
  assert.equal((await post('task-send', { ref: `studio/${TASK}`, text: '/count src' })).ok, true);
  assert.deepEqual(runs.at(-1), { args: ['send', `studio/${TASK}`, '--by', 'user', '-'], input: `/count src\n\n${AS_SKILL}` });
  assert.match((await post('task-send', { ref: `studio/${TASK}`, text: '/compact' })).error, /only its skills can be sent/);
  assert.match((await post('task-send', { ref: `server/${TASK}`, text: '/tidy' })).error, /runs on server/);
});

test('the model is switched from the page, for sessions with a terminal', async (t) => {
  const { post, term } = await serving(t, { screens: [IDLE, PICKER, IDLE], features: ['task-terminal'] });
  assert.equal((await post('chat-model', { channel: 'ops', model: 'Haiku 5.5' })).ok, true);
  assert.deepEqual(term.keys(), ['down', 's']);
  assert.match((await post('chat-model', { channel: 'ops', model: 'GPT' })).error, /isn’t a model this session offers/);
  assert.equal((await post('task-model', { ref: `studio/${TASK}`, model: 'Haiku 5.5' })).status, 422);
});
