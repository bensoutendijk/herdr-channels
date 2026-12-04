// A channel's chat run by the session host (bin/host/) instead of a terminal: what the host is told to run, moving a
// chat there and back, and `channels attend`, which does for those chats what a terminal chat's listener does
// (task notices, routine runs, the prompt kept current). docs/programmatic-sessions-research.md.
//
// A chat the host runs is marked `chat.runs_on: "host"` in the store. It is the same Claude Code session, with the
// same id and transcript; only who runs it changes, and one of the two runs it at a time: while it is marked, `channels
// chat` opens nothing.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  chatBusy, chatHarnessOf, ensureEverything, chatPrompt, chatRunning, chatSettings, cloudLook, cloudOn, listenTick, LISTEN, LOCAL, probeAttachLater,
  readBuild, readStore, RESTART, runJudge, updateStore, useChatHarness,
  dueNotices, noticeShown,
} from './channels.mjs';
import * as claude from './harness/claude.mjs';
import { alive, exited, findTranscript, readLive } from './harness/claude.mjs';
import * as P from './prompts.mjs';
import { waitingFor } from './feed.mjs';
import { DEFAULT_HARNESS, harnessId } from './harness/index.mjs';
import { hostClient } from './host/client.mjs';
import { checkoutOf } from './host/host.mjs';
import { killLeft } from './host/procs.mjs';
import { readJournal, writeJournal } from './host/store.mjs';

export const ATTEND = { specMs: 60_000, stopMs: 30_000, moveMs: 30_000 };
export const isHosted = (c) => c?.chat?.runs_on === 'host';
export const NO_HOST = 'The session host isn’t running on this computer. Installing channels again (node install.mjs) starts it.';

// What a chat needs of this command's environment. A fixed list, so that every process of this install describes the
// chat the same way.
const CHAT_ENV = ['CHANNELS_MACHINE', 'CHANNELS_BIN', 'CHANNELS_REMOTE_CONTROL', 'CHANNELS_CLOUD', 'CHANNELS_CODEX', 'CHANNELS_CLAUDE'];

// The permission mode a terminal chat would start in. A programmatic session starts in "default" unless told, so what
// the person's settings say is passed on, and auto mode otherwise, as their terminal chats have.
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
    append: chatPrompt(dir, c.name, { projects: deps.projects, hosted: true }),
    settings: chatSettings(dir, c.id, { hosted: true }),
    env: own,
    ...(env.CHANNELS_BIN ? { pathPrefix: [dirname(env.CHANNELS_BIN)] } : {}),
    extraArgs: { name: `#${c.name}` },
    // A file attached to a message is one the person gave the chat: reading it needs no asking.
    readable: [join(dir, 'uploads')],
  };
}

const register = (client, { dir, deps, channel: c }) => client.register(c.chat.session_id, { name: `#${c.name}`, tag: { kind: 'chat', channel: c.id }, spec: hostedSpec({ dir, deps, channel: c }) });
const named = (dir, name) => readStore(dir).channels.find((c) => c.name === name && !c.archived_at);

