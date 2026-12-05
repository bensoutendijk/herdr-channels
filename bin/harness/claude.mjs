// The Claude Code harness: everything channels knows about Claude Code's own sessions, behind the harness interface
// (bin/harness/index.mjs, and docs/harnesses.md §2). A task here is one Claude Code background session: `claude --bg`
// starts it, its records (~/.claude/jobs, ~/.claude/sessions, the transcripts under ~/.claude/projects) say where it
// stands and what it said, and a message stops and resumes it.
//
// Plain functions with no state of their own: `deps` (bin/channels.mjs, defaultDeps) carries the home folder, the
// `claude` to run and how to run programs, so the tests run them against fixtures.
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promptSettings } from '../prompts.mjs';
import { NATIVE_SETTINGS } from '../relay.mjs';
import { feedFlags } from '../feed.mjs';
import { isWaiting } from '../teams.mjs';
import { termJob, termJobOf } from './leftover.mjs';

// A refusal the user can act on: bin/channels.mjs prints its message and exits 1, as for its own.
export class HarnessError extends Error {
  constructor(msg) { super(msg); this.name = 'UsageError'; }
}
const fail = (msg) => { throw new HarnessError(msg); };
const oneLine = (s) => `${s ?? ''}`.replace(/\s+/g, ' ').trim();
const cut = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

export const id = 'claude';
export const label = 'Claude Code';
// What the mod and the chat's prompt may offer for a task on this harness (docs/harnesses.md §2).
export const caps = {
  rename: true, remoteControl: true, cloud: true, approvals: false, open: true,
  sendWhileWorking: 'refuse', question: 'job', copies: true,
};

// ---------- Claude Code's own records ----------

export const readJson = (file) => {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
};
// A record another process may be writing as we read it (Claude Code rewrites ~/.claude/sessions/<pid>.json in
// place): a read that finds it half written is tried once more before it counts as unreadable.
const readRecord = (file) => readJson(file) ?? (existsSync(file) ? readJson(file) : null);
const countLines = (file) => {
  try { return readFileSync(file, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; }
};

export function jobState(home, job) {
  if (!job || !/^[A-Za-z0-9_-]{1,64}$/.test(job)) return null;
  return readJson(join(home, '.claude', 'jobs', job, 'state.json'));
}

// Background jobs by session id. `work` counts the job's timeline entries: Claude Code adds them only while the
// session works, so the same count means no new work.
export function readJobs(home) {
  const dir = join(home, '.claude', 'jobs');
  const out = new Map();
  let names = [];
  try { names = readdirSync(dir); } catch { return out; }
  for (const job of names) {
    const s = readJson(join(dir, job, 'state.json'));
    if (!s?.sessionId) continue; // not a job folder, or its state isn't written yet
    out.set(s.sessionId, {
      job, state: s.state, detail: s.detail ?? '', needs: s.needs ?? null, cwd: s.cwd ?? null, name: s.name ?? '',
      nameSource: s.nameSource ?? null, inFlight: Number(s.inFlight?.tasks) || 0, result: s.output?.result ?? null,
      updatedAt: s.updatedAt ?? null, transcript: s.linkScanPath ?? null, bridge: s.bridgeSessionId ?? null, work: countLines(join(dir, job, 'timeline.jsonl')),
    });
  }
  return out;
}

export const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
};

// When each of these processes started (ms), by pid, from one `ps` (in UTC, as Claude Code writes procStart). A pid
// that isn't running is left out; null when ps can't say at all.
// On macOS `ps` takes a tenth of a second, and a process that keeps running (the web app, `worker serve`) lists often:
// what ps said of a pid is kept for STARTS_MS, and only pids not asked about since are asked. A pid given to another
// process within that time is found out at the next asking.
export const STARTS_MS = 30_000;
const started = new Map(); // pid → { at, start }
export function procStarts(pids, { run = spawnSync, now = Date.now() } = {}) {
  if (!pids.length) return new Map();
  const ask = pids.filter((p) => !(now - (started.get(p)?.at ?? -Infinity) < STARTS_MS));
  if (ask.length) {
    const r = run('ps', ['-o', 'pid=,lstart=', '-p', ask.join(',')], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' }, timeout: 5000 });
    if (r.error || typeof r.stdout !== 'string') return null;
    for (const p of ask) started.delete(p); // one not running now isn't kept: it is asked about again
    for (const line of r.stdout.split('\n')) {
      const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
      const at = m ? Date.parse(`${m[2]} UTC`) : NaN;
      if (Number.isFinite(at)) started.set(Number(m[1]), { at: now, start: at });
    }
    for (const [p, s] of started) if (!(now - s.at < STARTS_MS)) started.delete(p);
  }
  const out = new Map();
  for (const p of pids) { const s = started.get(p)?.start; if (s != null) out.set(p, s); }
  return out;
}

// Claude Code's record says when its process started (procStart, as ctime in UTC). A process that ended without
// taking its record away (killed, or lost with the daemon that would have cleaned up after it) leaves a record whose
// pid the system may give to any later process: days after a sleep or a network loss, that pid is "alive" again. A
// record whose process started at another time than it says is a dead one's (issue #65).
const START_SLACK_MS = 2000;
const ticksOf = (s) => (typeof s?.procStart === 'string' && /^\d+$/.test(s.procStart) ? s.procStart : null);
// A process's start in clock ticks, as Linux keeps it: field 22 of /proc/<pid>/stat, counted after the name, which
// may hold spaces. Null where there is no /proc.
export function procTicks(pid, proc = '/proc') {
  try {
    const stat = readFileSync(join(proc, `${pid}`, 'stat'), 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null;
  } catch { return null; }
}
export const recordStart = (s) => {
  // On Linux procStart is clock ticks since boot (digits alone), which Date.parse would read as some date.
  const at = typeof s?.procStart === 'string' && !ticksOf(s) ? Date.parse(`${s.procStart} UTC`) : NaN;
  return Number.isFinite(at) ? at : null;
};

// The records of running Claude Code processes (~/.claude/sessions/<pid>.json): those whose pid is alive, and, when
// the record and ps both say when it started, is still the process that wrote it. Each record has `verified` (its
// start time matched) and `touchedAt` (when the file was last written).
function liveRecords(home, starts = procStarts, ticks = procTicks) {
  const dir = join(home, '.claude', 'sessions');
  let files = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return []; }
  const recs = [];
  for (const f of files) {
    const file = join(dir, f);
    const s = readRecord(file);
    if (!s?.sessionId || !Number.isInteger(s.pid) || !alive(s.pid)) continue;
    let touchedAt = null;
    try { touchedAt = statSync(file).mtimeMs; } catch { /* gone */ }
    const mine = ticksOf(s);
    const now = mine ? ticks(s.pid) : null;
    if (now != null && now !== mine) continue; // its pid is someone else's now
    recs.push({ s, touchedAt, said: recordStart(s), ticked: now != null });
  }
  const want = recs.filter((r) => r.said != null).map((r) => r.s.pid);
  const known = want.length ? starts([...new Set(want)]) : new Map();
  const out = [];
  for (const r of recs) {
    const real = r.said != null && known ? known.get(r.s.pid) : undefined;
    if (r.said != null && known && real === undefined) continue; // gone since the look
    if (real != null && Math.abs(real - r.said) > START_SLACK_MS) continue; // its pid is someone else's now
    out.push({ ...r.s, verified: r.ticked || real != null, touchedAt: r.touchedAt });
  }
  return out;
}

// Each running Claude Code process's own record (~/.claude/sessions/<pid>.json), by session id: its status
// (busy, idle, waiting on a dialog), what it waits for, its name. Records of processes that ended are skipped, and
// so are those whose pid another process has taken since.
export function readLive(home, { starts = procStarts, ticks = procTicks } = {}) {
  const out = new Map();
  for (const s of liveRecords(home, starts, ticks)) {
    // Another process can hold the same session (someone has it open in a terminal): the job's own process wins.
    if (out.get(s.sessionId)?.job && !s.jobId) continue;
    out.set(s.sessionId, { pid: s.pid, socket: typeof s.messagingSocketPath === 'string' ? s.messagingSocketPath : null, status: s.status ?? null, waitingFor: s.waitingFor ?? null, name: s.name ?? '', nameSource: s.nameSource ?? null, job: s.jobId ?? null, cwd: s.cwd ?? null, bridge: s.bridgeSessionId ?? null, version: s.version ?? null, kind: s.kind ?? null, startedAt: Number.isFinite(s.startedAt) ? s.startedAt : null, verified: s.verified, touchedAt: s.touchedAt });
  }
  return out;
}

// Whether a session's last turn has ended, from the end of its transcript: Claude Code writes a "turn_duration" line
// when a turn ends, after the turn's last message. true when that line comes after the last message, false when a
// message does (a prompt, a tool call or its result: a turn is under way), null when the transcript can't say.
// Subagents' messages (isSidechain) are not the session's own turn.
export const TURN_TAIL = 256 * 1024;
export const turnEnded = (file) => turnEnd(file).ended;

// turnEnded, with when: { ended, at } (`at` is the turn_duration line's time when the turn has ended), and the
// transcript's last write (`touchedAt`, ms). { ended: null } when there's no transcript to read.
export function turnEnd(file) {
  const none = { ended: null, at: null, touchedAt: null };
  if (!file) return none;
  let text;
  let touchedAt = null;
  try {
    const fd = openSync(file, 'r');
    try {
      const st = fstatSync(fd);
      touchedAt = st.mtimeMs;
      const len = Math.min(st.size, TURN_TAIL);
      const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, st.size - len);
      text = buf.toString('utf8');
    } finally { closeSync(fd); }
  } catch { return none; }
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    let r;
    try { r = JSON.parse(lines[i]); } catch { continue; } // a line being written, or cut by the tail
    if (!r || r.isSidechain) continue;
    if (r.type === 'system' && r.subtype === 'turn_duration') return { ended: true, at: r.timestamp ?? null, touchedAt };
    if (r.type === 'user' || r.type === 'assistant') return { ended: false, at: null, touchedAt };
  }
  return { ...none, touchedAt };
}

