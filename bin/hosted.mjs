// Chats and tasks run by the session host (bin/host/), with no terminal: what the host is told to run, taking over
// one still in a terminal or background job from before, and `channels attend`, which the host keeps running beside it
// for its chats (task notices, routine runs, the prompt kept current). docs/programmatic-sessions-research.md.
//
// A chat or task the host runs is marked `runs_on: "host"` in the store. It is the same Claude Code session, with the
// same id and transcript; only who runs it changes, and one of the two runs it at a time.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  ensureEverything, chatPrompt, chatSettings, cloudLook, cloudOn, listenTick, LISTEN, LOCAL, probeAttachLater,
  readBuild, readStore, RESTART, runJudge, updateStore, useDefaultChat,
  dueNotices, noticeShown,
} from './channels.mjs';
import * as claude from './harness/claude.mjs';
import { alive, exited, findTranscript, readLive } from './harness/claude.mjs';
import * as P from './prompts.mjs';
import { inboxDir, waitingFor } from './feed.mjs';
import { DEFAULT_HARNESS, harnessId } from './harness/index.mjs';
import { hostClient } from './host/client.mjs';
import { checkoutOf } from './host/host.mjs';
import { readJournal } from './host/store.mjs';
import * as T from './teams.mjs';
import { relayOf, taskPrompt } from './relay.mjs';

export { taskPrompt };

export const ATTEND = { specMs: 60_000, stopMs: 30_000, moveMs: 30_000 };
export const OLD_HOST = 'The session host is still the old version. It takes the new one once every session is idle: try again then.';
export const isHosted = (c) => c?.chat?.runs_on === 'host';
export const NO_HOST = 'The session host isn’t running on this computer. Installing channels again (node install.mjs) starts it.';

// What a chat needs of this command's environment. A fixed list, so that every process of this install describes the
// chat the same way.
const TEAM_ENV = ['CHANNELS_MACHINE', 'CHANNELS_BIN'];
const CHAT_ENV = ['CHANNELS_MACHINE', 'CHANNELS_BIN', 'CHANNELS_REMOTE_CONTROL', 'CHANNELS_CLOUD', 'CHANNELS_CODEX', 'CHANNELS_CLAUDE'];

// The permission mode Claude Code itself would start in. A programmatic session starts in "default" unless told, so what
// the person's settings say is passed on, and auto mode otherwise, as an interactive session would.
export function permissionModeOf({ home, cwd }) {
  for (const file of [join(cwd, '.claude', 'settings.local.json'), join(cwd, '.claude', 'settings.json'), join(home, '.claude', 'settings.json')]) {
    try {
      const mode = JSON.parse(readFileSync(file, 'utf8'))?.permissions?.defaultMode;
      if (typeof mode === 'string' && mode) return mode;
    } catch { /* none there */ }
  }
  return 'auto';
}

export function hostedSpec({ dir, deps, channel: c, env = process.env }) {
  const own = { CHANNELS_DIR: dir, CHANNELS_PROJECTS: deps.projects, CHANNELS_CHANNEL: c.id };
  for (const k of CHAT_ENV) if (env[k] != null) own[k] = env[k];
  return {
    cwd: deps.projects,
    claude: deps.claude,
    permissionMode: permissionModeOf({ home: deps.home, cwd: deps.projects }),
    append: chatPrompt(dir, c.name, { projects: deps.projects }),
    settings: chatSettings(dir, c.id),
    env: own,
    ...(env.CHANNELS_BIN ? { pathPrefix: [dirname(env.CHANNELS_BIN)] } : {}),
    extraArgs: { name: `#${c.name}` },
    // A file attached to a message is one the person gave the chat: reading it needs no asking.
    readable: [join(dir, 'uploads')],
  };
}

