// Refresh restarts tasks too: an open Claude Code task behind what is installed (its Claude Code, or the launch options
// a task starts with today) restarts on the same session once its turn is over. These run the real `channels` against
// a stand-in claude whose background jobs are records in ~/.claude/jobs and processes that write ~/.claude/sessions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { refreshSummary, taskWaits } from '../bin/channels.mjs';
import { launchKey, respawnWith } from '../bin/harness/claude.mjs';

const cli = fileURLToPath(new URL('../bin/channels.mjs', import.meta.url));

// A running session: writes its record (version and status from files the test sets) until it is stopped.
const SESSION = `
const fs = require('fs'); const path = require('path');
const [home, sid, job, version] = process.argv.slice(2);
const at = (f) => path.join(home, f);
const read = (f, d) => (fs.existsSync(at(f)) ? fs.readFileSync(at(f), 'utf8').trim() : d);
const dir = path.join(home, '.claude', 'sessions');
fs.mkdirSync(dir, { recursive: true });
const record = path.join(dir, process.pid + '.json');
const write = () => { fs.writeFileSync(record + '.tmp', JSON.stringify({ pid: process.pid, sessionId: sid, jobId: job, kind: 'bg', version, status: read('status-' + job, 'idle'), startedAt: Date.now() })); fs.renameSync(record + '.tmp', record); };
write();
setInterval(write, 50);
process.on('SIGTERM', () => { fs.rmSync(record, { force: true }); process.exit(0); });
`;

// claude: `stop <job>` stops the job's process; `--bg --resume <id>` (and nothing else) starts it again on the
// installed version, as the same job, with the flags its state.json keeps (recorded in resumes.jsonl).
const FAKE_CLAUDE = (home) => `#!/usr/bin/env node
const fs = require('fs'); const path = require('path'); const { spawn } = require('child_process');
const home = ${JSON.stringify(home)};
const args = process.argv.slice(2);
const at = (f) => path.join(home, f);
const read = (f, d) => (fs.existsSync(at(f)) ? fs.readFileSync(at(f), 'utf8').trim() : d);
const version = read('installed', '2.1.330');
const jobFile = (job) => path.join(home, '.claude', 'jobs', job, 'state.json');
const sessions = () => { const d = path.join(home, '.claude', 'sessions'); return fs.existsSync(d) ? fs.readdirSync(d).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); } catch { return null; } }).filter(Boolean) : []; };
if (args[0] === '--version') { process.stdout.write(version + ' (Claude Code)\\n'); process.exit(0); }
if (args[0] === 'agents') { process.stdout.write('[]'); process.exit(0); }
if (args[0] === 'stop') {
  for (const s of sessions()) if (s.jobId === args[1]) { try { process.kill(s.pid, 'SIGTERM'); } catch {} }
  const st = JSON.parse(fs.readFileSync(jobFile(args[1]), 'utf8')); st.state = 'stopped'; fs.writeFileSync(jobFile(args[1]), JSON.stringify(st));
  fs.appendFileSync(at('stops.jsonl'), JSON.stringify({ job: args[1] }) + '\\n');
  process.stdout.write('stopped ' + args[1] + '\\n'); process.exit(0);
}
if (args[0] === '--bg' && args[1] === '--resume') {
  const sid = args[2];
  const job = fs.readdirSync(path.join(home, '.claude', 'jobs')).find((j) => JSON.parse(fs.readFileSync(jobFile(j), 'utf8')).sessionId === sid);
  const st = JSON.parse(fs.readFileSync(jobFile(job), 'utf8'));
  fs.appendFileSync(at('resumes.jsonl'), JSON.stringify({ sid, job, extra: args.slice(3), flags: st.respawnFlags, version }) + '\\n');
  const p = spawn(process.execPath, [at('session.js'), home, sid, job, version], { detached: true, stdio: 'ignore' });
  p.unref();
  fs.appendFileSync(at('pids'), p.pid + '\\n');
  st.state = 'done'; fs.writeFileSync(jobFile(job), JSON.stringify(st));
  process.stderr.write('note: woke session ' + job + ' with its saved options\\n');
  process.stdout.write('backgrounded · ' + job + ' · ' + st.name + '\\n'); process.exit(0);
}
process.exit(2);
`;