// The last message another session sent this one with Claude Code's own messaging (SendMessage), from the session
// named `name`, after `sinceMs`: { at, text }, or null. Read from the transcript's tail: such a message is recorded
// with `origin.kind: "peer"` and its sender's name, as a line of its own or, taken in mid-turn, as an attachment.
const PEER_TAIL = 1024 * 1024;
export function peerAsked(file, name, sinceMs = 0) {
  if (!file) return null;
  let text;
  try {
    const st = statSync(file);
    if (st.mtimeMs <= sinceMs) return null;
    const tail = Math.min(st.size, PEER_TAIL);
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(tail);
      readSync(fd, buf, 0, tail, st.size - tail);
      text = buf.toString('utf8');
    } finally { closeSync(fd); }
  } catch { return null; }
  let hit = null;
  for (const line of text.split('\n')) {
    if (!line.includes('"kind":"peer"')) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    if (!r || r.isSidechain) continue;
    const o = r.origin?.kind === 'peer' ? r.origin : r.attachment?.origin?.kind === 'peer' ? r.attachment.origin : null;
    const at = Date.parse(r.timestamp ?? r.attachment?.timestamp ?? '');
    if (!o || o.name !== name || !Number.isFinite(at) || at <= sinceMs) continue;
    hit = { at: new Date(at).toISOString(), text: typeof o.body === 'string' ? o.body : '' };
  }
  return hit;
}

// Whether the session itself sent a message, after `sinceMs`, to one of `to` (a session's name, or its inbox
// address as a reply is addressed: "uds:<socket>"), with Claude Code's own messaging, and it was taken.
export function toldPeer(file, to, sinceMs = 0) {
  if (!file || !to.length) return false;
  let text;
  try {
    const st = statSync(file);
    if (st.mtimeMs <= sinceMs) return false;
    const tail = Math.min(st.size, PEER_TAIL);
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(tail);
      readSync(fd, buf, 0, tail, st.size - tail);
      text = buf.toString('utf8');
    } finally { closeSync(fd); }
  } catch { return false; }
  // Only its closing word counts: a message it sent and then worked on after ("on it") tells the chat nothing of
  // how the turn ended.
  const sent = new Set();
  let told = false;
  for (const line of text.split('\n')) {
    if (!line.includes('tool_use') && !line.includes('tool_result')) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    if (!r || r.isSidechain || !Array.isArray(r.message?.content)) continue;
    const at = Date.parse(r.timestamp ?? '');
    for (const b of r.message.content) {
      if (b?.type === 'tool_use') {
        if (b.name === 'SendMessage' && Number.isFinite(at) && at > sinceMs && to.includes(`${b.input?.to ?? ''}`.replace(/ \[[0-9a-f]+\]$/, ''))) sent.add(b.id);
        else told = false;
      }
      if (b?.type === 'tool_result' && sent.has(b.tool_use_id) && !b.is_error && r.toolUseResult?.success !== false) told = true;
    }
  }
  return told;
}

// When the session's latest turn that started after `sinceMs` started (an ISO time), or null: a resolved task comes
// back to the panel's active list when one did. A turn starts with a prompt (typed in its view, sent, a `!` command)
// or with the first line after a turn's end (a background task's notification, a peer's message). A meta line in
// the middle of a turn (an image it read) starts none. A transcript only touched since (a rename) gives null. The
// tail is read first; a turn's start older than the tail is looked for in the whole file.
export function turnStartedSince(file, sinceMs) {
  if (!file || !Number.isFinite(sinceMs)) return null;
  let size;
  try {
    const st = statSync(file);
    if (st.mtimeMs <= sinceMs) return null;
    size = st.size;
  } catch { return null; }
  const scan = (text, whole) => {
    let ended = whole; // the file's first line starts a turn
    let hit = null;
    let oldest = null;
    for (const line of text.split('\n')) {
      let r;
      try { r = JSON.parse(line); } catch { continue; }
      if (!r || r.isSidechain) continue;
      if (r.type === 'system' && r.subtype === 'turn_duration') { ended = true; continue; }
      if (r.type !== 'user' && r.type !== 'assistant') continue;
      const at = Date.parse(r.timestamp ?? '');
      if (oldest == null && Number.isFinite(at)) oldest = at;
      const c = r.message?.content;
      const toolResult = Array.isArray(c) && c.some((b) => b?.type === 'tool_result');
      const starts = ended || (r.type === 'user' && !toolResult && !r.isMeta);
      ended = false;
      if (starts && Number.isFinite(at) && at > sinceMs) hit = r.timestamp;
    }
    return { hit, oldest };
  };
  try {
    const tail = Math.min(size, TURN_TAIL);
    const fd = openSync(file, 'r');
    let text;
    try {
      const buf = Buffer.alloc(tail);
      readSync(fd, buf, 0, tail, size - tail);
      text = buf.toString('utf8');
    } finally { closeSync(fd); }
    const first = scan(text, tail === size);
    if (first.hit || tail === size || (first.oldest != null && first.oldest <= sinceMs)) return first.hit;
    return scan(readFileSync(file, 'utf8'), true).hit;
  } catch { return null; }
}

// What a session that ended its turn while background work it started still runs is doing, in a word for the user.
const backgroundDoing = (n) => (n > 1 ? `Its turn is over, but ${n} background tasks it started are still running` : 'Its turn is over, but a background task it started is still running');
const COMMAND_DOING = 'Its turn is over, but a background command it started is still running';

// How long a session Claude Code still calls working may go without a live process before it counts as stopped
// (`graceMs`: Claude Code's daemon starts a killed worker again within seconds, and a session starting has its job
// record a moment before its process record), and how long one whose process can't be checked (its record gives no
// start time to match) may stay busy without a word in its transcript or records (`staleMs`: a turn under way writes
// far more often; a foreground command times out long before).
export const DEAD = { graceMs: 90_000, staleMs: 6 * 3600_000 };

// A session's state from what Claude Code says about it: working, waiting_on_job (its turn is over, but a background
// task or command it started still runs), waiting_on_user (a dialog in the session needs the user), blocked (it ended
// its turn asking for something), failed or done. Claude Code calls a session busy while a background subagent it
// started runs, its own turn over or not: `turnOver` (turnEnded, from its transcript) tells the two apart.
// Beside state and doing:
// - background: what still runs after its turn, when something does ('command', or how many tasks), and ended_at,
//   when its turn ended. Such a session is idle (waiting_on_job), or still asking (blocked) when its turn ended on a
//   question.
// - stale: true when Claude Code's records still said working, but no process of the session runs any more (issue
//   #65); `since` is its last sign of life. The state is what its transcript says the turn came to.
// `turnAt` is when its turn ended (turnEnd), `quietMs` how long its records and transcript have been still.
export function stateOf({ live = null, job = null, turnOver = null, turnAt = null, quietMs = null, since = null } = {}) {
  const status = live?.status ?? null;
  // A turn that ended asking for something still asks while background work it started runs: it waits on the user
  // (and counts for the waiting-on-you mark), and the work goes on.
  const idleWith = (background, doing) => {
    const endedAt = turnAt ?? job?.updatedAt ?? null;
    return job?.state === 'blocked'
      ? { state: 'blocked', doing: job.needs || job.detail || 'Blocked', background, ended_at: endedAt }
      : { state: 'waiting_on_job', doing, background, ended_at: endedAt };
  };
  if (status === 'waiting') return { state: 'waiting_on_user', doing: `Waiting on you: ${live.waitingFor || 'a prompt'}` };
  if (status === 'busy') {
    if (turnOver === true && job?.inFlight > 0) return idleWith(job.inFlight, backgroundDoing(job.inFlight));
    return { state: 'working', doing: job?.detail || 'Working' };
  }
  if (status === 'shell') return idleWith('command', COMMAND_DOING);
  if (live && status && status !== 'idle') return { state: 'working', doing: job?.detail || `Claude Code says "${status}"` };
  if (job) {
    if (job.state === 'working') {
      if (live) return job.inFlight > 0 ? idleWith(job.inFlight, backgroundDoing(job.inFlight)) : { state: 'working', doing: job.detail || 'Working' };
      // No process runs it, yet Claude Code's record says working: its process died mid-turn (a sleep, a network
      // loss, a kill) and nothing wrote that down. After a moment to come back, its transcript says what the turn
      // came to: one that ended is done, one cut off failed.
      if (quietMs == null || quietMs < DEAD.graceMs) return { state: 'working', doing: job.detail || 'Working' };
      const at = since ?? job.updatedAt ?? null;
      if (turnOver === true) return { state: 'done', doing: 'Its turn ended, and its process has stopped since', stale: true, since: at };
      return { state: 'failed', doing: 'Its process stopped in the middle of a turn', stale: true, since: at };
    }
    if (job.state === 'blocked') return { state: 'blocked', doing: job.needs || job.detail || 'Blocked' };
    if (job.state === 'failed') return { state: 'failed', doing: job.detail || 'Failed' };
    if (job.state === 'stopped') return { state: 'done', doing: 'Stopped' };
    if (job.state === 'done') return { state: 'done', doing: job.detail || 'Done' };
    return { state: live ? 'working' : 'done', doing: job.detail || job.state || '' };
  }
  return { state: 'done', doing: live ? 'Its turn ended' : 'Ended' };
}