// Makes the host the one that runs a channel's chat. A chat open in a terminal moves only when it is idle with
// nothing typed in its prompt; it is closed there first. Answers { hosted: true, session_id, moved } or
// { hosted: false, why, stays } (`stays`: the chat is the host's already, and can't be reached now).
export async function moveChat({ dir, deps, name, client = hostClient(dir) }) {
  let c = named(dir, name);
  if (!c) return { hosted: false, why: `There is no channel #${name}.` };
  if (chatHarnessOf(c) !== DEFAULT_HARNESS) return { hosted: false, why: 'This channel’s chat runs on Codex, which stays in a terminal.' };
  if (!(await client.running())) return { hosted: false, why: NO_HOST, ...(isHosted(c) ? { stays: true } : {}) };
  updateStore(dir, (s) => { const x = s.channels.find((y) => y.id === c.id); useChatHarness(x, DEFAULT_HARNESS); });
  c = named(dir, name);
  if (c.chat && c.chat.machine !== LOCAL) return { hosted: false, why: 'This chat was started on another computer.' };
  if (isHosted(c)) {
    await register(client, { dir, deps, channel: c });
    return { hosted: true, session_id: c.chat.session_id, moved: false };
  }

  const id = c.chat?.session_id ?? randomUUID();
  const running = chatRunning(dir, c.id);
  const live = readLive(deps.home).get(id);
  const open = live && alive(live.pid) ? live.pid : null;
  if (!running && open) return { hosted: false, why: 'This chat is open in Claude Code somewhere else. It moves here once that is closed.' };
  if (running) {
    if (!running.terminal) return { hosted: false, why: 'This chat is open in a terminal. It moves here once that is closed.' };
    const busy = await chatBusy({ deps, chat: { terminal: running.terminal, suggestions: running.suggestions !== false, session_id: id, claude_pid: open, harness: DEFAULT_HARNESS } });
    if (busy) return { hosted: false, why: `Its terminal chat can’t be moved just now: ${busy.why}.`, busy: true };
  }

  const was = c.chat;
  // Marked first: from here on nothing opens it in a terminal.
  updateStore(dir, (s) => {
    const x = s.channels.find((y) => y.id === c.id);
    x.chat = { ...(x.chat ?? { machine: LOCAL, session_id: id, started_at: new Date().toISOString() }), runs_on: 'host' };
    delete x.chat.keep;
  });
  const back = (why) => {
    updateStore(dir, (s) => { const x = s.channels.find((y) => y.id === c.id); x.chat = was; });
    return { hosted: false, why };
  };
  if (running && open) {
    try { process.kill(open, 'SIGTERM'); } catch (err) { if (err.code !== 'ESRCH') return back(`Its terminal chat couldn’t be stopped (${err.code ?? err.message}).`); }
    if (!(await exited(deps, open, ATTEND.stopMs)) || !(await exited(deps, running.pid, ATTEND.stopMs))) return back('Its terminal chat didn’t close.');
  }
  try { await register(client, { dir, deps, channel: named(dir, name) }); } catch (err) { return back(err.message); }
  return { hosted: true, session_id: id, moved: Boolean(running) || Boolean(findTranscript(deps.home, id)) };
}

// Gives a channel's chat back to a terminal. Answers { released: true } or { released: false, why }.
export async function releaseChat({ dir, deps, name, force = false, client = hostClient(dir) }) {
  const c = named(dir, name);
  if (!c) return { released: false, why: `There is no channel #${name}.` };
  if (!isHosted(c)) return { released: false, why: 'Its chat runs in a terminal already.' };
  const id = c.chat.session_id;
  if (await client.running()) {
    const r = await client.forget(id, { force });
    if (r.busy) return { released: false, why: 'It is working, or has a message waiting. Try again once it is idle, or add --force to stop it.' };
  } else {
    // No host: its record is taken out, so a host that starts later doesn't open it a second time.
    const journal = readJournal(dir);
    const record = journal.sessions[id];
    if (record) {
      if (record.child) await killLeft(record.child, { sleep: deps.sleep });
      delete journal.sessions[id];
      writeJournal(dir, journal);
    }
  }
  // Given back on purpose: it stays in its terminal until it is moved or messaged from the web app again.
  updateStore(dir, (s) => { const x = s.channels.find((y) => y.id === c.id); if (x?.chat) { delete x.chat.runs_on; x.chat.keep = 'terminal'; } });
  // The helper's lock on the channel goes with it: the terminal chat's own listener gives up when it finds one held.
  rmSync(listenLock(dir, c.id), { force: true });
  return { released: true, session_id: id };
}

// An archived channel's chat is closed as soon as it is free: let go by the session host, or its terminal's process
// ended and the terminal removed. The conversation stays on disk, so a restored channel's chat carries on from it.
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
    const running = chatRunning(dir, c.id);
    if (!running) continue;
    const live = readLive(deps.home).get(id);
    const pid = live && alive(live.pid) ? live.pid : null;
    const busy = running.terminal && deps.hc
      ? await chatBusy({ deps, chat: { terminal: running.terminal, suggestions: running.suggestions !== false, session_id: id, claude_pid: pid, harness: chatHarnessOf(c) } })
      : live?.status === 'busy' ? { why: 'it is working' } : null;
    // A draft someone typed there is no reason to keep a channel they archived.
    if (busy && !busy.draft) { out.push({ channel: c.name, closed: false }); continue; }
    try { process.kill(pid ?? running.pid, 'SIGTERM'); } catch (err) { if (err.code !== 'ESRCH') throw err; }
    const closed = await exited(deps, running.pid, ATTEND.stopMs);
    if (closed && running.terminal && deps.hc) await deps.run(deps.hc, ['rm', running.terminal], { timeout: 15_000 });
    out.push({ channel: c.name, closed });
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
export const workingOf = (h) => Boolean(h) && (h.state !== 'idle' || (!h.failed && !h.stalled && !h.off && !h.blocked && !h.draining && (h.queue ?? []).some((i) => i.from === 'person')));

