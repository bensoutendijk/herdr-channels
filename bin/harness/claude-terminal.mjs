// Claude Code tasks in hidden Herdr terminals: how a task runs where the channel feed (bin/feed.mjs) can't be a
// background session's channel. A background session (`claude --bg`) loads only channels the machine's managed
// settings approve: `--bg`, `--resume` and `/background` all restart the session in a daemon worker that drops
// --dangerously-load-development-channels. A Mac whose admin hasn't approved the channel-messages plugin (an
// org-managed one) runs each Claude Code task instead as a plain `claude` in a herdr-core terminal of its own, started
// in the background (`hc run --bg`) like the channel's chat, so no tab or window shows it. It loads the feed as a
// development channel, the way the chat loads its notices server, and the warning Claude Code shows for that at every
// start is answered here, as the chat's listener answers its own. Opening the task in the panel shows that terminal.
//
// Such a session has no background job, so nothing in ~/.claude/jobs says where it stands. `termJob` makes the record
// a job would have from what Claude Code does write: its running process's record (~/.claude/sessions, busy, idle or
// waiting on a dialog) and its transcript, whose last message is read the way Claude Code's background worker reads
// it (endOf): a turn that ended asking something is "blocked", with what it asks; "failed: …" is a failure; anything
// else is done.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FEED, FEED_INSTRUCTIONS } from '../feed.mjs';

// The terminal a task runs in: named for its session, so it is found again by name (herdr-core never gives two live
// terminals the same name).
export const termName = (sessionId) => `task-${`${sessionId}`.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12)}`;

// What a start waits for: the session's own record of its process (it is up), and its startup prompts answered.
// `quietMs`: how long a start with no warning on screen is waited out before it counts as up without one.
export const TERM = { upMs: 60_000, pollMs: 400, quietMs: 15_000 };

// The variables a Claude Code session sets for programs it runs (cleanEnv in claude.mjs): a task started from the
// chat's Bash would otherwise run as that session's child. herdr-core may pass the caller's environment on, so the
// terminal's program takes them out itself.
const UNSET = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_BRIDGE_SESSION_ID', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_JOB_DIR', 'CLAUDE_PID', 'CLAUDE_EFFORT',
  'CLAUDE_CODE_SESSION_KIND'];

// The feed as this session's development channel: its MCP server (`channels feed`, this repo's command under this
// node, reading the store at `dir`) and the flag that lets it push.
export function feedDevArgs(dir) {
  const server = { command: process.execPath, args: [fileURLToPath(new URL('../channels.mjs', import.meta.url)), 'feed'], env: { CHANNELS_DIR: dir } };
  return ['--mcp-config', JSON.stringify({ mcpServers: { [FEED.server]: server } }), '--dangerously-load-development-channels', `server:${FEED.server}`];
}

// The session's claude arguments: a new session with `brief` as its first message (`--session-id`), or one resumed
// with no prompt (`resume`), which takes the feed's waiting message as it starts. Everything is passed again on a
// resume: a plain `claude --resume` keeps none of the flags it was started with. `settings` is merged with the
// task's own (no agents view in a task's terminal: leaving the prompt with ← stays in the task). The fullscreen layout
// (`tui`), as a `claude --bg` task always has and the chat is given too (chatSettings in bin/channels.mjs): this is a
// foreground session, where Claude Code's own default follows the user's `tui` setting and differs by account and
// machine, and in the classic layout the panel's view of the task scrolls as one long page with the prompt at its end
// instead of keeping the prompt at the foot of the pane.
export function terminalArgs({ dir, sessionId, resume = false, name, mode = null, model = null, remote = false, settings = {}, args = [], brief = null }) {
  return [
    ...(resume ? ['--resume', sessionId] : ['--session-id', sessionId]),
    ...(remote ? ['--remote-control', name] : []), '-n', name,
    ...(mode ? ['--permission-mode', mode] : []), ...(model ? ['--model', model] : []),
    '--settings', JSON.stringify({ disableAgentView: true, tui: 'fullscreen', ...settings }),
    // The feed's own word on its events, in the session's system prompt too: an MCP server's instructions alone left
    // a task taking the user's messages for unverified ones.
    '--append-system-prompt', FEED_INSTRUCTIONS,
    ...feedDevArgs(dir),
    // The task's own other claude flags (`channels start --claude-arg`), on every start.
    ...args,
    // The brief goes after `--`, so one that starts with "-" isn't read as options.
    ...(brief != null && !resume ? ['--', brief] : []),
  ];
}