const isoMs = (iso) => { const t = Date.parse(iso ?? ''); return Number.isFinite(t) ? t : 0; };

// stateOf for a session, reading its transcript's end only when it has to: when it is idle while background work it
// started runs (Claude Code calls it busy, or says shell), and when its records say working with no process to show
// for it (or with one that can't be shown to be its own, busy and still for DEAD.staleMs).
export function sessionState(home, sid, { live = null, job = null, now = Date.now() } = {}) {
  const status = live?.status ?? null;
  const background = (status === 'busy' && job?.inFlight > 0) || status === 'shell';
  const dead = job?.state === 'working' && (!live || (live.verified === false && status === 'busy' && !(job.inFlight > 0)));
  if (!sid || (!background && !dead)) return stateOf({ live, job });
  const turn = turnEnd(job?.transcript && existsSync(job.transcript) ? job.transcript : findTranscript(home, sid));
  if (!dead) return stateOf({ live, job, turnOver: turn.ended, turnAt: turn.ended ? turn.at : null });
  let jobAt = isoMs(job.updatedAt);
  try { jobAt = Math.max(jobAt, statSync(join(home, '.claude', 'jobs', job.job, 'state.json')).mtimeMs); } catch { /* none */ }
  const last = Math.max(jobAt, turn.touchedAt ?? 0, live?.touchedAt ?? 0);
  const quietMs = last ? now - last : Infinity;
  // A process that can't be shown to be the session's own, busy without a word for hours, is taken for a dead one's.
  if (live && !(turn.ended === false && quietMs > DEAD.staleMs)) return stateOf({ live, job });
  return stateOf({ job, turnOver: turn.ended, quietMs, since: last ? new Date(last).toISOString() : null });
}

// Where each session's transcript was found, for the next look: a file stays where Claude Code first wrote it.
const foundAt = new Map(); // `${home}\n${id}` → file
export function findTranscript(home, id) {
  const root = join(home, '.claude', 'projects');
  if (!/^[0-9a-f-]{8,64}$/i.test(id)) return null;
  const had = foundAt.get(`${home}\n${id}`);
  if (had && existsSync(had)) return had;
  if (!existsSync(root)) return null;
  for (const dir of readdirSync(root)) {
    const file = join(root, dir, `${id}.jsonl`);
    if (existsSync(file)) { foundAt.set(`${home}\n${id}`, file); return file; }
  }
  return null;
}

// The session a session became when the person ran /clear in it: Claude Code starts a new one in the same process,
// and the new one's transcript opens by naming the one it came from ({"type":"derived-from", … "via":"clear"}).
// Answers the newest such session's id (following one /clear after another), or null when it was never cleared.
export function clearedTo(home, id) {
  let now = id;
  for (let hops = 0; hops < 50; hops++) {
    const file = findTranscript(home, now);
    if (!file) break;
    let born = 0;
    try { born = statSync(file).birthtimeMs; } catch { break; }
    let next = null;
    for (const name of readdirSync(dirname(file))) {
      if (!name.endsWith('.jsonl') || name === `${now}.jsonl`) continue;
      const other = join(dirname(file), name);
      let st;
      try { st = statSync(other); } catch { continue; }
      if (st.mtimeMs < born) continue;
      let head = '';
      try { const fd = openSync(other, 'r'); try { const buf = Buffer.alloc(Math.min(st.size, 16_384)); readSync(fd, buf, 0, buf.length, 0); head = buf.toString('utf8'); } finally { closeSync(fd); } } catch { continue; }
      const line = head.split('\n').find((l) => l.startsWith('{"type":"derived-from"'));
      if (!line) continue;
      let from = null;
      try { from = JSON.parse(line); } catch { continue; }
      if (!(from.sessions ?? []).some((s) => s?.id === now && s.via === 'clear')) continue;
      if (!next || st.birthtimeMs > next.at) next = { id: name.slice(0, -6), at: st.birthtimeMs };
    }
    if (!next) break;
    now = next.id;
  }
  return now === id ? null : now;
}

const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '');
export const THREAD = { keep: 40, textChars: 1500 };

// { title, first_prompt, cwd, thread, last }. The thread is oldest first: { who: 'user', at, text },
// { who: 'agent', at, text } and { who: 'tools', calls } for a run of tool calls; each message is cut to
// THREAD.textChars except `last`, the session's last agent message, kept whole.
export function parseTranscript(text) {
  const st = { title: '', aiTitle: '', firstPrompt: '', cwd: null, thread: [], last: null };
  for (const line of text.split('\n')) {
    if (!line) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; } // a line being written
    if (r.type === 'custom-title' && r.customTitle) st.title = r.customTitle;
    if (r.type === 'agent-name' && r.agentName) st.title = r.agentName;
    if (r.type === 'ai-title' && r.aiTitle) st.aiTitle = r.aiTitle;
    if (r.type !== 'user' && r.type !== 'assistant') continue;
    if (r.isSidechain) continue;
    if (!st.cwd && r.cwd) st.cwd = r.cwd;
    const at = r.timestamp || null;
    const content = r.message?.content;
    if (r.type === 'user') {
      const kind = r.origin?.kind;
      if (r.isMeta || r.isCompactSummary || r.isVisibleInTranscriptOnly || (kind && kind !== 'human')) continue;
      if (Array.isArray(content) && content.some((b) => b?.type === 'tool_result')) continue;
      const said = textOf(content).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
      if (!said || (!kind && said.startsWith('<'))) continue;
      if (!st.firstPrompt) st.firstPrompt = said;
      st.thread.push({ who: 'user', at, text: said.slice(0, THREAD.textChars) });
      continue;
    }
    for (const b of Array.isArray(content) ? content : []) {
      if (b?.type === 'text' && b.text?.trim()) {
        st.last = { at, text: b.text.trim() };
        st.thread.push({ who: 'agent', at, text: st.last.text.slice(0, THREAD.textChars) });
      } else if (b?.type === 'tool_use') {
        const prev = st.thread[st.thread.length - 1];
        if (prev?.who === 'tools') prev.calls++; else st.thread.push({ who: 'tools', at, calls: 1 });
      }
    }
  }
  const thread = st.thread.length <= THREAD.keep ? st.thread : st.thread.slice(-THREAD.keep);
  return { title: st.title || st.aiTitle || '', first_prompt: st.firstPrompt || null, cwd: st.cwd, thread, last: st.last };
}

export function readTranscript(home, id, file = null) {
  const path = file && existsSync(file) ? file : findTranscript(home, id);
  if (!path) return null;
  try { return parseTranscript(readFileSync(path, 'utf8')); } catch { return null; }
}

// What a look found in a transcript, kept for the next look in a process that keeps running (the web app, `worker
// serve`): how far the file was read and what `fold` made of it. A transcript only grows, so the next look reads
// only the lines added since; one that shrank, or whose first bytes changed, was written again and is read whole. A
// last line still being written is looked at but not kept. `fold(was, text)` folds lines into what was found.
const HEAD = 256;
const folds = new Map(); // `${kind}\n${file}` → { size, mtimeMs, head, kept, val, answer }
export function foldTranscript(file, kind, fold, empty) {
  const key = `${kind}\n${file}`;
  let st;
  try { st = statSync(file); } catch { folds.delete(key); return empty; }
  const had = folds.get(key);
  if (had && had.size === st.size && had.mtimeMs === st.mtimeMs) return had.answer;
  let fd;
  try {
    fd = openSync(file, 'r');
    const read = (from, to) => { const buf = Buffer.alloc(Math.max(0, to - from)); let n = 0; while (n < buf.length) { const got = readSync(fd, buf, n, buf.length - n, from + n); if (!got) break; n += got; } return buf.subarray(0, n); };
    const head = read(0, Math.min(HEAD, st.size)).toString('latin1');
    const grown = Boolean(had) && st.size > had.size && head.startsWith(had.head);
    const from = grown ? had.kept : 0;
    const bytes = read(from, st.size);
    const cut = bytes.lastIndexOf(0x0a) + 1;
    const val = fold(grown ? had.val : empty, bytes.subarray(0, cut).toString('utf8'));
    // A line not ended yet is looked at for this answer only: it is read again, whole, next time.
    const rest = bytes.subarray(cut).toString('utf8');
    const answer = rest.trim() ? fold(val, rest) : val;
    folds.set(key, { size: st.size, mtimeMs: st.mtimeMs, head, kept: from + cut, val, answer });
    return answer;
  } catch { return empty; } finally { if (fd !== undefined) closeSync(fd); }
}

// The last of each kind of line that names a session, as transcriptTitle reads them.
const TITLES = [['custom-title', 'customTitle'], ['agent-name', 'agentName'], ['ai-title', 'aiTitle']];
const foldTitles = (was, text) => {
  if (!TITLES.some(([type]) => text.includes(`"type":"${type}"`))) return was;
  const out = { ...was };
  for (const line of text.split('\n')) {
    for (const [type, field] of TITLES) {
      if (!line.includes(`"type":"${type}"`)) continue;
      try { const name = JSON.parse(line)[field]; if (typeof name === 'string' && name.trim()) out[type] = name.trim(); } catch { /* a line being written */ }
    }
  }
  return out;
};

// A session's current name from its transcript: the last rename, else the title Claude Code gave it. Only those
// lines are parsed. '' when there's none yet.
export function transcriptTitle(home, id) {
  const file = findTranscript(home, id);
  if (!file) return '';
  const t = foldTranscript(file, 'title', foldTitles, {});
  return TITLES.map(([type]) => t[type]).find(Boolean) ?? '';
}

// ---------- Remote Control ----------

