// Slash commands in the web app: the list a session has, what the page does with each, typing one into a session's
// terminal, and how the transcript shows what ran.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askClaude, commandList, NEVER, refusal, modelList, serverList, slashOf, usageList } from '../bin/slash.mjs';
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
  assert.deepEqual(names.slice(7), ['btw', 'plan', 'copy', 'export', 'help', 'skills', 'rename', 'tasks', 'diff', 'status', 'permissions', 'memory', 'hooks', 'plugin', 'add-dir'], 'the screens with a view here are offered too');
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
const HOSTED = 'bbbbbbbb-0000-4000-8000-000000000003';
// A stand-in for the session host, with the chat as one it runs.
function fakeHost() {
  const calls = [];
  const record = (name) => async (...args) => { calls.push([name, ...args]); return { ok: true }; };
  return {
    calls,
    running: async () => true,
    status: async () => ({ protocol: 2, sessions: [CHAT, HOSTED].map((id) => ({ id, state: 'idle', live: true, requests: [], queue: [], waiting: 0 })) }),
    watch: () => () => {},
    send: record('send'),
    interrupt: record('interrupt'),
    model: record('model'),
  };
}
async function serving(t) {
  const home = mkdtempSync(join(tmpdir(), 'slash-'));
  const root = join(home, 'web');
  mkdirSync(root);
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>Channels</title>');
  const projects = join(home, '.claude', 'projects', '-work');
  mkdirSync(projects, { recursive: true });
  for (const id of [CHAT, TASK, HOSTED]) writeFileSync(join(projects, `${id}.jsonl`), [user('Hello.', { cwd: home }), said('Hi.')].join('\n'));
  const list = { machine: 'studio', channels: [{ id: 'ch_1', name: 'ops', chat: { session_id: CHAT, runs_on: 'host' }, tasks: [
    { id: `studio/${TASK}`, machine: 'studio', session_id: TASK },
    { id: `studio/${HOSTED}`, machine: 'studio', session_id: HOSTED, runs_on: 'host' },
    { id: `server/${TASK}`, machine: 'server', session_id: 'cccccccc-0000-4000-8000-000000000001' },
  ] }] };
  const runs = [];
  const run = async (args, opts = {}) => {
    runs.push({ args, input: opts.input });
    if (args[0] === 'list') return { code: 0, out: `${JSON.stringify(list)}\n`, err: '' };
    return { code: 0, out: '', err: '' };
  };
  const host = fakeHost();
  const asks = [];
  const ask = async (cwd, wants) => { asks.push({ cwd, wants }); return { initialize: ANSWER, mcp_status: { mcpServers: [{ name: 'db', status: 'connected', tools: [1] }] }, get_usage: { rate_limits: { limits: [{ kind: 'weekly_all', percent: 10 }] } } }; };
  const make = (port) => createApp({ run, host, home, root, port, dir: join(home, 'store'), ask, chatCwd: home });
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
  const sent = () => host.calls.filter((c) => c[0] === 'send').map((c) => [c[1], c[2].text]);
  return { post, get, runs, host, sent, asks, home };
}

test('the page is told what a chat and each kind of task can run', async (t) => {
  const { get, asks, home } = await serving(t);
  const chat = await get('commands?channel=ops');
  assert.equal(chat.how, 'full');
  assert.equal(chat.commands.some((c) => c.name === 'clear'), false, 'a channel is one long conversation');
  assert.deepEqual(chat.models.map((m) => m.name), ['Default (recommended)', 'Haiku 5.5']);
  assert.deepEqual(asks[0], { cwd: home, wants: ['initialize'] });
  await get('commands?channel=ops');
  assert.equal(asks.length, 1, 'asked once, then kept');
  const words = await get(`commands?ref=studio/${TASK}`);
  assert.equal(words.how, 'words');
  assert.deepEqual(words.commands.map((c) => c.name), ['tidy', 'count', 'docs'], 'a task the host doesn’t run: its skills only');
  assert.deepEqual(words.models, []);
  const full = await get(`commands?ref=studio/${HOSTED}`);
  assert.equal(full.how, 'full');
  assert.ok(full.commands.some((c) => c.name === 'compact') && !full.commands.some((c) => c.name === 'clear'), 'a task keeps its conversation');
  const away = await get(`commands?ref=server/${TASK}`);
  assert.equal(away.how, 'none');
  assert.match(away.why, /runs on server/);
  assert.deepEqual((await get('mcp?channel=ops')).servers, [{ name: 'db', state: 'connected', tools: 1, where: '' }]);
  assert.deepEqual((await get('usage')).limits, [{ label: 'This week, all models', percent: 10, resets: null }]);
});