// What Claude Code shows at start that the session waits on: its warning about a development channel (answered with
// its first option, "I am using this for local development", as the chat's listener does); in a folder it hasn't
// been told to trust, the trust question (answered "Yes, I trust this folder": a background session asks nothing
// there either); and Code Mode's first-time question (answered "Yes, turn on Code Mode"). null when none is on screen.
export function startupPrompt(screen) {
  const s = `${screen ?? ''}`;
  if (/Loading development channels/.test(s) && /I am using this for local development/.test(s)) return { what: 'dev-channel', keys: ['enter'] };
  // A Code Mode task (issue #87): the first time Code Mode starts on a machine, Claude Code asks to turn it on, with
  // "No, start without it" first. The answer is "Yes, turn on Code Mode"; it then restarts itself in Code Mode.
  if (/Yes, turn on Code Mode/.test(s) && /No, start without it/.test(s)) {
    const onYes = /❯\s*(?:\d\.\s*)?Yes, turn on Code Mode/.test(s);
    return { what: 'code-mode', keys: onYes ? ['enter'] : ['down', 'enter'] };
  }
  if (/Yes, I trust this folder/.test(s) && /trust/i.test(s)) {
    // The cursor starts on "No, exit"; the answer is the option below it.
    const onYes = /❯\s*(?:\d\.\s*)?Yes, I trust this folder/.test(s);
    return { what: 'trust', keys: onYes ? ['enter'] : ['down', 'enter'] };
  }
  return null;
}

// Starts (or, with `resume`, starts again) a task's session in its hidden terminal, answers its startup prompts, and
// waits for its process's record. `claudeBin` is the claude to run (a full path: the terminal's PATH is
// herdr-core's). Answers { terminal: its name, address }. Throws an Error with a message for the user.
export async function launch({ deps, dir, cwd, sessionId, claudeBin, resume = false, name, mode, model, remote, settings, args = [], brief, readLive }) {
  const term = termName(sessionId);
  // A terminal under its name that still runs is the task: a second claude on the same session would be a copy.
  const there = await getTerm(deps, term);
  // One still starting (another send or the panel started it a moment ago) is waited for, its prompts answered.
  if (there) {
    if (readLive(deps.home).get(sessionId)) {
      // Up, unless a startup prompt is still on its screen (something else started it a moment ago): answered here.
      const r = await deps.run(deps.hc, ['read', there.address], { timeout: 15_000 });
      if (r.code === 0 && startupPrompt(r.out)) await answerStartup({ deps, address: there.address, sessionId, readLive, wait: { ...TERM, upMs: 20_000, quietMs: 0 } });
      return { terminal: term, address: there.address, already: true };
    }
    try {
      await answerStartup({ deps, address: there.address, sessionId, readLive, wait: { ...TERM, upMs: 20_000 } });
      return { terminal: term, address: there.address, already: true };
    } catch { await deps.run(deps.hc, ['kill', there.address], { timeout: 15_000 }); }
  }
  const argv = ['/usr/bin/env', ...UNSET.flatMap((k) => ['-u', k]), claudeBin, ...terminalArgs({ dir, sessionId, resume, name, mode, model, remote, settings, args, brief })];
  const r = await deps.run(deps.hc, ['run', '--bg', '--json', '--no-parent', '--no-notify', '--name', term, '--label', `channels.task=${sessionId}`, '--cwd', cwd, '--', ...argv], { timeout: 30_000 });
  let address = null;
  try { address = JSON.parse(r.out).address ?? null; } catch { /* below */ }
  if (r.code !== 0 || !address) throw new Error(`herdr-core didn't start a terminal for it: ${oneLine(r.err || r.out || `hc exited ${r.code}`).slice(0, 240)}`);
  await answerStartup({ deps, address, sessionId, readLive });
  return { terminal: term, address };
}