const register = (client, { dir, deps, channel: c }) => client.register(c.chat.session_id, { name: `#${c.name}`, tag: { kind: 'chat', channel: c.id }, spec: hostedSpec({ dir, deps, channel: c }) });
const named = (dir, name) => readStore(dir).channels.find((c) => c.name === name && !c.archived_at);

// What a process of an earlier version recorded of a chat it ran in a terminal (chat-<channel id>.json), while it
// still runs: { pid, session_id }.
function terminalChat(dir, channelId) {
  try {
    const info = JSON.parse(readFileSync(join(dir, `chat-${channelId}.json`), 'utf8'));
    return Number.isInteger(info?.pid) && alive(info.pid) ? info : null;
  } catch { return null; }
}
// Ends an idle chat's Claude Code from before the host, and the process of this command around it. Answers why not,
// or null once both are gone.
async function stopTerminalChat({ deps, running, live }) {
  if (live) {
    if (live.status !== 'idle') return 'it is working';
    try { process.kill(live.pid, 'SIGTERM'); } catch (err) { if (err.code !== 'ESRCH') return `it couldn’t be stopped (${err.code ?? err.message})`; }
    if (!(await exited(deps, live.pid, ATTEND.stopMs))) return 'it didn’t close';
  } else if (running) {
    // No Claude Code of its own to close: the process around it is ended, which passes that on to one just starting.
    try { process.kill(running.pid, 'SIGTERM'); } catch (err) { if (err.code !== 'ESRCH') return `it couldn’t be stopped (${err.code ?? err.message})`; }
  }
  if (running && alive(running.pid) && !(await exited(deps, running.pid, ATTEND.stopMs))) return 'it didn’t close';
  return null;
}

// Makes the host the one that runs a channel's chat. One still open in a terminal from before is closed first, once it
// is idle. Answers { hosted: true, session_id, moved } or { hosted: false, why, stays } (`stays`: the chat is the
// host's already, and can't be reached now).
export async function moveChat({ dir, deps, name, client = hostClient(dir) }) {
  let c = named(dir, name);
  if (!c) return { hosted: false, why: `There is no channel #${name}.` };
  if (!(await client.running())) return { hosted: false, why: NO_HOST, ...(isHosted(c) ? { stays: true } : {}) };
  updateStore(dir, (s) => { useDefaultChat(s.channels.find((y) => y.id === c.id)); });
  c = named(dir, name);
  if (c.chat && c.chat.machine !== LOCAL) return { hosted: false, why: 'This chat was started on another computer.' };
  if (isHosted(c)) {
    await register(client, { dir, deps, channel: c });
    return { hosted: true, session_id: c.chat.session_id, moved: false };
  }

  const id = c.chat?.session_id ?? randomUUID();
  const running = terminalChat(dir, c.id);
  const seen = readLive(deps.home).get(id);
  const live = seen && alive(seen.pid) ? seen : null;
  if (!running && live) return { hosted: false, why: 'This chat is open in Claude Code somewhere else. It moves here once that is closed.' };

  const was = c.chat;
  const mark = () => updateStore(dir, (s) => {
    const x = s.channels.find((y) => y.id === c.id);
    x.chat = { ...(x.chat ?? { machine: LOCAL, session_id: id, started_at: new Date().toISOString() }), runs_on: 'host' };
    delete x.chat.keep;
  });
  const back = (why) => {
    updateStore(dir, (s) => { const x = s.channels.find((y) => y.id === c.id); x.chat = was; });
    return { hosted: false, why };
  };
  if (running && live && live.status !== 'idle') return { hosted: false, why: 'Its terminal chat is working. It moves here once its turn is over.', busy: true };
  // Marked first: from here on nothing opens it in a terminal.
  mark();
  if (running) {
    const why = await stopTerminalChat({ deps, running, live });
    if (why) return back(`Its terminal chat can’t be moved just now: ${why}.`);
  }
  try { await register(client, { dir, deps, channel: named(dir, name) }); } catch (err) { return back(err.message); }
  return { hosted: true, session_id: id, moved: Boolean(running) || Boolean(findTranscript(deps.home, id)) };
}

