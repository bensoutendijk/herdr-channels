// Tasks on other computers, both ends of it (docs/one-system.md).
//
// A backend (bin/backends/) with `call(machine, op, args, { timeout })` reaches other computers. On the far one its
// transport runs this repo's `channels worker serve`, which answers the same ops with the ordinary start, read,
// send, approve, rename and state code of `channels`, against a store of its own there. That store mirrors just the
// tasks this computer runs; its channels are marked `mirror`, and nothing acts on them but these ops. So what a task
// does, near or far, is written once.
//
// Here (the caller's end): where far tasks stand is kept in <store>/remote.json, refreshed in the background by the
// listener, `attend` and the tick, so `channels list` and the web app never wait on the network.
//
// The protocol of `worker serve` is one JSON line each way: { id, op, args } → { id, ok: true, result } or
// { id, ok: false, error }.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import * as C from './channels.mjs';
import * as hosted from './hosted.mjs';
import { hostClient } from './host/client.mjs';
import { turnNow } from './live.mjs';
import * as P from './prompts.mjs';
import * as F from './session-files.mjs';
import * as T from './teams.mjs';

export const REMOTE = { staleMs: 12_000, lockMs: 90_000, timeoutMs: 30_000, startMs: 180_000, sendMs: 120_000, keepDismissedMs: 14 * 86_400_000, tasks: 200 };

const cacheFile = (dir) => join(dir, 'remote.json');
const lockFile = (dir) => join(dir, 'remote.lock');
const oneLine = (s, n = 300) => `${s ?? ''}`.replace(/\s+/g, ' ').trim().slice(0, n);

export function readRemoteCache(dir) {
  try {
    const c = JSON.parse(readFileSync(cacheFile(dir), 'utf8'));
    return { machines: Array.isArray(c.machines) ? c.machines : [], tasks: c.tasks ?? {}, teams: c.teams ?? {}, at: c.at ?? {}, looked_at: c.looked_at ?? null };
  } catch { return { machines: [], tasks: {}, teams: {}, at: {}, looked_at: null }; }
}
function writeCache(dir, cache) {
  const tmp = `${cacheFile(dir)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(cache)}\n`, { mode: 0o600 });
  renameSync(tmp, cacheFile(dir));
}

const isFar = (t) => Boolean(t?.machine) && t.machine !== C.LOCAL && t.machine !== C.CLOUD_MACHINE;
export const farKey = (t) => `${t.machine}/${t.session_id ?? t.job}`;
// What far end `machine` is asked about a task: its record, without what only this end keeps.
const asSent = ({ told, asked, unread, asking, wake, gate, said, inbox, ...t }) => t;
const channelRef = (c) => ({ id: c.id, name: c.name });

// The tasks to ask each other machine about: the open ones, the lately resolved (a new turn brings one back), and any
// its host still runs (so that it is rested).
function asks(dir, now) {
  const out = new Map();
  for (const c of C.readStore(dir).channels) {
    for (const t of c.tasks) {
      if (!isFar(t) || t.superseded_by || !t.session_id) continue;
      const closed = c.archived_at || t.dismissed_at;
      if (closed && t.runs_on !== 'host' && !(now - Date.parse(closed) < REMOTE.keepDismissedMs)) continue;
      if (!out.has(t.machine)) out.set(t.machine, []);
      out.get(t.machine).push({ channel: channelRef(c), task: asSent({ ...t, dismissed_at: closed || null }), told: t.told ?? null });
    }
  }
  for (const [m, list] of out) out.set(m, list.slice(-REMOTE.tasks));
  return out;
}

// What the far end says of its own record is kept here too: the job or the host that runs it, and its terminal.
function keepFacts(dir, machine, rows) {
  const differs = (t, r) => (t.job ?? null) !== (r.job ?? null) || (t.runs_on ?? null) !== (r.runs_on ?? null) || (t.terminal ?? null) !== (r.terminal ?? null);
  const found = (store) => store.channels.flatMap((c) => c.tasks).filter((t) => t.machine === machine && rows[t.session_id]?.rec && differs(t, rows[t.session_id].rec));
  if (!found(C.readStore(dir)).length) return;
  C.updateStore(dir, (store) => {
    for (const t of found(store)) {
      const r = rows[t.session_id].rec;
      t.job = r.job ?? null;
      for (const k of ['runs_on', 'terminal']) { if (r[k]) t[k] = r[k]; else delete t[k]; }
    }
  });
}