// Answers the session's startup prompts until its process's record is up and nothing is left on screen to answer.
export async function answerStartup({ deps, address, sessionId, readLive, wait = TERM }) {
  const answered = [];
  const started = Date.now();
  let screen = '';
  for (const until = Date.now() + wait.upMs; Date.now() < until;) {
    const r = await deps.run(deps.hc, ['read', address], { timeout: 15_000 });
    if (r.code !== 0) throw new Error(`its terminal ended as it started${answered.length ? ` (after answering ${answered.join(', ')})` : ''}: ${oneLine(r.err || 'gone').slice(0, 200)}`);
    screen = r.out;
    const p = startupPrompt(screen);
    if (p) {
      await deps.run(deps.hc, ['keys', address, ...p.keys], { timeout: 15_000 });
      answered.push(p.what);
      await deps.sleep(wait.pollMs);
      continue;
    }
    // Up: its process's record is written and its warning answered (it shows at every start). Should a Claude Code
    // stop showing it, Herdr seeing the agent idle or working with nothing on screen to answer says the same.
    if (readLive(deps.home).get(sessionId)) {
      if (answered.includes('dev-channel')) return answered;
      // Not before the warning has had time to show: until it is answered, Claude Code drops what the feed pushes.
      if (Date.now() < started + wait.quietMs) { await deps.sleep(wait.pollMs); continue; }
      const g = await deps.run(deps.hc, ['get', address, '--json'], { timeout: 15_000 });
      let st = null;
      try { st = JSON.parse(g.out).status?.state ?? JSON.parse(g.out).status ?? null; } catch { /* not yet */ }
      if (st === 'idle' || st === 'working' || st === 'done') return answered;
    }
    await deps.sleep(wait.pollMs);
  }
  throw new Error(`Claude Code didn't come up in its terminal within ${Math.round(wait.upMs / 1000)}s${startupPrompt(screen) ? ' (a startup prompt is still on screen)' : ''}.`);
}

async function getTerm(deps, term) {
  const r = await deps.run(deps.hc, ['get', term, '--json'], { timeout: 15_000 });
  try { const t = JSON.parse(r.out); return t?.state === 'live' && t.address ? t : null; } catch { return null; }
}

// The task's terminal, when it runs: { address } or null.
export const runningTerm = (deps, sessionId) => getTerm(deps, termName(sessionId));

export const newSessionId = () => randomUUID();

const oneLine = (s) => `${s ?? ''}`.replace(/\s+/g, ' ').trim();
const cut = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

// ---------- where a session with no job stands ----------

