// `channels web`: the channels app in a browser, served from this computer to this computer only.
//
// It is a second front end beside the herdr mod, on the same store and the same command: every change it makes is a
// `channels` command (send, start, dismiss, create…), so whatever the store's command can do, the page can do, and
// nothing here knows how a task is run. What it adds is reading: a chat's or a task's conversation comes from its
// Claude Code transcript, as messages a person would recognise (what was said, a folded count of the work between,
// the tasks it started), never the terminal.
//
// The server answers only requests addressed to this computer (the Host and Origin headers are checked, which
// stops another site's page from reaching it through the browser) and listens on 127.0.0.1.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findTranscript, readLive } from './harness/claude.mjs';

import * as P from './prompts.mjs';
import { commandList, modelList, pickModel, refusal, serverList, slashOf, typeSlash, usageList, WEB as SLASH } from './slash.mjs';
import { ART_ID, artifactsOffBySettings, keepArtifacts, pageHtml, pagePolicy, OFF, publishesIn, publishOf, publishTracker, readMeta } from './artifacts.mjs';
import { cloneVersion } from './release.mjs';
export const WEB = { commandsMs: 60_000, port: 4780, codeMs: 5000, updateMs: 60_000, updateAgainMs: 15 * 60_000, listMs: 2000, threadMs: 600, keep: 400, pingMs: 25_000, bodyMax: 256 * 1024, uploadMax: 25 * 1024 * 1024, uploadDays: 30 };
const CODE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = join(CODE, 'web');
// What a server exits with to be started again on the code that is installed now (see `web` below).
export const RESTART = 75;

