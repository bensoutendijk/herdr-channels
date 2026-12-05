// The harness seam (docs/harnesses.md §2): every harness module has the same shape, a task without a `harness` is
// Claude Code's, and the Claude harness's look and row say what the listener and `list` said before there were
// harnesses, from Claude Code's own records in a fake home folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_HARNESS, HARNESSES, harnessId, harnessOf } from '../bin/harness/index.mjs';
import { bgOptions, codeMode, launchKey, mergeSettings, respawnWith,remoteFor, remoteOffWhy, withOwn, withSettings } from '../bin/harness/claude.mjs';
import claude, { foldTranscript, holders, parseTranscript, procStarts, readLive, remoteUrl, sessionState, standingOf, STARTS_MS, stateOf, transcriptTitle, turnEnded, turnStartedSince } from '../bin/harness/claude.mjs';

const SHAPE = ['installed', 'start', 'scan', 'look', 'startedSince', 'withLast', 'row', 'find', 'read', 'send', 'rename'];

test('every harness has the interface, and its caps say what it offers', () => {
  for (const [id, h] of Object.entries(HARNESSES)) {
    assert.equal(h.id, id);
    assert.equal(typeof h.label, 'string');
    for (const fn of SHAPE) assert.equal(typeof h[fn], 'function', `${id}.${fn}`);
    for (const cap of ['rename', 'remoteControl', 'cloud', 'approvals', 'open']) assert.equal(typeof h.caps[cap], 'boolean', `${id}.caps.${cap}`);
    assert.ok(['refuse', 'queue'].includes(h.caps.sendWhileWorking));
  }
  assert.equal(HARNESSES.claude.caps.sendWhileWorking, 'refuse');
  assert.equal(HARNESSES.claude.caps.copies, true);
});

test('a task with no harness is Claude Code\'s; one on a harness this command doesn\'t know has none', () => {
  assert.equal(DEFAULT_HARNESS, 'claude');
  assert.equal(harnessId({}), 'claude');
  assert.equal(harnessOf({ machine: 'studio', session_id: 'x' }), claude);
  assert.equal(harnessOf({ harness: 'claude' }), claude);
  assert.equal(harnessOf({ harness: 'someday' }), null);
});

function home() {
  const h = mkdtempSync(join(tmpdir(), 'harness-'));
  const job = (id, state) => {
    mkdirSync(join(h, '.claude', 'jobs', id), { recursive: true });
    writeFileSync(join(h, '.claude', 'jobs', id, 'state.json'), JSON.stringify(state));
    writeFileSync(join(h, '.claude', 'jobs', id, 'timeline.jsonl'), '{}\n{}\n{}\n');
  };
  job('j1', { sessionId: 'aaaaaaaa-1111-4111-8111-111111111111', state: 'blocked', needs: 'Which colour?', name: 'Logo', nameSource: 'auto', updatedAt: '2026-11-22T10:00:00Z', output: { result: 'r' } });
  job('j2', { sessionId: 'bbbbbbbb-2222-4222-8222-222222222222', state: 'done', detail: 'Done', name: 'Docs', updatedAt: '2026-11-22T11:00:00Z' });
  const proj = join(h, '.claude', 'projects', 'p');
  mkdirSync(proj, { recursive: true });
  writeFileSync(join(proj, 'bbbbbbbb-2222-4222-8222-222222222222.jsonl'), [
    { type: 'user', message: { content: 'Write the docs' }, origin: { kind: 'human' }, cwd: '/x', timestamp: 't1' },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Wrote README.md.' }] }, timestamp: 't2' },
  ].map((x) => JSON.stringify(x)).join('\n'));
  return h;
}

