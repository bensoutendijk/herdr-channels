// The controls by the message box (web/controls.js), and what the host and the page's server do for them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { controlOf, currentModel, effortsOf, headline, modelLabel, modeMenu, modelMenu, modeName, warnings } from '../web/controls.js';
import { createHost } from '../bin/host/host.mjs';
import { createRunner } from '../bin/host/runner.mjs';
import { modelList, usageList } from '../bin/slash.mjs';
import { createApp, threadReader } from '../bin/web.mjs';

const ID = '7d1f3c2a-5b6e-4f80-9a1b-2c3d4e5f6a7b';
const until = async (check, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = check(); if (v) return v; await new Promise((r) => setTimeout(r, 5)); }
  throw new Error('never came');
};

test('typed words that open a control, and the ones that run as they are', () => {
  assert.deepEqual(controlOf('/model'), { menu: 'model' });
  assert.deepEqual(controlOf('/effort '), { menu: 'model' });
  assert.deepEqual(controlOf('/mode'), { menu: 'mode' });
  assert.deepEqual(controlOf('/plan'), { plan: true, rest: '' });
  assert.deepEqual(controlOf('/plan add pickup'), { plan: true, rest: 'add pickup' });
  for (const words of ['/effort high', '/model opus', '/permissions', 'plan', '/planet']) assert.equal(controlOf(words), null, words);
});

test('the model in use, its label and its effort levels', () => {
  const models = modelList({ models: [
    { value: 'default', displayName: 'Default (recommended)', resolvedModel: 'claude-big-1', supportsEffort: true, supportedEffortLevels: ['low', 'high'] },
    { value: 'small', displayName: 'Small', supportsEffort: false },
  ] });
  assert.equal(currentModel(models, { id: 'claude-big-1' }).value, 'default');
  assert.equal(currentModel(models, { picked: 'small', id: 'claude-big-1' }).value, 'small');
  // A model typed since the turn began: the conversation names it, and the id is the one from before.
  assert.equal(currentModel(models, { id: 'claude-big-1', name: 'Small' }).value, 'small');
  assert.deepEqual(effortsOf(models[0]), ['low', 'high']);
  assert.deepEqual(effortsOf(models[1]), []);
  assert.equal(modelLabel(models, { name: 'Big 1', effort: 'xhigh' }), 'Big 1 · Extra high');
  assert.equal(modelLabel(models, { picked: 'small', name: 'Big 1' }), 'Small');
  const menu = modelMenu({ box: 'say', what: 'chat', models, current: models[0], effort: 'high', canEffort: true });
  assert.match(menu, /data-act="effort-pick" data-box="say" data-value="high"/);
  assert.match(modelMenu({ box: 'say', what: 'chat', models, current: models[1], canEffort: true }), /no effort setting/);
  assert.match(modeMenu({ box: 'say', what: 'chat', mode: 'plan' }), /aria-selected="true" data-act="mode-pick" data-box="say" data-value="plan"/);
  assert.deepEqual(['default', 'plan', 'bypassPermissions', null].map(modeName), ['Manual', 'Plan', 'Bypass permissions', 'Permissions']);
});

test('a warning is said near a limit or a full context, and not otherwise', () => {
  const week = { label: 'This week, all models', percent: 40, resets: '2099-01-09T10:00:00Z' };
  const short = { label: 'This 5-hour window', percent: 91, resets: '2099-01-09T10:00:00Z' };
  assert.deepEqual(warnings({ limits: [week], context: { percentage: 30 } }), []);
  assert.equal(headline([week, { ...short, percent: 50 }]), week);
  assert.equal(headline([week, short]), short);
  const [limit, context] = warnings({ limits: [week, short], context: { percentage: 90 } });
  assert.match(limit, /This 5-hour window: 91% of the limit used\. Resets /);
  assert.match(context, /90% full/);
  assert.match(warnings({ limit: { status: 'rejected', type: 'seven_day', resetsAt: 4_000_000_000 } })[0], /hit your weekly limit/);
  assert.deepEqual(warnings({ limit: { status: 'rejected', type: 'seven_day', resetsAt: 1 } }), []);
});