function setup(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'refresh-tasks-')));
  t.after(() => {
    const pids = existsSync(join(home, 'pids')) ? readFileSync(join(home, 'pids'), 'utf8').split('\n').filter(Boolean) : [];
    for (const p of pids) { try { process.kill(Number(p), 'SIGKILL'); } catch { /* gone */ } }
    rmSync(home, { recursive: true, force: true });
  });
  for (const d of ['projects/web', 'bin', '.claude/jobs']) mkdirSync(join(home, d), { recursive: true });
  writeFileSync(join(home, 'session.js'), SESSION);
  writeFileSync(join(home, 'bin', 'claude'), FAKE_CLAUDE(home));
  chmodSync(join(home, 'bin', 'claude'), 0o755);
  const dir = join(home, 'store');
  const env = { ...process.env, HOME: home, CHANNELS_DIR: dir, CHANNELS_PROJECTS: join(home, 'projects'), CHANNELS_MACHINE: 'testmac', CHANNELS_CLAUDE: join(home, 'bin', 'claude'), CHANNELS_HC: join(home, 'bin', 'nohc'), HC_TERMINAL_ID: '', CHANNELS_BIN: '', CHANNELS_REMOTE_CONTROL: '', CHANNELS_STOP_WAIT_MS: '3000' };
  const ok = (args) => { const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env, timeout: 90000 }); assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}${r.stdout}`); return r.stdout; };
  const lines = (f) => (existsSync(join(home, f)) ? readFileSync(join(home, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const set = (f, v) => writeFileSync(join(home, f), v);
  // A background task as an older install started it: its job keeps `flags`, its process runs `version`.
  const task = (n, { flags, version = '2.1.330', dismissed = false } = {}) => {
    const sid = `${n}0000000-0000-4000-8000-000000000000`;
    const job = `job${n}`;
    mkdirSync(join(home, '.claude', 'jobs', job), { recursive: true });
    writeFileSync(join(home, '.claude', 'jobs', job, 'state.json'), JSON.stringify({ state: 'done', sessionId: sid, name: `Task ${n}`, cwd: join(home, 'projects', 'web'), respawnFlags: flags }));
    // Started by a process that exits at once, as Claude Code's daemon starts it: not this test's child, so its exit
    // is seen while this test waits on a command.
    const launch = `const p = require('child_process').spawn(process.execPath, ${JSON.stringify([join(home, 'session.js'), home, sid, job, version])}, { detached: true, stdio: 'ignore' }); p.unref(); require('fs').appendFileSync(${JSON.stringify(join(home, 'pids'))}, p.pid + '\\n');`;
    spawnSync(process.execPath, ['-e', launch]);
    const store = JSON.parse(readFileSync(join(dir, 'channels.json'), 'utf8'));
    store.channels[0].tasks.push({ machine: 'testmac', session_id: sid, job, name: `Task ${n}`, repo: 'web', folder: join(home, 'projects', 'web'), ...(dismissed ? { dismissed_at: new Date().toISOString() } : {}) });
    writeFileSync(join(dir, 'channels.json'), JSON.stringify(store));
    return { sid, job };
  };
  const until = async (fn, ms = 10000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); }
    return fn();
  };
  const sessionsUp = (n) => until(() => { const d = join(home, '.claude', 'sessions'); return existsSync(d) && JSON.parse(ok(['list', '--json'])) && readdirCount(d) >= n; });
  return { home, dir, ok, lines, set, task, until, sessionsUp };
}
const readdirCount = (d) => spawnSync('ls', [d], { encoding: 'utf8' }).stdout.split('\n').filter((f) => f.endsWith('.json')).length;

const OLD = ['-n', 'Task', '--permission-mode', 'auto', '--settings', '{"outputStyle":"Explanatory"}'];
const TODAY = ['-n', 'Task', '--permission-mode', 'auto', '--settings', '{"outputStyle":"Proactive"}'];

test('launch keys compare the options channels owns, parsed; the rest is the task\'s own', () => {
  assert.equal(launchKey(['-n', 'a', '--settings', '{"b":1,"a":2}']), launchKey(['--settings', '{"a":2,"b":1}', '-n', 'other', '--model', 'x']));
  assert.notEqual(launchKey(OLD), launchKey(TODAY));
  assert.equal(launchKey(['--remote-control', 'Name', '-n', 'x']), launchKey(['--remote-control', '-n', 'y']), 'Remote Control with or without its name');
  assert.equal(launchKey(['--', '--settings', '{}']), launchKey([]), 'nothing after --');
  assert.deepEqual(respawnWith(['--remote-control', '-n', 'T', '--permission-mode', 'auto', '--settings', '{}', '--channels', 'plugin:x'], ['--settings', '{"outputStyle":"Proactive"}']), ['-n', 'T', '--permission-mode', 'auto', '--settings', '{"outputStyle":"Proactive"}']);
});

test('a task waits while its turn is under way or something waits on the user', () => {
  assert.equal(taskWaits({ state: 'done', status: 'idle' }), null);
  assert.match(taskWaits({ state: 'working', status: 'busy' }), /turn/);
  assert.match(taskWaits({ state: 'waiting_on_user', status: 'waiting' }), /question or a permission prompt/);
  assert.match(taskWaits({ state: 'blocked', status: 'idle' }), /answer/);
  assert.match(taskWaits({ state: 'waiting_on_job', status: 'busy' }), /background/);
});

test('Refresh restarts an idle task behind on its options into the same session and job, with today\'s; an install leaves it; a resolved one is left', async (t) => {
  const { ok, lines, task, sessionsUp, dir } = setup(t);
  ok(['create', 'web']);
  const a = task(1, { flags: OLD });
  task(2, { flags: OLD, dismissed: true });
  task(3, { flags: TODAY });
  await sessionsUp(3);
  const listed = JSON.parse(ok(['list', '--json'])).updates;
  assert.deepEqual(listed.tasks.map((x) => [x.ref, x.behind, x.state]), [[`testmac/${a.sid}`, ['settings'], 'done']], 'only the open task behind');
  assert.equal(listed.behind.tasks, 1);
  assert.match(ok(['refresh', '--auto']), /Every chat and task is up to date/, 'an install restarts no task');
  assert.deepEqual(lines('stops.jsonl'), []);
  const r = JSON.parse(ok(['refresh', '--json']));
  assert.deepEqual(r.tasks.map((x) => [x.ref, x.did]), [[`testmac/${a.sid}`, 'restarted']]);
  assert.match(r.summary, /Restarted the task "Task 1" in #web, in its same conversation\./);
  assert.deepEqual(lines('stops.jsonl'), [{ job: a.job }]);
  const [resume] = lines('resumes.jsonl');
  assert.deepEqual([resume.sid, resume.job, resume.extra], [a.sid, a.job, []], 'resumed in place with no argument');
  assert.deepEqual(resume.flags, TODAY, 'on today\'s options, its own kept');
  assert.equal(existsSync(join(dir, 'refresh.json')), false, 'nothing left waiting');
  await sessionsUp(3);
  assert.deepEqual(JSON.parse(ok(['list', '--json'])).updates.tasks, []);
});

test('a task mid-turn waits, and restarts once its turn is over; one on an older Claude Code restarts on the installed one', async (t) => {
  const { home, ok, lines, set, task, sessionsUp, until, dir } = setup(t);
  ok(['create', 'web']);
  set('installed', '2.1.331');
  set('status-job1', 'busy');
  const busy = task(1, { flags: TODAY, version: '2.1.330' });
  await sessionsUp(1);
  // Claude Code calls it working.
  const jf = join(home, '.claude', 'jobs', busy.job, 'state.json');
  writeFileSync(jf, JSON.stringify({ ...JSON.parse(readFileSync(jf, 'utf8')), state: 'working' }));
  const r = JSON.parse(ok(['refresh', '--json']));
  assert.deepEqual(r.tasks.map((x) => [x.behind, x.did]), [[['claude'], 'waits']]);
  assert.match(r.summary, /The task "Task 1" in #web restarts once its turn is over/);
  assert.deepEqual(lines('stops.jsonl'), [], 'never stopped mid-turn');
  assert.ok(JSON.parse(readFileSync(join(dir, 'refresh.json'), 'utf8')).tasks, 'the ask stands');
  assert.ok(JSON.parse(ok(['list', '--json'])).updates.asked_tasks);
  // The turn ends; the next refresh (a listener's, the tick's) restarts it.
  set('status-job1', 'idle');
  writeFileSync(jf, JSON.stringify({ ...JSON.parse(readFileSync(jf, 'utf8')), state: 'done' }));
  await until(() => JSON.parse(ok(['list', '--json'])).updates.tasks[0]?.state === 'done');
  const after = JSON.parse(ok(['refresh', '--auto', '--json']));
  assert.deepEqual(after.tasks.map((x) => x.did), ['restarted']);
  assert.match(after.summary, /on Claude Code 2\.1\.331/);
  assert.equal(lines('resumes.jsonl')[0].version, '2.1.331');
  assert.equal(existsSync(join(dir, 'refresh.json')), false);
});

test('a refresh\'s summary names the tasks it restarted, left waiting or couldn\'t restart', () => {
  const r = (tasks) => refreshSummary({ busy: false, chats: [], claude: '2.1.331', tasks });
  assert.equal(r([]), 'Every chat and task is up to date.');
  assert.equal(r([{ channel: 'a', name: 'X', behind: ['claude'], did: 'restarted' }, { channel: 'b', name: 'Y', behind: ['settings'], did: 'restarted' }]), 'Restarted 2 tasks in #a and #b on Claude Code 2.1.331, each in its same conversation.');
  assert.equal(r([{ channel: 'a', name: 'X', behind: ['settings'], did: 'waits' }, { channel: 'a', name: 'Y', behind: ['settings'], did: 'waits' }]), '2 tasks in #a restart once their turns are over and nothing waits on you.');
  assert.equal(r([{ channel: 'a', name: 'X', ref: 'm/1', behind: ['settings'], did: 'failed', why: 'it restarted, and is still behind' }]), 'The task "X" in #a couldn\'t restart: it restarted, and is still behind.');
});