test('Claude\'s look gives the listener a Snap in channels\' words', async () => {
  const h = home();
  try {
    const sc = await claude.scan({ deps: { home: h } });
    const asks = claude.look(sc, { machine: 'studio', session_id: 'aaaaaaaa-1111-4111-8111-111111111111', job: 'j1' });
    assert.equal(asks.harness, 'claude');
    assert.deepEqual([asks.st.state, asks.kind, asks.prompt, asks.waiting, asks.needs, asks.result, asks.at], ['blocked', 'needs', false, 'Which colour?', 'Which colour?', 'r', '2026-11-22T10:00:00Z']);
    assert.deepEqual(asks.mark, { kind: 'needs', work: 3 });
    assert.equal(asks.agentName, 'Logo');
    const done = claude.look(sc, { machine: 'studio', session_id: 'bbbbbbbb-2222-4222-8222-222222222222', job: 'j2' });
    assert.equal(done.kind, 'done');
    claude.withLast(done, (t) => (t ? `fp:${t.length}` : null));
    assert.equal(done.last, 'Wrote README.md.');
    assert.equal(done.mark.last, 'fp:16');
    // A copy keeps the task's name over the one Claude Code gave it.
    assert.equal(claude.look(sc, { machine: 'studio', session_id: 'bbbbbbbb-2222-4222-8222-222222222222', job: 'j2', how: 'copied', name: 'Mine' }).kept, 'Mine');
  } finally { rmSync(h, { recursive: true, force: true }); }
});

test('Claude\'s row names a task as `channels list` does', async () => {
  const h = home();
  try {
    const sc = await claude.scan({ deps: { home: h } });
    assert.deepEqual(claude.row(sc, { machine: 'studio', session_id: 'aaaaaaaa-1111-4111-8111-111111111111', job: 'j1', name: 'filed' }, { local: 'studio' }), { session_id: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'Logo', remote_url: null, standing: 'needs', state: 'blocked', doing: 'Which colour?', ended_at: null, background: null, stale: false, since: null });
    // A task with no records of its own here says nothing of where it stands: the store's word stands.
    assert.equal(claude.row(sc, { machine: 'studio', session_id: 'cccccccc-3333-4333-8333-333333333333', job: null, name: 'kept' }, { local: 'studio' }).standing, null);
    assert.equal(claude.row(sc, { machine: 'studio', session_id: 'cccccccc-3333-4333-8333-333333333333', job: null, name: 'kept' }, { local: 'studio' }).name, 'kept');
  } finally { rmSync(h, { recursive: true, force: true }); }
});

// Claude Code calls a session busy while a background subagent it started runs, its own turn over or not (issue #51):
// A resolved task comes back when a turn starts after it was resolved: a prompt, or the first line after a turn's end
// (a background task's notification). The rest of a turn under way when it was resolved, an image read mid-turn, or a
// rename that only touches the file start none.
test('Claude\'s transcript says when a turn started after a time', () => {
  const h = mkdtempSync(join(tmpdir(), 'harness-'));
  try {
    const T = (min) => new Date(Date.parse('2026-11-30T12:00:00Z') + min * 60_000).toISOString();
    const file = (name, entries) => { const f = join(h, `${name}.jsonl`); writeFileSync(f, entries.map((x) => JSON.stringify(x)).join('\n')); return f; };
    const ask = (min, extra = {}) => ({ type: 'user', timestamp: T(min), message: { content: 'Go' }, ...extra });
    const say = (min) => ({ type: 'assistant', timestamp: T(min), message: { content: [{ type: 'text', text: 'ok' }] } });
    const result = (min) => ({ type: 'user', timestamp: T(min), message: { content: [{ type: 'tool_result' }] } });
    const end = (min) => ({ type: 'system', subtype: 'turn_duration', timestamp: T(min) });
    const since = Date.parse(T(5));
    // Resolved mid-turn: the rest of that turn, an image it read, a rename.
    assert.equal(turnStartedSince(file('mid', [ask(0), say(4), result(6), ask(7, { isMeta: true }), say(8), end(9), { type: 'custom-title', customTitle: 'x' }]), since), null);
    // A prompt after it, typed or sent.
    assert.equal(turnStartedSince(file('typed', [ask(0), say(1), end(2), ask(10, { origin: { kind: 'human' } }), say(11)]), since), T(10));
    // A turn it started itself: a notification after its turn ended.
    assert.equal(turnStartedSince(file('self', [ask(0), say(1), end(2), { type: 'user', isMeta: true, timestamp: T(12), message: { content: '<task-notification>' } }, say(13), end(14)]), since), T(12));
    // A prompt before it, and nothing since.
    assert.equal(turnStartedSince(file('old', [ask(0), say(1), end(2)]), since), null);
    assert.equal(turnStartedSince(join(h, 'none.jsonl'), since), null);
  } finally { rmSync(h, { recursive: true, force: true }); }
});

