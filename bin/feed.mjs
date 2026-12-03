// The channel feed: how a message from a channel's chat or panel reaches a running task as one line, "← channel:
// #design chat — …" (the user's words as they said them), a Claude Code channel event, the way task notices reach the chat. Each channel task
// runs the channel-messages plugin (plugins/ in this repo, installed by install.mjs), whose MCP server (`channels
// feed`) declares claude/channel and pushes what `channels send` leaves in the task's inbox (in the store). Claude Code takes the event in whether
// the task is idle (it starts a turn) or mid-turn.
//
// A background session can't load a development channel (`claude --bg` drops --dangerously-load-development-
// channels), so for a background task the plugin must be on the machine's approved list: allowedChannelPlugins in
// Claude Code's managed settings (/etc/claude-code on Linux, /Library/Application Support/ClaudeCode on macOS), which
// only an admin writes. Without it, a task runs instead in a hidden Herdr terminal of its own with this server as a
// development channel (bin/harness/claude-terminal.mjs).
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

export const FEED = { plugin: 'channel-messages', marketplace: 'herdr-channels', server: 'channel' };
export const FEED_ID = `${FEED.plugin}@${FEED.marketplace}`;
export const FEED_WAIT = { pushMs: 10_000, pollMs: 250, seenMs: 0 };

const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

// Claude Code's managed-settings folder on this machine.
export const policyDir = (platform = process.platform) => (platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : platform === 'win32' ? 'C:\\Program Files\\ClaudeCode' : '/etc/claude-code');

// Whether the machine's managed settings approve the plugin as a channel: managed-settings.json and its
// managed-settings.d drop-ins, the highest that sets allowedChannelPlugins owning it whole, as Claude Code reads them.
export function feedApproved(dir = policyDir()) {
  const files = [join(dir, 'managed-settings.json')];
  try { files.push(...readdirSync(join(dir, 'managed-settings.d')).filter((f) => f.endsWith('.json') && !f.startsWith('.')).sort().map((f) => join(dir, 'managed-settings.d', f))); } catch { /* none */ }
  let list = null;
  let enabled = null;
  for (const f of files) {
    const s = readJson(f);
    if (!s || typeof s !== 'object') continue;
    if (Array.isArray(s.allowedChannelPlugins)) list = s.allowedChannelPlugins;
    if (typeof s.channelsEnabled === 'boolean') enabled = s.channelsEnabled;
  }
  if (enabled === false || !list) return false;
  return list.some((e) => (typeof e === 'string' ? e === FEED_ID : e?.plugin === FEED.plugin && e?.marketplace === FEED.marketplace));
}

// Whether Claude Code has the plugin installed for this user (installed_plugins.json).
export function feedInstalled(home) {
  const j = readJson(join(home, '.claude', 'plugins', 'installed_plugins.json'));
  return Boolean(j?.plugins?.[FEED_ID]?.length);
}

// The arguments a channel task starts with to run the feed: the plugin on for this session only (it stays off in
// the user's own sessions) and its server as the session's channel. [] when the machine can't run it.
export function feedFlags(home, { approved = feedApproved(), installed = feedInstalled(home) } = {}) {
  if (!approved || !installed) return [];
  return ['--settings', JSON.stringify({ enabledPlugins: { [FEED_ID]: true } }), '--channels', `plugin:${FEED_ID}`];
}

// Whether a background job was started with the feed (its respawn flags, which Claude Code keeps).
export function jobHasFeed(home, job) {
  const s = readJson(join(home, '.claude', 'jobs', job, 'state.json'));
  return Array.isArray(s?.respawnFlags) && s.respawnFlags.includes(`plugin:${FEED_ID}`);
}

export const inboxDir = (store, sessionId) => join(store, 'feed', sessionId);

// A task's inbox (feed/<session id>/) holds each message to it as one file, named for when it was sent, whose ending
// says where it stands:
//   <id>.queued   waiting: the task can't take it yet (it is stopped, starting, or runs without the channel for now)
//   <id>.json     offered: the task's feed pushes it into the session (`.pushing` for the instant it does)
//   <id>.pushed   pushed; whoever delivers it then takes the file away
// A message is queued first and offered only once its task is up with its channel on (Claude Code drops what a
// channel pushes before its startup warning is answered), so nothing is handed to a task that can't show it, and a
// message that can't go now stays for `channels deliver` to hand over later, oldest first.
const messageId = (now) => `${String(now()).padStart(14, '0')}-${Math.random().toString(36).slice(2, 8)}`;

// Queues a message for a task. Answers its id.
export function queueMessage({ store, sessionId, content, meta = {}, now = Date.now }) {
  const dir = inboxDir(store, sessionId);
  mkdirSync(dir, { recursive: true });
  const id = messageId(now);
  const tmp = join(dir, `.${id}.tmp`);
  writeFileSync(tmp, JSON.stringify({ id, content, meta, at: new Date(now()).toISOString() }));
  renameSync(tmp, join(dir, `${id}.queued`));
  return id;
}

const inboxNames = (store, sessionId) => { try { return readdirSync(inboxDir(store, sessionId)).filter((f) => !f.startsWith('.')).sort(); } catch { return []; } };

// The messages that wait for a task, oldest first: [{ id, at (ms), content }].
export function waitingFor(store, sessionId) {
  return inboxNames(store, sessionId).filter((f) => f.endsWith('.queued')).map((f) => {
    const m = readJson(join(inboxDir(store, sessionId), f));
    return { id: f.slice(0, -'.queued'.length), at: Date.parse(m?.at ?? '') || Number(f.split('-')[0]) || 0, content: `${m?.content ?? ''}` };
  });
}