// Remote Control: when it is on (CHANNELS_REMOTE_CONTROL, which install.mjs writes into the installed command), the
// chat and every task `start` makes also show at claude.ai/code and in the Claude app. Only the flags this command
// passes turn it on; the user's own Claude Code settings are never touched.
export const remoteOn = (env = process.env) => /^(1|on|yes|true)$/i.test(`${env.CHANNELS_REMOTE_CONTROL ?? ''}`.trim());

// A Remote Control session id (cse_… in a job record and the transcript, session_… in a live record) as its
// claude.ai/code link, or null.
export function remoteLink(bridge) {
  const m = /^(?:cse|session)_([A-Za-z0-9]{8,64})$/.exec(`${bridge ?? ''}`.trim());
  return m ? `https://claude.ai/code/session_${m[1]}` : null;
}

// The last Remote Control session id a transcript records ("bridge-session" lines), or null.
export function transcriptBridge(text) {
  const mark = '"type":"bridge-session"';
  let at = `${text ?? ''}`.lastIndexOf(mark);
  while (at !== -1) {
    const start = text.lastIndexOf('\n', at) + 1;
    const end = text.indexOf('\n', at);
    try {
      const id = JSON.parse(text.slice(start, end === -1 ? undefined : end)).bridgeSessionId;
      if (remoteLink(id)) return id;
    } catch { /* a line being written */ }
    at = start > 0 ? text.lastIndexOf(mark, start - 1) : -1;
  }
  return null;
}

// A session's claude.ai/code link, when it has had Remote Control: from its job's record (kept after the process
// exits), else its running process's record, else its transcript (which `transcript: false` skips, as list does for
// a session that has a job). It stays the same across `send` and a chat's restart; a copy gets a link of its own.
export function remoteUrl(home, { sessionId = null, job = null, live = null, transcript = true, file = null } = {}) {
  const fromJob = remoteLink(job?.bridge ?? job?.bridgeSessionId);
  if (fromJob) return fromJob;
  const fromLive = remoteLink(live?.bridge ?? live?.bridgeSessionId);
  if (fromLive) return fromLive;
  if (!transcript || !sessionId) return null;
  const path = file && existsSync(file) ? file : findTranscript(home, sessionId);
  if (!path) return null;
  return remoteLink(foldTranscript(path, 'bridge', (was, text) => transcriptBridge(text) ?? was, null));
}

// ---------- running claude ----------

// Variables a Claude Code session sets for the programs it runs. A task started from the chat's Bash would inherit
// them and run as that session's child (no transcript of its own), so they are taken out. Settings such as
// CLAUDE_CONFIG_DIR or a provider's CLAUDE_CODE_USE_* stay.
const SESSION_ENV = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_BRIDGE_SESSION_ID', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_JOB_DIR', 'CLAUDE_PID', 'CLAUDE_EFFORT'];
export function cleanEnv(env = process.env) {
  const out = { ...env };
  for (const k of SESSION_ENV) delete out[k];
  return out;
}

export async function listAgents(deps) {
  const r = await deps.run(deps.claude, ['agents', '--json', '--all'], { cwd: deps.home, timeout: 30_000 });
  if (r.code !== 0) return [];
  try { const all = JSON.parse(r.out); return Array.isArray(all) ? all : []; } catch { return []; }
}

function onPath(cmd) {
  if (cmd.includes('/')) return existsSync(cmd) ? cmd : null;
  for (const d of `${process.env.PATH ?? ''}`.split(':')) if (d && existsSync(join(d, cmd))) return join(d, cmd);
  return null;
}