// the transcript's turn_duration line, after the turn's last message, says the turn is over.
test('Claude\'s state tells a turn that is over, while background work runs, from one under way', () => {
  const h = mkdtempSync(join(tmpdir(), 'harness-'));
  try {
    const file = (name, entries) => { const f = join(h, `${name}.jsonl`); writeFileSync(f, entries.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n')); return f; };
    const ask = { type: 'user', message: { content: 'Start the sleeper' }, origin: { kind: 'human' } };
    const call = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Agent' }] } };
    const result = { type: 'user', message: { content: [{ type: 'tool_result' }] } };
    const said = { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'started the sleeper' }] } };
    const ended = { type: 'system', subtype: 'turn_duration', durationMs: 8007 };
    const sub = { type: 'assistant', isSidechain: true, message: { content: [{ type: 'tool_use', name: 'Bash' }] } };
    const over = file('over', [ask, call, result, said, ended, { type: 'system', subtype: 'stop_hook_summary' }, sub, '{"type":"assis']);
    const under = file('under', [ask, call, result]);
    const nextTurn = file('next', [ask, call, result, said, ended, { type: 'user', message: { content: 'And then?' }, origin: { kind: 'human' } }]);
    assert.equal(turnEnded(over), true);
    assert.equal(turnEnded(under), false);
    assert.equal(turnEnded(nextTurn), false);
    assert.equal(turnEnded(join(h, 'none.jsonl')), null);
    assert.equal(turnEnded(file('empty', [])), null);

    const live = { status: 'busy' };
    const job = { state: 'working', detail: 'Sleeper running', inFlight: 1 };
    assert.deepEqual(stateOf({ live, job, turnOver: true, turnAt: '2026-11-25T10:00:00Z' }), { state: 'waiting_on_job', doing: 'Its turn is over, but a background task it started is still running', background: 1, ended_at: '2026-11-25T10:00:00Z' });
    assert.equal(stateOf({ live, job: { ...job, inFlight: 2 }, turnOver: true }).doing, 'Its turn is over, but 2 background tasks it started are still running');
    assert.deepEqual(stateOf({ live, job, turnOver: false }), { state: 'working', doing: 'Sleeper running' });
    assert.deepEqual(stateOf({ live, job, turnOver: null }), { state: 'working', doing: 'Sleeper running' });
    assert.equal(stateOf({ live, job: { ...job, inFlight: 0 }, turnOver: true }).state, 'working');
    assert.equal(stateOf({ live: { status: 'shell' }, job }).state, 'waiting_on_job');
    assert.equal(stateOf({ live: { status: 'idle' }, job }).state, 'waiting_on_job');

    // sessionState reads the transcript only for a busy session with background work in flight.
    assert.equal(sessionState(h, 's1', { live, job: { ...job, transcript: over } }).state, 'waiting_on_job');
    assert.equal(sessionState(h, 's1', { live, job: { ...job, transcript: under } }).state, 'working');
    assert.equal(sessionState(h, 's1', { live, job: { ...job, inFlight: 0, transcript: over } }).state, 'working');
  } finally { rmSync(h, { recursive: true, force: true }); }
});