test('limits given as named windows are listed too', () => {
  assert.deepEqual(usageList({ rate_limits: { five_hour: { utilization: 12.4, resets_at: null }, seven_day: { utilization: 63, resets_at: '2099-01-09T10:00:00Z' }, seven_day_opus: null } }), [
    { label: 'This 5-hour window', percent: 12, resets: null },
    { label: 'This week, all models', percent: 63, resets: '2099-01-09T10:00:00Z' },
  ]);
});

test('a conversation says the effort its last reply was made with', () => {
  const reader = threadReader();
  reader.line(JSON.stringify({ type: 'assistant', uuid: 'a1', effort: 'medium', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } }));
  reader.line(JSON.stringify({ type: 'assistant', uuid: 'a2', effort: 'low', isSidechain: true, message: { role: 'assistant', content: [] } }));
  const r = reader.result();
  assert.equal(r.effort, 'medium');
  assert.equal(r.items.length, 1, 'the reply is still drawn');
});

// A session that records what it was set to, and says what a test makes it say.
function fakeRunner(made) {
  return ({ options, on }) => {
    const s = {
      options, on, set: [], pushed: [], pid: null, partial: '',
      requests: () => [],
      push(item) { s.pushed.push(item); },
      setPermissionMode: async (mode) => { s.set.push(['mode', mode]); return { mode }; },
      setEffort: async (effort) => { s.set.push(['effort', effort]); },
      setModel: async () => {},
      context: async () => ({ percentage: 41.7, totalTokens: 83_000, maxTokens: 200_000 }),
      close: async () => {},
    };
    made.push(s);
    return s;
  };
}

test('the host sets mode and effort, keeps them for a restart, and measures the context after a turn', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'channels-controls-')));
  const hosts = [];
  t.after(() => { for (const h of hosts) h.stop(); rmSync(root, { recursive: true, force: true }); });
  const cwd = join(root, 'projects');
  mkdirSync(cwd);
  const made = [];
  const make = () => {
    const h = createHost({ dir: join(root, 'store'), home: root, env: () => ({ PATH: '/usr/bin:/bin' }), query: async () => () => {}, runner: fakeRunner(made), live: () => new Map(), kill: async () => false });
    hosts.push(h);
    return h;
  };
  const host = make();
  host.register(ID, { name: '#shop', spec: { cwd, claude: '/usr/bin/true', permissionMode: 'auto' } });
  assert.equal(host.summary(ID).mode, 'auto');
  // Before it runs: it starts in what was picked.
  await host.setMode(ID, 'plan');
  await host.setEffort(ID, 'high');
  await assert.rejects(host.setMode(ID, 'bypassPermissions'), /permission mode/);
  await assert.rejects(host.setEffort(ID, 'enormous'), /effort level/);
  host.send(ID, { uuid: 'u1', text: 'Look first.' });
  const s = await until(() => made[0]?.pushed.length && made[0]);
  assert.deepEqual([s.options.permissionMode, s.options.effort], ['plan', 'high']);
  // While it runs: the session is told.
  await host.setMode(ID, 'acceptEdits');
  await host.setEffort(ID, null);
  assert.deepEqual(s.set, [['mode', 'acceptEdits'], ['effort', null]]);
  assert.deepEqual([host.summary(ID).mode, host.summary(ID).effort], ['acceptEdits', null]);
  // Left from inside, as when a plan is approved: back to what the spec asks for.
  s.on.mode('auto');
  assert.equal(host.summary(ID).mode, 'auto');
  // Typed, an effort level is kept the same.
  host.send(ID, { uuid: 'u2', text: '/effort low' });
  assert.equal(host.summary(ID).effort, 'low');
  s.on.result({ ok: true });
  await until(() => host.summary(ID).context);
  assert.deepEqual(host.summary(ID).context, { percentage: 42, total: 83_000, max: 200_000 });
  s.on.limit({ status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 0.9, resetsAt: 4_000_000_000 });
  assert.equal(host.summary(ID).limit.type, 'seven_day');
  s.on.limit({ status: 'allowed' });
  assert.equal(host.summary(ID).limit, null);
  host.stop();
  assert.equal(make().summary(ID).context.percentage, 42, 'kept across a restart');
});