// An archived channel's chat is closed as soon as it is free: let go by the session host, or, one still in a terminal
// from before, its process ended. The conversation stays on disk, so a restored channel's chat carries on from it.
// `only` is one channel's id. Answers [{ channel, closed }] for the chats that were running.
export async function closeArchived({ dir, deps, only = null, client = hostClient(dir) }) {
  const out = [];
  for (const c of readStore(dir).channels) {
    const id = c.chat?.session_id;
    if (!c.archived_at || c.mirror || !id || c.chat.machine !== LOCAL || (only && c.id !== only)) continue;
    if (isHosted(c)) {
      if (!(await client.running()) || !(await client.status()).sessions?.some((s) => s.id === id)) continue;
      const r = await client.forget(id, { force: false });
      if (!r.busy) rmSync(listenLock(dir, c.id), { force: true });
      out.push({ channel: c.name, closed: !r.busy });
      continue;
    }
    const running = terminalChat(dir, c.id);
    if (!running) continue;
    const seen = readLive(deps.home).get(id);
    const live = seen && alive(seen.pid) ? seen : null;
    out.push({ channel: c.name, closed: !(await stopTerminalChat({ deps, running, live })) });
  }
  return out;
}

const listenLock = (dir, id) => join(dir, `listen-${id}.pid`);
function dropOwnLock(dir, id) {
  const file = listenLock(dir, id);
  try { if (existsSync(file) && Number(readFileSync(file, 'utf8')) === process.pid) rmSync(file, { force: true }); } catch { /* gone */ }
}

// ---------- tasks ----------

export const isHostedTask = (t) => t?.runs_on === 'host';
// A turn under way, or about to be, by what the host says of a session: the transcript of a session run this way
// doesn't record where a turn ends.
export const workingOf = (h) => Boolean(h) && (h.state !== 'idle' || (!h.failed && !h.stalled && !h.off && !h.blocked && !h.draining && (h.queue ?? []).some((i) => i.from === 'person' || i.from === 'chat')));

// Launch arguments as the SDK takes them: { flag: value or null }.
function extraOf(args) {
  const out = {};
  for (let i = 0; i < (args ?? []).length; i++) {
    const a = `${args[i]}`;
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq > 0) out[a.slice(2, eq)] = a.slice(eq + 1);
    else out[a.slice(2)] = i + 1 < args.length && !`${args[i + 1]}`.startsWith('-') ? `${args[++i]}` : null;
  }
  return out;
}

export function taskSpec({ dir, deps, channel, task: t }) {
  // A record another program's hosting made keeps its mode, model and folder under `host`.
  const launch = t.launch ?? { ...(t.host?.mode ? { mode: t.host.mode } : {}), ...(t.host?.model ? { model: t.host.model } : {}) };
  const env = { ...(launch.env ?? {}) };
  delete env[claude.CODE_MODE_ENV];
  const file = t.session_id ? findTranscript(deps.home, t.session_id) : null;
  // Where it last worked, else the folder it started in. Not a worktree it moved into: it is resumed from the checkout
  // it started in, and goes back there itself (bin/host/host.mjs, checkoutOf).
  const last = claude.transcriptCwd(file);
  const cwd = [last && checkoutOf(last) === last ? last : null, t.host?.cwd, t.folder, deps.projects].find((d) => d && existsSync(d));
  // A member of a team (bin/teams.mjs): told its part, given the team's settings, and able to run `channels work`
  // against this store as this member.
  const team = T.teamOf(channel, t);
  const settings = claude.mergeSettings(claude.withNative(claude.userSettings(launch)), { outputStyle: claude.TASK_STYLE });
  if (team) {
    Object.assign(env, { CHANNELS_DIR: dir, CHANNELS_PROJECTS: deps.projects, CHANNELS_TEAM: team.id, CHANNELS_MEMBER: t.team.role });
    for (const k of TEAM_ENV) if (process.env[k] != null) env[k] = process.env[k];
  }
  return {
    cwd,
    claude: deps.claude,
    permissionMode: launch.mode ?? permissionModeOf({ home: deps.home, cwd }),
    ...(launch.model ? { model: launch.model } : {}),
    append: team ? `${taskPrompt(channel.name)}\n\n${T.teamPrompt({ team, role: t.team.role, channel: channel.name })}` : taskPrompt(channel.name),
    settings: team ? T.withTeamSettings(settings, t.team.kind) : settings,
    env,
    ...(team && process.env.CHANNELS_BIN ? { pathPrefix: [dirname(process.env.CHANNELS_BIN)] } : {}),
    extraArgs: { ...extraOf(claude.extraArgs(launch)), name: t.name || 'task' },
    readable: [join(dir, 'uploads')],
  };
}