// Looks where the tasks on other machines stand, when the last look is older than `maxAgeMs`. One look at a time
// across every process. A machine that doesn't answer keeps what was last seen of it. Answers the cache.
export async function refreshRemote({ dir, deps, maxAgeMs = REMOTE.staleMs, now = Date.now() }) {
  const backend = await C.backendOf(deps, dir);
  const was = readRemoteCache(dir);
  if (typeof backend.call !== 'function') return was;
  if (now - Date.parse(was.looked_at ?? 0) < maxAgeMs) return was;
  mkdirSync(dir, { recursive: true });
  try { writeFileSync(lockFile(dir), `${process.pid}`, { flag: 'wx' }); } catch {
    try { if (Date.now() - statSync(lockFile(dir)).mtimeMs > REMOTE.lockMs) rmSync(lockFile(dir), { force: true }); } catch { /* gone */ }
    return was;
  }
  try {
    const machines = (await backend.machines()).filter((m) => m?.name && m.name !== C.LOCAL).map((m) => ({ name: m.name, connected: Boolean(m.connected) }));
    const next = { machines, tasks: { ...was.tasks }, teams: { ...was.teams }, at: { ...was.at }, looked_at: new Date(now).toISOString() };
    const wanted = asks(dir, now);
    await Promise.all(machines.filter((m) => m.connected && wanted.has(m.name)).map(async ({ name }) => {
      try {
        const out = await backend.call(name, 'states', { tasks: wanted.get(name) }, { timeout: REMOTE.timeoutMs });
        const rows = out?.tasks ?? {};
        for (const key of Object.keys(next.tasks)) if (key.startsWith(`${name}/`)) delete next.tasks[key];
        for (const [sid, row] of Object.entries(rows)) next.tasks[`${name}/${sid}`] = row;
        // The work lists of the teams there (bin/teams.mjs): kept where the team runs.
        for (const key of Object.keys(next.teams)) if (key.startsWith(`${name}/`)) delete next.teams[key];
        for (const [id, work] of Object.entries(out?.teams ?? {})) next.teams[`${name}/${id}`] = work;
        next.at[name] = new Date(now).toISOString();
        keepFacts(dir, name, rows);
      } catch (err) { next.errors = { ...next.errors, [name]: oneLine(err.message) }; }
    }));
    writeCache(dir, next);
    return next;
  } finally { rmSync(lockFile(dir), { force: true }); }
}

// The snap (docs/harnesses.md §2) of a far task, from the last look, or null when it hasn't been seen.
export function farSnap(dir, t) {
  const row = readRemoteCache(dir).tasks[farKey(t)];
  return row?.snap ? { ...structuredClone(row.snap), far: true, home: null, transcript: null } : null;
}
export const farStartedAt = (dir, t) => readRemoteCache(dir).tasks[farKey(t)]?.started_at ?? null;

// ---------- one call about one task ----------

// The channel and record a far task is filed under here, or nulls for a session in no channel.
export function farFiled(dir, machine, id) {
  for (const c of C.readStore(dir).channels) {
    for (const t of c.tasks) {
      if (t.machine === machine && (t.session_id === id || (id.length >= 6 && t.session_id?.startsWith(id)) || t.job === id)) return { channel: c, task: t };
    }
  }
  return null;
}

export async function callFar({ dir, deps, machine, op, args, timeout = REMOTE.timeoutMs, what = op }) {
  const b = await C.backendOf(deps, dir);
  if (typeof b.call !== 'function') throw new C.UsageError(`${machine} can’t be reached from here, so it can’t ${what}.`);
  return b.call(machine, op, args, { timeout });
}
// The same, for a ref: the far end is given the channel and record this end files it under.
export async function onTask({ dir, deps, r, op, args = {}, timeout, what }) {
  const filed = farFiled(dir, r.machine, r.id);
  return callFar({ dir, deps, machine: r.machine, op, timeout, what, args: { id: filed?.task.session_id ?? r.id, ...(filed ? { channel: channelRef(filed.channel), task: asSent(filed.task) } : {}), ...args } });
}