// The code on disk, as two ids: one over what the server runs (bin/) and one over the page it serves (web/). A
// server keeps the ids it started with, so it can tell when an update has put other code under it.
export function codeOf(repo = CODE) {
  const sum = (dir) => {
    const h = createHash('sha256');
    const walk = (d) => {
      let names = [];
      try { names = readdirSync(d).sort(); } catch { return; }
      for (const n of names) {
        const f = join(d, n);
        if (n === 'node_modules' || n.startsWith('.')) continue;
        let st;
        try { st = statSync(f); } catch { continue; }
        if (st.isDirectory()) walk(f);
        else { try { h.update(`${f.slice(dir.length)}\n`).update(readFileSync(f)).update('\n'); } catch { /* being replaced */ } }
      }
    };
    walk(dir);
    return h.digest('hex').slice(0, 12);
  };
  return { server: sum(join(repo, 'bin')), page: sum(join(repo, 'web')) };
}
const MORE = { '.csv': 'text/csv; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff', '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm' };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '');
const clean = (s) => `${s ?? ''}`.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
const oneLine = (s, n = 140) => { const t = `${s ?? ''}`.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// What a tool call did, in a few words, for the folded list of work ("Ran sleep 20", "Edited src/cart/badge.ts").
export function stepOf(name, input = {}) {
  const file = (p) => `${p ?? ''}`.split('/').slice(-2).join('/');
  switch (name) {
    case 'Bash': return { kind: 'command', verb: 'Ran', what: oneLine(input.description || input.command, 90) };
    case 'Read': return { kind: 'read', verb: 'Read', what: file(input.file_path) };
    case 'Edit': case 'NotebookEdit': return { kind: 'edit', verb: 'Edited', what: file(input.file_path ?? input.notebook_path) };
    case 'Write': return { kind: 'write', verb: 'Wrote', what: file(input.file_path) };
    case 'Grep': case 'Glob': return { kind: 'search', verb: 'Searched for', what: oneLine(input.pattern, 60) };
    case 'WebSearch': return { kind: 'search', verb: 'Searched the web for', what: oneLine(input.query, 60) };
    case 'WebFetch': return { kind: 'read', verb: 'Read', what: oneLine(input.url, 60) };
    case 'Agent': case 'Task': return { kind: 'agent', verb: 'Asked a helper to', what: oneLine(input.description, 60) };
    case 'Workflow': return { kind: 'workflow', verb: 'Ran the workflow', what: oneLine(input.name || /name:\s*['"]([^'"]+)['"]/.exec(`${input.script ?? ''}`)?.[1] || 'workflow', 60) };
    case 'AskUserQuestion': return { kind: 'ask', verb: 'Asked', what: oneLine(input.questions?.map((q) => q.question).join(' '), 90) };
    case 'Artifact': if ((input.action ?? 'publish') === 'publish' && !input.asset) return { kind: 'write', verb: 'Published', what: file(input.file_path) || oneLine(input.title, 60) || 'an artifact' };
    // falls through
    default: if (publishOf(name, input)) return { kind: 'write', verb: 'Published', what: oneLine(input.title, 60) || 'an artifact' };
      return { kind: 'tool', verb: 'Used', what: name.replace(/^mcp__/, '').replace(/__/g, ' · ') };
  }
}

// What a step did, in full, for the person who opens it: the command and what it printed, an edit's before and
// after, what was written or searched for. Each part is cut to a size a page can show.
const cutTo = (s, n) => { const t = `${s ?? ''}`; return t.length > n ? `${t.slice(0, n)}\n… (${t.length - n} more characters)` : t; };
export function stepDetail(name, input = {}) {
  switch (name) {
    case 'Bash': return { command: cutTo(input.command, 4000) };
    case 'Read': return { file: `${input.file_path ?? ''}` };
    case 'Edit': return { file: `${input.file_path ?? ''}`, before: cutTo(input.old_string, 6000), after: cutTo(input.new_string, 6000) };
    case 'Write': return { file: `${input.file_path ?? ''}`, after: cutTo(input.content, 8000) };
    case 'Grep': case 'Glob': return { command: `${name === 'Grep' ? 'search' : 'find'} ${input.pattern ?? ''}${input.path ? ` in ${input.path}` : ''}` };
    case 'WebFetch': return { command: `${input.url ?? ''}` };
    case 'WebSearch': return { command: `${input.query ?? ''}` };
    case 'Agent': case 'Task': return { command: cutTo(input.prompt, 4000) };
    default: return { command: cutTo(JSON.stringify(input, null, 1), 3000) };
  }
}

// A message that reached a task from its channel carries a line saying how: "#storefront panel — words" or
// "#storefront chat — words" (the feed's line), or "From the user via #storefront's tasks panel: words". Answers
// { via: 'panel' | 'chat', channel, text } with that line taken off, or null for any other message.
// A skill sent to a task that has no terminal of its own goes as words, with this line after it; the page shows the
// command alone.
export const AS_SKILL = '(A slash command from the web app: run that skill now with the Skill tool, with the words after its name as its arguments.)';
export function relayOf(words) {
  const s = `${words ?? ''}`.replace(`\n\n${AS_SKILL}`, '');
  let m = /^(?:#([\w.-]+) )?(chat|panel) — ([\s\S]*)$/.exec(s);
  if (m) return { via: m[2], channel: m[1] ?? null, text: m[3].trim() };
  m = /^From the user via (?:#([\w.-]+)'s|an?) (tasks panel|chat|channel chat): ([\s\S]*)$/.exec(s);
  if (m) return { via: m[2] === 'tasks panel' ? 'panel' : 'chat', channel: m[1] ?? null, text: m[3].trim() };
  return null;
}

// A file the person attached to a message is kept in the store's uploads folder under a name that opens with twelve
// hex digits, and the message says where it is in a line of its own at its end: "[Attached image: <path>]". Claude
// Code reads the file from there. Pictures of these kinds are shown in the page; anything else is a file to open.
export const UPLOAD = /^[0-9a-f]{12}-\w[\w.-]{0,119}$/;
export const PICTURES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const ATTACHED = /\n*\[Attached (image|file): ([^\]\n]+)\]/g;
export const uploadName = (name) => `${name ?? ''}`.normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/^[-.]+/, '').slice(-80) || 'file';
export function withFiles(text, files) {
  return `${`${text ?? ''}`.trim()}\n\n${files.map((f) => `[Attached ${f.kind === 'image' ? 'image' : 'file'}: ${f.path}]`).join('\n')}`.trim();
}
// A message's words, and the files its closing lines name: { text, files: [{ kind, name, id }] } (`id` only for a
// file in the uploads folder, which the page can show).
export function attachments(text) {
  const files = [];
  const rest = `${text ?? ''}`.replace(ATTACHED, (m, kind, path) => {
    const base = basename(path.trim());
    files.push({ kind, name: UPLOAD.test(base) ? base.slice(13) : base, id: UPLOAD.test(base) ? base : null });
    return '';
  });
  return files.length ? { text: rest.trim(), files } : { text: `${text ?? ''}`, files };
}

// Pull requests a conversation names, as { url, repo, number }, each once, newest last.
const PR = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g;

// "Ran 2 commands, edited a file": what a run of steps was, in the words Claude Code's own page uses.
export function stepsLine(steps) {
  const n = (k) => steps.filter((s) => s.kind === k).length;
  const say = (c, one, many) => (c === 1 ? one : `${many.replace('#', c)}`);
  const parts = [];
  if (n('command')) parts.push(say(n('command'), 'ran a command', 'ran # commands'));
  if (n('read')) parts.push(say(n('read'), 'read a file', 'read # files'));
  if (n('search')) parts.push(say(n('search'), 'searched once', 'searched # times'));
  if (n('edit')) parts.push(say(n('edit'), 'edited a file', 'edited # files'));
  if (n('write')) parts.push(say(n('write'), 'wrote a file', 'wrote # files'));
  if (n('agent')) parts.push(say(n('agent'), 'asked a helper', 'asked # helpers'));
  if (n('ask')) parts.push('asked you');
  const rest = steps.length - ['command', 'read', 'search', 'edit', 'write', 'agent', 'ask'].reduce((a, k) => a + n(k), 0);
  if (rest) parts.push(say(rest, 'used a tool', 'used # tools'));
  const line = parts.join(', ');
  return line ? line[0].toUpperCase() + line.slice(1) : '';
}

// A channel event as it sits in a transcript: <channel source="tasks" task="studio/…">words</channel>.
const EVENT = /^<channel\s+([^>]*)>\n?([\s\S]*?)(?:\n?<\/channel>)?$/;
const attrs = (s) => Object.fromEntries([...s.matchAll(/([a-z_]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const STARTED = /^Started ((?:[\w.-]+)\/(?:job:)?[0-9a-f-]{8,64}) in #([\w.-]+)/;

// A transcript as the items a conversation is drawn from, oldest first:
//   { t: 'me', id, at, text }                  what the person typed
//   { t: 'ai', id, at, text }                  what the session said (markdown)
//   { t: 'steps', id, at, line, steps }        a run of work between two things said
//   { t: 'started', id, at, ref, channel }     a task this session started (`channels start`)
//   { t: 'notice', id, at, task, text }        a task event the listener told a chat
//   { t: 'relay', id, at, via, text }          the person's words, passed on to a task by a chat or the panel
//   { t: 'asked', id, at, questions }          a question the session put with its question tool
//   { t: 'stopped', id, at }                   the person stopped the turn here
//   { t: 'me', …, cmd: { name, args } }        a slash command the person ran ("/compact", "/release-notes v2")
//   { t: 'out', id, at, name, text, md }       what a command printed (`md`: it is markdown)
//   { t: 'info', id, at, text }                a line from Claude Code itself ("Conversation compacted")
//   { t: 'artifact', id, at, art, url, title, n, page, call }   a page it published to claude.ai (bin/artifacts.mjs):
//                                              once for each artifact, where it was last published, `n` times so far
// and `working`: whether a turn is under way (something was said to it after its last turn ended).
// The tools a session keeps its own list of things to do with: the list is drawn as a list, never as steps.
const TODO_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet']);
const NOTE = /<task-notification>([\s\S]*?)<\/task-notification>/;
// The tools a session ends something it left running with: no notice follows a stop it asked for itself.
const STOP_TOOLS = new Set(['TaskStop', 'KillShell', 'KillBash']);
// What Claude Code says, on resuming, of a command its earlier process took down with it.
const EARLIER_RUN = /previous session ended/i;
const tagOf = (s, n) => new RegExp(`<${n}>([\\s\\S]*?)</${n}>`).exec(s)?.[1]?.trim() ?? null;

// `side` reads a helper's own transcript (every line of it is marked as a side conversation).
export function parseThread(text, { keep = WEB.keep, detail = false, side = false } = {}) {
  // What the session set going beside its own turn: helpers (subagents), commands left running, workflows.
  // id → { id, use, kind: 'agent' | 'command' | 'workflow', name, at, state: 'running' | 'done' | 'failed' | 'stopped' }
  const jobs = new Map();
  let seq = 0; // the order they were started in
  const byUse = new Map(); // tool_use id → its job
  const inputs = new Map(); // tool_use id → the call
  const creates = new Map(); // tool_use id → a to-do being made, until its result gives its id
  let todos = new Map(); // id → { id, text, active, state: 'pending' | 'in_progress' | 'completed' }
  const over = (job, state, at) => { if (job?.state === 'running') { job.state = state; job.ended = at ?? null; } };
  const noted = (words, at) => {
    const m = NOTE.exec(`${words ?? ''}`);
    if (!m) return false;
    const job = jobs.get(tagOf(m[1], 'task-id')) ?? byUse.get(tagOf(m[1], 'tool-use-id'));
    const status = tagOf(m[1], 'status');
    if (job) { job.state = status === 'completed' ? 'done' : status === 'failed' ? 'failed' : 'stopped'; job.ended = at ?? null; }
    // The session's process was replaced since: whatever an earlier one left running went with it, noted or not.
    if (EARLIER_RUN.test(tagOf(m[1], 'summary') ?? '')) for (const j of jobs.values()) if (!at || !j.at || j.at < at) over(j, 'stopped', at);
    return true;
  };
  // After a conversation is compacted, Claude Code lists what is still running beside it (a `task_status` each):
  // anything from before that it left out of the list has ended, whether or not its end was ever written.
  let census = null; // { ids: those running when it was compacted, listed: whether a list followed, at }
  const counted = () => {
    if (census?.listed) for (const id of census.ids) over(jobs.get(id), 'stopped', census.at);
    census = null;
  };
  const todoUse = (b) => {
    const i = b.input ?? {};
    if (b.name === 'TodoWrite' && Array.isArray(i.todos)) todos = new Map(i.todos.map((t, n) => [`${n}`, { id: `${n}`, text: oneLine(t.content, 200), active: oneLine(t.activeForm, 200), state: t.status ?? 'pending' }]));
    else if (b.name === 'TaskCreate') creates.set(b.id, { text: oneLine(i.subject, 200), active: oneLine(i.activeForm, 200) });
    else if (b.name === 'TaskUpdate') {
      const t = todos.get(`${i.taskId}`);
      if (i.status === 'deleted') todos.delete(`${i.taskId}`);
      else if (t) { t.state = i.status ?? t.state; if (i.subject) t.text = oneLine(i.subject, 200); if (i.activeForm) t.active = oneLine(i.activeForm, 200); }
    }
  };
  const rekey = (job, id) => { if (!id || id === job.id) return; jobs.delete(job.id); job.id = id; jobs.set(id, job); };
  // A call's result: what it started beside the turn, or the to-do it made.
  const started = (b, tr, at) => {
    const use = inputs.get(b.tool_use_id);
    const step = calls.get(b.tool_use_id);
    if (!use) return;
    // Stopped by the session itself: Claude Code writes no notice for that, only the tool's answer.
    if (STOP_TOOLS.has(use.name)) { if (!b.is_error) over(jobs.get(`${use.input?.task_id ?? use.input?.shell_id ?? use.input?.bash_id ?? tr.task_id ?? ''}`), 'stopped', at); return; }
    if (creates.has(use.id)) { if (tr.task?.id != null) todos.set(`${tr.task.id}`, { id: `${tr.task.id}`, ...creates.get(use.id), state: 'pending' }); creates.delete(use.id); return; }
    let job = null;
    if (use.name === 'Bash' && tr.backgroundTaskId) job = { id: `${tr.backgroundTaskId}`, use: use.id, kind: 'command', name: oneLine(use.input?.description || use.input?.command, 80), command: cutTo(use.input?.command, 600), out: typeof tr.backgroundOutputPath === 'string' ? tr.backgroundOutputPath : null, at, state: 'running' };
    else if (use.name === 'Workflow' && tr.taskId) job = { id: `${tr.taskId}`, use: use.id, kind: 'workflow', run: typeof tr.runId === 'string' ? tr.runId : null, name: oneLine(tr.workflowName || 'workflow', 80), summary: oneLine(tr.summary, 200), at, state: 'running' };
    else if (byUse.has(use.id)) {
      // A helper: one sent off to report later carries on; one waited for has just finished.
      job = byUse.get(use.id);
      rekey(job, tr.agentId ? `${tr.agentId}` : null);
      if (tr.isAsync) job.fg = false; else { job.state = b.is_error ? 'failed' : 'done'; job.ended = at; }
    }
    if (!job) return;
    job.seq ??= seq++;
    jobs.set(job.id, job);
    byUse.set(use.id, job);
    if (step) step.job = job.id;
  };
  const items = [];
  const calls = new Map(); // tool_use id → its step, for the result that follows
  const plans = new Map(); // tool_use id → the plan it put up, until it is answered
  let title = '';
  let working = false;
  let model = null;
  let steps = null;
  let cwd = null;
  let branch = null;
  const prs = new Map();
  const tracker = publishTracker();
  const arts = []; // every publish, with what it sent, for the server to keep a copy from
  const seePrs = (s) => { for (const m of `${s ?? ''}`.matchAll(PR)) { prs.delete(m[0]); prs.set(m[0], { url: m[0], repo: m[1], number: Number(m[2]) }); } };
  const push = (it) => {
    steps = null;
    if (it.t === 'me' || it.t === 'relay') { const a = attachments(it.text); if (a.files.length) { it.text = a.text; it.files = a.files; } }
    items.push(it);
  };
  // What a person, or a channel on their behalf, said to the session.
  let shell = null; // a shell command whose output hasn't been read yet
  const printed = (out, err) => cutTo(`${out}${out && err && !out.endsWith('\n') ? '\n' : ''}${err}`.replace(/\s+$/, ''), 12_000);
  // A command run for the session and handed to it whole, with what it printed.
  const ranFor = (words, id, at) => {
    const m = SHELL_BOTH.exec(words.trim());
    if (!m) return false;
    working = true;
    push({ t: 'shell', id, at, text: `!${m[1].trim()}`, command: m[1].trim(), out: printed(m[2], m[3]), ...(m[3].trim() && !m[2].trim() ? { failed: true } : {}) });
    return true;
  };
  // A slash command as Claude Code records it: the command, then what it printed (nothing, for a skill: its turn
  // follows). Both come as the person's own lines or as system lines, by the command. Answers whether `raw` was one.
  let ranCmd = null; // the command whose output is still to come
  let lastOut = null;
  let compacted = null;
  const ran = (raw, id, at, r = {}) => {
    const text = `${raw ?? ''}`.trim();
    if (text.startsWith('<local-command-caveat>')) return true;
    const name = /<command-name>\/?([^<\s]+)<\/command-name>/.exec(text)?.[1];
    if (name) {
      const args = (/<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1] ?? '').trim();
      // A compaction the person asked for is theirs: the line that marks it goes under their command.
      if (name === 'compact' && compacted && items[items.length - 1] === compacted) items.pop();
      ranCmd = { name, args };
      push({ t: 'me', id, at, text: `/${name}${args ? ` ${args}` : ''}`, cmd: ranCmd });
      return true;
    }
    const out = /^<local-command-(stdout|stderr)>([\s\S]*)<\/local-command-\1>$/.exec(text);
    if (out) {
      const cmd = ranCmd?.name ?? null;
      let words = out[2].replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').replace(/[ \t]*\((?:ctrl|shift|alt|esc)[^)\n]*\)/gi, '').replace(/\s+$/, '').replace(/^\n+/, '');
      if (words === '(no content)') words = '';
      if (cmd === 'compact' && /^Compacted\b/.test(words)) words = 'Conversation compacted';
      if (cmd === 'clear' && !words) words = 'New conversation started';
      const set = /^Set model to `?([^`\n]+?)`?(?: (?:for|and) |$)/.exec(words);
      if (set) model = set[1];
      lastOut = null;
      if (words) { lastOut = { t: 'out', id, at, name: cmd, text: cutTo(words, 12_000), ...(out[1] === 'stderr' ? { failed: true } : {}) }; push(lastOut); }
      return true;
    }
    // The same output again for the session to read, as markdown: that is the one a page shows.
    if (r.isMeta && r.rowSource === 'local' && !r.turnCompanion && lastOut && items[items.length - 1] === lastOut && text && !text.startsWith('<')) { lastOut.text = cutTo(text, 12_000); lastOut.md = true; return true; }
    // A skill's own words follow its command, for the session: its turn has begun.
    if (r.isMeta && r.turnCompanion && ranCmd) { working = true; return true; }
    return false;
  };
  const said = (raw, kind, id, at) => {
    if (kind === 'channel' || raw.startsWith('<channel ')) {
      const m = EVENT.exec(raw);
      if (!m) return;
      working = true;
      const a = attrs(m[1]);
      const words = m[2].trim();
      if (a.source === 'tasks') push({ t: 'notice', id, at, task: a.task ?? null, text: words });
      else if (ranFor(relayOf(words)?.text ?? words, id, at)) return;
      else { const rel = relayOf(words); push({ t: 'relay', id, at, via: rel?.via ?? null, channel: rel?.channel ?? null, text: rel ? rel.text : words }); }
      return;
    }
    // A line that opened with "!" ran in the session's shell: the command, then what it printed.
    const sh = SHELL_IN.exec(raw);
    if (sh) { shell = { t: 'shell', id, at, text: `!${sh[1].trim()}`, command: sh[1].trim(), out: null }; push(shell); return; }
    const so = SHELL_OUT.exec(raw);
    if (so) { if (shell) { shell.out = printed(so[1], so[2]); if (so[2].trim() && !so[1].trim()) shell.failed = true; shell = null; } return; }
    if (ranFor(relayOf(raw)?.text ?? raw, id, at)) return;
    if (!raw || (!kind && raw.startsWith('<'))) return;
    // Stop leaves this line in the person's name: the turn is over, and they said nothing.
    if (/^\[Request interrupted by user/.test(raw)) { working = false; push({ t: 'stopped', id, at }); return; }
    working = true;
    const rel = relayOf(raw);
    if (rel) push({ t: 'relay', id, at, via: rel.via, channel: rel.channel, text: rel.text }); else push({ t: 'me', id, at, text: raw });
  };
  for (const line of text.split('\n')) {
    if (!line || line.length > 2_000_000) continue;
    // Lines the page never draws are skipped before they are parsed: a transcript is mostly these.
    if (line.startsWith('{"type":"api-request') || line.startsWith('{"type":"data-flow') || line.startsWith('{"type":"file-history')) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; } // a line being written
    if (r.type === 'custom-title' && r.customTitle) title = r.customTitle;
    else if (r.type === 'agent-name' && r.agentName) title = r.agentName;
    else if (r.type === 'attachment' && r.attachment?.type === 'model') model = r.attachment.identity?.marketingName ?? model;
    else if (r.type === 'system' && r.subtype === 'turn_duration' && (side || !r.isSidechain)) working = false;
    else if (r.type === 'system' && r.subtype === 'local_command' && (side || !r.isSidechain)) ran(r.content, r.uuid || `${items.length}`, r.timestamp ?? null, r);
    else if (r.type === 'system' && r.subtype === 'compact_boundary' && (side || !r.isSidechain)) { census = { ids: new Set([...jobs.values()].filter((j) => j.state === 'running' && !j.fg).map((j) => j.id)), listed: false, at: r.timestamp ?? null }; compacted = { t: 'info', id: r.uuid || `${items.length}`, at: r.timestamp ?? null, text: 'Conversation compacted' }; push(compacted); }
    else if (r.type === 'system' && r.subtype === 'informational' && r.level === 'warning' && typeof r.content === 'string' && (side || !r.isSidechain) && /^(Unknown (command|skill)|Args from unknown)/.test(r.content)) { if (/^Unknown/.test(r.content)) push({ t: 'info', id: r.uuid || `${items.length}`, at: r.timestamp ?? null, text: oneLine(r.content, 200) }); }
    else if (r.type === 'attachment' && r.attachment?.type === 'task_status' && (side || !r.isSidechain)) {
      const a = r.attachment;
      const job = jobs.get(`${a.taskId ?? ''}`);
      if (census) { census.listed = true; if (a.status === 'running' && job) census.ids.delete(job.id); }
      if (a.status && a.status !== 'running') over(job, a.status === 'completed' ? 'done' : a.status === 'failed' ? 'failed' : 'stopped', r.timestamp ?? null);
    }
    // A notice of an end is queued before it is said: one queued as the process went down is never said at all.
    else if (r.type === 'queue-operation' && r.operation === 'enqueue') { if (`${r.content ?? ''}`.trimStart().startsWith('<task-notification')) noted(r.content, r.timestamp ?? null); else working = true; }
    else if (r.type === 'attachment' && r.attachment?.type === 'queued_command' && (side || !r.isSidechain)) {
      // Something said while a turn was under way: Claude Code takes it in mid-turn and records it here, never as
      // a message of its own.
      const a = r.attachment;
      const kind = a.origin?.kind;
      if (a.commandMode === 'task-notification') noted(typeof a.prompt === 'string' ? a.prompt : textOf(a.prompt), a.timestamp ?? r.timestamp);
      if (a.commandMode === 'prompt' && !a.isMeta && (kind === 'human' || kind === 'channel')) said(clean(typeof a.prompt === 'string' ? a.prompt : textOf(a.prompt)), kind, r.uuid || `${items.length}`, a.timestamp ?? r.timestamp ?? null);
    }
    if ((r.type !== 'user' && r.type !== 'assistant') || (r.isSidechain && !side)) continue;
    if (typeof r.cwd === 'string' && r.cwd) cwd = r.cwd;
    if (typeof r.gitBranch === 'string') branch = r.gitBranch && r.gitBranch !== 'HEAD' ? r.gitBranch : branch;
    const at = r.timestamp || null;
    const id = r.uuid || `${items.length}`;
    const content = r.message?.content;
    if (r.type === 'user') {
      const results = Array.isArray(content) ? content.filter((b) => b?.type === 'tool_result') : [];
      if (results.length) {
        // What the person picked for a question the session put: their side of the conversation, as a message.
        const picked = r.toolUseResult?.answers && Array.isArray(r.toolUseResult.questions) ? Object.values(r.toolUseResult.answers).filter((a) => typeof a === 'string' && a.trim()) : [];
        if (picked.length) push({ t: 'me', id: `${id}-a`, at, text: picked.join('\n') });
        for (const b of results) {
          started(b, r.toolUseResult && typeof r.toolUseResult === 'object' ? r.toolUseResult : {}, at);
          const said = textOf(b.content) || (typeof b.content === 'string' ? b.content : '');
          const plan = plans.get(b.tool_use_id);
          if (plan) plan.state = b.is_error ? 'declined' : 'approved';
          const m = STARTED.exec(said.trim());
          if (m) push({ t: 'started', id: `${id}-s`, at, ref: m[1], channel: m[2] });
          const pub = tracker.result(b, r, { at, cwd });
          // A publish that was refused because artifacts aren't allowed here says so where its card would be (once:
          // the last time it was refused).
          if (pub?.refused) {
            const was = items.findIndex((i) => i.t === 'artifact-off');
            if (was >= 0) items.splice(was, 1);
            push({ t: 'artifact-off', id: `${id}-o`, at, why: pub.refused.why, text: pub.refused.text });
          } else if (pub) {
            arts.push(pub);
            const was = items.findIndex((i) => i.t === 'artifact' && i.art === pub.id);
            const old = was < 0 ? null : items.splice(was, 1)[0];
            // The work either side of where its card was is one run of work again.
            const [a, b] = old ? [items[was - 1], items[was]] : [];
            if (a?.t === 'steps' && b?.t === 'steps') { a.steps.push(...b.steps); a.line = stepsLine(a.steps); items.splice(was, 1); }
            push({ t: 'artifact', id: `${id}-p`, at, art: pub.id, url: pub.url, title: pub.title ?? old?.title ?? '', n: (old?.n ?? 0) + 1, page: pub.page, call: pub.call });
          }
          const step = calls.get(b.tool_use_id);
          if (step && b.is_error) step.failed = true;
          if (step?.kind === 'command') seePrs(said);
          if (step && detail) step.detail = { ...step.detail, out: cutTo(said.trim(), 6000) };
        }
        continue;
      }
      const kind = r.origin?.kind;
      if (noted(textOf(content), at)) continue;
      if (kind !== 'channel' && ran(textOf(content), id, at, r)) continue;
      const raw = clean(textOf(content));
      if (kind === 'channel' || raw.startsWith('<channel ')) { said(raw, 'channel', id, at); continue; }
      if (r.isMeta || r.isCompactSummary || r.isVisibleInTranscriptOnly || (kind && kind !== 'human')) continue;
      said(raw, kind, id, at);
      continue;
    }
    // A request that failed for good: Claude Code says why in the session's own place, and the turn is over (it writes
    // no end for it, so without this the page would show "Working" for ever).
    if (r.isApiErrorMessage) {
      working = false;
      counted();
      const said = textOf(content).trim();
      if (said) push({ t: 'error', id, at, kind: typeof r.error === 'string' ? r.error : null, text: oneLine(said, 600) });
      continue;
    }
    working = true; // the session is speaking or working: a turn is under way until its end is recorded
    counted();
    for (const [i, b] of (Array.isArray(content) ? content : []).entries()) {
      if (b?.type === 'text' && b.text?.trim()) { seePrs(b.text); push({ t: 'ai', id: `${id}-${i}`, at, text: b.text.trim() }); }
      else if (b?.type === 'tool_use') {
        if (b.name === 'AskUserQuestion' && Array.isArray(b.input?.questions)) {
          push({ t: 'asked', id: `${id}-${i}`, at, questions: b.input.questions.map((q) => ({ question: q.question, multi: Boolean(q.multiSelect), options: (q.options ?? []).map((o) => ({ label: o.label, description: o.description ?? '' })) })) });
          continue;
        }
        tracker.use(b);
        inputs.set(b.id, b);
        // The plan a session asks to start on is something to read, not a step of its work.
        if (b.name === 'ExitPlanMode' && typeof b.input?.plan === 'string' && b.input.plan.trim()) {
          const plan = { t: 'plan', id: `${id}-${i}`, at, text: cutTo(b.input.plan.trim(), 40_000), state: 'asked' };
          plans.set(b.id, plan);
          push(plan);
          continue;
        }
        if (TODO_TOOLS.has(b.name)) { todoUse(b); continue; }
        const step = stepOf(b.name, b.input ?? {});
        if (detail) step.detail = stepDetail(b.name, b.input ?? {});
        calls.set(b.id, step);
        if (b.name === 'Agent' || b.name === 'Task') {
          const job = { id: b.id, use: b.id, kind: 'agent', name: oneLine(b.input?.description, 80) || 'A helper', at, state: 'running', fg: true, seq: seq++ };
          jobs.set(job.id, job);
          byUse.set(b.id, job);
          step.job = job.id;
        }
        if (!steps) { steps = { t: 'steps', id: `${id}-${i}`, at, steps: [], line: '' }; items.push(steps); }
        steps.steps.push(step);
        steps.line = stepsLine(steps.steps);
      }
    }
  }
  counted();
  const more = items.length > keep;
  // A helper the turn was waiting for ended with the turn, whatever else is recorded.
  if (!working) for (const j of jobs.values()) if (j.fg && j.state === 'running') j.state = 'stopped';
  return { title, model, working, more, cwd, branch, prs: [...prs.values()].slice(-6), todos: [...todos.values()], jobs: [...jobs.values()].sort((a, b) => a.seq - b.seq).slice(-80), items: more ? items.slice(-keep) : items, arts };
}

// ---------- what runs beside a conversation, as it is right now ----------
// Claude Code keeps a helper's own transcript, and a workflow's helpers, in a folder named after the session,
// beside its transcript; a command left running writes to a file the transcript names.
const HANDBACK = 'SubagentHandback';
// A shell command run for a session that has no terminal to type it into: run here, in the session's folder, and
// handed to the session in the words Claude Code itself uses for one.
export const SHELL = { ms: 120_000, max: 30_000 };
export function shellRun(command, cwd, { ms = SHELL.ms, max = SHELL.max } = {}) {
  return new Promise((done) => {
    const kid = spawn(process.env.SHELL || '/bin/sh', ['-c', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    kid.stdout.on('data', (d) => { if (out.length < max) out += d; });
    kid.stderr.on('data', (d) => { if (err.length < max) err += d; });
    const timer = setTimeout(() => { err += `\nStopped after ${Math.round(ms / 1000)} seconds.`; kid.kill('SIGKILL'); }, ms);
    kid.on('error', (e) => { clearTimeout(timer); done({ out, err: `${err}${e.message}` }); });
    kid.on('close', () => { clearTimeout(timer); done({ out: out.slice(0, max), err: err.slice(0, max) }); });
  });
}
export const shellWords = (command, { out, err }) => `<bash-input>${command}</bash-input>\n<bash-stdout>${out}</bash-stdout><bash-stderr>${err}</bash-stderr>`;
const SHELL_BOTH = /^<bash-input>([\s\S]*?)<\/bash-input>\s*<bash-stdout>([\s\S]*?)<\/bash-stdout>\s*<bash-stderr>([\s\S]*?)<\/bash-stderr>$/;
const SHELL_IN = /^<bash-input>([\s\S]*)<\/bash-input>$/;
const SHELL_OUT = /^<bash-stdout>([\s\S]*?)<\/bash-stdout>\s*<bash-stderr>([\s\S]*?)<\/bash-stderr>$/;
const endOf = (file, bytes = 8192) => {
  try {
    const size = statSync(file).size;
    const fd = openSync(file, 'r');
    try { const buf = Buffer.alloc(Math.min(size, bytes)); readSync(fd, buf, 0, buf.length, size - buf.length); return buf.toString('utf8'); } finally { closeSync(fd); }
  } catch { return ''; }
};
const helpersIn = (dir) => {
  let names = [];
  try { names = readdirSync(dir); } catch { return []; }
  return names.filter((n) => /^agent-[\w-]+\.meta\.json$/.test(n)).map((n) => {
    const id = n.slice(6, -10);
    let meta = {};
    try { meta = JSON.parse(readFileSync(join(dir, n), 'utf8')); } catch { /* being written */ }
    return { id, meta, file: join(dir, `agent-${id}.jsonl`) };
  });
};
// A helper's work so far: what it is doing now, how many steps it has taken, what it said last, whether it is done.
function helperFacts(h, full = false) {
  let text = '';
  try { if (statSync(h.file).size < 24_000_000) text = readFileSync(h.file, 'utf8'); } catch { /* not started */ }
  const t = parseThread(text, { side: true, keep: full ? 160 : Infinity });
  const groups = t.items.filter((i) => i.t === 'steps');
  const lines = groups.flatMap((g) => g.steps.map((s) => `${s.verb} ${s.what}`.trim())).filter((l) => l !== `Used ${HANDBACK}`);
  let ended = h.meta.finished === true;
  if (!ended) {
    const last = text.trimEnd().split('\n').pop() ?? '';
    try { const r = JSON.parse(last); ended = r.type === 'assistant' && Array.isArray(r.message?.content) && !r.message.content.some((b) => b?.type === 'tool_use') && Boolean(r.message.stop_reason); } catch { /* being written */ }
  }
  // What it reported: its last words, or what it handed back to the session that asked.
  let said = t.items.filter((i) => i.t === 'ai').pop()?.text ?? '';
  const at = text.lastIndexOf(`"name":"${HANDBACK}"`);
  if (at >= 0) {
    try {
      const r = JSON.parse(text.slice(text.lastIndexOf('\n', at) + 1, (text.indexOf('\n', at) + 1 || text.length + 1) - 1));
      const input = r.message?.content?.find((b) => b?.type === 'tool_use' && b.name === HANDBACK)?.input ?? {};
      said = Object.values(input).filter((v) => typeof v === 'string').sort((a, b) => b.length - a.length)[0] ?? said;
    } catch { /* being written */ }
  }
  return { doing: lines.at(-1) ?? '', steps: lines.length, ended, said: cutTo(said, 4000), lines: lines.slice(-60), ...(full ? { items: t.items.slice(1) } : {}) };
}
// The process a session runs in now, as Claude Code's own records have it: { alive, since } (when it started), or
// null when this computer can't say (no records here at all: the session is another machine's).
export function runOf(home, session, { starts } = {}) {
  if (!home || !existsSync(join(home, '.claude', 'sessions'))) return null;
  const live = readLive(home, starts ? { starts } : {}).get(session);
  return live ? { alive: true, since: live.startedAt } : { alive: false, since: null };
}
// What a session left running lives in its process: a command, helper or workflow started by an earlier process of
// the same session (it was restarted or resumed since), or by one that is gone, ended with that process, though
// nothing in the transcript says so. `run` is runOf's answer; the jobs are changed in place.
const RUN_SLACK_MS = 5000;
export function settleJobs(jobs, run) {
  if (!run) return jobs;
  for (const j of jobs ?? []) {
    if (j.state !== 'running') continue;
    const at = Date.parse(j.at ?? '');
    if (!run.alive || (Number.isFinite(run.since) && Number.isFinite(at) && at < run.since - RUN_SLACK_MS)) { j.state = 'stopped'; j.ended = null; j.lost = true; }
  }
  return jobs;
}
export function jobsLive(file, thread, open = null) {
  const base = join(dirname(file), basename(file, '.jsonl'));
  const helpers = helpersIn(join(base, 'subagents'));
  const out = {};
  for (const job of thread.jobs ?? []) {
    const full = job.id === open;
    if (job.state !== 'running' && !full) continue;
    if (job.kind === 'agent') {
      const h = helpers.find((x) => x.id === job.id || x.meta.toolUseId === job.use);
      if (!h) { out[job.id] = {}; continue; }
      const f = helperFacts(h, full);
      out[job.id] = { doing: f.doing, steps: f.steps, model: typeof h.meta.model === 'string' ? h.meta.model : null, ...(f.ended && !job.fg ? { state: 'done' } : {}), ...(full ? { items: f.items, said: f.said } : {}) };
    } else if (job.kind === 'command') {
      const ok = job.out && /\/tasks\/[\w-]+\.output$/.test(job.out);
      const tail = ok ? endOf(job.out, full ? 12_000 : 2000) : '';
      out[job.id] = { doing: oneLine(tail.trimEnd().split('\n').pop() ?? '', 160), ...(full ? { command: job.command, out: tail } : {}) };
    } else if (job.kind === 'workflow' && /^wf_[\w-]+$/.test(job.run ?? '')) {
      let state = null;
      try { state = JSON.parse(readFileSync(join(base, 'workflows', `${job.run}.json`), 'utf8')); } catch { /* still running */ }
      const agents = helpersIn(join(base, 'subagents', 'workflows', job.run)).map((h) => { const f = helperFacts(h); let at = 0; try { at = statSync(h.file).birthtimeMs; } catch { /* gone */ } return { id: h.id, label: oneLine(h.meta.description, 80) || 'helper', phase: h.meta.workflowPhase ?? '', doing: f.doing, steps: f.steps, state: f.ended || state?.status === 'completed' ? 'done' : 'running', at }; }).sort((a, b) => a.at - b.at);
      const titles = [...new Set([...(Array.isArray(state?.phases) ? state.phases.map((p) => p?.title).filter(Boolean) : []), ...agents.map((a) => a.phase)])];
      out[job.id] = { doing: `${agents.filter((a) => a.state === 'done').length} of ${agents.length} helpers done`, phases: titles.map((title) => ({ title, agents: agents.filter((a) => a.phase === title).map(({ at, phase, ...a }) => a) })), ...(state?.status && state.status !== 'running' ? { state: state.status === 'completed' ? 'done' : 'failed' } : {}) };
    }
  }
  return out;
}

// A request this server answers: one addressed to this computer by name, and, when a page sent it, by a page this
// server served. Anything else is another site reaching in through the browser.
// `origins` are the other addresses it is reached at, through a forward that only the person's own computers can
// use ("https://server.example.ts.net:4780"): a request under one of those names is answered too.
export const hostOf = (origin) => { const u = new URL(origin); return (u.port ? u.host : `${u.hostname}:${u.protocol === 'https:' ? 443 : 80}`).toLowerCase(); };
const hostNames = (h) => { const host = `${h ?? ''}`.toLowerCase(); return /:\d+$/.test(host) ? [host] : [`${host}:443`, `${host}:80`]; };
export function allowed(req, port, { framed = false, origins = [] } = {}) {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
  if (origins.length) {
    // Behind a forward, the forward's own requests come under whatever loopback address it was pointed at.
    if (/^127\.\d+\.\d+\.\d+:\d+$/.test(`${req.headers.host ?? ''}`)) hosts.add(req.headers.host);
    const all = new Set([...hosts, ...origins.map(hostOf)]);
    if (!hostNames(req.headers.host).some((h) => all.has(h))) return false;
    const from = req.headers.origin;
    if (framed || from == null) return req.method === 'GET';
    try { return all.has(hostOf(from)); } catch { return false; }
  }
  if (!hosts.has(`${req.headers.host ?? ''}`.toLowerCase())) return false;
  const origin = req.headers.origin;
  // An artifact's page runs in a frame with an origin of its own ("null"), and may read the files beside it.
  if (framed) return req.method === 'GET';
  if (origin == null) return req.method === 'GET';
  try { return hosts.has(new URL(origin).host.toLowerCase()); } catch { return false; }
}

const SESSION = /^[0-9a-f-]{8,64}$/i;
const REF = /^\w[\w.-]*\/(job:)?[0-9a-f][0-9a-f-]{7,63}$/i;
const NAME = /^\w[\w.-]{0,63}$/;
// Words that stand alone on the command line can't open with a dash: they would be read as an option.
const plain = (s) => `${s}`.replace(/^-+/, '');

// What the page may ask for, as the `channels` words it becomes. Each takes the request's JSON and answers
// { args, input? }, or throws with words for the person.
export const ACTIONS = {
  'task-send': ({ ref, text }) => ({ args: ['send', need(ref, REF, 'a task'), '--by', 'user', '-'], input: words(text) }),
  'task-approve': ({ ref, decision, note }) => ({ args: ['approve', need(ref, REF, 'a task'), decision === 'allow' ? 'allow' : 'deny', ...(note ? ['--note', `${note}`.slice(0, 2000)] : [])] }),
  'task-dismiss': ({ ref }) => ({ args: ['dismiss', need(ref, REF, 'a task'), '--by', 'user'] }),
  'task-seen': ({ ref }) => ({ args: ['seen', need(ref, REF, 'a task')] }),
  'task-rename': ({ ref, name }) => ({ args: ['rename-task', need(ref, REF, 'a task'), plain(words(name, 120))] }),
  'task-move': ({ ref, channel }) => ({ args: ['move-task', need(ref, REF, 'a task'), need(channel, NAME, 'a channel')] }),
  'task-start': ({ channel, name, brief }) => ({ args: ['start', need(channel, NAME, 'a channel'), ...(name ? ['--name', plain(words(name, 120))] : []), '-'], input: words(brief) }),
  'channel-create': ({ name, icon, description }) => ({ args: ['create', need(name, NAME, 'a channel name'), ...(icon ? ['--icon', plain(`${icon}`.slice(0, 16))] : []), ...(description ? ['--description', `${description}`.slice(0, 4000)] : [])] }),
  'channel-archive': ({ channel }) => ({ args: ['archive', need(channel, NAME, 'a channel')] }),
  'channel-rename': ({ channel, name }) => ({ args: ['rename', need(channel, NAME, 'a channel'), need(name, NAME, 'a channel name')] }),
  'channel-restore': ({ channel }) => ({ args: ['restore', need(channel, NAME, 'a channel')] }),
  // A channel's instructions, whole: empty clears them.
  'channel-describe': ({ channel, text }) => ({ args: ['describe', need(channel, NAME, 'a channel'), '--set', '-'], input: `${text ?? ''}`.slice(0, 20000) }),
  'channel-icon': ({ channel, icon }) => ({ args: ['icon', need(channel, NAME, 'a channel'), plain(`${icon ?? ''}`.slice(0, 16))] }),
};
function need(v, re, what) { if (typeof v !== 'string' || !re.test(v)) throw new Error(`That isn't ${what}.`); return v; }
function words(v, max = 100_000) { const t = `${v ?? ''}`.trim(); if (!t) throw new Error('Nothing to send.'); return t.slice(0, max); }

// The server. `run(args, { input })` runs the store's `channels` command and answers { code, out, err };
// `hc(args)` runs herdr-core, which holds the chats' terminals.
// A chat's held prompt as the page draws it: a question's options, or what a permission is for.
export function promptView(p) {
  return {
    id: p.id, kind: p.kind, tool: p.tool, at: p.asked_at, lines: P.promptLines(p), ...(P.planOf(p) === null ? {} : { plan: P.planOf(p) }),
    questions: p.kind === 'question' ? p.input.questions.map((q) => ({ question: `${q.question ?? ''}`, multi: Boolean(q.multiSelect), options: (q.options ?? []).map((o) => ({ label: `${o.label ?? ''}`, description: `${o.description ?? ''}` })) })) : [],
  };
}

// The page's answer to a chat's prompt, as the hook takes it: a question gets one answer for each of its questions
// (picked, or typed words for all of them), a permission is allowed or declined, with the person's words if any.
export function chatAnswer(record, data) {
  const said = typeof data.said === 'string' ? data.said.trim().slice(0, 4000) : '';
  if (record.kind === 'question') {
    if (data.decision === 'deny') return { decision: 'deny', said: said || null };
    const qs = record.input.questions.map((q) => q.question);
    const given = Array.isArray(data.answers) ? data.answers : null;
    if (given && given.length === qs.length && given.every((a) => typeof a === 'string' && a.trim())) return { decision: 'answer', answers: Object.fromEntries(qs.map((q, i) => [q, given[i].trim().slice(0, 4000)])) };
    if (!said) throw new Error('Nothing to answer with.');
    return { decision: 'answer', answers: P.answersFrom(record, said) };
  }
  return data.decision === 'allow' ? { decision: 'allow' } : { decision: 'deny', said: said || null };
}

// `far` (bin/far.mjs) reads tasks on other machines, for a store whose command files them; `features` is what
// that command said it can do (null for this repo's own, which does everything the page offers); `promptDir` is
// where the chats' held prompts are kept, when that isn't the store's folder.
// `running` is the code this server runs ({ version, server, page }, as it was on disk when it started) and `code()`
// reads what is on disk now: when an update has changed the server's code, `restart()` is called once nothing is
// being answered, and when it has changed the page's, the open pages are told (they reload themselves). `managed`
// is where an organization's Claude Code settings are looked for (tests pass their own).
// `ask(cwd, wants)` asks a headless Claude Code started in `cwd` (bin/slash.mjs, askClaude); `chatCwd` is the folder
// a chat runs in before it has said anything.
export function createApp({ dir = null, run, hc, home, port = WEB.port, root = ROOT, log = () => {}, sh = shellRun, origins = [], far = null, features = null, promptDir = dir, running = null, code = null, restart = null, managed = undefined, selfUpdate = false, ask = null, chatCwd = null }) {
  const can = (f) => !features || features.includes(f);
  // What a session has (its commands and models), by the folder it runs in: asked once, kept a minute, and asked
  // again behind what is shown.
  const asked = new Map(); // cwd → { at, answer, going }
  const whatIn = async (cwd) => {
    if (!ask) return null;
    const had = asked.get(cwd) ?? {};
    const fresh = had.answer && Date.now() - had.at < WEB.commandsMs;
    if (!fresh && !had.going) {
      had.going = ask(cwd, ['initialize']).then((a) => { asked.set(cwd, { at: Date.now(), answer: a.initialize ?? null }); return a.initialize ?? null; }).catch((err) => { log(`commands in ${cwd}: ${err.message}`); asked.set(cwd, { ...had, going: null }); return had.answer ?? null; });
      asked.set(cwd, had);
    }
    return had.answer ?? had.going;
  };
  // The session the page speaks of: a channel's chat, or a task, with the folder it runs in and how a command
  // reaches it: 'terminal' (typed into its own terminal), or 'none'.
  async function sessionOf({ channel, ref }) {
    const data = JSON.parse(listText ?? await list());
    if (ref != null) {
      need(ref, REF, 'a task');
      const t = (data.channels ?? []).flatMap((c) => c.tasks ?? []).find((x) => (x.id ?? `${x.machine}/${x.session_id}`) === ref);
      if (!t) throw new Error('That task is gone.');
      const local = t.machine === data.machine;
      const file = local && t.session_id ? findTranscript(home, t.session_id) : null;
      const cwd = file ? parseThread(readFileSync(file, 'utf8'), { keep: 1 }).cwd : null;
      const how = !local ? 'none' : t.terminal && can('task-terminal') ? 'terminal' : 'words';
      return { task: t, ref, cwd: cwd && existsSync(cwd) ? cwd : null, how, why: !local ? `This task runs on ${t.machine}: commands can’t reach it from here.` : null };
    }
    const c = (data.channels ?? []).find((x) => x.name === need(channel, NAME, 'a channel'));
    if (!c) throw new Error('That channel is gone.');
    const file = c.chat?.session_id ? findTranscript(home, c.chat.session_id) : null;
    const cwd = (file ? parseThread(readFileSync(file, 'utf8'), { keep: 1 }).cwd : null) ?? chatCwd ?? home;
    const codex = (c.chat?.harness ?? 'claude') !== 'claude';
    return { channel: c, cwd: cwd && existsSync(cwd) ? cwd : null, how: codex ? 'none' : 'terminal', why: codex ? 'This chat doesn’t run on Claude Code: it has no slash commands here.' : null };
  }
  // A task with no terminal of its own takes its skills as words through its channel, and none of Claude Code's own
  // commands: those are only run by typing them.
  const listFor = (s, a) => commandList(a).filter((c) => s.how !== 'words' || c.own);
  const commandsOf = async (s) => (s.how === 'none' || !s.cwd ? null : Promise.resolve(whatIn(s.cwd)).then((a) => (a ? listFor(s, a) : null)));
  // Whether "/name args" can run in that session, before anything is typed: { error } when it can't.
  async function slashCheck(s, sl) {
    if (s.how === 'none') return { error: s.why };
    const list = await commandsOf(s).catch(() => null);
    if (!list) return s.how === 'words' ? { error: 'Claude Code didn’t say which skills this task has. Ask it in words.' } : {}; // Claude Code couldn't say: it is typed, and watched
    const cmd = list.find((c) => c.name === sl.name || c.aliases.includes(sl.name));
    const what = s.task ? 'task' : 'chat';
    if (!cmd) {
      if (s.how === 'words') return { error: `/${sl.name} can’t run in this task from here: it has no terminal of its own, so only its skills can be sent to it.` };
      return { error: SLASH[sl.name]?.no ? `/${sl.name} ${SLASH[sl.name].no}.` : `/${sl.name} isn’t a command this ${what} can run from here.` };
    }
    if (cmd.arg && !sl.args) return { error: `/${cmd.name} needs ${cmd.hint || 'an argument'}: typed bare, it opens a screen that only works in a terminal.` };
    if (cmd.form && !sl.args) return { error: `/${cmd.name} has a view of its own here: pick it from the / menu.` };
    return { cmd };
  }
  // A task's own terminal, started when it had stopped: its address, or null.
  async function taskAddress(ref) {
    const t = await run(['terminal', ref, '--json']);
    try { return t.code === 0 ? JSON.parse(t.out.trim().split('\n').pop()).address ?? null : null; } catch { return null; }
  }
  const clients = new Set(); // { res, threads: Map<session, { file, sig }> }
  const since = new Date().toISOString();
  let pageNow = running?.page ?? null; // the page's code on disk, as last looked
  let moved = null; // the server's code on disk when it isn't what runs: restart once it has stopped changing
  let leaving = false;
  let active = 0; // requests being answered (the pages' open event streams aside)
  // What every page is told when it connects, and again when the page's code changes: what is running.
  const hello = () => ({ version: running?.version ?? null, build: running?.server ?? null, page: pageNow, since });
  const leave = () => {
    if (leaving || !restart || active > 0 || lines.size) return;
    leaving = true;
    log('The code under this server changed (an update): starting again on it.');
    for (const c of clients) event(c.res, 'restarting', {});
    restart();
  };
  function lookCode() {
    if (!running || !code || leaving) return;
    let now;
    try { now = code(); } catch { return; }
    if (now.page !== pageNow) { pageNow = now.page; if (now.server === running.server) for (const c of clients) event(c.res, 'hello', hello()); }
    // An update moves the clone and then installs: the server restarts once two looks in a row find the same code.
    if (now.server === running.server) moved = null;
    else if (moved !== now.server) moved = now.server;
    else leave();
  }
  // A newer release is installed as soon as it is seen, as the herdr sidebar does: once for each version (again
  // after a while, should the start have been lost), and never one whose install failed until it is asked for by hand.
  let tried = null; // { version, at }
  let updating = false;
  async function lookRelease() {
    if (!selfUpdate || updating || !clients.size) return;
    updating = true;
    try {
      const said = await run(['update', '--status', '--json']);
      const r = JSON.parse(said.out.trim().split('\n').pop());
      const u = r.update;
      if (!r.available || !r.latest || u?.state === 'running') return;
      if (u?.state === 'failed' && (u.to === r.latest || !u.to)) return;
      if (tried?.version === r.latest && Date.now() - tried.at < WEB.updateAgainMs) return;
      tried = { version: r.latest, at: Date.now() };
      const went = await run(['update', '--bg', '--json']);
      log(`herdr-channels ${r.latest} is out: ${/"started":true/.test(went.out) ? 'installing it' : oneLine(went.out || went.err, 200)}.`);
    } catch { /* no answer: next time */ } finally { updating = false; }
  }
  let listText = null;
  let listTimer = null;
  let threadTimer = null;
  let looking = false;
  const lines = new Map(); // a chat's address → the last thing being typed into it, so messages land in order

  const uploads = dir ? join(dir, 'uploads') : null;
  const artDir = dir ? join(dir, 'artifacts') : null;
  // A conversation's items with its artifacts as the store has them: whether there is a copy to draw, and its title.
  const keptAlready = (p) => { const m = artDir ? readMeta(artDir, p.id) : null; return Boolean(m) && (m.call === p.call || (Date.parse(p.at ?? '') || 0) <= (Date.parse(m.at ?? '') || 0)); };
  // The store's copies, brought up to date with these publishes. `away` is the task they came from when it runs on
  // another machine: the files they were made from are fetched from there first.
  const keep = async (pubs, away = null) => {
    if (!away || !artDir) return keepArtifacts(artDir, pubs);
    const staged = await far.stage(away.ref, pubs, keptAlready);
    try { return keepArtifacts(artDir, staged); } finally { far.unstage(staged); }
  };
  const withArts = async (data, away = null) => {
    const pubs = data.arts ?? [];
    delete data.arts;
    if (!pubs.length) return data;
    const now = await keep(pubs, away);
    for (const it of data.items) {
      if (it.t !== 'artifact') continue;
      const m = now.get(it.art);
      Object.assign(it, { page: Boolean(m?.page), title: m?.title || it.title || 'Untitled page', v: m?.v ?? null, behind: Boolean(m?.behind) });
    }
    return data;
  };
  const scans = new Map(); // a transcript → { sig, pubs }: its publishes, read again only when it has grown
  const found = new Map(); // a session → its transcript, once found
  // Tasks on other machines, by session: { machine, ref, stamp } (the stamp changes when the list says the task did).
  const elsewhere = new Map();
  let indexed = false;
  const index = (data) => {
    elsewhere.clear();
    indexed = true;
    for (const c of data.channels ?? []) for (const t of c.tasks ?? []) {
      if (!t.session_id || !t.machine || t.machine === data.machine || t.machine === 'cloud') continue;
      elsewhere.set(t.session_id, { machine: t.machine, ref: `${t.machine}/${t.session_id}`, stamp: JSON.stringify([t.standing ?? null, t.said ?? null, t.unread ?? null, t.dismissed_at ?? null]), at: Date.parse(t.said?.at ?? t.added_at ?? 0) || 0 });
    }
  };
  const awayOf = async (session) => {
    if (!far?.reads) return null;
    if (!indexed) { try { await list(); } catch { /* the list isn't there: nothing is known to be elsewhere */ } }
    return elsewhere.get(session) ?? null;
  };
  // A session's transcript as a file here: its own, or the mirror of one on another machine.
  const fileOf = async (session) => { const away = await awayOf(session); return away ? far.have(away.ref) : findTranscript(home, session); };
  // The mirrors, brought up to date in the background, one at a time, newest task first: each when the list says
  // its task changed. What a mirror gained shows the next time the pages are asked for.
  let sweeping = false;
  async function sweep() {
    if (sweeping || !far?.reads) return;
    sweeping = true;
    try {
      const due = [...elsewhere.values()].filter((a) => far.stale(a.ref, a.stamp)).sort((a, b) => b.at - a.at);
      for (const a of due) { await far.sync(a.ref, { ms: 0 }); if (!far.troubleOf(a.ref)) far.stamped(a.ref, a.stamp); }
    } finally { sweeping = false; }
  }
  const publishesOf = (session) => {
    let file = found.get(session);
    const away = far?.reads ? elsewhere.get(session) : null;
    if (away) file = far.have(away.ref);
    else if (!file || !existsSync(file)) { file = findTranscript(home, session); if (file) found.set(session, file); }
    if (!file) return [];
    const st = statSync(file);
    const sig = `${st.size}:${st.mtimeMs}`;
    const had = scans.get(file);
    if (had?.sig === sig) return had.pubs;
    const { pubs, off, can } = publishesIn(readFileSync(file, 'utf8'));
    Object.assign(pubs, { off, can, when: st.mtimeMs }); // whether this session can publish, and why not
    scans.set(file, { sig, pubs });
    return pubs;
  };
  // A channel's artifacts, newest first: each once, with the chat or task that last published it. Without a name,
  // every channel's (the archived ones too: a page outlives the channel that made it).
  // `off` is why nothing can be published here, when that is so ({ why, text }): Claude Code's settings say it, or
  // the session that last had something to say about it was refused, or has no tool to publish with.
  async function artifactsOf(name = null) {
    const data = JSON.parse(listText ?? await list());
    const ch = name === null ? { everything: true, all: true } : (data.channels ?? []).find((c) => c.name === name);
    if (!ch) return { list: [], off: null };
    const said = [];
    const from = new Map();
    const all = [];
    const theirs = new Map(); // a task elsewhere → its publishes
    const see = (session, who) => {
      if (!session || !SESSION.test(session)) return;
      const away = far?.reads ? elsewhere.get(session) : null;
      const pubs = publishesOf(session);
      if (pubs.can != null) said.push(pubs);
      for (const p of pubs) {
        if (away) theirs.set(away, [...(theirs.get(away) ?? []), p]); else all.push(p);
        const was = from.get(p.id);
        if (!was || Date.parse(p.at ?? 0) >= Date.parse(was.at ?? 0)) from.set(p.id, { at: p.at, who, n: (was?.n ?? 0) + 1 }); else was.n += 1;
      }
    };
    for (const c of ch.everything ? data.channels ?? [] : [ch]) {
      if (ch.all || c === ch || !c.everything) see(c.chat?.session_id, { kind: 'chat', channel: c.name });
      if (!c.everything) for (const t of c.tasks ?? []) if ((t.machine === data.machine || (far?.reads && elsewhere.has(t.session_id))) && !t.superseded_by) see(t.session_id, { kind: 'task', channel: c.name, ref: t.id ?? `${t.machine}/${t.session_id}`, name: t.name || 'Task' });
    }
    const now = keepArtifacts(artDir, all);
    for (const [away, pubs] of theirs) for (const [id, m] of await keep(pubs, away)) now.set(id, m);
    sweep().catch((err) => log(`far: ${err.message}`));
    const last = said.sort((a, b) => b.when - a.when)[0];
    const off = (far?.reads ? null : artifactsOffBySettings({ home, managed })) ?? (last?.can === false ? last.off ?? { why: 'tool', text: OFF.tool } : null);
    const rows = [...from].filter(([id]) => now.has(id)).map(([id, f]) => { const m = now.get(id); return { art: id, url: m.url, title: m.title || 'Untitled page', page: Boolean(m.page), behind: Boolean(m.behind), v: m.v ?? null, at: f.at, n: f.n, from: f.who }; }).sort((a, b) => Date.parse(b.at ?? 0) - Date.parse(a.at ?? 0)).slice(0, 60);
    return { list: rows, off: off ? { why: off.why, text: off.text } : null };
  }
  // One file of an artifact's copy, for the frame that shows it. The page itself goes out whole and dark, under
  // a policy that lets it run and load only what claude.ai lets it.
  function artifact(req, res, url) {
    const m = /^\/artifact\/([^/]+)(\/.*)?$/.exec(url.pathname);
    const id = m?.[1] ?? '';
    if (!artDir || !ART_ID.test(id)) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    if (!m[2]) { res.writeHead(302, { location: `/artifact/${id}/${url.search}` }); return res.end(); }
    const home = join(artDir, id);
    const rel = normalize(decodeURIComponent(m[2])).replace(/^\/+/, '') || 'index.html';
    const path = join(home, rel);
    if (!path.startsWith(`${home}/`) || rel === 'meta.json' || !existsSync(path) || !statSync(path).isFile()) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    const under = origins.find((o) => hostNames(req.headers.host).includes(hostOf(o)));
    const self = `${under ? new URL(under).origin : `http://${req.headers.host}`}/artifact/${id}/`;
    const ext = extname(path).toLowerCase();
    res.writeHead(200, { 'content-type': TYPES[ext] ?? MORE[ext] ?? 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': pagePolicy(self), 'access-control-allow-origin': '*', 'referrer-policy': 'no-referrer' });
    return res.end(rel === 'index.html' ? pageHtml(readFileSync(path, 'utf8')) : readFileSync(path));
  }
  // Old attachments go: a conversation that long ago has been read.
  const prune = () => {
    try { for (const f of readdirSync(uploads)) { const p = join(uploads, f); if (Date.now() - statSync(p).mtimeMs > WEB.uploadDays * 86_400_000) rmSync(p, { force: true }); } } catch { /* none yet */ }
  };
  const send = (res, code, body, type = 'application/json') => {
    const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(data);
  };
  const event = (res, name, data) => res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);

  // The store's list, and with it what each chat itself waits on (its prompt hook's record, bin/prompts.mjs): a
  // permission prompt or a question of the chat's own, which the page answers in place of the terminal's dialog.
  async function list() {
    const r = await run(['list', '--all', '--json']);
    if (r.code !== 0) throw new Error(oneLine(r.err || r.out || 'channels list failed', 300));
    const text = r.out.trim();
    if (!dir) return text;
    let held = [];
    try { held = promptDir ? P.pendingPrompts(promptDir) : []; } catch { /* none readable: the list alone */ }
    if (!held.length && !features) return text;
    const data = JSON.parse(text);
    if (held.length) {
      const chats = new Set((data.channels ?? []).map((c) => c.chat?.session_id).filter(Boolean));
      data.chat_prompts = Object.fromEntries(held.filter((p) => chats.has(p.session_id)).map((p) => [p.session_id, promptView(p)]));
    }
    // A store with a command of its own: what that command can do, and whether tasks on its other machines read here.
    if (features) { data.web = { features, far: Boolean(far?.reads) }; index(data); }
    return JSON.stringify(data);
  }
  async function lookList() {
    if (looking || !clients.size) return;
    looking = true;
    try {
      const text = await list();
      if (text !== listText) { listText = text; for (const c of clients) event(c.res, 'state', JSON.parse(text)); }
    } catch (err) { for (const c of clients) event(c.res, 'trouble', { text: err.message }); } finally { looking = false; }
  }
  // A conversation as it is now. One on another machine is its mirror, brought up to date first.
  async function thread(session) {
    const away = await awayOf(session);
    if (away) await far.sync(away.ref);
    const file = away ? far.have(away.ref) : findTranscript(home, session);
    const where = away ? { away: away.machine, ...(far.troubleOf(away.ref) ? { unreached: true } : {}) } : {};
    if (!file) return { file: null, sig: `none${where.unreached ? ':unreached' : ''}`, data: { session, missing: true, items: [], working: false, title: '', model: null, more: false, ...where } };
    const st = statSync(file);
    return { file, sig: `${st.size}:${st.mtimeMs}${where.unreached ? ':unreached' : ''}`, read: async () => { const th = parseThread(readFileSync(file, 'utf8')); if (!away) settleJobs(th.jobs, runOf(home, session)); return { ...(await withArts({ session, ...th }, away)), ...where }; } };
  }
  async function lookThread(c, session) {
    const now = await thread(session);
    const was = c.threads.get(session);
    if (!was || now.sig === was.sig) return;
    c.threads.set(session, { sig: now.sig });
    const data = now.data ?? await now.read();
    if (clients.has(c)) event(c.res, 'thread', data);
  }
  function lookThreads() {
    for (const c of clients) for (const session of c.threads.keys()) lookThread(c, session).catch((err) => log(`thread ${session}: ${err.message}`));
  }
  let releaseTimer = null;
  function timers() {
    if (clients.size && !listTimer) { listTimer = setInterval(lookList, WEB.listMs); threadTimer = setInterval(lookThreads, WEB.threadMs); releaseTimer = setInterval(lookRelease, WEB.updateMs); lookRelease(); }
    if (!clients.size && listTimer) { clearInterval(listTimer); clearInterval(threadTimer); clearInterval(releaseTimer); listTimer = threadTimer = releaseTimer = null; listText = null; }
  }

  // The channel's chat, running, as { address }: `channels chat <name> --bg --json` starts it when it isn't.
  async function chatOf(channel) {
    const r = await run(['chat', channel, '--bg', '--json']);
    try { const t = JSON.parse(r.out.trim().split('\n').pop()); if (r.code === 0 && t.address) return t; } catch { /* below */ }
    throw new Error(oneLine(r.err || r.out || `Couldn't start #${channel}'s chat.`, 300));
  }

  // A chat just started isn't listening yet: wait until its terminal shows a prompt (a line that opens with the
  // prompt mark), or long enough that it must be, before typing the person's first message into it.
  async function ready(address, { tries = 60, ms = 500 } = {}) {
    for (let i = 0; i < tries; i++) {
      const r = await hc(['read', address]);
      if (r.code === 0 && /^\s*[❯›>]\s*$/m.test(r.out)) return true;
      await new Promise((done) => setTimeout(done, ms));
    }
    return false;
  }

  async function body(req) {
    let size = 0;
    const parts = [];
    for await (const chunk of req) { size += chunk.length; if (size > WEB.bodyMax) throw new Error('That is too long to send.'); parts.push(chunk); }
    const text = Buffer.concat(parts).toString('utf8');
    return text ? JSON.parse(text) : {};
  }

  async function api(req, res, url) {
    const path = url.pathname.slice('/api/'.length);
    if (req.method === 'GET' && path === 'state') return send(res, 200, await list());
    if (req.method === 'GET' && path === 'version') return send(res, 200, hello());
    if (req.method === 'GET' && path === 'thread') {
      const session = url.searchParams.get('session') ?? '';
      if (!SESSION.test(session)) return send(res, 400, { error: 'No such conversation.' });
      const now = await thread(session);
      return send(res, 200, now.data ?? await now.read());
    }
    if (req.method === 'GET' && path === 'steps') {
      // One folded run of work, opened: its steps with what each did in full.
      const session = url.searchParams.get('session') ?? '';
      if (!SESSION.test(session)) return send(res, 400, { error: 'No such conversation.' });
      const file = await fileOf(session);
      const whole = file ? parseThread(readFileSync(file, 'utf8'), { keep: Infinity, detail: true }) : null;
      const group = whole?.items.find((i) => i.t === 'steps' && i.id === url.searchParams.get('id')) ?? null;
      // A helper's step opens onto what the helper did, and what it reported.
      for (const s of group?.steps ?? []) {
        const job = s.job ? whole.jobs.find((j) => j.id === s.job) : null;
        // A command left running printed to a file of its own: what the call answered with says only that.
        if (job?.kind === 'command') { s.detail = { ...s.detail, out: job.out && /\/tasks\/[\w-]+\.output$/.test(job.out) ? cutTo(endOf(job.out, 6000).trim(), 6000) : '' }; continue; }
        if (job?.kind === 'workflow') { s.detail = { ...s.detail, command: job.summary || s.detail?.command, out: '' }; continue; }
        if (job?.kind !== 'agent') continue;
        const f = jobsLive(file, { jobs: [job] }, job.id)[job.id] ?? {};
        const lines = (f.items ?? []).filter((i) => i.t === 'steps').flatMap((g) => g.steps.map((x) => `${x.verb} ${x.what}`.trim()));
        s.detail = { ...s.detail, did: lines.filter((l) => l !== `Used ${HANDBACK}`).slice(-60), out: f.said ?? '' };
      }
      return group ? send(res, 200, { id: group.id, steps: group.steps }) : send(res, 404, { error: 'Those steps are gone.' });
    }
    if (req.method === 'GET' && path === 'jobs') {
      // What runs beside a conversation, as it is now; `open` asks for one of them in full.
      const session = url.searchParams.get('session') ?? '';
      if (!SESSION.test(session)) return send(res, 400, { error: 'No such conversation.' });
      const file = await fileOf(session);
      if (!file) return send(res, 200, { session, jobs: {} });
      const th = parseThread(readFileSync(file, 'utf8'), { keep: 1 });
      // One whose process is gone is told as ended, so the page drops it though the transcript will never say so.
      const local = file === findTranscript(home, session);
      const was = new Set(th.jobs.filter((j) => j.state === 'running').map((j) => j.id));
      if (local) settleJobs(th.jobs, runOf(home, session));
      const jobs = jobsLive(file, th, url.searchParams.get('open'));
      for (const j of th.jobs) if (was.has(j.id) && j.state !== 'running') jobs[j.id] = { ...jobs[j.id], state: j.state };
      return send(res, 200, { session, jobs });
    }
    if (req.method === 'GET' && path === 'task') {
      const ref = url.searchParams.get('ref') ?? '';
      if (!REF.test(ref)) return send(res, 400, { error: 'No such task.' });
      const r = await run(['read', ref, '--json']);
      return r.code === 0 ? send(res, 200, r.out.trim()) : send(res, 502, { error: oneLine(r.err || r.out, 300) });
    }
    if (req.method === 'GET' && path === 'artifacts') {
      const channel = url.searchParams.get('channel');
      if (channel !== null && !NAME.test(channel)) return send(res, 400, { error: 'No such channel.' });
      const { list: artifacts, off } = await artifactsOf(channel);
      return send(res, 200, { ...(channel === null ? {} : { channel }), artifacts, off });
    }
    if (req.method === 'GET' && (path === 'commands' || path === 'mcp')) {
      // What a session has: its commands and models, or its MCP servers as a session started there now finds them.
      const s = await sessionOf({ channel: url.searchParams.get('channel'), ref: url.searchParams.get('ref') });
      if (path === 'mcp') {
        if (!ask || !s.cwd) return send(res, 200, { servers: [], how: s.how, error: 'Claude Code isn’t here to ask.' });
        const a = await ask(s.cwd, ['mcp_status']).catch((err) => ({ error: err.message }));
        return send(res, 200, a.error ? { servers: [], how: s.how, error: a.error } : { servers: serverList(a.mcp_status), how: s.how });
      }
      const a = s.how === 'none' || !s.cwd ? null : await Promise.resolve(whatIn(s.cwd)).catch(() => null);
      return send(res, 200, { how: s.how, why: s.why ?? null, commands: a ? listFor(s, a) : [], models: a && s.how === 'terminal' ? modelList(a) : [] });
    }
    if (req.method === 'GET' && path === 'usage') {
      if (!ask) return send(res, 200, { limits: [], error: 'Claude Code isn’t here to ask.' });
      const a = await ask(chatCwd ?? home, ['get_usage']).catch((err) => ({ error: err.message }));
      return send(res, 200, a.error ? { limits: [], error: a.error } : { limits: usageList(a.get_usage), plan: a.get_usage?.subscription_type ?? null });
    }
    if (req.method === 'GET' && path === 'describe') {
      const channel = url.searchParams.get('channel') ?? '';
      if (!NAME.test(channel)) return send(res, 400, { error: 'No such channel.' });
      const r = await run(['describe', channel]);
      return r.code === 0 ? send(res, 200, { text: r.out }) : send(res, 502, { error: oneLine(r.err || r.out, 300) });
    }
    if (req.method === 'GET' && path === 'events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      const c = { res, threads: new Map() };
      for (const s of url.searchParams.getAll('thread')) if (SESSION.test(s)) c.threads.set(s, { sig: null });
      clients.add(c);
      const ping = setInterval(() => res.write(': ping\n\n'), WEB.pingMs);
      req.on('close', () => { clearInterval(ping); clients.delete(c); timers(); });
      timers();
      event(res, 'hello', hello());
      if (listText) event(res, 'state', JSON.parse(listText)); else lookList();
      lookThreads();
      return undefined;
    }
    if (req.method === 'GET' && path.startsWith('file/')) {
      const id = decodeURIComponent(path.slice('file/'.length));
      const at = uploads && UPLOAD.test(id) ? join(uploads, id) : null;
      if (!at || !existsSync(at)) return send(res, 404, { error: 'That file is gone.' });
      const type = PICTURES[extname(id).toLowerCase()];
      res.writeHead(200, { 'content-type': type ?? 'application/octet-stream', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff', ...(type ? {} : { 'content-disposition': `attachment; filename="${id.slice(13)}"` }) });
      return res.end(readFileSync(at));
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'Not something this page can do.' });
    if (path === 'upload') {
      if (!uploads) return send(res, 404, { error: 'Files can\'t be attached here.' });
      let size = 0;
      const parts = [];
      for await (const chunk of req) { size += chunk.length; if (size > WEB.uploadMax) return send(res, 413, { error: 'That file is too big: 25 MB at most.' }); parts.push(chunk); }
      if (!size) return send(res, 400, { error: 'That file is empty.' });
      const name = uploadName(url.searchParams.get('name'));
      const id = `${randomBytes(6).toString('hex')}-${name}`;
      mkdirSync(uploads, { recursive: true, mode: 0o700 });
      prune();
      writeFileSync(join(uploads, id), Buffer.concat(parts), { mode: 0o600 });
      return send(res, 200, { id, name, size, kind: PICTURES[extname(id).toLowerCase()] ? 'image' : 'file' });
    }
    const data = await body(req);
    // Before anything else is done with it: words that would swap or end the session are answered, never typed.
    const never = path === 'chat-send' || path === 'task-send' ? refusal(data.text) : path === 'task-start' ? refusal(data.brief) : null;
    if (never) return send(res, 422, { error: never });
    if (Array.isArray(data.files) && data.files.length) {
      if (!uploads) return send(res, 404, { error: 'Files can\'t be attached here.' });
      // A task on another machine reads the file there: it is put on that machine first, under the same name.
      const away = path === 'task-send' && typeof data.ref === 'string' && REF.test(data.ref) ? await awayOf(data.ref.split('/').pop()) : null;
      const files = [];
      for (const id of data.files.slice(0, 12)) {
        const at = join(uploads, need(id, UPLOAD, 'a file you attached'));
        if (!existsSync(at)) throw new Error('A file you attached is gone. Attach it again.');
        files.push({ kind: PICTURES[extname(id).toLowerCase()] ? 'image' : 'file', path: away ? await far.put(away.ref, id, readFileSync(at)) : at });
      }
      data.text = withFiles(data.text, files);
    }
    if (path === 'chat-model' || path === 'task-model') {
      // The model, for this session only: picked in the session's own picker, as a person would in its terminal.
      const s = await sessionOf(path === 'task-model' ? { ref: data.ref } : { channel: data.channel });
      if (s.how !== 'terminal') return send(res, 422, { error: s.why ?? 'The model can’t be switched from here.' });
      const models = s.cwd ? modelList(await Promise.resolve(whatIn(s.cwd)).catch(() => null)) : [];
      const m = models.find((x) => x.name === data.model);
      if (!m) return send(res, 422, { error: 'That isn’t a model this session offers.' });
      const address = s.task ? await taskAddress(s.ref) : (await chatOf(s.channel.name)).address;
      if (!address) return send(res, 422, { error: 'The session has no terminal to switch it in.' });
      const r = await pickModel(hc, address, m.name);
      return r.ok ? send(res, 200, { ok: true }) : send(res, 422, { error: r.why });
    }
    if (path === 'chat-send' || path === 'chat-stop' || path === 'chat-open') {
      const channel = need(data.channel, NAME, 'a channel');
      const text = path === 'chat-send' ? words(data.text) : null;
      // A slash command: checked against what the chat has, then typed and seen through.
      const sl = text && !data.files?.length ? slashOf(text) : null;
      if (sl) { const ok = await slashCheck(await sessionOf({ channel }), sl); if (ok.error) return send(res, 422, { error: ok.error }); }
      const chat = await chatOf(channel);
      if (path === 'chat-open') return send(res, 200, { ok: true, started: Boolean(chat.started) });
      // Nothing was running, so there is nothing to stop (asking for the chat has started it, ready for next time).
      if (path === 'chat-stop' && chat.started) return send(res, 200, { ok: true, started: true });
      let r;
      if (path === 'chat-stop') r = await hc(['interrupt', chat.address]);
      else {
        // One message at a time into a chat, each after the one before it, and the first only once a chat just
        // started shows its prompt. "--" keeps words that open with a dash from being read as an option.
        const before = lines.get(chat.address) ?? Promise.resolve();
        const mine = before.catch(() => {}).then(async () => {
          if (chat.started) await ready(chat.address);
          if (!sl) return hc(['send', chat.address, '--', text]);
          const typed = await typeSlash(hc, chat.address, text);
          if (!typed.ok) return { code: 1, out: '', err: typed.why, plain: true };
          return { code: 0, out: '', err: '' };
        });
        lines.set(chat.address, mine);
        try { r = await mine; } finally { if (lines.get(chat.address) === mine) lines.delete(chat.address); }
      }
      if (r.code !== 0) return send(res, r.plain ? 422 : 502, { error: oneLine(r.err || r.out || 'The chat didn\'t take it.', 300) });
      lookList();
      return send(res, 200, { ok: true, started: Boolean(chat.started) });
    }
    if (path === 'task-send' && /^!\s*\S/.test(`${data.text ?? ''}`.trimStart())) {
      // A shell command is typed into the task's own terminal, where Claude Code runs it: a channel can't carry one.
      const t = await run(['terminal', need(data.ref, REF, 'a task'), '--json']);
      let address = null;
      try { address = JSON.parse(t.out.trim().split('\n').pop()).address; } catch { /* below */ }
      if (t.code === 0 && address) {
        const r = await hc(['send', address, '--', words(data.text)]);
        return r.code === 0 ? send(res, 200, { ok: true }) : send(res, 502, { error: oneLine(r.err || r.out || 'The task didn\'t take it.', 300) });
      }
      // No terminal: run it here, in the folder the task works in, and hand the task the command and what it printed.
      const command = words(data.text).replace(/^!\s*/, '');
      const away = await awayOf(data.ref.split('/').pop());
      let printed;
      if (away) printed = await far.shell(away.ref, command);
      else {
        const file = findTranscript(home, data.ref.split('/').pop());
        const cwd = file ? parseThread(readFileSync(file, 'utf8'), { keep: 1 }).cwd : null;
        if (!cwd || !existsSync(cwd)) return send(res, 422, { error: 'A shell command can only run in a task that works on this computer.' });
        printed = await sh(command, cwd);
      }
      const r = await run(['send', data.ref, '--by', 'user', '-'], { input: shellWords(command, printed) });
      return r.code === 0 ? send(res, 200, { ok: true }) : send(res, 422, { error: oneLine(r.err || r.out || 'The task didn\'t take it.', 300) });
    }
    if (path === 'task-send' && !data.files?.length && slashOf(`${data.text ?? ''}`)) {
      // A slash command for a task: typed into the task's own terminal, where Claude Code runs it.
      const sl = slashOf(data.text);
      const s = await sessionOf({ ref: data.ref });
      const ok = await slashCheck(s, sl);
      if (ok.error) return send(res, 422, { error: ok.error });
      if (s.how === 'words') {
        const r = await run(['send', s.ref, '--by', 'user', '-'], { input: `${words(data.text)}\n\n${AS_SKILL}` });
        return r.code === 0 ? send(res, 200, { ok: true }) : send(res, 422, { error: oneLine(r.err || r.out || 'The task didn\'t take it.', 300) });
      }
      const address = await taskAddress(s.ref);
      if (!address) return send(res, 422, { error: 'This task’s terminal didn’t start, so the command wasn’t run.' });
      const typed = await typeSlash(hc, address, words(data.text));
      return typed.ok ? send(res, 200, { ok: true }) : send(res, 422, { error: typed.why });
    }
    if (path === 'task-stop') {
      // Stops a task's turn, as Escape does in its terminal. Only a task that runs in a terminal of its own.
      const t = await run(['terminal', need(data.ref, REF, 'a task'), '--json']);
      let address = null;
      try { address = JSON.parse(t.out.trim().split('\n').pop()).address; } catch { /* below */ }
      if (t.code !== 0 || !address) return send(res, 422, { error: oneLine(t.err || t.out || 'That task can\'t be stopped from here.', 300) });
      const r = await hc(['interrupt', address]);
      return r.code === 0 ? send(res, 200, { ok: true }) : send(res, 502, { error: oneLine(r.err || r.out || 'The task didn\'t stop.', 300) });
    }
    if (path === 'chat-answer') {
      if (!promptDir) return send(res, 404, { error: 'Not something this page can do.' });
      const record = P.pendingPrompts(promptDir).find((p) => p.id === data.id && SESSION.test(p.session_id));
      if (!record) return send(res, 409, { error: 'That was already answered.' });
      const answer = chatAnswer(record, data);
      let result;
      try { result = await P.deliverAnswer(promptDir, record, answer); } catch (err) { return send(res, 422, { error: oneLine(err.message, 300) }); }
      listText = null;
      lookList();
      return result === 'applied' || result === 'answered_elsewhere' ? send(res, 200, { ok: true }) : send(res, 422, { error: 'The chat didn\'t take the answer. Try again.' });
    }
    const action = ACTIONS[path];
    if (!action) return send(res, 404, { error: 'Not something this page can do.' });
    const { args, input } = action(data);
    const r = await run(args, { input });
    listText = null;
    lookList();
    return r.code === 0 ? send(res, 200, { ok: true, said: r.out.trim() }) : send(res, 422, { error: oneLine(r.err || r.out || 'That didn\'t work.', 400) });
  }

  function file(res, url) {
    const rel = normalize(url.pathname).replace(/^\/+/, '');
    const isFile = Boolean(extname(rel));
    const path = join(root, isFile ? rel : 'index.html'); // every address without an extension is the app
    if (!path.startsWith(root) || !existsSync(path) || !statSync(path).isFile()) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    // The app's page carries the id of the code it was drawn from, so it can tell when the server has newer.
    if (!isFile && pageNow) return send(res, 200, readFileSync(path, 'utf8').replace('<head>', `<head>\n<meta name="channels-page" content="${pageNow}">`), TYPES['.html']);
    return send(res, 200, readFileSync(path), TYPES[extname(path)] ?? 'application/octet-stream');
  }

  const codeTimer = running && code ? setInterval(lookCode, WEB.codeMs) : null;
  codeTimer?.unref();
  const app = createServer(async (req, res) => {
    if (!req.url.startsWith('/api/events')) { active += 1; res.once('close', () => { active -= 1; if (moved && !active) setImmediate(lookCode); }); }
    try {
      const url = new URL(req.url, `http://127.0.0.1:${port}`);
      const framed = url.pathname.startsWith('/artifact/');
      if (!allowed(req, port, { framed, origins })) return send(res, 403, { error: 'This page only answers this computer.' });
      if (framed) return artifact(req, res, url);
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (req.method !== 'GET') return send(res, 405, 'No', 'text/plain');
      return file(res, url);
    } catch (err) {
      log(`${req.method} ${req.url}: ${err.message}`);
      if (!res.headersSent) send(res, 400, { error: err.message }); else res.end();
      return undefined;
    }
  });
  app.once('close', () => { clearInterval(codeTimer); clearInterval(listTimer); clearInterval(threadTimer); clearInterval(releaseTimer); });
  app.lookCode = lookCode; // one look, as the timer takes (tests)
  return app;
}

// `channels web [--port <n>] [--open]`: serves until it is stopped.
//
// The server runs the code that was on disk when it started, and an update (which installs by itself) puts newer
// code under it. So the command is two processes: the one you started, which only keeps the other running
// (`serveAgain`), and the server itself, which watches the code on disk and, when an update has changed it, ends
// with RESTART once nothing is being answered. The first then starts it again, on the new code, at the same address.
// The open pages see the address answer again a moment later and, when the page's own code changed, reload
// themselves (web/app.js: what is typed is kept).
export async function web({ dir = null, run, hc, home, port = WEB.port, open = false, opener = null, origins = [], far = null, features = null, promptDir = dir, listen = '127.0.0.1', again = false, version = null, ask = null, chatCwd = null }) {
  const running = { version: cloneVersion(CODE) ?? version, ...codeOf() };
  let restart = null;
  const asked = new Promise((done) => { restart = () => done(RESTART); });
  const app = createApp({ dir, run, hc, home, port, origins, far, features, promptDir, ask, chatCwd, log: (m) => console.error(m), running, code: codeOf, restart, selfUpdate: !features && Boolean(dir) });
  await new Promise((done, fail) => { app.once('error', fail); app.listen(port, listen, done); });
  const at = `http://${listen === '127.0.0.1' ? 'localhost' : listen}:${port}`;
  const v = running.version ? ` ${running.version}` : '';
  console.log(again ? `Channels${v} is running now, at the same address.` : `Channels${v} is at ${[at, ...origins].join(' and ')}  (ctrl+c stops it)`);
  if (open && opener && !again) opener(at);
  const code = await Promise.race([asked, new Promise((done) => { process.once('SIGINT', () => done(0)); process.once('SIGTERM', () => done(0)); })]);
  app.close();
  app.closeAllConnections?.();
  return code;
}

// Keeps a server running: starts `start(again)` (a child process that serves), and starts it again each time it
// ends with RESTART. Any other ending is this command's own. ctrl+c and a stop signal reach the server, which ends.
export async function serveAgain({ start, log = () => {}, on = (sig, fn) => process.on(sig, fn), pause = 1500 }) {
  let child = null;
  let stopping = false;
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) on(sig, () => { stopping = true; try { child?.kill(sig === 'SIGINT' ? 'SIGINT' : 'SIGTERM'); } catch { /* gone */ } });
  for (let n = 0; ; n++) {
    const began = Date.now();
    child = start(n > 0);
    const code = await new Promise((done) => { child.once('exit', (c, sig) => done(c ?? (sig ? 1 : 0))); child.once('error', (err) => { log(err.message); done(1); }); });
    child = null;
    if (stopping || code !== RESTART) return stopping ? 0 : code;
    // One that asks again right after it started isn't started in a tight loop.
    if (Date.now() - began < pause) await new Promise((done) => setTimeout(done, pause));
  }
}
