// A channel's chat run by the session host (bin/host/) instead of a terminal: what the host is told to run, moving a
// chat there and back, and `channels attend`, which does for those chats what a terminal chat's listener does
// (task notices, routine runs, the prompt kept current). docs/programmatic-sessions-research.md.
//
// A chat the host runs is marked `chat.runs_on: "host"` in the store. It is the same Claude Code session, with the
// same id and transcript; only who runs it changes, and one of the two runs it at a time: while it is marked, `channels
// chat` opens nothing.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  chatBusy, chatHarnessOf, chatPrompt, chatRunning, chatSettings, cloudLook, cloudOn, listenTick, LISTEN, LOCAL, probeAttachLater,
  readBuild, readStore, RESTART, runJudge, updateStore, useChatHarness,
} from './channels.mjs';
import { alive, exited, findTranscript, readLive } from './harness/claude.mjs';
import { DEFAULT_HARNESS } from './harness/index.mjs';
import { hostClient } from './host/client.mjs';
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

const listenLock = (dir, id) => join(dir, `listen-${id}.pid`);
function dropOwnLock(dir, id) {
  const file = listenLock(dir, id);
  try { if (existsSync(file) && Number(readFileSync(file, 'utf8')) === process.pid) rmSync(file, { force: true }); } catch { /* gone */ }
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
  const notices = readStore(dir).channels.find((x) => x.id === c.id)?.notices ?? [];
  const done = new Set();
  for (const n of notices) {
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
  while (!over) {
    if ((readBuild(dir)?.id ?? null) !== build) return RESTART;
    let channels = [];
    try { channels = readStore(dir).channels.filter((c) => !c.archived_at && isHosted(c)); } catch (err) { log(err.message); }
    // A chat given back since the last look: its listener's lock is let go.
    for (const id of seen.keys()) if (!channels.some((c) => c.id === id)) { dropOwnLock(dir, id); seen.delete(id); }
    if (await client.running()) {
      try { await moveIdle({ dir, deps, client, tried, log }); } catch (err) { log(err.message); }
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