// Issue #65: tasks whose sessions died in a sleep or a network loss kept showing as working for days, and tasks idle
// while a background command they started still ran looked busy. A fake home with Claude Code's records, aged as
// they would be days later.
function deadHome(t) {
  const h = mkdtempSync(join(tmpdir(), 'harness-dead-'));
  const sleepers = [];
  t.after(() => {
    for (const pid of sleepers) { try { process.kill(pid); } catch { /* gone */ } }
    rmSync(h, { recursive: true, force: true });
  });
  const old = (file, ms) => { const at = new Date(Date.now() - ms); utimesSync(file, at, at); };
  const job = (id, state, ageMs = 0) => {
    const dir = join(h, '.claude', 'jobs', id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ updatedAt: new Date(Date.now() - ageMs).toISOString(), ...state }));
    writeFileSync(join(dir, 'timeline.jsonl'), '{}\n');
    old(join(dir, 'state.json'), ageMs);
  };
  const transcript = (sid, entries, ageMs = 0) => {
    const dir = join(h, '.claude', 'projects', 'p');
    mkdirSync(dir, { recursive: true });
    const f = join(dir, `${sid}.jsonl`);
    writeFileSync(f, entries.map((x) => JSON.stringify(x)).join('\n'));
    old(f, ageMs);
    return f;
  };
  // A process's record. `pid` defaults to a fresh `sleep` (a live process); procStart is what the record claims.
  const record = (sid, extra = {}, ageMs = 0) => {
    let pid = extra.pid;
    if (!pid) {
      pid = Number(spawnSync('sh', ['-c', 'sleep 60 >/dev/null 2>&1 & echo $!'], { encoding: 'utf8' }).stdout.trim());
      sleepers.push(pid);
    }
    const dir = join(h, '.claude', 'sessions');
    mkdirSync(dir, { recursive: true });
    const f = join(dir, `${pid}.json`);
    writeFileSync(f, JSON.stringify({ sessionId: sid, kind: 'bg', status: 'busy', ...extra, pid }));
    old(f, ageMs);
    return pid;
  };
  // The start time a record of this pid would say, as Claude Code writes it (ctime, in UTC).
  const startOf = (pid) => spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' } }).stdout.trim().replace(/\s+/g, ' ');
  const look = (sid, jobId, task = {}) => claude.look(claude.scan({ deps: { home: h } }), { machine: 'studio', session_id: sid, job: jobId, ...task });
  return { h, job, transcript, record, startOf, look };
}
const DAYS4 = 4 * 86_400_000;
const S1 = 'dddddddd-1111-4111-8111-111111111111';
const ask = (text, at = '2026-11-25T09:59:00Z') => ({ type: 'user', message: { content: text }, origin: { kind: 'human' }, timestamp: at });
const say = (text) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const call = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } };
const ended = (at = '2026-11-25T10:00:00Z') => ({ type: 'system', subtype: 'turn_duration', durationMs: 1000, timestamp: at });

test('a session Claude Code still calls working, with no process, failed mid-turn, or is done when its turn had ended', (t) => {
  const { job, transcript, look } = deadHome(t);
  // The issue's repro: a turn ended, a message started the next, and the machine slept through it. Days later the job
  // still says working and nothing runs it.
  job('j1', { sessionId: S1, state: 'working', detail: 'Check the poller', name: 'Poller' }, DAYS4);
  transcript(S1, [ask('Start'), say('Started.'), ended(), ask('Check the poller'), call], DAYS4);
  const dead = look(S1, 'j1');
  assert.deepEqual([dead.st.state, dead.kind, dead.st.stale], ['failed', 'done', true]);
  assert.equal(dead.st.doing, 'Its process stopped in the middle of a turn');
  assert.ok(Math.abs(Date.parse(dead.st.since) - (Date.now() - DAYS4)) < 5000, 'its last sign of life');
  assert.equal(claude.row(claude.scan({ deps: { home: dead.home } }), { machine: 'studio', session_id: S1, job: 'j1' }, { local: 'studio' }).standing, 'ready');

  // One whose transcript shows its turn ended before the process went: done, not failed.
  transcript(S1, [ask('Start'), say('Done, here it is.'), ended()], DAYS4);
  assert.deepEqual([look(S1, 'j1').st.state, look(S1, 'j1').st.stale], ['done', true]);

  // A moment without a process is a worker Claude Code's daemon is starting again: still working.
  job('j1', { sessionId: S1, state: 'working', detail: 'Check the poller' }, 5_000);
  transcript(S1, [ask('Check the poller'), call], 5_000);
  assert.deepEqual([look(S1, 'j1').st.state, look(S1, 'j1').kind], ['working', null]);
});

test('a process record whose pid another process took since is a dead one\'s; the real one still works', (t) => {
  const { h, job, transcript, record, startOf, look } = deadHome(t);
  job('j1', { sessionId: S1, state: 'working', detail: 'Check the poller' }, DAYS4);
  transcript(S1, [ask('Check the poller'), call], DAYS4);
  // Its process died without taking its record away; days later its pid is some other process's.
  const pid = record(S1, { jobId: 'j1', procStart: 'Wed Nov 25 09:58:00 2026' }, DAYS4);
  assert.equal(readLive(h).size, 0, 'the record is not taken for a live process');
  assert.deepEqual(holders(h, S1), [], 'nor does it hold the session for a resume');
  assert.equal(look(S1, 'j1').st.state, 'failed');
  // The record of the process that really runs it (its start time matches) is believed, however quiet the session.
  record(S1, { pid, jobId: 'j1', procStart: startOf(pid) }, DAYS4);
  const live = readLive(h).get(S1);
  assert.deepEqual([live?.pid, live?.verified], [pid, true]);
  assert.deepEqual([look(S1, 'j1').st.state, look(S1, 'j1').st.stale], ['working', undefined]);
  // A record that gives no start time can't be checked: busy for hours without a word anywhere, it is a dead one's.
  record(S1, { pid, jobId: 'j1' }, DAYS4);
  assert.equal(readLive(h).get(S1)?.verified, false);
  assert.equal(look(S1, 'j1').st.state, 'failed');
  // … but one that wrote a moment ago is believed.
  transcript(S1, [ask('Check the poller'), call], 60_000);
  assert.equal(look(S1, 'j1').st.state, 'working');
  assert.equal(procStarts([pid]).get(pid) > 0, true);
});