const registerTask = (client, { dir, deps, channel, task }) => client.register(task.session_id, { name: task.name || 'task', tag: { kind: 'task', channel: channel.id }, spec: taskSpec({ dir, deps, channel, task }) });

// Whether the person has accepted Claude Code's "trust this folder" for it. A session run with no terminal is never
// asked, and a folder's own settings and MCP servers run with it, so a task starts only where the answer is already
// yes: the repository's root, or for a folder outside any repository, that folder or one above it.
export function trusted(home, folder) {
  let projects;
  try { projects = JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8')).projects ?? {}; } catch { return false; }
  const yes = (d) => projects[d]?.hasTrustDialogAccepted === true;
  const above = (d) => { const out = [d]; while (dirname(out.at(-1)) !== out.at(-1)) out.push(dirname(out.at(-1))); return out; };
  const real = (() => { try { return realpathSync(folder); } catch { return folder; } })();
  for (const path of new Set([folder, real])) {
    const root = above(path).find((d) => existsSync(join(d, '.git')));
    if (!root) { if (above(path).some(yes)) return true; continue; }
    if (yes(root)) return true;
    // A worktree is trusted as the repository it belongs to.
    let main = null;
    try { main = /^gitdir:\s*(.+?)\/\.git\/worktrees\/[^/]+\s*$/.exec(readFileSync(join(root, '.git'), 'utf8'))?.[1] ?? null; } catch { /* a folder: not a worktree */ }
    if (main && yes(main)) return true;
  }
  return false;
}

// Whether the running host can hold tasks: it records what each session asks (protocol 2). One from before an update
// is still draining, and a task it ran could ask something nobody would see.
export const takesTasks = async (client) => { try { return (await client.status()).protocol >= 2; } catch { return false; } };

// A new task, run by the host from the start.
// `team`: its mark as a member of a team, with `channel` then holding that team's record.
export async function startTask({ dir, deps, channel, folder, brief, name, launch, effort = null, team = null, client = hostClient(dir) }) {
  if (!trusted(deps.home, folder)) throw new claude.HarnessError(`Claude Code didn't start a session in ${folder}: Workspace not trusted. Run \`claude\` in ${folder} once and accept the trust prompt, then retry.`);
  const task = { session_id: randomUUID(), folder, launch, name, ...(team ? { team } : {}) };
  await registerTask(client, { dir, deps, channel, task });
  // Set before the brief goes, so the first turn is made at it.
  if (effort) await client.effort(task.session_id, effort);
  // The brief is the user's side's first message to it.
  await client.send(task.session_id, { text: brief, from: 'person' });
  return task.session_id;
}

// Brings back a task whose process was let go, with channels' own words (given once it is idle): a teammate has to be
// running to get a message from another session.
export async function wakeTask({ dir, deps, channel, task, text, client = hostClient(dir) }) {
  await registerTask(client, { dir, deps, channel, task });
  return client.send(task.session_id, { uuid: messageId(`wake ${task.session_id} ${Math.floor(Date.now() / 60_000)}`), text, from: 'other' });
}

export async function renameTask({ dir, deps, channel, task, client = hostClient(dir) }) {
  if (await client.running()) await registerTask(client, { dir, deps, channel, task });
}

// One message for a hosted task. It goes at once, mid-turn too. `from`: 'person' for the user's own words, 'chat'
// for what the channel's chat wrote itself, which is never handed over as theirs (bin/relay.mjs).
// `later`: it waits for the turn under way to end instead (a host from before queueing would send it at once, so it
// is refused there).
export async function sendTask({ dir, deps, channel, task, text, from = 'person', later = false, client = hostClient(dir) }) {
  await registerTask(client, { dir, deps, channel, task });
  const protocol = later || from === 'chat' ? (await client.status()).protocol : null;
  if (later && !(protocol >= 3)) throw new Error(OLD_HOST);
  // A host still on the code from before the chat's own kind knows two: the chat's message goes as channels' own
  // there (given once the task is idle), never as the person's.
  const as = from === 'chat' && !(protocol >= 4) ? 'other' : from;
  return client.send(task.session_id, { text, from: as, ...(later ? { later } : {}) });
}

// What a session the host runs asks, in the shape of a prompt hook's record (bin/prompts.mjs), or null.
export function hostedPrompt(dir, sessionId) {
  const r = readJournal(dir).sessions[sessionId]?.requests?.find((x) => x.kind !== 'elicitation');
  return r ? { id: r.id, session_id: sessionId, kind: r.kind === 'question' ? 'question' : 'permission', tool: r.tool, input: r.input, asked_at: r.asked_at, host: true } : null;
}

export async function answerPrompt({ dir, record, answer, client = hostClient(dir) }) {
  let result = P.decisionFor(record, answer);
  if (!result) throw new Error('Answer each of its questions.');
  if (result.behavior === 'allow' && !result.updatedInput) result = { ...result, updatedInput: record.input };
  await client.answer(record.session_id, record.id, result);
  return 'applied';
}

// Takes over a task that runs as a background session or in a terminal from before, only while nothing of it is under
// way. Answers { hosted: true } or { hosted: false, why }.
export async function moveTask({ dir, deps, channel, task: t, client = hostClient(dir) }) {
  const sid = t.session_id;
  const live = readLive(deps.home).get(sid) ?? null;
  const running = live && alive(live.pid) ? live : null;
  // A running one is given what waits for it by its channel; one that has ended gets it from the host.
  if (running && waitingFor(dir, sid).length) return { hosted: false, why: 'a message waits for it' };
  const job = t.terminal ? claude.terminalJob(deps.home, sid, running) : claude.readJobs(deps.home).get(sid) ?? null;
  if (running) {
    if (!t.terminal && running.kind === 'interactive') return { hosted: false, why: 'it is open in Claude Code somewhere else' };
    const st = claude.sessionState(deps.home, sid, { live: running, job });
    if (running.status !== 'idle' || st.background || ['working', 'waiting_on_user', 'waiting_on_job'].includes(st.state)) return { hosted: false, why: `it isn’t idle (${st.state})` };
  }
  if (!findTranscript(deps.home, sid)) return { hosted: false, why: 'it has no transcript here' };
  const name = running?.nameSource === 'derived' ? t.name : job?.name || running?.name || t.name;
  if (t.terminal) {
    if (running) {
      try { process.kill(running.pid, 'SIGTERM'); } catch (err) { if (err.code !== 'ESRCH') return { hosted: false, why: `it couldn’t be stopped (${err.code ?? err.message})` }; }
      if (!(await exited(deps, running.pid, ATTEND.stopMs))) return { hosted: false, why: 'it didn’t stop' };
    }
  } else if (job?.job) {
    const left = await claude.stopOwn({ deps, sid, job: running ? job.job : null, ms: ATTEND.stopMs });
    if (left.length) return { hosted: false, why: 'a background process of it wouldn’t end' };
  }
  const was = { job: t.job ?? null, terminal: t.terminal ?? null };
  const mark = (fn) => updateStore(dir, (s) => { for (const c of s.channels) for (const x of c.tasks) if (x.machine === LOCAL && x.session_id === sid) fn(x); });
  mark((x) => { x.runs_on = 'host'; x.name = name; if (x.job) x.moved_from_job = x.job; x.job = null; delete x.terminal; });
  try {
    await registerTask(client, { dir, deps, channel, task: { ...t, name } });
    for (const m of waitingFor(dir, sid)) {
      await client.send(sid, { uuid: messageId(`waiting ${sid} ${m.id}`), text: m.content, from: relayOf(m.content)?.via === 'chat' ? 'chat' : 'person' });
      rmSync(join(inboxDir(dir, sid), `${m.id}.queued`), { force: true });
    }
  } catch (err) {
    mark((x) => { delete x.runs_on; x.job = was.job; if (was.terminal) x.terminal = was.terminal; });
    return { hosted: false, why: err.message };
  }
  return { hosted: true };
}

// Every chat not yet on the host moves to it as soon as it is free, with nothing to send it. `tried` keeps when
// each was last looked at: a busy one is looked at again after ATTEND.moveMs.
export async function moveIdle({ dir, deps, client, tried, log, now = Date.now() }) {
  const waiting = readStore(dir).channels.filter((c) => !c.archived_at && c.chat && c.chat.machine === LOCAL && !isHosted(c));
  for (const c of waiting) {
    if (now - (tried.get(c.id)?.at ?? -Infinity) < ATTEND.moveMs) continue;
    let r;
    try { r = await moveChat({ dir, deps, name: c.name, client }); } catch (err) { r = { hosted: false, why: err.message }; }
    const why = r.hosted ? null : r.why;
    // Said once, not every half minute.
    if (r.hosted) log(`#${c.name}: its chat moved here from its terminal`);
    else if (tried.get(c.id)?.why !== why) log(`#${c.name}: not moved yet: ${why}`);
    tried.set(c.id, { at: now, why });
  }
  // The open Claude Code tasks the same.
  if (!(await takesTasks(client))) return;
  for (const c of readStore(dir).channels.filter((x) => !x.archived_at)) {
    for (const t of c.tasks) {
      if (t.machine !== LOCAL || harnessId(t) !== DEFAULT_HARNESS || !t.session_id || isHostedTask(t) || t.dismissed_at || t.superseded_by || t.keep) continue;
      // One with no job and no terminal of ours is a session the person filed: theirs to open where they like.
      if (!t.job && !t.terminal) continue;
      if (now - (tried.get(t.session_id)?.at ?? -Infinity) < ATTEND.moveMs) continue;
      let r;
      try { r = await moveTask({ dir, deps, channel: c, task: t, client }); } catch (err) { r = { hosted: false, why: err.message }; }
      const why = r.hosted ? null : r.why;
      if (r.hosted) log(`#${c.name}: the task “${t.name}” moved here`);
      else if (tried.get(t.session_id)?.why !== why) log(`#${c.name}: the task “${t.name}” isn’t moved yet: ${why}`);
      tried.set(t.session_id, { at: now, why });
    }
  }
}

// A resolved task is not resumed or retried, and one that is doing nothing is let go: its process ends. A message to
// it brings it back.
export async function restResolved({ dir, client }) {
  const mine = new Set((await client.status()).sessions?.map((s) => s.id) ?? []);
  for (const c of readStore(dir).channels) {
    for (const t of c.tasks) {
      const since = t.dismissed_at ?? c.archived_at;
      if (!since || !isHostedTask(t) || !t.session_id || !mine.has(t.session_id)) continue;
      // A host still on the code from before an update has no `rest`.
      try { await client.rest(t.session_id, since); } catch { /* it takes the new code once idle */ }
      await client.forget(t.session_id);
    }
  }
}

// The same words are the same message to the host, however often they are handed over.
export function messageId(words) {
  const h = createHash('sha256').update(words).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// One look at one chat: its spec kept current, its tasks' events and routine runs handed to the host.
export async function attendChat({ dir, deps, channel: c, client, seen, log, now = Date.now() }) {
  const pidFile = listenLock(dir, c.id);
  // One listener for a channel: a terminal chat's own may still be ending.
  let other = 0;
  try { other = Number(readFileSync(pidFile, 'utf8')); } catch { /* none */ }
  if (other && other !== process.pid && alive(other)) return;
  if (other !== process.pid) writeFileSync(pidFile, `${process.pid}`);
  const id = c.chat.session_id;
  const key = `${c.name} ${id}`;
  const had = seen.get(c.id);
  if (!had || had.key !== key || now - had.at >= ATTEND.specMs) {
    await register(client, { dir, deps, channel: c });
    seen.set(c.id, { key, at: now });
  }
  const deliver = async (text) => {
    try {
      await client.send(id, { text, from: 'other' });
      deliver.why = null;
      log(`#${c.name}: handed over ${text.split('\n')[0]}`);
      return true;
    } catch (err) {
      deliver.why = `the session host didn’t take it (${err.message})`;
      return false;
    }
  };
  await listenTick({ dir, home: deps.home, deps, channelId: c.id, deliver, look: () => cloudLook({ dir, deps }), judge: ({ prompt }) => runJudge({ deps, prompt }) });
  // Task notices: each is a message of its own, which the host gives the chat once it is idle.
  const done = new Set();
  for (const n of dueNotices(dir, c.id, now)) {
    // A terminal chat's server pushed it, and the chat has it: it moved here before that was noted.
    if (n.pushed_at && noticeShown(deps.home, id, n.id)) { done.add(n.id); continue; }
    try { await client.send(id, { uuid: messageId(`notice ${c.id} ${n.id}`), text: `[task notice] ${n.text}`, from: 'other' }); } catch { break; }
    done.add(n.id);
  }
  if (done.size) updateStore(dir, (s) => { const x = s.channels.find((y) => y.id === c.id); if (x) x.notices = (x.notices ?? []).filter((n) => !done.has(n.id)); });
}

// `channels attend`: the host keeps it running beside it. Ends with RESTART once channels was updated, so that it
// runs the new code.
export async function attend({ dir, deps, client = hostClient(dir), once = false, log = (m) => console.error(m) }) {
  const build = readBuild(dir)?.id ?? null;
  const seen = new Map();
  const tried = new Map();
  let over = false;
  const stop = () => { over = true; };
  for (const sig of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.once(sig, stop);
  // Everything is there from the start: the web app has no other way to make it.
  try { ensureEverything(dir); } catch (err) { log(err.message); }
  while (!over) {
    if ((readBuild(dir)?.id ?? null) !== build) return RESTART;
    let channels = [];
    try { channels = readStore(dir).channels.filter((c) => !c.archived_at && isHosted(c)); } catch (err) { log(err.message); }
    // A chat given back since the last look: its listener's lock is let go.
    for (const id of seen.keys()) if (!channels.some((c) => c.id === id)) { dropOwnLock(dir, id); seen.delete(id); }
    if (await client.running()) {
      try { await moveIdle({ dir, deps, client, tried, log }); await restResolved({ dir, client }); } catch (err) { log(err.message); }
      for (const c of channels) {
        try { await attendChat({ dir, deps, channel: c, client, seen, log }); } catch (err) { log(`#${c.name}: ${err.message}`); }
      }
      if (channels.length && cloudOn()) probeAttachLater({ dir, deps })?.catch(() => {});
    }
    if (once) break;
    await deps.sleep(LISTEN.pollMs);
  }
  for (const id of seen.keys()) dropOwnLock(dir, id);
  return 0;
}
