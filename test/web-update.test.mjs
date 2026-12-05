// The web app across an update: the server says what it runs, starts again when newer code is under it (never
// mid-answer), tells the open pages when the page's code changed, installs a release it sees, and is found and
// started again by the installer when it was started by a version that did none of this. And artifacts that an
// organization doesn't allow: said where the pages would be.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { artifactsOffBySettings, hasArtifactTool, OFF, publishesIn, refusalOf } from '../bin/artifacts.mjs';
import { codeOf, createApp, parseThread, RESTART, serveAgain, WEB } from '../bin/web.mjs';
import { restartOldWeb, webServers } from '../install.mjs';

const SID = 'e350c233-7594-4135-b290-406b603cb84b';
const line = (o) => JSON.stringify(o);
let clock = 0;
const stamp = () => new Date(Date.UTC(2026, 0, 5, 10, 0, clock++)).toISOString();
const said = (...content) => line({ type: 'assistant', uuid: `a${clock}`, timestamp: stamp(), cwd: '/work', message: { content } });
const use = (id, name, input) => ({ type: 'tool_use', id, name, input });
const result = (id, content, extra = {}) => line({ type: 'user', uuid: `r${id}`, timestamp: stamp(), cwd: '/work', message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...extra }] } });
const ORG = 'Artifacts are disabled by your organization\'s policy. Contact your organization admin to enable them, then retry.';