test('the session’s mode changes and rate limit events reach the host', async () => {
  const seen = [];
  const query = () => Object.assign((async function* () {
    yield { type: 'system', subtype: 'status', status: null, permissionMode: 'plan' };
    yield { type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } };
  })(), { close: () => {} });
  const runner = createRunner({ query, options: {}, on: { mode: (m) => seen.push(m), limit: (l) => seen.push(l.status) } });
  await runner.ended;
  assert.deepEqual(seen, ['plan', 'rejected']);
});

test('the page sets mode and effort of a hosted chat, asks what fills its context, and keeps the limits a while', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'controls-web-'));
  const dir = join(home, 'store');
  mkdirSync(join(home, 'web'), { recursive: true });
  mkdirSync(dir);
  const calls = [];
  let old = false;
  const set = (name) => async (...args) => {
    if (old) throw new Error('The host has no such call.');
    calls.push([name, ...args]);
    return { ok: true };
  };
  const host = {
    status: async () => ({ protocol: 2, sessions: [{ id: ID, state: 'idle', live: true, requests: [], queue: [], waiting: 0, mode: 'plan', effort: 'high', context: { percentage: 12 } }] }),
    running: async () => true,
    watch: () => () => {},
    mode: set('mode'),
    effort: set('effort'),
    ask: async () => ({ percentage: 12.2, totalTokens: 24_000, maxTokens: 200_000, categories: [{ name: 'Messages', tokens: 4000, kind: 'used' }, { name: 'MCP tools (deferred)', tokens: 9, kind: 'deferred' }] }),
  };
  let asked = 0;
  const ask = async () => { asked += 1; return { get_usage: { rate_limits: { seven_day: { utilization: 5, resets_at: null } } } }; };
  const run = async () => ({ code: 0, out: JSON.stringify({ machine: 'studio', channels: [{ id: 'ch_1', name: 'storefront', chat: { session_id: ID, runs_on: 'host' }, tasks: [] }] }), err: '' });
  const make = (port) => createApp({ dir, run, hc: async () => ({ code: 0, out: '', err: '' }), home, root: join(home, 'web'), port, host, ask });
  const probe = make(0);
  await new Promise((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address();
  probe.close();
  const app = make(port);
  await new Promise((done) => app.listen(port, '127.0.0.1', done));
  t.after(() => { app.close(); app.closeAllConnections?.(); rmSync(home, { recursive: true, force: true }); });
  const at = `http://127.0.0.1:${port}`;
  const get = async (path) => (await fetch(`${at}/api/${path}`)).json();
  const post = async (body) => {
    const r = await fetch(`${at}/api/session-set`, { method: 'POST', headers: { 'content-type': 'application/json', origin: at }, body: JSON.stringify(body) });
    return { status: r.status, ...(await r.json()) };
  };
  const seen = (await get('state')).hosted[ID];
  assert.deepEqual([seen.mode, seen.effort, seen.context.percentage], ['plan', 'high', 12]);
  assert.equal((await post({ channel: 'storefront', mode: 'acceptEdits' })).status, 200);
  assert.equal((await post({ channel: 'storefront', effort: 'max' })).status, 200);
  assert.deepEqual(calls, [['mode', ID, 'acceptEdits'], ['effort', ID, 'max']]);
  const context = await get('context?channel=storefront');
  assert.deepEqual([context.percentage, context.rows], [12, [{ name: 'Messages', tokens: 4000, kind: 'used' }]]);
  assert.equal((await get('usage')).limits[0].percent, 5);
  await get('usage');
  assert.equal(asked, 1);
  await get('usage?now=1');
  assert.equal(asked, 2);
  // A host still on the code from before has neither call: said, not swallowed.
  old = true;
  const refused = await post({ channel: 'storefront', mode: 'plan' });
  assert.equal(refused.status, 422);
  assert.match(refused.error, /still finishing an update/);
});