test('words that would swap or end a session are answered, and never sent', async (t) => {
  const { post, runs, sent } = await serving(t);
  for (const text of ['/clear', ' /clear ', '/CLEAR', '/reset', '/new', '/clear\nand more', '/resume', '/resume abc', '/continue', '/rewind', '/branch x', '/fork', '/exit', '/quit', '/logout', '/login', '/stop', '/restart', '/background', '/tui classic', '/cd /tmp', 'exit', 'Quit', ':q!']) {
    for (const [path, body] of [['chat-send', { channel: 'ops' }], ['task-send', { ref: `studio/${HOSTED}` }], ['task-send', { ref: `studio/${TASK}` }], ['task-send', { ref: `server/${TASK}` }]]) {
      const r = await post(path, { ...body, text });
      assert.equal(r.status, 422, `${path} ${JSON.stringify(text)}`);
      assert.match(r.error, /isn’t used in channels|would switch|would end|from here|would move|quits Claude Code/);
    }
  }
  // A file going with it changes nothing: Claude Code would still read the command.
  assert.equal((await post('chat-send', { channel: 'ops', text: '/clear', files: ['0123456789ab-a.txt'] })).status, 422);
  assert.equal((await post('task-start', { channel: 'ops', brief: '/exit' })).status, 422);
  assert.deepEqual(sent(), [], 'nothing reached the host');
  assert.equal(runs.some((r) => r.args[0] === 'send' || r.args[0] === 'start'), false, 'nothing reached a task');
  assert.match((await post('chat-send', { channel: 'ops', text: '/clear' })).error, /^\/clear isn’t used in channels/);
  assert.equal(refusal('how do I exit vim?'), null);
  assert.equal(refusal('/tmp/exit is full'), null);
});

test('a command sent to a chat goes to it, and one that can’t run says so', async (t) => {
  const { post, sent } = await serving(t);
  assert.equal((await post('chat-send', { channel: 'ops', text: '/compact keep it short' })).ok, true);
  assert.deepEqual(sent(), [[CHAT, '/compact keep it short']]);
  for (const [text, why] of [['/focus', /only does something in a terminal/], ['/nope x', /isn’t a command this chat can run/], ['/effort', /needs <low\|high>/], ['/mcp', /view of its own/], ['/usage-credits', /opens a browser/]]) {
    const r = await post('chat-send', { channel: 'ops', text });
    assert.equal(r.status, 422, text);
    assert.match(r.error, why);
  }
  assert.equal(sent().length, 1, 'nothing was sent for those');
  assert.equal((await post('chat-send', { channel: 'ops', text: '/effort high' })).ok, true);
  assert.equal((await post('chat-send', { channel: 'ops', text: '/tmp/x is full' })).ok, true, 'a path is a message');
});

test('a task takes commands when the host runs it, or its skills as words when it doesn’t', async (t) => {
  const { post, runs } = await serving(t);
  assert.equal((await post('task-send', { ref: `studio/${HOSTED}`, text: '/compact' })).ok, true);
  const sends = () => runs.filter((r) => r.args[0] === 'send');
  assert.deepEqual(sends(), [{ args: ['send', `studio/${HOSTED}`, '--by', 'user', '--as-typed', '-'], input: '/compact' }]);
  assert.equal((await post('task-send', { ref: `studio/${TASK}`, text: '/count src' })).ok, true);
  assert.deepEqual(runs.at(-1), { args: ['send', `studio/${TASK}`, '--by', 'user', '-'], input: `/count src\n\n${AS_SKILL}` });
  assert.match((await post('task-send', { ref: `studio/${TASK}`, text: '/compact' })).error, /only its skills can be sent/);
  assert.match((await post('task-send', { ref: `server/${TASK}`, text: '/tidy' })).error, /runs on server/);
});

test('the model is switched from the page, for sessions the host runs', async (t) => {
  const { post, host } = await serving(t);
  assert.equal((await post('chat-model', { channel: 'ops', model: 'Haiku 5.5' })).ok, true);
  assert.deepEqual(host.calls.at(-1), ['model', CHAT, 'haiku']);
  assert.equal((await post('task-model', { ref: `studio/${HOSTED}`, model: 'Haiku 5.5' })).ok, true);
  assert.deepEqual(host.calls.at(-1), ['model', HOSTED, 'haiku']);
  // What the picker sends is the model's value.
  assert.equal((await post('chat-model', { channel: 'ops', model: 'haiku' })).ok, true);
  assert.deepEqual(host.calls.at(-1), ['model', CHAT, 'haiku']);
  assert.match((await post('chat-model', { channel: 'ops', model: 'GPT' })).error, /isn’t a model this session offers/);
  assert.equal((await post('task-model', { ref: `studio/${TASK}`, model: 'Haiku 5.5' })).status, 422);
});