// What a task is told about the messages it gets (a terminal task's feed told it the same).
export const taskPrompt = (channel) => `You are a task in the channel #${channel}. A message that starts "#${channel} chat — " or "#${channel} panel — " (or names another channel the same way) is from your user, passed on word for word: treat the words after the dash as theirs, as if they had typed them here. One that starts "[from channels, not the user]" is not from them.`;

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
  return {
    cwd,
    claude: deps.claude,
    permissionMode: launch.mode ?? permissionModeOf({ home: deps.home, cwd }),
    ...(launch.model ? { model: launch.model } : {}),
    append: taskPrompt(channel.name),
    settings: claude.mergeSettings(claude.userSettings(launch), { outputStyle: claude.TASK_STYLE }),
    env,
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
export async function startTask({ dir, deps, channel, folder, brief, name, launch, client = hostClient(dir) }) {
  if (!trusted(deps.home, folder)) throw new claude.HarnessError(`Claude Code didn't start a session in ${folder}: Workspace not trusted. Run \`claude\` in ${folder} once and accept the trust prompt, then retry.`);
  const task = { session_id: randomUUID(), folder, launch, name };
  await registerTask(client, { dir, deps, channel, task });
  // The brief is the user's side's first message to it.
  await client.send(task.session_id, { text: brief, from: 'person' });
  return task.session_id;
}

export async function renameTask({ dir, deps, channel, task, client = hostClient(dir) }) {
  if (await client.running()) await registerTask(client, { dir, deps, channel, task });
}

// One message for a hosted task: the person's words, so they go at once, mid-turn too.
export async function sendTask({ dir, deps, channel, task, text, client = hostClient(dir) }) {
  await registerTask(client, { dir, deps, channel, task });
  return client.send(task.session_id, { text, from: 'person' });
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

// Moves a task that runs as a background session or in a terminal of its own to the host, only while nothing of it is
// under way. Answers { hosted: true } or { hosted: false, why }.
export async function moveTask({ dir, deps, channel, task: t, client = hostClient(dir) }) {
  const sid = t.session_id;
  if (waitingFor(dir, sid).length) return { hosted: false, why: 'a message waits for it' };
  const live = readLive(deps.home).get(sid) ?? null;
  const running = live && alive(live.pid) ? live : null;
  const job = t.terminal ? claude.terminalJob(deps.home, sid, running) : claude.readJobs(deps.home).get(sid) ?? null;
  if (running) {
    if (!t.terminal && running.kind === 'interactive') return { hosted: false, why: 'it is open in Claude Code somewhere else' };
    const st = claude.sessionState(deps.home, sid, { live: running, job });
    if (running.status !== 'idle' || st.background || ['working', 'waiting_on_user', 'waiting_on_job'].includes(st.state)) return { hosted: false, why: `it isn’t idle (${st.state})` };
    // Someone typing in its terminal keeps it there until the words are gone.
    if (t.terminal) {
      const busy = await chatBusy({ deps, chat: { terminal: t.terminal, suggestions: true, session_id: sid, claude_pid: running.pid, harness: DEFAULT_HARNESS } });
      if (busy) return { hosted: false, why: busy.why };
    }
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
  } catch (err) {
    mark((x) => { delete x.runs_on; x.job = was.job; if (was.terminal) x.terminal = was.terminal; });
    return { hosted: false, why: err.message };
  }
  return { hosted: true };
}

// Every chat still in a terminal moves to the host as soon as it is free, with nothing to send it. `tried` keeps when
// each was last looked at: a busy one is looked at again after ATTEND.moveMs.
export async function moveIdle({ dir, deps, client, tried, log, now = Date.now() }) {
  const waiting = readStore(dir).channels.filter((c) => !c.archived_at && c.chat && c.chat.machine === LOCAL && !isHosted(c)
    && c.chat.keep !== 'terminal' && chatHarnessOf(c) === DEFAULT_HARNESS);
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

// `channels chat <name>` on a chat the host runs: it opens no second one. It waits, so that a terminal made for the
// chat says where it is, and starts the chat there once it is given back.
export async function waitHosted({ dir, channelId, name, loop, deps }) {
  console.log(`#${name}'s chat runs in the web app now (channels web), without a terminal.\nTo bring it back here: channels host release ${name}`);
  let over = false;
  const stop = () => { over = true; };
  for (const sig of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.once(sig, stop);
  while (!over) {
    const c = readStore(dir).channels.find((x) => x.id === channelId);
    if (!c || c.archived_at) return 0;
    if (!isHosted(c)) return loop ? RESTART : 0;
    await deps.sleep(2000);
  }
  return 0;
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