// ---------- the far end ----------

// A task's record in this computer's mirror, brought to what the caller says. What runs it here (its job, host or
// terminal) is this computer's to say once it has a record.
const OURS = ['job', 'runs_on', 'terminal', 'launch', 'host', 'moved_from_job', 'keep', 'gave_up', 'folder'];
export function mirrorTask(dir, channel, task) {
  if (!channel?.id || !channel?.name || !task?.session_id) return null;
  return C.updateStore(dir, (store) => {
    let c = store.channels.find((x) => x.id === channel.id);
    if (!c) {
      c = { id: channel.id, name: channel.name, mirror: true, created_at: new Date().toISOString(), archived_at: null, tasks: [], routines: [], queue: [], runs: [] };
      store.channels.push(c);
    }
    c.name = channel.name;
    let was = null;
    for (const x of store.channels) {
      const i = x.tasks.findIndex((t) => t.session_id === task.session_id);
      if (i >= 0) [was] = x.tasks.splice(i, 1);
    }
    const next = { how: 'filed', added_at: new Date().toISOString(), repo: null, ...task, machine: C.LOCAL, dismissed_at: task.dismissed_at ?? null };
    if (was) for (const k of OURS) { if (was[k] !== undefined) next[k] = was[k]; else if (k === 'runs_on') delete next[k]; }
    c.tasks.push(next);
    return next;
  });
}
const mirrorChannel = (dir, channel) => C.updateStore(dir, (store) => {
  let c = store.channels.find((x) => x.id === channel.id);
  if (!c) { c = { id: channel.id, name: channel.name, mirror: true, created_at: new Date().toISOString(), archived_at: null, tasks: [], routines: [], queue: [], runs: [] }; store.channels.push(c); }
  c.name = channel.name;
  return c;
});
const mirrored = (dir, sessionId) => C.readStore(dir).channels.flatMap((c) => c.tasks).find((t) => t.session_id === sessionId) ?? null;

// The session host's upkeep, which on a computer with chats is `channels attend`'s: idle tasks move to it, resolved
// ones are let go, and messages that wait are handed over.
async function upkeep({ dir, deps, client, tried, log }) {
  try {
    if (await client.running()) { await hosted.moveIdle({ dir, deps, client, tried, log }); await hosted.restResolved({ dir, client }); }
    await C.deliver({ dir, deps });
  } catch (err) { log(oneLine(err.message)); }
}

async function states({ dir, deps, tasks, log, client, tried }) {
  const list = (Array.isArray(tasks) ? tasks : []).slice(0, REMOTE.tasks);
  for (const x of list) mirrorTask(dir, x.channel, x.task);
  await upkeep({ dir, deps, client, tried, log });
  const scans = new Map();
  const out = {};
  const listed = C.listChannels({ dir, home: deps.home, all: true });
  const rows = new Map(listed.channels.flatMap((c) => c.tasks).map((r) => [r.session_id, r]));
  try {
    for (const x of list) {
      const sid = x.task.session_id;
      const t = mirrored(dir, sid);
      if (!t) continue;
      const row = rows.get(sid);
      const entry = { rec: { job: t.job ?? null, runs_on: t.runs_on ?? null, terminal: t.terminal ?? null }, row: row ? { name: row.name, remote_url: row.remote_url, standing: row.standing ?? null, state: row.state ?? null, doing: row.doing ?? null, ended_at: row.ended_at ?? null, background: row.background ?? null, stale: Boolean(row.stale), since: row.since ?? null } : null };
      out[sid] = entry;
      if (x.task.dismissed_at) { entry.started_at = await C.turnSince(scans, deps, t, x.task.dismissed_at); continue; }
      const now = await C.lookTask(scans, deps, t);
      if (!now?.sid) continue;
      // Its last words, read only when there is something the caller hasn't been told.
      if (now.kind && !(x.told && x.told.kind === now.mark.kind && x.told.work === now.mark.work)) C.readLast(now);
      const record = hosted.isHostedTask(t) ? deps.hosted?.()?.[now.sid] : null;
      if (record?.stalled) entry.stalled = true;
      if (record?.failed && record.failedAt) entry.gave_up = { why: oneLine(record.failed, 500), at: record.failedAt, waiting: (record.queue ?? []).filter((i) => i.from !== 'host').length };
      const held = now.prompt ? C.promptFor(dir, now.sid) : null;
      const { transcript: _t, home: _h, ...snap } = now;
      entry.snap = { ...snap, held: held ? P.promptLine(held) : null };
    }
  } finally { C.closeScans(scans); }
  // The shared work list of each team a listed task belongs to.
  const teams = {};
  const asked = new Set(list.map((x) => x.task.team?.id).filter(Boolean));
  for (const c of C.readStore(dir).channels) for (const team of c.teams ?? []) if (asked.has(team.id)) teams[team.id] = T.workView(team);
  return { tasks: out, teams };
}