// How a finished turn's last message reads, as Claude Code's background worker reads it (2.1.332): a "failed: …" line
// is a failure; "needs input: …", "blocked: …" or "I'm blocked: …" is a question for the user, unless it says nothing
// is needed from them; a message that ends with a question asks it (its last sentence); a "please confirm"-style ask
// in its last sentence asks too. Anything else is done, with "result: …" as its result when it gives one.
// Answers { state: 'done' | 'blocked' | 'failed', needs?, detail, result? }.
const MARK = (word) => new RegExp(String.raw`(?:^|\n)\s*${word}\s*[:—–-]\s*(.{3,200}?)(?=\n|$)`, 'gi');
const ASK_VERB = /\b(please (?:run|provide|confirm|clarify|choose|let me know)|let me know (?:which|what|how|when)|which (?:option|approach|one)|should I (?:proceed|continue|use))\b/i;
const NOTHING_NEEDED = /\bnothing (?:needed|required) from you\b|\bno(?: user)? action (?:needed|required)\b/i;
const stripFences = (s) => s.replace(/```[\s\S]*?(?:```|$)/g, (m) => ' '.repeat(m.length));
export function endOf(text) {
  const all = `${text ?? ''}`.trim();
  if (!all) return { state: 'done', detail: '' };
  const plain = stripFences(all);
  const tail = plain.slice(-800);
  const lastOf = (re) => { let hit = null; for (const m of tail.matchAll(re)) hit = m; return hit; };
  const result = lastOf(/(?:^|\n)\s*result:\s*(.+?)\s*(?=\n|$)/gi);
  const failed = lastOf(MARK('failed'));
  const blocked = [MARK('needs input'), MARK('blocked'), /\bI'?m blocked\s*[:—–-]\s*(.{3,200}?)(?=\n|$)/gi].map(lastOf).filter(Boolean).sort((a, b) => b.index - a.index)[0] ?? null;
  const resultText = result ? cut(result[1].trim(), 200) : null;
  const marker = [failed && { state: 'failed', m: failed }, blocked && { state: 'blocked', m: blocked }].filter(Boolean).sort((a, b) => b.m.index - a.m.index)[0];
  if (marker && (!result || marker.m.index > result.index)) {
    const said = cut(marker.m[1].trim(), 200);
    if (marker.state === 'failed') return { state: 'failed', detail: said };
    if (!NOTHING_NEEDED.test(tail)) return { state: 'blocked', needs: said, detail: said };
  }
  if (resultText) return { state: 'done', detail: resultText, result: resultText };
  if (/[?？]\s*$/.test(tail) && tail.replace(/[?？\s]+$/, '').length >= 4) {
    const at = Math.max(tail.lastIndexOf('\n'), tail.lastIndexOf('. '), tail.lastIndexOf('! '), tail.lastIndexOf('? ', tail.length - 2));
    const q = cut(tail.slice(at + 1).trim(), 200);
    return { state: 'blocked', needs: q, detail: q };
  }
  const at = Math.max(0, tail.lastIndexOf('. '), tail.lastIndexOf('! '), tail.lastIndexOf('? '), tail.lastIndexOf('\n'));
  const last = tail.slice(at).replace(/^[.!?\s]+/, '');
  const ask = ASK_VERB.exec(last);
  if (ask) { const q = cut(last.slice(ask.index).trim(), 200); return { state: 'blocked', needs: q, detail: q }; }
  return { state: 'done', detail: cut(oneLine(all.split('\n').filter((l) => l.trim()).pop() ?? ''), 200) };
}

// The record a background job would keep, for a session that runs (or ran) in a terminal: the fields readJobs gives.
// `live` is its process's record (readLive), `file` its transcript, `turn` turnEnd(file) and `last` its last message
// (parseTranscript's). Working while its process says busy and its turn hasn't ended; once the turn has ended, what
// its last message says (endOf); a turn cut off with no process left, stopped. `work` grows with the transcript, as a
// job's timeline grows with its work.
export function termJob({ sessionId, live = null, file = null, turn = { ended: null, at: null, touchedAt: null }, last = null }) {
  let size = 0;
  try { size = file ? statSync(file).size : 0; } catch { size = 0; }
  const base = { job: null, terminal: true, cwd: live?.cwd ?? null, name: live?.name ?? '', nameSource: live?.nameSource ?? null, inFlight: 0, transcript: file && existsSync(file) ? file : null, bridge: live?.bridge ?? null, work: size, sessionId };
  const at = turn.at ?? (turn.touchedAt ? new Date(turn.touchedAt).toISOString() : null);
  // A turn under way: its process busy (or on a dialog) before the turn's end is written. One idle with no end
  // written (a turn the user interrupted) is over.
  if (turn.ended !== true && live && live.status !== 'idle') return { ...base, state: 'working', detail: '', needs: null, result: null, updatedAt: at };
  if (turn.ended === false && !live) return { ...base, state: 'stopped', detail: 'Its terminal closed in the middle of a turn', needs: null, result: null, updatedAt: at };
  if (turn.ended == null && !last) return { ...base, state: 'done', detail: '', needs: null, result: null, updatedAt: at };
  const end = endOf(last?.text ?? '');
  return { ...base, state: end.state, detail: end.detail ?? '', needs: end.needs ?? null, result: end.state === 'done' ? (end.result ?? last?.text ?? null) : null, updatedAt: at };
}

// Read once for each look: the session's transcript, its end, and its last message. Kept by session id and
// transcript size, so a list or a tick that looks at many tasks reads each transcript only when it grew.
const seen = new Map();
export function termJobOf({ home, sessionId, live, findTranscript, turnEnd, parseTranscript }) {
  const file = findTranscript(home, sessionId);
  let key = null;
  try { const st = statSync(file); key = `${st.size}:${st.mtimeMs}`; } catch { key = null; }
  const was = seen.get(sessionId);
  let turn;
  let last;
  if (was && key && was.key === key && was.idle === (live?.status === 'idle')) ({ turn, last } = was);
  else {
    turn = turnEnd(file);
    last = null;
    if (turn.ended === true || (live && live.status === 'idle')) { try { last = parseTranscript(readFileSync(file, 'utf8')).last; } catch { last = null; } }
    if (key) seen.set(sessionId, { key, turn, last, idle: live?.status === 'idle' });
  }
  return termJob({ sessionId, live, file, turn, last });
}