// The Claude Code version a new claude would run. The native installer's `claude` links into versions/<version>, which
// says it without running anything; otherwise `claude --version`, remembered for that binary (path, size, mtime).
export async function installedClaude({ dir, deps }) {
  const path = onPath(deps.claude);
  if (!path) return null;
  const target = (() => { try { return realpathSync(path); } catch { return path; } })();
  const named = /^(\d+\.\d+\.\d+[^/]*)$/.exec(target.split('/').pop());
  if (named) return named[1];
  let st;
  try { st = statSync(target); } catch { return null; }
  const key = `${target}:${st.size}:${st.mtimeMs}`;
  const file = join(dir, 'claude-version.json');
  const was = readJson(file);
  if (was?.key === key) return was.version;
  const r = await deps.run(deps.claude, ['--version'], { cwd: deps.home, env: cleanEnv(), timeout: 20_000 });
  const version = (/(\d+\.\d+\.\d+)/.exec(r.out) || [])[1] ?? null;
  if (version) {
    try {
      mkdirSync(dir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ key, version })}\n`);
      renameSync(tmp, file);
    } catch { /* not remembered */ }
  }
  return version;
}

// ---------- the harness interface ----------

// Whether Claude Code is here, and its version: { version } or null.
export async function installed({ dir, deps }) {
  const version = await installedClaude({ dir, deps });
  return version ? { version } : null;
}

// A background session for a task: `claude --bg` in `cwd`. The brief is its first message, and all it gets. With
// Remote Control on, the task also shows at claude.ai/code under its name. `send` passes no flags: Claude Code resumes
// a background session with the options it started with, this one included. Answers { session_id, job }.
export function checkStart({ mode = null, launch = null } = {}) {
  if (mode != null && mode !== '' && !/^[A-Za-z]{1,32}$/.test(mode)) fail('--permission-mode is one of Claude Code\'s permission modes, such as "auto" or "default".');
  for (const a of launch?.args ?? []) {
    const flag = `${a}`.split('=')[0];
    if (RESERVED_ARGS.has(flag)) fail(`--claude-arg ${a}: channels sets ${flag} itself${RESERVED_HINT[flag] ? ` (${RESERVED_HINT[flag]})` : ''}.`);
  }
}
// The claude flags a task can't be given with --claude-arg: the ones channels sets itself, or that would make it
// something other than a task (a print run, another session). The hint names what to use instead.
const RESERVED_ARGS = new Set(['--', '--bg', '--background', '--resume', '-r', '--continue', '-c', '--session-id', '--fork-session', '-n', '--name', '-p', '--print',
  '--model', '--permission-mode', '--settings', '--remote-control', '--channels', '--dangerously-load-development-channels', '--mcp-config', '--append-system-prompt']);
const RESERVED_HINT = { '--model': 'use --model', '--permission-mode': 'use --permission-mode', '--settings': 'use --settings or --env', '-n': 'use --name', '--name': 'use --name' };

// What a task was started with beyond its brief, as the store keeps it (`launch` on the task) and every resume, copy
// and refresh starts it with again: { mode, model, env?, settings?, args? }. `env` and `settings` go into the task's
// --settings, `args` (any other claude flags) on its command line.
export const userSettings = (launch) => {
  const s = launch?.settings && typeof launch.settings === 'object' ? launch.settings : {};
  const env = launch?.env && typeof launch.env === 'object' ? launch.env : {};
  return Object.keys(env).length ? { ...s, env: { ...(s.env ?? {}), ...env } } : s;
};
export const extraArgs = (launch) => (Array.isArray(launch?.args) ? launch.args.map(String) : []);

// Claude Code's Code Mode (https://code.claude.com/docs/en/code-mode): a session whose environment sets this runs in
// it, but only in the foreground and without Remote Control. So a task that asks for it (`--env`, or its --settings'
// env) runs in a hidden terminal (never `claude --bg`, which Code Mode excludes), without --remote-control, on every
// start, resume, refresh and move: the docs say such a session resumes only with Code Mode on.
export const CODE_MODE_ENV = 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE';
export const codeMode = (launch) => {
  const v = userSettings(launch).env?.[CODE_MODE_ENV];
  return v != null && !/^(|0|false|no|off)$/i.test(`${v}`.trim());
};
// Why a task runs without Remote Control though it is on for channels here: 'code-mode', 'asked' (`channels start
// --no-remote-control`, kept as launch.remote false), or null when it has it as the machine does.
export const remoteOffWhy = (launch) => (codeMode(launch) ? 'code-mode' : launch?.remote === false ? 'asked' : null);
// Whether this task starts with --remote-control: on for channels here, and not turned off for the task.
export const remoteFor = (launch) => remoteOn() && !remoteOffWhy(launch);
// The same in words, for `channels start` and `channels read`. null when there's nothing to say.
export function remoteOffWords(launch) {
  const why = remoteOffWhy(launch);
  if (why === 'asked') return 'Not on claude.ai: it was started with --no-remote-control. Messages, approvals and notices still go through its channel.';
  return null;
}

// Settings the user gave (`user`) merged under channels' own (`ours`): every key of ours wins (the output style, the
// prompt hook, the feed's plugin), and `env`, `hooks` and `enabledPlugins` are merged one level down, ours winning.
export function mergeSettings(user, ours) {
  const u = user && typeof user === 'object' ? user : {};
  const out = { ...u, ...ours };
  for (const k of ['env', 'hooks', 'enabledPlugins']) if (u[k] && typeof u[k] === 'object' && ours?.[k]) out[k] = { ...u[k], ...ours[k] };
  return out;
}

// Flags with `extra` settings merged into their --settings (or added as one), over the user's settings (`user`),
// ending with `--` when there are any, so a brief that starts with "-" isn't read as an option.
export function withSettings(flags, extra, user = null) {
  const out = [...flags];
  const has = user && Object.keys(user).length;
  if (extra || has) {
    const at = out.indexOf('--settings');
    const merged = (base) => (has ? mergeSettings(user, { ...base, ...(extra ?? {}) }) : { ...base, ...(extra ?? {}) });
    if (at < 0) out.push('--settings', JSON.stringify(merged({})));
    else out[at + 1] = JSON.stringify(merged(JSON.parse(out[at + 1])));
  }
  return out.length ? [...out, '--'] : [];
}
// Claude Code's built-in Proactive output style, for channel tasks only (through their --settings, never the user's
// settings files): a task works from its brief without stopping to ask, as the chat that started it expects.
export const TASK_STYLE = 'Proactive';
// The --settings every Claude Code task starts with: its output style, and the PermissionRequest hook (bin/prompts.mjs).
export const taskSettings = (deps) => ({ outputStyle: TASK_STYLE, ...(promptSettings(deps.bin) ?? {}) });
// A task takes what another session sends it (bin/relay.mjs), unless the settings it was started with say otherwise.
export const withNative = (user) => ({ ...NATIVE_SETTINGS, ...(user ?? {}) });
export async function start({ deps, cwd, brief, name, model = null, mode = null, launch: given = null }) {
  checkStart({ mode, launch: given });
  const launch = launchRecord({ mode, model, given });
  // A background session, for a computer the session host can't run on (bin/hosted.mjs runs the rest). Where its
  // managed settings approve the channel-messages plugin, that is the task's channel, so messages reach it as one-line
  // events; and a PermissionRequest hook (bin/prompts.mjs), so its questions and permission prompts can be answered
  // from the channel's chat. Claude Code keeps a background session's flags for every resume.
  const feed = feedFlags(deps.home, deps.feedApproved ? { approved: deps.feedApproved() } : {});
  if (codeMode(launch)) fail(`Code Mode can't run as a background session: start it without ${CODE_MODE_ENV}.`);
  const flags = withSettings(feed, taskSettings(deps), withNative(userSettings(launch)));
  const args = ['--bg', ...(remoteFor(launch) ? ['--remote-control', name] : []), '-n', name, ...(mode ? ['--permission-mode', mode] : []), ...(model ? ['--model', model] : []), ...extraArgs(launch), ...flags, brief];
  const r = await deps.run(deps.claude, args, { cwd, env: cleanEnv(), timeout: 90_000 });
  const said = `${r.out}\n${r.err}`;
  const job = (/backgrounded · (\S+)/.exec(said) || /claude attach (\S+)/.exec(said) || [])[1];
  if (!job) fail(`Claude Code didn't start a session in ${cwd}: ${cut(oneLine(r.err || r.out || 'no output'), 300)}`);
  // The session id is written a moment after the job starts.
  let sessionId = null;
  for (let k = 0; k < 30 && !sessionId; k++) {
    sessionId = jobState(deps.home, job)?.sessionId ?? null;
    if (!sessionId) await deps.sleep(300);
  }
  return { session_id: sessionId, job, launch };
}

// The launch record a start keeps: the mode and model, and what else was given, only when it was.
function launchRecord({ mode, model, given }) {
  const env = given?.env && Object.keys(given.env).length ? given.env : null;
  const settings = given?.settings && Object.keys(given.settings).length ? given.settings : null;
  const args = given?.args?.length ? given.args.map(String) : null;
  const off = given?.remote === false || codeMode(given);
  return { mode: mode ?? null, model: model ?? null, ...(env ? { env } : {}), ...(settings ? { settings } : {}), ...(args ? { args } : {}), ...(off ? { remote: false } : {}) };
}

// The job-like record of a session still in an old terminal (leftover.mjs, termJob), for the looks below.
export const terminalJob = (home, sessionId, live) => termJobOf({ home, sessionId, live, findTranscript, turnEnd, parseTranscript });

// A session the session host runs (bin/host/) has no job, and its transcript doesn't say where a turn ends: the host's
// record of it does. Answers the { live, job } the rest of this module reads for any session.
export function hostedView(home, sid, r) {
  const waiting = r.requests?.[0] ?? null;
  // Not under way: given up, dismissed, or a start that failed or has to wait.
  const queued = !r.failed && !r.off && !r.stalled && (r.queue ?? []).some((i) => i.from !== 'other');
  const status = waiting ? 'waiting' : r.state !== 'idle' || queued ? 'busy' : r.background?.length ? 'shell' : 'idle';
  const live = { sessionId: sid, status, waitingFor: waiting ? waiting.tool : null, pid: r.child?.pid ?? null, kind: 'hosted', name: r.name, nameSource: 'user', cwd: r.spec?.cwd ?? null };
  const file = findTranscript(home, sid);
  // Its last words: only the lines added since the last look are read (foldTranscript).
  const last = file ? foldTranscript(file, 'last', (was, text) => parseTranscript(text).last ?? was, null) : null;
  const over = status === 'idle' || status === 'shell';
  let job = termJob({ sessionId: sid, live: { ...live, status: over ? 'idle' : status }, file, turn: { ended: over, at: r.endedAt ?? null, touchedAt: null }, last });
  if (r.failed) job = { ...job, state: 'failed', detail: r.failed };
  return { live, job };
}
const hostedOf = (home, hosted, sid) => (sid && hosted?.[sid] ? hostedView(home, sid, hosted[sid]) : null);

// One cheap look at every session, for the looks that follow (look, row): the jobs and the running processes.
export function scan({ deps }) {
  const hosted = deps.hosted?.() ?? {};
  const live = readLive(deps.home);
  return { home: deps.home, jobs: readJobs(deps.home), live, names: liveNames(live), hosted };
}

// The name of each running Claude Code process's session. A name Claude Code made up from the folder
// (nameSource "derived") isn't one: it's left out.
export function liveNames(live) {
  const out = new Map();
  for (const [id, s] of live) if (s.name?.trim() && s.nameSource !== 'derived') out.set(id, s.name.trim());
  return out;
}

const sessionIdOf = (home, t) => t.session_id ?? jobState(home, t.job)?.sessionId ?? null;

// The name the store keeps for a task over Claude Code's, or null. A copy Claude Code started in a task's place keeps
// the task's name, unless the copy's job was renamed by someone (Claude Code names a copy from the message it was
// sent). A session with no job that was renamed with rename-task keeps that name: Claude Code has no way to rename it
// from outside (see renameTask in bin/channels.mjs).
export function keptName(t, job) {
  if (t.how === 'copied' && t.name && job?.nameSource !== 'user') return t.name;
  if (t.named === 'user' && t.name && !job) return t.name;
  return null;
}

// What the listener would say about a task right now (a Snap, docs/harnesses.md §2), and the mark that says it was
// said: a finished task is news again only after it did more work (its timeline grew, or its transcript did for a
// session with no job). Fields, in channels' words:
//   sid, st { state, doing }, kind ('done' | 'needs' | null), mark { kind, work }, prompt (a live dialog, not a
//   question), waiting (what a needs waits on), needs, result, detail, at, kept (the store's name over the
//   harness's), agentName (the harness's name), liveWaiting (what a live dialog says it waits for)
export function look(sc, t) {
  const { home, jobs, live } = sc;
  const sid = sessionIdOf(home, t);
  const mine = hostedOf(home, sc.hosted, sid);
  const l = mine ? mine.live : sid ? live.get(sid) ?? null : null;
  const job = mine ? mine.job : sid ? (t.terminal ? terminalJob(home, sid, l) : jobs.get(sid) ?? null) : null;
  const st = sessionState(home, sid, { live: l, job });
  const kind = st.state === 'done' || st.state === 'failed' ? 'done' : st.state === 'waiting_on_user' || st.state === 'blocked' ? 'needs' : null;
  let work = job?.work ?? 0;
  if (!job && sid) { const f = findTranscript(home, sid); try { work = f ? statSync(f).size : 0; } catch { work = 0; } }
  // A turn cut off by its process's death may have died before Claude Code added to its timeline, so the count alone
  // would match the finish told before it: the failure is news by when it was last seen.
  if (st.stale && st.state === 'failed') work = `${work}@${st.since ?? ''}`;
  const prompt = st.state === 'waiting_on_user';
  return {
    harness: id, home, sid, job, live: l, st, kind, mark: { kind, work }, prompt,
    waiting: kind === 'needs' ? (prompt ? (job?.state === 'working' && job.needs) || l?.waitingFor || 'a prompt' : st.doing) : null,
    needs: job?.needs ?? null, result: job?.result ?? null, detail: job?.detail ?? null, at: job?.updatedAt ?? null,
    kept: keptName(t, t.job ? jobState(home, t.job) : null), agentName: job?.name || l?.name || '', liveWaiting: l?.waitingFor ?? null,
    transcript: null, last: null, title: '', lead: t.team?.kind === 'lead',
  };
}

// When a turn of the task's session started after `since` (an ISO time: when it was resolved), or null.
export function startedSince(sc, t, since) {
  const sid = sessionIdOf(sc.home, t);
  if (!sid) return null;
  const job = sc.jobs.get(sid) ?? null;
  const file = job?.transcript && existsSync(job.transcript) ? job.transcript : findTranscript(sc.home, sid);
  return turnStartedSince(file, Date.parse(since ?? ''));
}

// What a team's lead said in the turns that ended since it last only waited for its team, or since a message that
// wasn't a teammate's: usually one report, sometimes a report and a late word after it. Oldest first.
export function leadSaid(home, sid, file = null) {
  const path = file && existsSync(file) ? file : findTranscript(home, sid);
  if (!path) return null;
  let lines;
  try { lines = readFileSync(path, 'utf8').split('\n'); } catch { return null; }
  const said = [];
  for (let i = lines.length - 1; i >= 0 && said.length < 4; i--) {
    if (!lines[i].includes('"type":"assistant"') && !lines[i].includes('"type":"user"')) continue;
    let r;
    try { r = JSON.parse(lines[i]); } catch { continue; }
    if (r.isSidechain) continue;
    const content = r.message?.content;
    if (r.type === 'user') {
      if (r.isMeta || (Array.isArray(content) && content.some((b) => b.type === 'tool_result'))) continue;
      break;
    }
    if (r.type !== 'assistant' || r.message?.stop_reason !== 'end_turn' || !Array.isArray(content)) continue;
    const text = content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    if (!text) continue;
    if (isWaiting(text)) break;
    said.unshift(text);
  }
  return said.length ? said.join('\n\n') : null;
}

// Reads the session's own words for what look saw: its last message and its title. Only done when there is something
// to say, as a transcript can be large. Answers the same snap.
export function withLast(now, lastMark) {
  now.transcript = now.sid ? readTranscript(now.home, now.sid, now.job?.transcript) : null;
  now.last = now.transcript?.last?.text ?? null;
  // A team's lead (bin/teams.mjs): what it said since it last only waited, as its turns can end faster than they
  // are looked at, and a late word after its report must not stand in for the report.
  if (now.lead && now.last && !isWaiting(now.last)) now.last = leadSaid(now.home, now.sid, now.job?.transcript) ?? now.last;
  now.title = now.transcript?.title ?? '';
  now.mark.last = lastMark(now.last);
  return now;
}

// The task's claude.ai link, when it has had Remote Control (Open on claude.ai in the panel).
export const remote = (now) => remoteUrl(now.home, { sessionId: now.sid, job: now.job, live: now.live, file: now.job?.transcript });

// A state as the panel groups tasks: needs (it waits on the user: a dialog, or a turn that ended asking), working (a
// turn under way) or ready (its turn is over: done, failed, or idle while a background command it started runs).
export const standingOf = (st) => (!st ? null : st.state === 'waiting_on_user' || st.state === 'blocked' ? 'needs' : st.state === 'working' ? 'working' : 'ready');

// Where a task stands, for `channels list`: its state reconciled with what runs (sessionState), and the panel's
// grouping of it. A task on another machine, or resolved, isn't looked at (all null).
function standingRow(sc, t, sid, local) {
  const none = { standing: null, state: null, doing: null, ended_at: null, background: null, stale: false, since: null };
  if (t.machine !== local || t.dismissed_at || !sid) return none;
  const mine = hostedOf(sc.home, sc.hosted, sid);
  const l = mine ? mine.live : sc.live.get(sid) ?? null;
  const job = mine ? mine.job : t.terminal ? terminalJob(sc.home, sid, l) : sc.jobs.get(sid) ?? null;
  if (!job && !l) return none; // not a background session, or its records are gone: the store's word stands
  const st = sessionState(sc.home, sid, { live: l, job });
  return { standing: standingOf(st), state: st.state, doing: st.doing ?? null, ended_at: st.ended_at ?? null, background: st.background ?? null, stale: Boolean(st.stale), since: st.since ?? null };
}

// One task as `channels list` shows it, with its current Claude Code name: its job's, else its running process's,
// else its transcript's (not read for a dismissed task), else the name it was filed under. Its claude.ai link too,
// when it has had Remote Control (the transcript is read for one only for a session with no job that isn't
// dismissed), and where it stands (standingRow). Answers { session_id, name, remote_url, standing, state, … }.
export function row(sc, t, { local }) {
  const { home, names, live } = sc;
  const job = t.machine === local ? jobState(home, t.job) : null;
  const sessionId = t.session_id ?? job?.sessionId ?? null;
  const url = t.machine === local ? remoteUrl(home, { sessionId, job, live: sessionId ? live.get(sessionId) : null, transcript: !job && !t.dismissed_at }) : null;
  const where = standingRow(sc, t, sessionId, local);
  const kept = keptName(t, job);
  if (kept) return { session_id: sessionId, name: kept, remote_url: url, ...where };
  let name = job?.name || '';
  if (!name && t.machine === local && sessionId) name = names.get(sessionId) || (t.dismissed_at ? '' : transcriptTitle(home, sessionId));
  return { session_id: sessionId, name: name || t.name || '', remote_url: url, ...where };
}

// A session on this machine, from Claude Code's records: a session id, the start of one (6 or more characters) or a
// job id. A session no process or job holds any more is found by its full id in the transcripts.
export async function find({ deps, id, machine }) {
  const byId = new Map();
  for (const [sessionId, j] of readJobs(deps.home)) byId.set(sessionId, { session_id: sessionId, job: j.job, name: j.name || '', cwd: j.cwd || null });
  for (const a of await listAgents(deps)) {
    if (!a?.sessionId) continue;
    const was = byId.get(a.sessionId) ?? { session_id: a.sessionId, job: null, name: '', cwd: null };
    byId.set(a.sessionId, { ...was, job: was.job ?? (a.kind === 'background' ? a.id ?? null : null), name: was.name || a.name || '', cwd: was.cwd || a.cwd || null });
  }
  // A running session that isn't a background job (a task in a terminal of its own), from its process's record.
  for (const [sessionId, l] of readLive(deps.home)) if (!byId.has(sessionId)) byId.set(sessionId, { session_id: sessionId, job: null, name: l.nameSource === 'derived' ? '' : l.name || '', cwd: l.cwd || null });
  const want = id.toLowerCase();
  const all = [...byId.values()];
  let hits = all.filter((s) => s.session_id.toLowerCase() === want || s.job?.toLowerCase() === want);
  if (!hits.length && want.length >= 6) hits = all.filter((s) => s.session_id.toLowerCase().startsWith(want));
  if (hits.length > 1) fail(`"${id}" matches ${hits.length} sessions; use a full session id: ${hits.slice(0, 5).map((s) => s.session_id).join(', ')}.`);
  if (hits.length === 1) return hits[0];
  const file = findTranscript(deps.home, id);
  if (file) {
    const t = readTranscript(deps.home, id, file);
    return { session_id: id, job: null, name: t?.title || '', cwd: t?.cwd ?? null };
  }
  fail(`No session ${id} on ${machine}.`);
}

// A session found by `find`, with where it stands: { s, job, live, st }.
// `terminal`: the session is a task that runs in a terminal of its own (no job), so its record is made (terminalJob).
export async function facts({ deps, id, machine, terminal = false }) {
  const hosted = deps.hosted?.() ?? {};
  // One the host runs is found in its records: before its first turn it has no transcript yet.
  const ids = Object.keys(hosted).filter((k) => k === id || (id.length >= 6 && k.startsWith(id)));
  if (ids.length === 1) {
    const r = hosted[ids[0]];
    const { live, job } = hostedView(deps.home, ids[0], r);
    return { s: { session_id: ids[0], job: null, name: r.name, cwd: r.spec?.cwd ?? null }, job, live, st: sessionState(deps.home, ids[0], { live, job }) };
  }
  const s = await find({ deps, id, machine });
  const l = readLive(deps.home).get(s.session_id) ?? null;
  const job = terminal ? terminalJob(deps.home, s.session_id, l) : readJobs(deps.home).get(s.session_id) ?? null;
  return { s, job, live: l, st: sessionState(deps.home, s.session_id, { live: l, job }) };
}

// A session's state and its latest messages, as `channels read` shows them: { summary, messages, more }. The
// summary's project is filled in by the caller, which knows the projects folder.
export async function read({ deps, id, machine, limit, terminal = false }) {
  const { s, job, live, st } = await facts({ deps, id, machine, terminal });
  const t = readTranscript(deps.home, s.session_id, job?.transcript);
  const summary = {
    id: s.session_id, machine, job: s.job, title: job?.name || live?.name || t?.title || s.name || '', state: st.state, doing: st.doing,
    project: null, folder: s.cwd, waiting_on: st.state === 'waiting_on_user' ? ((job?.state === 'working' && job.needs) || live?.waitingFor || 'a prompt') : st.state === 'blocked' ? st.doing : null,
    ended_at: st.ended_at ?? null, background: st.background ?? null, stale: Boolean(st.stale), since: st.since ?? null,
    result: job?.result ?? null, last_agent_message: t?.last?.text ?? null,
    remote_url: remoteUrl(deps.home, { sessionId: s.session_id, job, live, file: job?.transcript }),
  };
  const thread = t?.thread ?? [];
  // The last agent message is shown whole, the others cut.
  const lastAt = thread.map((x) => x.who).lastIndexOf('agent');
  const messages = thread.slice(-limit).map((x, i, a) => (x.who === 'agent' && thread.length - a.length + i === lastAt && t?.last ? { ...x, text: t.last.text } : x));
  return { summary, messages: messages.reverse(), more: thread.length > limit };
}

// Waits until a process has exited: true, or false when it still runs after `ms`.
export async function exited(deps, pid, ms) {
  const until = Date.now() + ms;
  while (alive(pid)) {
    if (Date.now() > until) return false;
    await deps.sleep(200);
  }
  return true;
}

// The message itself, to a session `facts` found. One whose turn is over (done, or ended asking something) is woken
// with it: its process is stopped, and once that process has exited the same session resumes in the background with
// the message as its next turn (`claude --bg --resume` on a session whose process still runs starts a copy instead).
// One whose turn is over while background work it started still runs (a subagent, a background command) isn't
// stopped, as that would stop the work: the message is typed into its view instead (typeIntoView). A session still
// working, or showing a dialog, isn't interrupted; one that isn't a background job can't be reached.
// Answers { delivered_as: 'resumed', job }, { delivered_as: 'typed', job } or { delivered_as: 'copy_started', job,
// copy_session_id, why }: a copy is Claude Code's own doing (why says what it and send saw), and the caller files it.
export async function send({ deps, facts: { s, job, live, st }, body, machine, stopWaitMs, fresh = false }) {
  const ref = `${machine}/${s.session_id}`;
  if (!job && !s.job) fail(`${ref} isn't a background session, so a message can't reach it: continue it where it runs.`);
  if (live && st.state === 'working') fail(`${ref} is working. Send it after it finishes; or type into it in its view in the panel.`);
  if (st.state === 'waiting_on_user') fail(`${ref} is showing a prompt (${live?.waitingFor || 'a dialog'}): answer it in its view in the panel.`);
  const jobId = job?.job ?? s.job;
  // Its turn is over but background work it started still runs: stopping it would stop that work, and resuming a
  // session whose process runs starts a copy.
  if (live && (st.state === 'waiting_on_job' || st.background)) fail(`${ref}'s turn is over, but a background task it started is still running, so a message can't be given to it without stopping that. Send it once that has finished.`);
  const secs = `${Math.round(stopWaitMs / 100) / 10}s`;
  // The job's own process, to stop: not someone's interactive Claude Code that has the session open.
  const own = live?.kind === 'interactive' ? null : live;
  // Claude Code starts a copy when any background process of its own still holds the session, not only the job's
  // (issue #58): another record of the session, or a worker its daemon still lists. The job is stopped, and a
  // background process of the session that outlives that is ended (stopOwn).
  const left = await stopOwn({ deps, sid: s.session_id, job: own ? jobId : null, ms: stopWaitMs });
  if (left.length) {
    fail(left.some((h) => h.status === 'busy')
      ? `${ref} started a turn as it was being stopped to take the message (${left.map(holderLine).join('; ')}). Nothing was sent; send it again once that turn is over.`
      : `${ref} still has a Claude Code background process after ${secs} (${left.map(holderLine).join('; ')}) that wouldn't end. The message wasn't sent and nothing was started, since resuming it now would start a copy.`);
  }
  // Resumed from the folder the session last worked in, as its transcript says (a worktree it moved into, say),
  // which is where Claude Code keeps its transcript; the folder it started in when that one is gone.
  // A channel task (`fresh`) resumes on today's launch options (see "refresh" below), the feed among them.
  if (fresh) await freshFlags(deps, jobId);
  const file = job?.transcript && existsSync(job.transcript) ? job.transcript : findTranscript(deps.home, s.session_id);
  const worked = transcriptCwd(file);
  const cwd = [worked, own?.cwd, job?.cwd, s.cwd].find((d) => d && existsSync(d)) || deps.projects;
  // The message goes after `--`: a message that starts with "-" would otherwise be read as options, and a resume
  // with options of its own starts a copy (and drops the message).
  const before = { stillRan: Boolean(own && alive(own.pid)), others: holders(deps.home, s.session_id) };
  const r = await deps.run(deps.claude, ['--bg', '--resume', s.session_id, '--', body], { cwd, env: cleanEnv(), timeout: 90_000 });
  const said = `${r.out}\n${r.err}`;
  const woke = (/backgrounded · (\S+)/.exec(said) || [])[1];
  if (!woke) fail(`The session didn't resume: ${cut(oneLine(r.err || r.out || 'no output'), 240)}`);
  if (woke === jobId) return { delivered_as: 'resumed', job: woke };
  // A copy: a new session with the same history and the message as its next turn. Its session id is written a
  // moment after it starts.
  let copyId = null;
  for (let k = 0; k < 30 && !copyId; k++) {
    copyId = jobState(deps.home, woke)?.sessionId ?? null;
    if (!copyId) await deps.sleep(300);
  }
  return { delivered_as: 'copy_started', job: woke, copy_session_id: copyId, why: copyWhy({ said, live: own, ...before, cwd, worked }) };
}

// The folder a session last worked in, from its transcript: each line records the session's folder at the time, and
// it changes when the session moves into a worktree. null when the transcript doesn't say.
export function transcriptCwd(file) {
  if (!file) return null;
  let text;
  try {
    const fd = openSync(file, 'r');
    try {
      const size = fstatSync(fd).size;
      const len = Math.min(size, TURN_TAIL);
      const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, size - len);
      text = buf.toString('utf8');
    } finally { closeSync(fd); }
  } catch { return null; }
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"cwd"')) continue;
    let r;
    try { r = JSON.parse(lines[i]); } catch { continue; }
    if (r && !r.isSidechain && typeof r.cwd === 'string' && r.cwd) return r.cwd;
  }
  return null;
}