test('on Linux a record says when its process started in clock ticks, and is checked against them', (t) => {
  const { h, record } = deadHome(t);
  const pid = record(S1, { jobId: 'j1', procStart: '286801' }, DAYS4);
  assert.deepEqual([readLive(h, { ticks: () => '286801' }).get(S1)?.pid, readLive(h, { ticks: () => '286801' }).get(S1)?.verified], [pid, true]);
  assert.equal(readLive(h, { ticks: () => '999999' }).size, 0, 'the pid is another process’s now');
  // Where there is no /proc to ask, the digits are never read as a date that would drop a running process.
  assert.equal(readLive(h, { ticks: () => null }).get(S1)?.pid, pid);
});

test('a copy and a session restarted for Remote Control reconcile the same way, and keep their name and link', (t) => {
  const { h, job, transcript, record, look } = deadHome(t);
  const COPY = 'eeeeeeee-2222-4222-8222-222222222222';
  // The copy `send` started for a finished session, then restarted once to turn Remote Control on: its job carries
  // the link, and the restarted process's record is left behind with a pid that is someone else's now.
  job('j2', { sessionId: COPY, state: 'working', detail: 'Follow up on the PR', name: 'From the user via #ops', nameSource: 'auto', bridgeSessionId: 'cse_01AbCdEfGhIjKlMnOp', respawnFlags: ['--remote-control', 'Poller'] }, DAYS4);
  transcript(COPY, [ask('Follow up on the PR'), call], DAYS4);
  record(COPY, { jobId: 'j2', procStart: 'Wed Nov 25 09:58:00 2026', bridgeSessionId: 'session_01AbCdEfGhIjKlMnOp' }, DAYS4);
  const task = { how: 'copied', name: 'Poller', copy_of: `studio/${S1}` };
  const now = look(COPY, 'j2', task);
  assert.deepEqual([now.st.state, now.kept], ['failed', 'Poller']);
  const r = claude.row(claude.scan({ deps: { home: h } }), { machine: 'studio', session_id: COPY, job: 'j2', ...task }, { local: 'studio' });
  assert.deepEqual([r.name, r.standing, r.state, r.stale, r.remote_url], ['Poller', 'ready', 'failed', true, 'https://claude.ai/code/session_01AbCdEfGhIjKlMnOp']);
});

test('idle while a background command it started runs: its own standing, since its turn ended; asking still asks', (t) => {
  const { h, job, transcript, record, startOf, look } = deadHome(t);
  job('j1', { sessionId: S1, state: 'done', detail: 'Started the poller', inFlight: { tasks: 1 } }, DAYS4);
  transcript(S1, [ask('Start the poller'), call, say('The poller runs in the background.'), ended('2026-11-25T10:00:00Z')], DAYS4);
  const pid = record(S1, { jobId: 'j1', status: 'shell' });
  record(S1, { pid, jobId: 'j1', status: 'shell', procStart: startOf(pid) });
  const idle = look(S1, 'j1');
  assert.deepEqual(idle.st, { state: 'waiting_on_job', doing: 'Its turn is over, but a background command it started is still running', background: 'command', ended_at: '2026-11-25T10:00:00Z' });
  assert.equal(idle.kind, null, 'no news: nothing ended now');
  const r = claude.row(claude.scan({ deps: { home: h } }), { machine: 'studio', session_id: S1, job: 'j1' }, { local: 'studio' });
  assert.deepEqual([r.standing, r.state, r.background, r.ended_at], ['ready', 'waiting_on_job', 'command', '2026-11-25T10:00:00Z']);
  assert.equal(standingOf({ state: 'working' }), 'working');

  // Its turn ended on a question: it waits on the user (the needs mark and a notice), and the command runs on.
  job('j1', { sessionId: S1, state: 'blocked', needs: 'Red or blue?', inFlight: { tasks: 1 } }, DAYS4);
  const asks = look(S1, 'j1');
  assert.deepEqual([asks.st.state, asks.st.background, asks.kind, asks.waiting], ['blocked', 'command', 'needs', 'Red or blue?']);
  assert.equal(claude.row(claude.scan({ deps: { home: h } }), { machine: 'studio', session_id: S1, job: 'j1' }, { local: 'studio' }).standing, 'needs');
});