export function workerOps({ dir, deps, log = (m) => console.error(m), client = hostClient(dir) }) {
  const tried = new Map();
  const live = F.liveShells(deps.home);
  const ref = (a) => `${C.LOCAL}/${a.id}`;
  const seen = (a) => { if (a.channel && a.task) mirrorTask(dir, a.channel, a.task); };
  const settle = async () => { try { await upkeep({ dir, deps, client, tried, log }); } catch { /* the next look */ } };
  // The web app's own code over this computer's mirror, never listening: what the caller's page asks about a task
  // here is answered as a page served here would be.
  let app = null;
  const appHere = () => app ??= (async () => {
    const [{ createApp }, { askClaude }] = await Promise.all([import('./web.mjs'), import('./slash.mjs')]);
    const self = process.env.CHANNELS_BIN ? [process.env.CHANNELS_BIN] : [process.execPath, fileURLToPath(new URL('./channels.mjs', import.meta.url))];
    const env = { ...process.env, CHANNELS_DIR: dir, CHANNELS_PROJECTS: deps.projects };
    return createApp({
      dir, home: deps.home, host: client, log,
      // The list it reads for each request is read in this process, which keeps running (C.inProcess).
      run: C.inProcess({ dir, deps, run: (args, o = {}) => deps.run(self[0], [...self.slice(1), ...args], { ...o, env }) }),
      ask: (cwd, wants) => askClaude(deps.claude, cwd, wants, { env: C.cleanEnv(process.env) }),
    });
  })();
  return {
    hello: async () => ({ machine: C.LOCAL, ops: 1 }),
    states: async ({ tasks }) => states({ dir, deps, tasks, log, client, tried }),
    start: async ({ channel, ...spec }) => {
      mirrorChannel(dir, channel);
      const t = await C.start({ dir, deps, name: channel.name, repo: spec.repo ?? null, title: spec.title, model: spec.model, mode: spec.mode ?? null, brief: spec.brief ?? '', harness: spec.harness ?? null, extras: spec.extras ?? null, effort: spec.effort ?? null });
      return { task: t };
    },
    // A team, whole, on this computer (bin/teams.mjs): its record and its members' records, to be filed there.
    'team-start': async ({ channel, ...spec }) => {
      mirrorChannel(dir, channel);
      return C.startTeam({ dir, deps, name: channel.name, repo: spec.repo ?? null, title: spec.title, brief: spec.brief ?? '', members: spec.members ?? [], effort: spec.effort ?? null });
    },
    read: async (a) => { seen(a); return C.read({ dir, deps, ref: ref(a), limit: a.limit }); },
    // The upkeep a message may call for (the task moving to the host, what waits being handed over) follows the
    // answer: the caller has it as soon as the message is taken.
    send: async (a) => { seen(a); const out = await C.send({ dir, deps, ref: ref(a), text: `${a.text ?? ''}`, by: a.by === 'user' ? 'user' : 'chat', answer: Boolean(a.answer), asTyped: Boolean(a.asTyped), native: false }); settle(); return { ...out, rec: mirrored(dir, out.id) }; },
    approve: async (a) => { seen(a); return C.approve({ dir, deps, ref: ref(a), decision: a.decision, said: a.said ?? '' }); },
    rename: async (a) => { seen(a); return C.renameTask({ dir, deps, ref: ref(a), name: C.taskName(a.name) }); },
    dismiss: async (a) => {
      seen(a);
      const t = mirrored(dir, a.id);
      if (t && !t.dismissed_at) C.dismiss({ dir, ref: ref(a), by: a.by ?? null });
      settle();
      return { ok: true };
    },
    // A session here, to be filed as a task there.
    find: async ({ id, harness }) => C.findForFiling({ deps, id, harness: harness ?? null }),
    transcript: async (a) => {
      const out = F.transcript(deps.home, a);
      const t = mirrored(dir, a.id);
      if (!t || !hosted.isHostedTask(t)) return out;
      const { farHost } = await import('./web.mjs');
      let st = null;
      try { st = await client.status(); } catch { return { ...out, host: farHost(null) }; } // no host: the transcript alone
      const h = st.sessions?.find((x) => x.id === a.id) ?? null;
      return { ...out, working: hosted.workingOf(h), host: farHost(h, st.protocol) };
    },
    // One of the app's requests about a task here: { code, type, gz }.
    web: async (a) => {
      // The reply being written and what the turn is doing, asked again and again while a page shows the task: the
      // session host's alone, so the mirror isn't written for it.
      if (a.method !== 'POST' && a.path === 'turn') {
        const now = await turnNow(client, a.id, { had: `${a.query?.had ?? ''}`, wait: a.query?.wait });
        return { code: 200, type: 'application/json', gz: gzipSync(JSON.stringify(now)).toString('base64') };
      }
      seen(a);
      const { FAR_WEB } = await import('./web.mjs');
      const method = a.method === 'POST' ? 'POST' : 'GET';
      const path = `${a.path ?? ''}`;
      if (!FAR_WEB[method].includes(path)) throw new C.UsageError('This computer’s channels is too old to web.');
      const reply = (code, type, body) => {
        const gz = gzipSync(body).toString('base64');
        return gz.length > F.FILES.answer ? reply(422, 'application/json', Buffer.from(JSON.stringify({ error: 'That is too big to show from another computer.' }))) : { code, type, gz };
      };
      // Whatever the caller names, only this task is spoken of.
      const only = (o) => ({ ...(o ?? {}), ...(o?.ref === undefined ? {} : { ref: ref(a) }), ...(o?.session === undefined ? {} : { session: a.id }) });
      if (path === 'chat-answer') {
        const held = (await client.status()).sessions?.find((h) => h.id === a.id)?.requests ?? [];
        if (!held.some((r) => r.id === a.data?.id)) return reply(409, 'application/json', Buffer.from(JSON.stringify({ error: 'That was already answered.' })));
      }
      const r = await (await appHere()).answer({ method, path, query: only(a.query), data: method === 'POST' ? only(a.data) : null });
      return reply(r.code, r.type, r.body);
    },
    file: async (a) => F.file(deps.home, a),
    // What a task's commands, helpers and workflows are doing now: read where their files are.
    output: async (a) => {
      const { outputOf } = await import('./web.mjs');
      return outputOf(deps.home, a);
    },
    put: async (a) => F.put(join(dir, 'uploads'), a),
    shell: async (a) => (a.live ? live(a) : F.shell(deps.home, a)),
  };
}

// Answers ops, one JSON line each way, until stdin closes. Everything else this process prints goes to stderr.
export async function serveWorker({ dir, deps, input = process.stdin, output = process.stdout, ops = workerOps({ dir, deps }) }) {
  const say = (m) => output.write(`${JSON.stringify(m)}\n`);
  const running = new Set();
  const lines = createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    const p = (async () => {
      try {
        if (!Object.hasOwn(ops, m.op)) throw new C.UsageError(`This computer’s channels is too old to ${m.op}.`);
        say({ id: m.id, ok: true, result: await ops[m.op](m.args ?? {}) });
      } catch (err) { say({ id: m.id, ok: false, error: oneLine(err.message, 600) }); }
    })();
    running.add(p);
    p.finally(() => running.delete(p));
  }
  await Promise.all(running);
}