// The Claude Code processes that hold a session, as Claude Code itself counts them before a resume: every live
// record of the session (~/.claude/sessions), whatever its pid, but an interactive one that parked it as a background
// job (an attached view). [{ pid, kind, cwd }].
export function holders(home, sid) {
  const out = [];
  // A record whose pid another process has taken since doesn't count: Claude Code resumes over it in place.
  for (const r of liveRecords(home)) {
    if (r.sessionId !== sid) continue;
    if (r.kind === 'interactive' && r.parkedJobId) continue;
    out.push({ pid: r.pid, kind: r.kind ?? null, cwd: r.cwd ?? null, status: r.status ?? null });
  }
  return out;
}
const holderLine = (h) => `pid ${h.pid}${h.kind ? `, ${h.kind}` : ''}${h.via ? `, ${h.via}` : ''}`;

// Waits until no background process holds the session: no live record of it of a background kind, and no worker
// with a pid in `claude agents`. Interactive ones (someone has it open in a terminal) aren't waited for; Claude Code
// copies over those, and the copy's note says so. Answers what still holds it after `ms` ([] when nothing does).
async function released(deps, sid, ms) {
  const until = Date.now() + ms;
  for (;;) {
    const left = holders(deps.home, sid).filter((h) => h.kind !== 'interactive');
    if (!left.length) {
      const a = (await listAgents(deps)).find((x) => x?.sessionId === sid && x.kind !== 'interactive' && Number.isInteger(x.pid) && alive(x.pid));
      if (!a) return [];
      left.push({ pid: a.pid, kind: a.kind ?? null, status: a.status ?? null, via: 'listed by claude agents' });
    }
    if (Date.now() > until) return left;
    await deps.sleep(200);
  }
}