// Issue #82: a task's own settings go under channels' own, and its other flags on every start.
test('a task\'s own settings merge under channels\' own, and its flags go before the brief', () => {
  assert.deepEqual(mergeSettings({ outputStyle: 'Mine', env: { A: '1', B: '2' }, hooks: { Stop: [1], PermissionRequest: ['mine'] }, x: 1 }, { outputStyle: 'Proactive', env: { B: 'ours' }, hooks: { PermissionRequest: ['ours'] } }),
    { outputStyle: 'Proactive', env: { A: '1', B: 'ours' }, hooks: { Stop: [1], PermissionRequest: ['ours'] }, x: 1 });
  assert.deepEqual(withSettings(['--settings', '{"enabledPlugins":{"feed":true}}', '--channels', 'plugin:feed'], { outputStyle: 'Proactive' }, { enabledPlugins: { other: true, feed: false }, env: { A: '1' } }),
    ['--settings', JSON.stringify({ enabledPlugins: { other: true, feed: true }, env: { A: '1' }, outputStyle: 'Proactive' }), '--channels', 'plugin:feed', '--']);
  assert.deepEqual(withSettings([], { outputStyle: 'Proactive' }), ['--settings', '{"outputStyle":"Proactive"}', '--'], 'unchanged without the user\'s');
});

test('a copy\'s empty flags get the task\'s own back; flags that have them stay as they are', () => {
  const launch = { mode: 'auto', model: 'haiku', args: ['--effort', 'low'] };
  assert.deepEqual(withOwn([], launch), ['--permission-mode', 'auto', '--model', 'haiku', '--effort', 'low']);
  const full = ['-n', 'T', '--permission-mode', 'default', '--effort', 'low', '--model=opus'];
  assert.deepEqual(withOwn(full, launch), full);
  assert.deepEqual(withOwn(['-n', 'T'], null), ['-n', 'T']);
});