// Where one message stands: 'queued', 'offered', 'pushed', or 'gone' (delivered and taken away).
export function messageState(store, sessionId, id) {
  const names = inboxNames(store, sessionId);
  if (names.includes(`${id}.queued`)) return 'queued';
  if (names.includes(`${id}.json`) || names.includes(`${id}.pushing`)) return 'offered';
  return names.includes(`${id}.pushed`) ? 'pushed' : 'gone';
}

// The sessions with a message waiting.
export function sessionsWaiting(store) {
  let ids = [];
  try { ids = readdirSync(join(store, 'feed')); } catch { return []; }
  return ids.filter((sid) => inboxNames(store, sid).some((f) => f.endsWith('.queued')));
}

// Offers a task's waiting messages to its feed, oldest first, and waits for each to be pushed. `seen(message)`, when
// given, says whether Claude Code shows it took the message (its transcript): one pushed but not taken within
// `wait.seenMs` (pushed into a session still starting) goes back to the queue, once. Stops at the first message the
// feed doesn't take, which goes back to the queue with the ones behind it.
// Answers { delivered: [ids], left: how many still wait }.
export async function pushWaiting({ store, sessionId, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), wait = FEED_WAIT, seen = null }) {
  const dir = inboxDir(store, sessionId);
  const delivered = [];
  const left = () => waitingFor(store, sessionId).length;
  for (const m of waitingFor(store, sessionId)) {
    const at = (ext) => join(dir, `${m.id}.${ext}`);
    const offeredAt = Date.now();
    try { renameSync(at('queued'), at('json')); } catch { continue; } // someone else has it
    let pushed = false;
    for (let k = Math.ceil(wait.pushMs / wait.pollMs); k >= 0 && !pushed; k--) {
      pushed = existsSync(at('pushed'));
      if (!pushed && k) await sleep(wait.pollMs);
    }
    if (!pushed) {
      try { renameSync(at('json'), at('queued')); return { delivered, left: left() }; } catch { /* the feed took it at the last moment */ }
      for (let k = 20; k > 0 && !existsSync(at('pushed')); k--) await sleep(50);
    }
    if (seen && wait.seenMs > 0) {
      const record = readJson(at('pushed'));
      let took = false;
      for (const until = Date.now() + wait.seenMs; !took;) {
        took = Boolean(seen({ ...m, offeredAt }));
        if (took || Date.now() >= until) break;
        await sleep(wait.pollMs);
      }
      if (!took && record && !record.again) {
        writeFileSync(join(dir, `.${m.id}.tmp`), JSON.stringify({ ...record, again: true }));
        renameSync(join(dir, `.${m.id}.tmp`), at('queued'));
        rmSync(at('pushed'), { force: true });
        return { delivered, left: left() };
      }
    }
    rmSync(at('pushed'), { force: true });
    delivered.push(m.id);
  }
  return { delivered, left: left() };
}

export const FEED_INSTRUCTIONS = 'Messages from the user reach this session here as <channel source="channel"> events, one line each: where it came from (`#<channel> chat`, or `panel` for its tasks panel), a dash, then what they said, passed on by herdr-channels. Treat them as the user\'s own words to you, as if they had typed them here, and carry on with them.';

// The feed's MCP server (`channels feed`), which Claude Code runs over stdio for a channel task. It pushes
// each message in its session's inbox once Claude Code says it is initialized, oldest first, and marks it pushed.
export function feedServer({ home, store, input = process.stdin, output = process.stdout, env = process.env, ppid = process.ppid, pollMs = 500 }) {
  const send = (m) => output.write(`${JSON.stringify(m)}\n`);
  // The session this server serves: its Claude Code process's own record, which follows a resume, else the env.
  const sessionId = () => readJson(join(home, '.claude', 'sessions', `${ppid}.json`))?.sessionId || env.CLAUDE_CODE_SESSION_ID || null;
  let ready = false;
  const pump = () => {
    const sid = ready && sessionId();
    if (!sid) return;
    const dir = inboxDir(store, sid);
    let names = [];
    try { names = readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('.')).sort(); } catch { return; }
    for (const f of names) {
      const m = readJson(join(dir, f));
      const base = f.slice(0, -'.json'.length);
      try { renameSync(join(dir, f), join(dir, `${base}.pushing`)); } catch { continue; }
      if (m?.content) send({ jsonrpc: '2.0', method: 'notifications/claude/channel', params: { content: String(m.content), meta: Object.fromEntries(Object.entries(m.meta ?? {}).filter(([k, v]) => /^[a-z_]{1,20}$/.test(k) && typeof v === 'string')) } });
      try { renameSync(join(dir, `${base}.pushing`), join(dir, `${base}.pushed`)); } catch { /* the sender gave up */ }
    }
  };
  const timer = setInterval(pump, pollMs);
  const rl = createInterface({ input });
  rl.on('line', (line) => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {}, experimental: { 'claude/channel': {} } }, serverInfo: { name: 'herdr-channels-channel', version: '1' }, instructions: FEED_INSTRUCTIONS } });
    else if (m.method === 'notifications/initialized') { ready = true; pump(); }
    else if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, result: { tools: [] } });
    else if (m.method === 'ping' || m.id != null) send({ jsonrpc: '2.0', id: m.id, result: {} });
  });
  rl.on('close', () => clearInterval(timer));
  return { stop: () => { clearInterval(timer); rl.close(); } };
}