// Whether a process is a Claude Code one (its command line runs claude or one of its installed versions): a pid
// taken from a record is checked before it is signalled.
function isClaudeProcess(pid) {
  const r = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 });
  const cmd = `${r.stdout ?? ''}`.trim();
  return Boolean(cmd) && /(^|\/|\s)claude(\s|$)|\/claude\/versions\/|(^|\s)claude bg-/.test(cmd);
}

// Stops a background task's own Claude Code process so the session is free for something else to continue it: its
// job is stopped (`claude stop`), and a background process of the same session that still runs after that (a
// worker whose daemon has lost track of it, which `claude stop` doesn't reach, and which Claude Code counts as the
// session running, so a resume would start a copy) is ended with SIGTERM, then SIGKILL. Only background processes
// of this very session are signalled, never an interactive Claude Code (someone's own, open on it), and never one
// mid-turn. Answers what still holds the session ([] when nothing does).
export async function stopOwn({ deps, sid, job, ms = 30_000 }) {
  const stopJob = () => (job ? deps.run(deps.claude, ['stop', job], { cwd: deps.home, env: cleanEnv(), timeout: 60_000 }) : null);
  await stopJob();
  let left = await released(deps, sid, ms);
  for (let round = 0; left.length && round < 2; round++) {
    if (left.some((h) => h.status === 'busy')) return left;
    const ours = left.filter((h) => isClaudeProcess(h.pid));
    if (!ours.length) return left;
    for (const h of ours) { try { process.kill(h.pid, 'SIGTERM'); } catch { /* gone */ } }
    for (const h of ours) if (!(await exited(deps, h.pid, 5_000)) && isClaudeProcess(h.pid)) { try { process.kill(h.pid, 'SIGKILL'); } catch { /* gone */ } }
    // Its daemon may start the job again when its process ends: the job is stopped once more.
    await stopJob();
    left = await released(deps, sid, 5_000);
  }
  return left;
}

// Whether a session's transcript shows Claude Code took a channel line (queued it for the session, or made it a
// turn) at or after `since`.
export function channelSeen(home, sid, line, since) {
  const file = findTranscript(home, sid);
  if (!file) return false;
  let text = '';
  try {
    const fd = openSync(file, 'r');
    try {
      const size = fstatSync(fd).size;
      const len = Math.min(size, TURN_TAIL);
      const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, size - len);
      text = buf.toString('utf8');
    } finally { closeSync(fd); }
  } catch { return false; }
  const want = JSON.stringify(`${line}`).slice(1, -1).slice(0, 200);
  for (const l of text.split('\n').reverse()) {
    if (!l.includes('<channel ') || !l.includes(want)) continue;
    let r;
    try { r = JSON.parse(l); } catch { continue; }
    if (!r.timestamp || Date.parse(r.timestamp) >= since - 2000) return true;
    return false;
  }
  return false;
}

// Why a resume started a copy, for the user: Claude Code's own note on it (it prints one, naming the reason), and
// what send saw as it resumed: a process that still held the session, and the folder it resumed from.
export function copyWhy({ said = '', live = null, stillRan = false, others = [], cwd = null, worked = null } = {}) {
  const note = /^note: (.+)$/m.exec(said)?.[1]?.trim() ?? null;
  const parts = [note ? `Claude Code said: "${note}"` : 'Claude Code gave no reason.'];
  const seen = [];
  if (live) seen.push(stillRan ? `its process (pid ${live.pid}) still ran` : `its process (pid ${live.pid}) had exited after the stop`);
  else seen.push('it had no process running');
  const more = others.filter((h) => h.pid !== live?.pid);
  if (more.length) seen.push(`${more.length > 1 ? 'other Claude Code processes' : 'another Claude Code process'} had it open (${more.map(holderLine).join('; ')})`);
  if (cwd) seen.push(worked && worked !== cwd ? `it was resumed from ${cwd}, not ${worked}, where its transcript says it last worked` : `it was resumed from ${cwd}${worked ? ', where its transcript says it last worked' : ''}`);
  return `${parts.join(' ')} When it was resumed, ${seen.join(', ')}.`;
}