async function serve(t, opts = {}) {
  const home = mkdtempSync(join(tmpdir(), 'web-upd-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, 'web');
  mkdirSync(root);
  writeFileSync(join(root, 'index.html'), '<!doctype html><html><head><title>Channels</title></head><body></body></html>');
  mkdirSync(join(home, '.claude', 'projects', '-tmp'), { recursive: true });
  const list = JSON.stringify({ machine: 'studio', channels: [{ id: 'ch_1', name: 'storefront', chat: { session_id: SID }, tasks: [] }] });
  const calls = [];
  const run = opts.run ?? (async (args) => { calls.push(args.join(' ')); return { code: 0, out: list, err: '' }; });
  const make = (port) => createApp({ dir: join(home, 'store'), run, home, root, port, managed: [], ...opts.app });
  const probe = make(0);
  await new Promise((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address();
  probe.close();
  const app = make(port);
  await new Promise((done) => app.listen(port, '127.0.0.1', done));
  t.after(() => { app.close(); app.closeAllConnections?.(); });
  return { app, at: `http://127.0.0.1:${port}`, home, calls, transcript: (lines) => writeFileSync(join(home, '.claude', 'projects', '-tmp', `${SID}.jsonl`), lines.join('\n')) };
}
// The events a page gets, as they arrive: { name, data }.
async function events(at, t) {
  const stop = new AbortController();
  t.after(() => stop.abort());
  const res = await fetch(`${at}/api/events`, { signal: stop.signal });
  const got = [];
  const waits = [];
  (async () => {
    let buf = '';
    try {
      for await (const chunk of res.body) {
        buf += Buffer.from(chunk).toString('utf8');
        for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
          const m = /^event: (\S+)\n(?:id: \S*\n)?data: (.*)$/s.exec(buf.slice(0, i)); // a list comes with its mark
          buf = buf.slice(i + 2);
          if (m) { got.push({ name: m[1], data: JSON.parse(m[2]) }); for (const w of waits.splice(0)) w(); }
        }
      }
    } catch { /* closed */ }
  })();
  const next = async (name, from = 0) => {
    for (;;) {
      const e = got.slice(from).find((x) => x.name === name);
      if (e) return e.data;
      await new Promise((done) => { waits.push(done); setTimeout(done, 200); });
    }
  };
  return { got, next, stop: () => stop.abort() };
}

test('the server says which version it runs: to a page as it connects, to anyone who asks, and in the page it serves', async (t) => {
  const { at } = await serve(t, { app: { running: { version: '2.23.0', server: 'aaa111', page: 'bbb222' }, code: () => ({ server: 'aaa111', page: 'bbb222' }) } });
  const v = await (await fetch(`${at}/api/version`)).json();
  assert.deepEqual([v.version, v.build, v.page], ['2.23.0', 'aaa111', 'bbb222']);
  assert.ok(Date.parse(v.since) > 0);
  const page = await (await fetch(`${at}/c/storefront`)).text();
  assert.match(page, /<head>\n<meta name="channels-page" content="bbb222">/);
  const ev = await events(at, t);
  assert.equal((await ev.next('hello')).version, '2.23.0');
  assert.equal(ev.got[0].name, 'hello'); // before anything else, so the page knows at once
});

// A `channels describe` that answers only when let go: a read (describe) or a change (describe --set) still being
// answered when the update lands.
function slowDescribe() {
  let free = null;
  const held = new Promise((done) => { free = done; });
  const list = JSON.stringify({ machine: 'studio', channels: [{ id: 'ch_1', name: 'storefront', chat: { session_id: SID }, tasks: [] }] });
  const run = async (args) => { if (args[0] === 'describe') await held; return { code: 0, out: args[0] === 'describe' ? 'words' : list, err: '' }; };
  return { run, free: () => free() };
}
const later = (ms) => new Promise((done) => setTimeout(done, ms));

test('newer code under the server: it starts again once the code has stopped changing, and the pages are told what is installed meanwhile', async (t) => {
  let disk = { server: 'aaa111', page: 'bbb222', version: '2.22.0' };
  let asked = 0;
  const { app, at } = await serve(t, { app: { running: { version: '2.22.0', server: 'aaa111', page: 'bbb222' }, code: () => disk, restart: () => { asked += 1; } } });
  const ev = await events(at, t);
  assert.equal((await ev.next('hello')).behind, null);
  app.lookCode();
  assert.equal(asked, 0); // nothing changed
  disk = { server: 'ccc333', page: 'ddd444', version: '2.22.1' };
  app.lookCode();
  assert.equal(asked, 0); // seen once: an update may still be writing
  const first = await ev.next('hello', 1);
  // The version it runs is still the old one, and it says what is installed: never the old number alone.
  assert.deepEqual([first.version, first.behind], ['2.22.0', { version: '2.22.1', why: 'moving' }]);
  assert.deepEqual((await (await fetch(`${at}/api/version`)).json()).behind, { version: '2.22.1', why: 'moving' });
  disk = { server: 'eee555', page: 'ddd444', version: '2.22.1' };
  app.lookCode();
  assert.equal(asked, 0); // and it was: other code again
  app.lookCode();
  assert.equal(asked, 1); // the same code twice
  assert.deepEqual(await ev.next('restarting'), { version: '2.22.1' });
  assert.equal(ev.got.filter((e) => e.name === 'hello').pop().data.behind.why, 'restarting');
  app.lookCode();
  assert.equal(asked, 1); // asked once
});

test('what is only being read never holds an update back: a poll, a long poll, one a phone stopped reading', async (t) => {
  let disk = { server: 'aaa111', page: 'bbb222' };
  let asked = 0;
  const slow = slowDescribe();
  t.after(slow.free);
  const { app, at } = await serve(t, { run: slow.run, app: { running: { version: '2.22.0', ...disk }, code: () => disk, restart: () => { asked += 1; } } });
  const reading = fetch(`${at}/api/describe?channel=storefront`).catch(() => null);
  await later(50);
  disk = { server: 'ccc333', page: 'bbb222' };
  app.lookCode();
  app.lookCode();
  assert.equal(asked, 1); // the read still being answered didn't keep it
  slow.free();
  await reading;
});

test('a change on its way is waited for, a while: then the server starts again, and the pages are told why meanwhile', async (t) => {
  let disk = { server: 'aaa111', page: 'bbb222', version: '2.22.0' };
  let asked = 0;
  const slow = slowDescribe();
  t.after(slow.free);
  const { app, at } = await serve(t, { run: slow.run, app: { running: { version: '2.22.0', server: 'aaa111', page: 'bbb222' }, code: () => disk, restart: () => { asked += 1; } } });
  const ev = await events(at, t);
  await ev.next('hello');
  const saving = fetch(`${at}/api/channel-describe`, { method: 'POST', headers: { 'content-type': 'application/json', origin: at }, body: JSON.stringify({ channel: 'storefront', text: 'new words' }) });
  await later(50);
  disk = { server: 'ccc333', page: 'bbb222', version: '2.22.1' };
  app.lookCode();
  app.lookCode();
  assert.equal(asked, 0); // the change isn't cut off
  assert.deepEqual((await (await fetch(`${at}/api/version`)).json()).behind, { version: '2.22.1', why: 'saving' });
  slow.free();
  assert.equal((await saving).status, 200);
  await ev.next('restarting'); // as soon as it was saved
  assert.equal(asked, 1);
});

test('a change that never ends holds an update back no longer than WEB.drainMs', async (t) => {
  let disk = { server: 'aaa111', page: 'bbb222' };
  let asked = 0;
  const slow = slowDescribe();
  t.after(slow.free);
  const was = WEB.drainMs;
  WEB.drainMs = 60;
  t.after(() => { WEB.drainMs = was; });
  const { app, at } = await serve(t, { run: slow.run, app: { running: { version: '2.22.0', ...disk }, code: () => disk, restart: () => { asked += 1; } } });
  fetch(`${at}/api/channel-describe`, { method: 'POST', headers: { 'content-type': 'application/json', origin: at }, body: JSON.stringify({ channel: 'storefront', text: 'x' }) }).catch(() => null);
  await later(30);
  disk = { server: 'ccc333', page: 'bbb222' };
  app.lookCode();
  app.lookCode();
  assert.equal(asked, 0);
  await later(80);
  app.lookCode();
  assert.equal(asked, 1);
});

test('a `!` command someone is running holds an update back for as long as it runs, and the pages say so', async (t) => {
  let disk = { server: 'aaa111', page: 'bbb222', version: '2.22.0' };
  let asked = 0;
  const s = await serve(t, { app: { running: { version: '2.22.0', server: 'aaa111', page: 'bbb222' }, code: () => disk, restart: () => { asked += 1; } } });
  // A task working in a folder of this computer.
  s.transcript([line({ type: 'user', uuid: 'u1', timestamp: stamp(), cwd: s.home, message: { content: 'hi' } })]);
  const ev = await events(s.at, t);
  await ev.next('hello');
  const r = await fetch(`${s.at}/api/task-send`, { method: 'POST', headers: { 'content-type': 'application/json', origin: s.at }, body: JSON.stringify({ ref: `studio/${SID}`, text: '! sleep 0.6' }) });
  assert.equal(r.status, 200, await r.clone().text());
  disk = { server: 'ccc333', page: 'bbb222', version: '2.22.1' };
  s.app.lookCode();
  s.app.lookCode();
  assert.equal(asked, 0);
  assert.deepEqual((await (await fetch(`${s.at}/api/version`)).json()).behind, { version: '2.22.1', why: 'command' });
  // Once it has ended, the next look starts the server again.
  for (let i = 0; i < 60 && !asked; i++) { await later(50); s.app.lookCode(); }
  assert.equal(asked, 1);
});

test('only the page\'s code changed: the server runs the version installed, and says so', async (t) => {
  // An update that changed only web/ (4.5.0 to 4.5.1 did): nothing restarts, the pages reload, and the version told is the new one.
  let disk = { server: 'aaa111', page: 'bbb222', version: '4.5.0' };
  const { app, at } = await serve(t, { app: { running: { version: '4.5.0', server: 'aaa111', page: 'bbb222' }, code: () => disk, restart: () => assert.fail('nothing to restart') } });
  const ev = await events(at, t);
  await ev.next('hello');
  disk = { server: 'aaa111', page: 'fff666', version: '4.5.1' };
  app.lookCode();
  const h = await ev.next('hello', 1);
  assert.deepEqual([h.version, h.page, h.behind], ['4.5.1', 'fff666', null]);
  assert.equal((await (await fetch(`${at}/api/version`)).json()).version, '4.5.1');
  app.lookCode();
  assert.equal(ev.got.filter((e) => e.name === 'hello').length, 2); // told once
  // Then one that changes the server: until it starts again it runs 4.5.1, not the 4.5.0 it started with.
  disk = { server: 'ccc333', page: 'fff777', version: '4.5.2' };
  app.lookCode();
  const v = await (await fetch(`${at}/api/version`)).json();
  assert.deepEqual([v.version, v.behind], ['4.5.1', { version: '4.5.2', why: 'moving' }]);
});

test('only the page\'s code changed: the open pages are told, and nothing restarts', async (t) => {
  let disk = { server: 'aaa111', page: 'bbb222' };
  let asked = 0;
  const { app, at } = await serve(t, { app: { running: { version: '2.23.0', ...disk }, code: () => disk, restart: () => { asked += 1; } } });
  const ev = await events(at, t);
  await ev.next('hello');
  disk = { server: 'aaa111', page: 'fff666' };
  app.lookCode();
  assert.equal((await ev.next('hello', 1)).page, 'fff666');
  app.lookCode();
  assert.equal(asked, 0);
  assert.match(await (await fetch(`${at}/`)).text(), /content="fff666"/);
});

test('the code\'s ids follow what is in bin/ and web/, each on its own', (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'web-code-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  mkdirSync(join(repo, 'bin', 'harness'), { recursive: true });
  mkdirSync(join(repo, 'web'));
  writeFileSync(join(repo, 'bin', 'web.mjs'), 'a');
  writeFileSync(join(repo, 'bin', 'harness', 'claude.mjs'), 'b');
  writeFileSync(join(repo, 'web', 'app.js'), 'c');
  const one = codeOf(repo);
  assert.deepEqual(codeOf(repo), one);
  writeFileSync(join(repo, 'web', 'app.js'), 'c2');
  const two = codeOf(repo);
  assert.equal(two.server, one.server);
  assert.notEqual(two.page, one.page);
  writeFileSync(join(repo, 'bin', 'harness', 'claude.mjs'), 'b2');
  assert.notEqual(codeOf(repo).server, one.server);
});

test('the command you start keeps the server running: again after each RESTART, and it ends with any other ending', async () => {
  const started = [];
  const child = (code) => { const c = new EventEmitter(); c.kill = () => {}; setTimeout(() => c.emit('exit', code, null), 5); return c; };
  const endings = [RESTART, RESTART, 3];
  const code = await serveAgain({ start: (again) => { started.push(again); return child(endings.shift()); }, on: () => {}, pause: 1 });
  assert.equal(code, 3);
  assert.deepEqual(started, [false, true, true]);
  // ctrl+c: the server is told, and its ending is the command's own, clean.
  const handlers = {};
  let killed = null;
  const c = new EventEmitter();
  c.kill = (sig) => { killed = sig; setTimeout(() => c.emit('exit', null, sig), 1); };
  const run = serveAgain({ start: () => c, on: (sig, fn) => { handlers[sig] = fn; }, pause: 1 });
  handlers.SIGINT();
  assert.equal(await run, 0);
  assert.equal(killed, 'SIGINT');
});

test('a release that is out is installed from the open app, once for each version', async (t) => {
  const calls = [];
  const status = { available: true, latest: '2.24.0', current: '2.23.0', update: null };
  const run = async (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'update' && args[1] === '--status') return { code: 0, out: JSON.stringify(status), err: '' };
    if (args[0] === 'update') return { code: 0, out: '{"started":true,"pid":1}', err: '' };
    return { code: 0, out: JSON.stringify({ machine: 'studio', channels: [] }), err: '' };
  };
  const { at } = await serve(t, { run, app: { selfUpdate: true } });
  const ev = await events(at, t);
  await ev.next('state');
  await new Promise((done) => setTimeout(done, 50));
  assert.deepEqual(calls.filter((c) => c.startsWith('update')), ['update --status --json', 'update --bg --json']);
  // A second page connecting asks again, and the same version isn't started twice.
  ev.stop();
  await new Promise((done) => setTimeout(done, 50));
  const again = await events(at, t);
  await again.next('hello');
  await new Promise((done) => setTimeout(done, 50));
  assert.equal(calls.filter((c) => c === 'update --bg --json').length, 1);
});

test('a session host still on older code than is installed: the state says which, and how many of its sessions keep it there', async (t) => {
  const sessions = [{ id: SID, state: 'working', background: [] }, { id: 'other', state: 'idle', background: [{ id: 'b1' }] }, { id: 'idle', state: 'idle', background: [] }];
  const told = { type: 'hello', code: 'h-old', version: '4.6.0', protocol: 9, sessions };
  const host = {
    status: async () => told,
    watch: (on, { up } = {}) => { setImmediate(() => { up?.(true); on(told); }); return () => {}; },
  };
  let hostDisk = 'h-old';
  const disk = { server: 'aaa111', page: 'bbb222', version: '4.6.1' };
  const { app, at } = await serve(t, { app: { host, hostCode: () => hostDisk, running: { version: '4.6.1', server: 'aaa111', page: 'bbb222' }, code: () => disk, restart: () => {} } });
  const ev = await events(at, t);
  await ev.next('hello');
  await later(30);
  app.lookCode();
  assert.equal((await (await fetch(`${at}/api/state`)).json()).host, undefined); // the same code: nothing to say
  hostDisk = 'h-new';
  app.lookCode();
  assert.deepEqual((await (await fetch(`${at}/api/state`)).json()).host, { version: '4.6.0', installed: '4.6.1', busy: 2 });
});

test('without it (another command\'s store) the app installs nothing', async (t) => {
  const { at, calls } = await serve(t);
  const ev = await events(at, t);
  await ev.next('state');
  await new Promise((done) => setTimeout(done, 30));
  assert.deepEqual(calls.filter((c) => c.startsWith('update')), []);
});

test('the installer finds a web app started before it kept itself current, and starts it again with what it had', () => {
  const script = '/clone/bin/channels.mjs';
  const store = '/home/me/.local/state/herdr-channels';
  const ps = () => [
    `  101     1 /usr/bin/node ${script} web --port 4790 --open TERM=xterm CHANNELS_DIR=${store} CHANNELS_BIN=/home/me/.local/bin/channels`,
    `  202     1 /usr/bin/node ${script} web CHANNELS_DIR=${store}`, // one that keeps itself current
    `  203   202 /usr/bin/node ${script} web CHANNELS_DIR=${store} CHANNELS_WEB_SERVE=first`, // and its server
    `  303     1 /usr/bin/node ${script} web --port 4999 CHANNELS_DIR=/somewhere/else`, // another store's
    `  404     1 /usr/bin/node ${script} web --port 4998`, // a store that can't be told
    `  505     1 /usr/bin/node ${script} chat storefront CHANNELS_DIR=${store}`,
    `  606     1 /usr/bin/node /other/bin/channels.mjs web CHANNELS_DIR=${store}`,
  ].join('\n');
  assert.deepEqual(webServers({ script, ps }).map((s) => [s.pid, s.args.join(' '), s.store]), [[101, '--port 4790 --open', store], [202, '', store], [203, '', store], [303, '--port 4999', '/somewhere/else'], [404, '--port 4998', null]]);
  const dir = mkdtempSync(join(tmpdir(), 'web-keep-'));
  try {
    writeFileSync(join(dir, 'web-keeper-202.json'), '{}');
    const alive = new Set([101, 202, 203, 303, 404]);
    const killed = [];
    const started = [];
    const kill = (pid, sig) => { if (!alive.has(pid)) throw new Error('ESRCH'); if (sig) { killed.push([pid, sig]); alive.delete(pid); } };
    const done = restartOldWeb({ script, wrapper: '/home/me/.local/bin/channels', store: dir, servers: () => webServers({ script, ps }).map((s) => ({ ...s, store: s.store === store ? dir : s.store })), kill, start: (cmd, args, o) => { started.push([cmd, args.join(' '), o.detached]); return { unref() {} }; } });
    assert.deepEqual(killed, [[101, 'SIGTERM']]);
    assert.deepEqual(started, [['/home/me/.local/bin/channels', 'web --port 4790', true]]); // not --open: no second window
    assert.deepEqual(done, [{ pid: 101, port: '4790' }]);
    assert.match(readFileSync(join(dir, 'web.log'), 'utf8'), /^$/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a publish the organization refuses is told from one that just failed, in words for the person', () => {
  assert.equal(refusalOf(ORG).why, 'org');
  assert.equal(refusalOf(ORG).text, OFF.org);
  assert.equal(refusalOf('Artifacts are turned off in settings, so every Artifact call is refused and this one did nothing.').why, 'settings');
  assert.equal(refusalOf('Artifacts need a claude.ai login. Run /login and select "Claude account with subscription", then retry.').why, 'login');
  assert.equal(refusalOf('Couldn\'t verify your organization\'s policy for artifacts. Check your network connection and try again.').why, 'policy');
  assert.equal(refusalOf('Your organization requires a person to approve each new artifact.').why, 'org');
  assert.equal(refusalOf('File does not exist: /work/report.html'), null);
  assert.equal(refusalOf('The artifact changed since you read it (conflict). Read it again.'), null);
});

test('a transcript says whether its session can publish: a refusal, a publish after it, the tools it was given', () => {
  const refused = [said(use('p1', 'Artifact', { file_path: '/work/a.html' })), result('p1', ORG, { is_error: true })];
  const r = publishesIn(refused.join('\n'));
  assert.deepEqual([r.pubs.length, r.off.why, r.can], [0, 'org', false]);
  const then = [...refused, said(use('p2', 'Artifact', { file_path: '/work/a.html' })), result('p2', 'Published /work/a.html at https://claude.ai/artifact/QRQy2adGZUnfRrpVcKDPjb (Version 1, version id 1-0)')];
  const ok = publishesIn(then.join('\n'));
  assert.deepEqual([ok.pubs.length, ok.off, ok.can], [1, null, true]);
  // An organization's own address for claude.ai: the link is kept as it was given.
  const org = publishesIn([said(use('p3', 'Artifact', { file_path: '/work/a.html' })), result('p3', 'Published /work/a.html at https://acme.claude.ai/artifact/QRQy2adGZUnfRrpVcKDPjb (Version 2, version id 1-0)')].join('\n'));
  assert.deepEqual([org.pubs[0].id, org.pubs[0].url, org.pubs[0].version], ['QRQy2adGZUnfRrpVcKDPjb', 'https://acme.claude.ai/artifact/QRQy2adGZUnfRrpVcKDPjb', 2]);
  const shape = (names) => line({ type: 'api-request-shape', sessionId: SID, shape: { system: [], tools: names.map((name) => ({ name, description: 'Publishes an Artifact page' })) } });
  assert.equal(hasArtifactTool(shape(['Bash', 'Read', 'Artifact'])), true);
  assert.equal(hasArtifactTool(shape(['Bash', 'mcp__claude-artifacts__publish_version'])), true);
  assert.equal(hasArtifactTool(shape(['Bash', 'Read'])), false);
  assert.equal(hasArtifactTool([shape(['Bash']), line({ type: 'attachment', attachment: { type: 'deferred_tools_delta', addedNames: ['WebSearch'], pendingMcpServers: ['claude-artifacts'] } })].join('\n')), true);
  assert.equal(hasArtifactTool([shape(['Bash', 'Artifact']), shape(['Bash'])].join('\n')), false); // the last word counts
  assert.equal(hasArtifactTool(said({ type: 'text', text: 'hello' })), null); // nothing says
  assert.equal(publishesIn(shape(['Bash', 'Read'])).can, false);
});

test('Claude Code\'s settings say when artifacts are off: the person\'s, the organization\'s, another provider', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'web-set-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.claude'));
  const managed = join(home, 'managed');
  mkdirSync(join(managed, 'managed-settings.d'), { recursive: true });
  const ask = (env = {}) => artifactsOffBySettings({ home, env, managed: [managed] });
  assert.equal(ask(), null);
  writeFileSync(join(home, '.claude', 'settings.json'), '{"enableArtifact":true}');
  assert.equal(ask(), null);
  writeFileSync(join(home, '.claude', 'settings.json'), '{"enableArtifact":false}');
  assert.equal(ask().why, 'settings');
  writeFileSync(join(home, '.claude', 'settings.json'), '{}');
  writeFileSync(join(home, '.claude', 'remote-settings.json'), '{"settings":{"enableArtifact":false}}');
  assert.deepEqual(ask(), { why: 'org', text: OFF.org });
  rmSync(join(home, '.claude', 'remote-settings.json'));
  writeFileSync(join(managed, 'managed-settings.d', '10-org.json'), '{"env":{"CLAUDE_CODE_DISABLE_ARTIFACT":"1"}}');
  assert.equal(ask().why, 'org');
  rmSync(join(managed, 'managed-settings.d', '10-org.json'));
  assert.equal(ask({ CLAUDE_CODE_USE_BEDROCK: '1' }).why, 'provider');
  assert.equal(ask({ CLAUDE_CODE_USE_BEDROCK: '0', CLAUDE_CODE_DISABLE_ARTIFACT: 'false' }), null);
});

test('where the pages would be, the app says artifacts are off: in the conversation, and for Pages', async (t) => {
  const { at, transcript } = await serve(t);
  transcript([said(use('p1', 'Artifact', { file_path: '/work/a.html' })), result('p1', ORG, { is_error: true }), said({ type: 'text', text: 'I could not publish it.' })]);
  const th = await (await fetch(`${at}/api/thread?session=${SID}`)).json();
  const off = th.items.find((i) => i.t === 'artifact-off');
  assert.deepEqual([off.why, off.text], ['org', OFF.org]);
  assert.equal(th.items.some((i) => i.t === 'artifact'), false);
  const pages = await (await fetch(`${at}/api/artifacts`)).json();
  assert.deepEqual([pages.artifacts, pages.off], [[], { why: 'org', text: OFF.org }]);
  // A refusal told twice is one notice, where it was last refused.
  const twice = parseThread([said(use('p1', 'Artifact', { file_path: '/a.html' })), result('p1', ORG, { is_error: true }), said(use('p2', 'Artifact', { file_path: '/a.html' })), result('p2', ORG, { is_error: true })].join('\n'));
  assert.equal(twice.items.filter((i) => i.t === 'artifact-off').length, 1);
  // A session that publishes says nothing of the kind.
  transcript([said(use('p1', 'Artifact', { file_path: '/work/a.html' })), result('p1', 'Published /work/a.html at https://claude.ai/artifact/QRQy2adGZUnfRrpVcKDPjb (Version 1, version id 1-0)')]);
  assert.equal((await (await fetch(`${at}/api/artifacts`)).json()).off, null);
});

test('one that is kept running installs a release with no page open', async (t) => {
  const calls = [];
  const run = async (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'update' && args[1] === '--status') return { code: 0, out: JSON.stringify({ available: true, latest: '2.24.0', current: '2.23.0', update: null }), err: '' };
    if (args[0] === 'update') return { code: 0, out: '{"started":true,"pid":1}', err: '' };
    return { code: 0, out: JSON.stringify({ machine: 'studio', channels: [] }), err: '' };
  };
  await serve(t, { run, app: { selfUpdate: true, keepUpdating: true, warm: true } });
  await new Promise((done) => setTimeout(done, 80));
  assert.ok(calls.includes('update --bg --json'), calls.join(', '));
});
