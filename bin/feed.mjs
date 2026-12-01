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
export const FEED_WAIT = { pushMs: 10_000, pollMs: 250 };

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

// Leaves a message in a task's inbox and waits for its feed to push it: true once pushed, false (and the message
// taken back) when no feed took it in time.
// `wake` (a stopped task): run once the message is in, to start the task so its feed takes it.
export async function sendToFeed({ store, sessionId, content, meta = {}, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), wait = FEED_WAIT, wake = null }) {
  const dir = inboxDir(store, sessionId);
  mkdirSync(dir, { recursive: true });
  const id = `${now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tmp = join(dir, `.${id}.tmp`);
  writeFileSync(tmp, JSON.stringify({ id, content, meta, at: new Date(now()).toISOString() }));
  renameSync(tmp, join(dir, `${id}.json`));
  if (wake) {
    try { await wake(); } catch (err) { try { rmSync(join(dir, `${id}.json`)); } catch { /* taken */ } throw err; }
  }
  for (let k = Math.ceil(wait.pushMs / wait.pollMs); k >= 0; k--) {
    if (existsSync(join(dir, `${id}.pushed`))) { rmSync(join(dir, `${id}.pushed`), { force: true }); return true; }
    if (k) await sleep(wait.pollMs);
  }
  try { renameSync(join(dir, `${id}.json`), join(dir, `${id}.taken-back`)); rmSync(join(dir, `${id}.taken-back`), { force: true }); return false; } catch {
    // The feed took it at the last moment.
    rmSync(join(dir, `${id}.pushed`), { force: true });
    return true;
  }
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