// The job a session runs as, when it is a background one.
export const jobOf = (home, t) => t.job ?? (t.session_id ? readJobs(home).get(t.session_id)?.job : null) ?? null;

// Renames a background session in Claude Code, as its own agents view (`claude agents`, Rename) does: the job's
// state.json gets the name with nameSource "user". `claude respawn` and a resume keep it, and Claude Code's own naming
// never replaces a name the user gave. A running session usually takes the name on from that file within a moment (no
// turn starts), but not always: `claude agents` lists what its process holds, its own record in ~/.claude/sessions,
// so takeName below checks that (and helps it along) before anyone is told the agents view shows it. The session's process writes the
// same file as it works, read-change-write, so a write of ours can be lost to one of its writes: the name is read
// back and written again until it holds. true when the job holds the name, false when it has no state to rename.
export async function renameJob(deps, job, name) {
  if (!job || !/^[A-Za-z0-9_-]{1,64}$/.test(job)) return false;
  const file = join(deps.home, '.claude', 'jobs', job, 'state.json');
  for (let k = 0; k < 5; k++) {
    const s = readJson(file);
    if (!s || typeof s !== 'object') return false;
    if (s.name === name && s.nameSource === 'user') {
      if (k > 0) return true;
    } else {
      const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ ...s, name, nameSource: 'user', updatedAt: new Date().toISOString() }, null, 2)}`, { mode: 0o600 });
      renameSync(tmp, file);
    }
    await deps.sleep(k === 0 ? 400 : 250);
  }
  const s = readJson(file);
  return Boolean(s && s.name === name && s.nameSource === 'user');
}

// Whether the session's running process has taken a name written to its job (renameJob): its own record in
// ~/.claude/sessions is what `claude agents` and the panel show. Looked at for a moment (CHANNELS_LIVE_NAME_MS), as the
// process takes a new name from the job's file shortly after it is written. { live: false } when no process runs it
// (the next one starts with the job's name); else { live: true, took, shows }: shows is the name it still has.
export async function liveName(deps, sessionId, name, waitMs = Number(process.env.CHANNELS_LIVE_NAME_MS ?? 1500)) {
  if (!sessionId) return { live: false };
  const until = Date.now() + waitMs;
  for (;;) {
    const l = readLive(deps.home).get(sessionId) ?? null;
    if (!l) return { live: false };
    if (l.name === name) return { live: true, took: true, shows: name };
    if (Date.now() >= until) return { live: true, took: false, shows: l.name || '' };
    await deps.sleep(250);
  }
}

// Gets a running session to take a name renameJob gave its job, and says whether it did (liveName's answer). Claude
// Code 2.1.332's process takes a name from its job's file only when it differs from the last name it saw there, and
// a copy (`claude --bg --resume` while the original ran) first saw the original's name there before it named itself
// from its message: renamed back to the task's name, it ignores the write and keeps its own. So when it hasn't taken
// the name, the job is given a passing name first, then the name again, each of which it takes as a change.
export async function takeName(deps, job, sessionId, name) {
  const first = await liveName(deps, sessionId, name);
  if (!first.live || first.took) return first;
  const passing = `${name} (renaming)`;
  if (!(await renameJob(deps, job, passing))) return first;
  await liveName(deps, sessionId, passing);
  if (!(await renameJob(deps, job, name))) return first;
  return liveName(deps, sessionId, name);
}

// The harness's own rename: true when Claude Code holds the name (a background job), false when only the store can.
export const rename = ({ deps, task, name }) => renameJob(deps, task.job, name);

// ---------- refresh: a running task on what is installed now ----------
//
// A task runs the Claude Code and the launch options it started with (its --settings: output style, prompt hook,
// the feed; the feed's channel flags; Remote Control). A refresh (`channels refresh`, the Refresh click) restarts a
// task that is behind on either, on the same session, once its turn is over: a task in a hidden terminal is stopped
// and started again in a terminal of the same name (`claude --resume`, today's options); a background session is
// stopped, the options its job keeps for every resume (`respawnFlags` in its state.json) are set to today's, and it
// is resumed in place with no other argument (any argument would make Claude Code start a copy). Nothing of the
// conversation is lost, and the task takes no turn for it.

// The launch options channels owns, and how each one's value reads: everything else a task was started with (its
// name, permission mode, model) is its own and stays.
const OWNED = { '--settings': 'json', '--mcp-config': 'json', '--channels': 'value', '--append-system-prompt': 'value', '--dangerously-load-development-channels': 'value', '--remote-control': 'flag' };
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
// `--remote-control` takes an optional name (a background job keeps it without one).
const skipName = (argv, i) => (argv[i + 1] != null && !`${argv[i + 1]}`.startsWith('-') ? i + 1 : i);

// What a command line says in the options channels owns, as one comparable string (JSON values compared parsed, with
// their keys in order). Options after `--` (a brief) aren't options.
export function launchKey(argv) {
  const out = {};
  const a = Array.isArray(argv) ? argv : [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--') break;
    const kind = OWNED[a[i]];
    if (!kind) continue;
    if (kind === 'flag') { out[a[i]] = [true]; i = skipName(a, i); continue; }
    let v = a[i + 1];
    if (kind === 'json') { try { v = sorted(JSON.parse(v)); } catch { /* compared as text */ } }
    (out[a[i]] ??= []).push(v ?? null);
    i++;
  }
  return JSON.stringify(sorted(out));
}

// A job's respawn flags with the options channels owns replaced by `owned`.
export function respawnWith(flags, owned) {
  const out = [];
  const a = Array.isArray(flags) ? flags : [];
  for (let i = 0; i < a.length; i++) {
    const kind = OWNED[a[i]];
    if (!kind) { out.push(a[i]); continue; }
    i = kind === 'flag' ? skipName(a, i) : i + 1;
  }
  return [...out, ...owned];
}

// Today's owned options for a background task, as start gives them (Remote Control without its name, as a job keeps
// it), with the settings and environment the task was started with (`launch`) under channels' own. Its other claude
// flags aren't owned: the job keeps them as they are.
export function bgOptions(deps, launch = null) {
  const feed = feedFlags(deps.home, deps.feedApproved ? { approved: deps.feedApproved() } : {});
  return [...(remoteFor(launch) ? ['--remote-control'] : []), ...withSettings(feed, taskSettings(deps), withNative(userSettings(launch))).filter((f) => f !== '--')];
}

// A job's flags with the task's own (`launch`: its permission mode, model and other claude flags) added where they're
// missing. A copy Claude Code starts in a task's place (a resume while it ran) keeps none of the original's flags.
export function withOwn(flags, launch) {
  const out = [...flags];
  if (!launch) return out;
  const has = (f) => out.some((x) => x === f || `${x}`.startsWith(`${f}=`));
  if (launch.mode && !has('--permission-mode')) out.push('--permission-mode', launch.mode);
  if (launch.model && !has('--model')) out.push('--model', launch.model);
  const args = extraArgs(launch);
  const within = args.length && out.some((_, i) => args.every((a, j) => out[i + j] === a));
  if (args.length && !within) out.push(...args);
  return out;
}

// Sets a stopped job's respawn flags to today's options, with the task's own settings and environment (`launch`), and
// its own other flags where they're missing; read back until they hold (Claude Code's daemon may write the same file
// as the job stops). true when they hold.
export async function freshFlags(deps, job, launch = null) {
  if (!job || !/^[A-Za-z0-9_-]{1,64}$/.test(job)) return false;
  const file = join(deps.home, '.claude', 'jobs', job, 'state.json');
  const owned = bgOptions(deps, launch);
  const want = launchKey(owned);
  const holds = (flags) => Array.isArray(flags) && launchKey(flags) === want && withOwn(flags, launch).length === flags.length;
  for (let k = 0; k < 5; k++) {
    const s = readJson(file);
    if (!s || typeof s !== 'object' || !Array.isArray(s.respawnFlags)) return false;
    if (holds(s.respawnFlags)) { if (k > 0) return true; } else {
      const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ ...s, respawnFlags: withOwn(respawnWith(s.respawnFlags, owned), launch) }, null, 2)}`, { mode: 0o600 });
      renameSync(tmp, file);
    }
    await deps.sleep(k === 0 ? 300 : 200);
  }
  return holds(readJson(file)?.respawnFlags);
}

// Resumes a stopped background task in place with no prompt and no option (it keeps its job's), from the folder its
// transcript says it last worked in. A copy Claude Code starts instead is stopped again.
export async function wakeJob({ deps, sid, job, cwd = null }) {
  const j = jobState(deps.home, job);
  const file = j?.linkScanPath && existsSync(j.linkScanPath) ? j.linkScanPath : findTranscript(deps.home, sid);
  const where = [transcriptCwd(file), j?.cwd, cwd].find((d) => d && existsSync(d)) || deps.projects;
  const r = await deps.run(deps.claude, ['--bg', '--resume', sid], { cwd: where, env: cleanEnv(), timeout: 90_000 });
  const woke = (/backgrounded · (\S+)/.exec(`${r.out}\n${r.err}`) || [])[1];
  if (woke && woke !== job) await deps.run(deps.claude, ['stop', woke], { cwd: deps.home, env: cleanEnv(), timeout: 60_000 });
  if (woke === job) return { did: 'restarted' };
  return { did: 'failed', why: woke ? `Claude Code started a copy (${woke}) instead of resuming it, and the copy was stopped; it resumes with the next message` : `it didn't resume: ${cut(oneLine(r.err || r.out || 'no output'), 200)}` };
}

export default { id, label, caps, installed, checkStart, start, scan, look, startedSince, withLast, remote, row, find, facts, read, send, rename };