// Issue #87: Code Mode (its env variable, from --env or --settings) turns Remote Control off for the task, as
// --no-remote-control (launch.remote false) does, on every start.
test('Code Mode and --no-remote-control keep a task off Remote Control', () => {
  const was = process.env.CHANNELS_REMOTE_CONTROL;
  process.env.CHANNELS_REMOTE_CONTROL = '1';
  try {
    for (const v of ['1', 'true', 'yes']) assert.equal(codeMode({ env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: v } }), true, v);
    for (const v of ['0', '', 'false', 'off']) assert.equal(codeMode({ env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: v } }), false, v);
    assert.equal(codeMode({ settings: { env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' } } }), true, 'from --settings too');
    assert.equal(codeMode(null), false);
    assert.equal(remoteOffWhy({ env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' } }), 'code-mode');
    assert.equal(remoteOffWhy({ remote: false }), 'asked');
    assert.equal(remoteFor({ mode: 'auto' }), true);
    assert.equal(remoteFor({ remote: false }), false);
    const deps = { home: mkdtempSync(join(tmpdir(), 'rc-')), bin: null, feedApproved: () => false };
    assert.equal(bgOptions(deps, { mode: 'auto' })[0], '--remote-control');
    assert.equal(bgOptions(deps, { env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' } }).includes('--remote-control'), false);
  } finally { process.env.CHANNELS_REMOTE_CONTROL = was ?? ''; }
});


test('launch keys compare the options channels owns, parsed; the rest is the task\'s own', () => {
  const flags = (style) => ['-n', 'Task', '--permission-mode', 'auto', '--settings', JSON.stringify({ outputStyle: style })];
  assert.equal(launchKey(['-n', 'a', '--settings', '{"b":1,"a":2}']), launchKey(['--settings', '{"a":2,"b":1}', '-n', 'other', '--model', 'x']));
  assert.notEqual(launchKey(flags('Explanatory')), launchKey(flags('Proactive')));
  assert.equal(launchKey(['--remote-control', 'Name', '-n', 'x']), launchKey(['--remote-control', '-n', 'y']), 'Remote Control with or without its name');
  assert.equal(launchKey(['--', '--settings', '{}']), launchKey([]), 'nothing after --');
  assert.deepEqual(respawnWith(['--remote-control', '-n', 'T', '--permission-mode', 'auto', '--settings', '{}', '--channels', 'plugin:x'], ['--settings', '{"outputStyle":"Proactive"}']), ['-n', 'T', '--permission-mode', 'auto', '--settings', '{"outputStyle":"Proactive"}']);
});

test('a transcript is read again only from where the last look stopped, and whole when it was written again', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'folds-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const sid = 'abcdef01-2345-4678-9abc-def012345678';
  const dir = join(home, '.claude', 'projects', 'p');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${sid}.jsonl`);
  const l = (o) => `${JSON.stringify(o)}\n`;
  const said = (text) => l({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
  writeFileSync(file, l({ type: 'ai-title', aiTitle: 'Count files' }) + said('Counting.') + l({ type: 'bridge-session', bridgeSessionId: 'cse_aaaaaaaa11' }));
  assert.equal(transcriptTitle(home, sid), 'Count files');
  assert.equal(remoteUrl(home, { sessionId: sid }), 'https://claude.ai/code/session_aaaaaaaa11');
  let seen = [];
  const fold = (was, text) => { seen.push(text); return parseTranscript(text).last?.text ?? was; };
  assert.equal(foldTranscript(file, 'test-last', fold, null), 'Counting.');
  // It grew: only the new lines are read, and what they say wins.
  seen = [];
  writeFileSync(file, l({ type: 'custom-title', customTitle: 'Renamed' }) + said('Twelve files.') + l({ type: 'bridge-session', bridgeSessionId: 'cse_bbbbbbbb22' }), { flag: 'a' });
  assert.equal(foldTranscript(file, 'test-last', fold, null), 'Twelve files.');
  assert.equal(seen.length, 1);
  assert.doesNotMatch(seen[0], /Counting/);
  assert.equal(transcriptTitle(home, sid), 'Renamed');
  assert.equal(remoteUrl(home, { sessionId: sid }), 'https://claude.ai/code/session_bbbbbbbb22');
  // A line still being written is looked at, then read again whole once it ends.
  const half = said('Thirteen files.');
  writeFileSync(file, half.slice(0, 20), { flag: 'a' });
  assert.equal(foldTranscript(file, 'test-last', fold, null), 'Twelve files.');
  writeFileSync(file, half.slice(20), { flag: 'a' });
  assert.equal(foldTranscript(file, 'test-last', fold, null), 'Thirteen files.');
  // Written again (shorter, or other first bytes): read whole.
  writeFileSync(file, l({ type: 'ai-title', aiTitle: 'Fresh' }) + said('Started over.'));
  assert.equal(foldTranscript(file, 'test-last', fold, null), 'Started over.');
  assert.equal(transcriptTitle(home, sid), 'Fresh');
  assert.equal(remoteUrl(home, { sessionId: sid }), null);
  rmSync(file);
  assert.equal(foldTranscript(file, 'test-last', fold, null), null);
  assert.equal(transcriptTitle(home, sid), '');
});

test('when a process started is asked of ps once a while, and only for pids not asked about lately', () => {
  const asked = [];
  const run = (_cmd, args) => { asked.push(args[3]); return { stdout: args[3].split(',').map((p) => `${p} Wed Nov 25 09:58:00 2026`).join('\n') }; };
  const now = 5_000_000_000_000;
  assert.deepEqual([...procStarts([91001, 91002], { run, now }).keys()], [91001, 91002]);
  assert.deepEqual([...procStarts([91001, 91002, 91003], { run, now: now + 1000 }).keys()], [91001, 91002, 91003]);
  assert.deepEqual(asked, ['91001,91002', '91003']);
  // Once the time is up, each is asked about again.
  procStarts([91001], { run, now: now + STARTS_MS + 1 });
  assert.equal(asked.at(-1), '91001');
});
