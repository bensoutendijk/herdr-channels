// `channels web`: the channels app in a browser, served from this computer to this computer only.
//
// It is a second front end beside the herdr mod, on the same store and the same command: every change it makes is a
// `channels` command (send, start, dismiss, create…), so whatever the store's command can do, the page can do, and
// nothing here knows how a task is run. What it adds is reading: a chat's or a task's conversation comes from its
// Claude Code transcript, as messages a person would recognise (what was said, a folded count of the work between,
// the tasks it started), never the terminal.
//
// How a page gets what it shows (the README's "How the web app gets its data"): each open conversation is a model
// in memory, read from its transcript once and then only by what the file gained (bin/threads.mjs); a page opens
// with the list and the end of its conversations inside its own HTML, and is then sent only what changed. No
// request reads a transcript from its start, and no reading holds the server while it runs.
//
// The server answers only requests addressed to this computer (the Host and Origin headers are checked, which
// stops another site's page from reaching it through the browser) and listens on 127.0.0.1.
import { spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants as zlib, gzipSync } from 'node:zlib';
import { findTranscript, readLive } from './harness/claude.mjs';
import { liveOutputs, plainOutput, tailOf } from './live.mjs';
import { BrowseError, findFiles, fileAt, listDir, pictureAt, readFileAt } from './web-files.mjs';
import { disposition, SEND_TOOL, sendFile, sentOf, sentPath } from './sent-files.mjs';

import * as P from './prompts.mjs';
import { counted, gitChanges } from './changes.mjs';
import { askDetail, formContent, formFields, PLAN_MODES, ruleWords, sessionRules } from './asks.mjs';
import { availablePlugins, changePermission, ConfigError, hooks as hooksOf, memoryFiles, permissions, pluginList, readMemory, writeMemory } from './claude-config.mjs';
import { createLimitWaits, resetOf, WAIT } from './limit-wait.mjs';
import { commandList, modelList, refusal, serverList, slashOf, usageList, WEB as SLASH } from './slash.mjs';
import { createThreads, readLines, THREADS } from './threads.mjs';
import { createCatalog } from './catalog.mjs';
import { createMarks } from './web-marks.mjs';
import { createSearch } from './web-search.mjs';
import { createDictation, DICTATE, OFF as DICTATION_OFF } from './dictate.mjs';
import { ART_ID, artifactsOffBySettings, keepArtifacts, pageHtml, pagePolicy, OFF, publishOf, publishTracker, readMeta } from './artifacts.mjs';
import { cloneVersion } from './release.mjs';
import { hostClient } from './host/client.mjs';
import { hostCode } from './host/main.mjs';
import { OLD_HOST, workingOf } from './hosted.mjs';
import { mentionList } from './web-mention.mjs';
import { QUEUE_ACTIONS, QUEUE_PROTOCOL, queueAction, queuedView } from './web-queue.mjs';
import { middle, startShell } from './shell.mjs';
import { createShellRuns } from './web-shell.mjs';
import { createPush } from './web-push.mjs';
import { FAR } from './far.mjs';
import { relayOf as lineOf } from './relay.mjs';
// `listMs` and `threadMs` are how often the list and the open conversations are looked at while a page is open;
// `idleMs` how often the list is while none is, so the next page to open starts from one that is seconds old at
// most (`staleMs`: older than that, a page waits for a new one); `bootMs` how long a page's first answer waits for
// what isn't ready yet before it goes without; `window` how much of a conversation a page is first given.
export const WEB = { commandsMs: 60_000, usageMs: 120_000, port: 4780, codeMs: 5000, drainMs: 60_000, updateMs: 60_000, updateAgainMs: 15 * 60_000, listMs: 2000, threadMs: 250, idleMs: 20_000, pushMs: 5000, staleMs: 45_000, bootMs: 350, hostGraceMs: 5000, window: THREADS.window, pagesMs: 300, keep: 400, pingMs: 25_000, bodyMax: 256 * 1024, uploadMax: 25 * 1024 * 1024, uploadDays: 30 };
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
  // A file you attached is kept under a name that opens with twelve letters of its own: it reads as yours.
  const file = (p) => `${p ?? ''}`.split('/').slice(-2).join('/').replace(/^uploads\/[0-9a-f]{12}-(?=\w)/, '');
  // The plan a session writes for itself is not one of your files: no edit, no card, no line counts.
  if ((name === 'Write' || name === 'Edit') && /\/\.claude\/plans\/[^/]+\.md$/.test(`${input.file_path ?? ''}`)) return { kind: 'tool', verb: name === 'Write' ? 'Wrote' : 'Updated', what: 'the plan' };
  switch (name) {
    case 'Bash': return { kind: 'command', verb: 'Ran', what: oneLine(input.description || input.command, 90) };
    case 'Read': return { kind: 'read', verb: 'Read', what: file(input.file_path) };
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return { kind: 'edit', verb: 'Edited', what: file(input.file_path ?? input.notebook_path) };
    case 'Write': return { kind: 'write', verb: 'Wrote', what: file(input.file_path) };
    case 'Grep': case 'Glob': return { kind: 'search', verb: 'Searched for', what: oneLine(input.pattern, 60) };
    case 'WebSearch': return { kind: 'search', verb: 'Searched the web for', what: oneLine(input.query, 60) };
    case 'WebFetch': return { kind: 'fetch', verb: 'Read', what: oneLine(input.url, 60) };
    case 'Skill': return { kind: 'tool', verb: 'Used', what: `the ${oneLine(input.skill ?? input.command, 60) || 'a'} skill` };
    case 'ToolSearch': return { kind: 'tool', verb: 'Looked for tools', what: oneLine(input.query, 60) };
    case 'TaskOutput': case 'BashOutput': return { kind: 'tool', verb: 'Checked on', what: 'a background task' };
    case 'TaskStop': case 'KillShell': case 'KillBash': return { kind: 'tool', verb: 'Stopped', what: 'a background task' };
    case 'Monitor': return { kind: 'tool', verb: 'Watched', what: oneLine(input.description || input.command, 60) };
    case 'SendMessage': return { kind: 'tool', verb: 'Sent a message to', what: oneLine(input.to ?? input.recipient, 60) || 'another session' };
    case 'Agent': case 'Task': return { kind: 'agent', verb: 'Asked a helper to', what: oneLine(input.description, 60) };
    case 'Workflow': return { kind: 'workflow', verb: 'Ran the workflow', what: oneLine(input.name || /name:\s*['"]([^'"]+)['"]/.exec(`${input.script ?? ''}`)?.[1] || 'workflow', 60) };
    case SEND_TOOL: return { kind: 'send', verb: 'Sent', what: oneLine([input.files].flat().map((f) => file(f).split('/').pop()).join(', '), 90) };
    case 'SendMessage': return { kind: 'message', verb: 'Messaged', what: oneLine(`${input.to ?? input.recipient ?? ''}`.startsWith('uds:') ? `another session${input.summary ? `: ${input.summary}` : ''}` : `${input.to ?? ''}${input.summary ? `: ${input.summary}` : ''}`, 90) };
    case 'AskUserQuestion': return { kind: 'ask', verb: 'Asked', what: oneLine(input.questions?.map((q) => q.question).join(' '), 90) };
    case 'Artifact': if ((input.action ?? 'publish') === 'publish' && !input.asset) return { kind: 'write', verb: 'Published', what: file(input.file_path) || oneLine(input.title, 60) || 'an artifact' };
    // falls through
    default: if (publishOf(name, input)) return { kind: 'write', verb: 'Published', what: oneLine(input.title, 60) || 'an artifact' };
      return { kind: 'tool', verb: 'Used', what: name.replace(/^mcp__/, '').replace(/__/g, ' · ') };
  }
}

// The edits a transcript records, oldest first: { run, file, hunks, add, del } (`run`: the run of work it is in).
export async function editsIn(file) {
  const r = threadReader({ detail: true });
  try { await readLines(file, 0, (line) => r.line(line)); } catch { return []; }
  return r.result().items.filter((i) => i.t === 'steps').flatMap((g) => g.steps.filter((s) => s.path && s.detail?.hunks).map((s) => ({ run: g.id, file: s.path, hunks: s.detail.hunks, add: s.add, del: s.del })));
}

// The pictures in a tool's answer (a screenshot, a chart, an image file read), of the kinds a page shows.
const PICS = 24;
const PIC_TYPES = new Set(Object.values({ png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }));
const imagesOf = (b) => (Array.isArray(b?.content) ? b.content.filter((c) => c?.type === 'image' && c.source?.type === 'base64' && PIC_TYPES.has(c.source.media_type) && typeof c.source.data === 'string') : []);
// One of them out of a transcript: the call it answered and which, as { type, data }, or null. Only the lines that
// name the call are parsed.
export function pictureOf(text, use, n) {
  const key = `"tool_use_id":"${use}"`;
  for (let at = text.indexOf(key); at >= 0; at = text.indexOf(key, at + key.length)) {
    const end = text.indexOf('\n', at);
    let r = null;
    try { r = JSON.parse(text.slice(text.lastIndexOf('\n', at) + 1, end < 0 ? text.length : end)); } catch { continue; }
    const block = Array.isArray(r.message?.content) ? r.message.content.find((b) => b?.type === 'tool_result' && b.tool_use_id === use) : null;
    const image = imagesOf(block)[n];
    if (image) return { type: image.source.media_type, data: Buffer.from(image.source.data, 'base64') };
  }
  return null;
}

// What a step did, in full, for the person who opens it: the command and what it printed, an edit's before and
// after, what was written or searched for. Each part is cut to a size a page can show.
const cutTo = (s, n) => { const t = `${s ?? ''}`; return t.length > n ? `${t.slice(0, n)}\n… (${t.length - n} more characters)` : t; };
// What a command printed, cut for a page: its start, and more of its end, where the errors and the answers are.
export const OUT_MAX = 40_000;
export function stepDetail(name, input = {}) {
  switch (name) {
    case 'Bash': return { command: cutTo(input.command, 4000) };
    case 'Read': return { file: `${input.file_path ?? ''}` };
    case 'Edit': return { file: `${input.file_path ?? ''}`, before: cutTo(input.old_string, 6000), after: cutTo(input.new_string, 6000) };
    case 'MultiEdit': return { file: `${input.file_path ?? ''}`, edits: (Array.isArray(input.edits) ? input.edits : []).slice(0, 40).map((e) => ({ before: cutTo(e?.old_string, 3000), after: cutTo(e?.new_string, 3000) })) };
    case 'NotebookEdit': return { file: `${input.notebook_path ?? ''}`, ...(input.edit_mode === 'delete' ? { command: `delete cell ${input.cell_id ?? ''}`.trim() } : { after: cutTo(input.new_source, 6000) }) };
    case 'Write': return { file: `${input.file_path ?? ''}`, after: cutTo(input.content, 8000) };
    case 'Grep': case 'Glob': return { command: `${name === 'Grep' ? 'search' : 'find'} ${input.pattern ?? ''}${input.path ? ` in ${input.path}` : ''}${input.glob ? ` (${input.glob})` : ''}${input.type ? ` (${input.type} files)` : ''}` };
    case 'WebFetch': return { command: `${input.url ?? ''}${input.prompt ? `\n${cutTo(input.prompt, 1000)}` : ''}` };
    case 'WebSearch': return { command: `${input.query ?? ''}` };
    case 'Agent': case 'Task': return { command: cutTo(input.prompt, 4000) };
    case 'Skill': return { command: `/${input.skill ?? input.command ?? ''}${input.args ? ` ${cutTo(input.args, 2000)}` : ''}` };
    default: return { command: cutTo(JSON.stringify(input, null, 1), 3000) };
  }
}

// What a tool's answer says of its step, beyond its words: the lines an edit added and took out (and, opened, the
// numbered change itself), how much was read or found, which model a helper ran and for how long.
const patchOf = (tr, input) => {
  if (Array.isArray(tr.structuredPatch) && tr.structuredPatch.length) return tr.structuredPatch.filter((h) => Array.isArray(h?.lines));
  // A new file has no patch: every line of it is new.
  if (tr.type === 'create' && typeof tr.content === 'string') return [{ oldStart: 0, newStart: 1, lines: tr.content ? tr.content.replace(/\n$/, '').split('\n').map((l) => `+${l}`) : [] }];
  if (Array.isArray(tr.structuredPatch)) return [];
  // A notebook's answer carries no patch: the cell as it was written.
  if (typeof input?.new_source === 'string' && input.edit_mode !== 'delete') return [{ oldStart: null, newStart: null, lines: input.new_source.replace(/\n$/, '').split('\n').map((l) => `+${l}`) }];
  return null;
};
const some = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export function stepResult(step, name, input, tr, { detail = false } = {}) {
  if (step.kind === 'edit' || step.kind === 'write') {
    const patch = step.path ? patchOf(tr, input) : null;
    if (!patch) return;
    const { hunks, add, del, cut } = counted({ hunks: patch });
    step.add = add;
    step.del = del;
    if (detail && step.detail) { const { before, after, edits, ...rest } = step.detail; step.detail = { ...rest, hunks, ...(cut ? { cut } : {}) }; }
  } else if (name === 'Read') {
    const f = tr.file;
    if (Number.isFinite(f?.numLines)) step.note = f.startLine > 1 || f.numLines < f.totalLines ? `lines ${f.startLine}–${f.startLine + Math.max(0, f.numLines - 1)} of ${f.totalLines}` : some(f.numLines, 'line');
  } else if (name === 'Grep' || name === 'Glob') {
    if (tr.mode === 'content' && Number.isFinite(tr.numLines)) step.note = some(tr.numLines, 'line');
    else if (tr.mode === 'count' && Number.isFinite(tr.numMatches)) step.note = some(tr.numMatches, 'match', 'matches');
    else if (Number.isFinite(tr.numFiles)) step.note = some(tr.numFiles, 'file');
  } else if (name === 'WebFetch') {
    if (Number.isFinite(tr.code)) step.note = `${tr.code}${Number.isFinite(tr.bytes) ? ` · ${Math.max(1, Math.round(tr.bytes / 1024))} KB` : ''}`;
  } else if (name === 'WebSearch') {
    const links = (Array.isArray(tr.results) ? tr.results : []).flatMap((r) => (Array.isArray(r?.content) ? r.content : [])).filter((l) => /^https?:\/\//.test(l?.url ?? ''));
    if (links.length) { step.note = some(links.length, 'result'); if (detail && step.detail) step.detail.links = links.slice(0, 20).map((l) => ({ title: oneLine(l.title || l.url, 120), url: l.url })); }
  } else if (name === 'ToolSearch') {
    if (detail && step.detail && Array.isArray(tr.matches)) step.detail.did = tr.matches.filter((m) => typeof m === 'string').slice(0, 40);
  } else if (name === 'Agent' || name === 'Task') {
    if (typeof tr.resolvedModel === 'string') step.model = tr.resolvedModel;
    if (typeof tr.agentType === 'string') step.agent = tr.agentType;
    if (Number.isFinite(tr.totalDurationMs)) step.ms = tr.totalDurationMs;
  }
}
// A tool's answer as a person reads it, without the tags Claude Code wraps some in for the model.
const answerText = (s) => clean(s).replace(/<\/?(tool_use_error|persisted-output)>/g, '').trim();

// A message that reached a task from its channel opens with a line saying whose words it is (bin/relay.mjs):
// "#storefront panel — words" (typed in the task's view), "#storefront answer (…) — words" (the person's answer,
// passed on by the chat) or "#storefront chat (another session, not your user) — words" (the chat's own). Answers
// { via: 'panel' | 'answer' | 'chat', channel, text } with that line taken off, or null for any other message.
// A skill sent to a task that has no terminal of its own goes as words, with this line after it; the page shows the
// command alone.
export const AS_SKILL = '(A slash command from the web app: run that skill now with the Skill tool, with the words after its name as its arguments.)';
export const relayOf = (words) => lineOf(`${words ?? ''}`.replace(`\n\n${AS_SKILL}`, ''));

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
  const of = (k) => steps.filter((s) => s.kind === k);
  const n = (k) => of(k).length;
  const say = (c, one, many) => (c === 1 ? one : `${many.replace('#', c)}`);
  const parts = [];
  // One file is named; several are counted, each once.
  const files = (list, did) => {
    const each = [...new Set(list.map((s) => s.what))];
    if (each.length) parts.push(each.length === 1 ? `${did} ${each[0].split('/').pop() || 'a file'}` : `${did} ${each.length} files`);
  };
  if (n('thought')) parts.push('thought');
  if (n('command')) parts.push(say(n('command'), 'ran a command', 'ran # commands'));
  files(of('read'), 'read');
  if (n('fetch')) parts.push(say(n('fetch'), 'read a web page', 'read # web pages'));
  if (n('search')) parts.push(say(n('search'), 'searched once', 'searched # times'));
  files(of('edit'), 'edited');
  files(of('write').filter((s) => s.verb !== 'Published'), 'wrote');
  const published = of('write').filter((s) => s.verb === 'Published').length;
  if (published) parts.push(say(published, 'published a page', 'published # pages'));
  if (n('agent')) parts.push(say(n('agent'), 'asked a helper', 'asked # helpers'));
  if (n('send')) parts.push(say(n('send'), 'sent you a file', 'sent you files # times'));
  if (n('ask')) parts.push('asked you');
  const rest = steps.filter((s) => !['thought', 'command', 'read', 'fetch', 'search', 'edit', 'write', 'agent', 'send', 'ask'].includes(s.kind));
  if (rest.length) parts.push(rest.length === 1 && rest[0].verb === 'Used' ? `used ${rest[0].what}` : say(rest.length, 'used a tool', 'used # tools'));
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
//   { t: 'routine', id, at, name, why, text }  a routine's run, delivered to the chat: `text` is the routine's prompt
//   { t: 'relay', id, at, via, text }          what reached a task from its channel: the person's words from the panel
//                                              ('panel') or passed on by the chat ('answer'), or the chat's own ('chat')
//   { t: 'peer', id, at, name, text }          a message another Claude Code session sent it by itself: never the person's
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
const LEFT_RUNNING = /^Command running in background with ID: ([\w-]+)\. Output is being written to: (\S+?\.output)\./;
const NOTE = /<task-notification>([\s\S]*?)<\/task-notification>/;
const TASK_NOTICE = /^\[task notice\] ([\s\S]+)$/;
// A routine's run as it reaches the chat (bin/routines.mjs routineText): its name, why now, and the prompt fenced in.
const ROUTINE_RUN = /^\[routine ([a-z0-9_-]+)(?: · |, )([^\]]*?)(?: · run [^\]\s]+)?\][\s\S]*?<routine-prompt>\n([\s\S]*?)\n<\/routine-prompt>/;
const NOTICE_REF = /\(((?:[\w.-]+)\/(?:job:)?[0-9a-f-]{8,64})\)/;
const FROM_CHANNELS = '[from channels, not the user]';
// The tools a session ends something it left running with: no notice follows a stop it asked for itself.
const STOP_TOOLS = new Set(['TaskStop', 'KillShell', 'KillBash']);
// What Claude Code says, on resuming, of a command its earlier process took down with it.
const EARLIER_RUN = /previous session ended/i;
const compactedWords = (tokens) => `Conversation compacted${Number(tokens) >= 1000 ? ` · from ${(tokens / 1000).toFixed(1)}K tokens` : ''}`;
const tagOf = (s, n) => new RegExp(`<${n}>([\\s\\S]*?)</${n}>`).exec(s)?.[1]?.trim() ?? null;

// The runs of work among `items` that hold `q` (already in small letters), by what a step says or opens onto.
export function foundIn(items, q) {
  const has = (v) => (typeof v === 'string' ? v.toLowerCase().includes(q) : Array.isArray(v) ? v.some(has) : Boolean(v) && typeof v === 'object' && Object.values(v).some(has));
  return items.filter((i) => i.t === 'steps' && i.steps.some((s) => [s.what, s.detail?.file, s.detail?.command, s.detail?.out, s.detail?.before, s.detail?.after, s.detail?.edits, s.detail?.hunks].some(has))).map((i) => i.id).slice(0, 200);
}

// When a transcript begins: the first time written in it.
export function startedIn(file) {
  let fd = null;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(65_536);
    return /"timestamp":"([^"]+)"/.exec(buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, 0)))?.[1] ?? null;
  } catch { return null; } finally { if (fd !== null) closeSync(fd); }
}

// `side` reads a helper's own transcript (every line of it is marked as a side conversation).
export function parseThread(text, { keep = WEB.keep, detail = false, side = false } = {}) {
  const reader = threadReader({ detail, side });
  for (const line of text.split('\n')) reader.line(line);
  return reader.result(keep);
}
// The same, a line at a time, for a transcript read as it grows (bin/threads.mjs): `line(text)` takes the next
// line, and `result(keep)` is the conversation so far, as often as it is asked for. With no `keep`, `items` is the
// reader's own list, which later lines add to and change.
export function threadReader({ detail = false, side = false } = {}) {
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
    // A helper that stopped to wait on a command of its own is said to be "completed", and is not: the same helper
    // is noted again when it really ends.
    if (job?.kind === 'agent' && /with background work of its own still running/.test(tagOf(m[1], 'note') ?? '')) return true;
    if (job) { job.state = status === 'completed' ? 'done' : status === 'failed' ? 'failed' : 'stopped'; job.ended = at ?? null; }
    // A helper that reports later: how long it took is from its start to this notice.
    if (job?.kind === 'agent') { const s = calls.get(job.use); const ms = Date.parse(at ?? '') - Date.parse(job.at ?? ''); if (s && s.ms == null && ms >= 0) s.ms = ms; }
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
    // A helper's own transcript keeps only what a call answered in words: the command it left running is named there.
    if (use.name === 'Bash' && !tr.backgroundTaskId && use.input?.run_in_background && !b.is_error) {
      const m = LEFT_RUNNING.exec(textOf(b.content) || (typeof b.content === 'string' ? b.content : ''));
      if (m) tr = { ...tr, backgroundTaskId: m[1], backgroundOutputPath: m[2] };
    }
    let job = null;
    if (use.name === 'Bash' && tr.backgroundTaskId) job = { id: `${tr.backgroundTaskId}`, use: use.id, kind: 'command', name: oneLine(use.input?.description || use.input?.command, 80), command: cutTo(use.input?.command, 600), out: typeof tr.backgroundOutputPath === 'string' ? tr.backgroundOutputPath : null, at, state: 'running' };
    else if (use.name === 'Workflow' && tr.taskId) job = { id: `${tr.taskId}`, use: use.id, kind: 'workflow', run: typeof tr.runId === 'string' ? tr.runId : null, name: oneLine(tr.workflowName || 'workflow', 80), summary: oneLine(tr.summary, 200), at, state: 'running' };
    else if (byUse.has(use.id)) {
      // A helper: one sent off to report later carries on; one waited for has just finished.
      job = byUse.get(use.id);
      rekey(job, tr.agentId ? `${tr.agentId}` : null);
      if (typeof tr.resolvedModel === 'string') job.model = tr.resolvedModel;
      if (tr.isAsync) job.fg = false; else { job.state = b.is_error ? 'failed' : 'done'; job.ended = at; }
    }
    if (!job) return;
    job.seq ??= seq++;
    jobs.set(job.id, job);
    byUse.set(use.id, job);
    if (step) step.job = job.id;
  };
  const items = [];
  // What the session handed the person: the files it sent and the pages it published, oldest first, each once.
  const made = new Map();
  const hand = (key, o) => { made.delete(key); made.set(key, o); if (made.size > 100) made.delete(made.keys().next().value); };
  const calls = new Map(); // tool_use id → its step, for the result that follows
  const open = new Map(); // tool_use id → a call of the session's own that hasn't answered yet
  const answered = (use) => { open.delete(use); const s = calls.get(use); if (s) delete s.running; };
  const settle = () => { for (const use of [...open.keys()]) answered(use); };
  const groups = new Map(); // a call → the run of work it is in
  const plans = new Map(); // tool_use id → the plan it put up, until it is answered
  let title = '';
  let working = false;
  let turnAt = null;
  // The reply has ended (a session with no terminal records no end of a turn): the next thing said starts a new one.
  let replied = false;
  // The session has said something since the turn began: a command's output before that is the whole of its turn.
  let spoke = false;
  let model = null;
  let effort = null; // the effort its last reply was made with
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
  const printed = (out, err) => middle(`${out}${out && err && !out.endsWith('\n') ? '\n' : ''}${err}`.replace(/\s+$/, ''), OUT_MAX);
  // A command run for the session and handed to it whole, with what it printed.
  const ranFor = (words, id, at) => {
    const m = SHELL_BOTH.exec(words.trim());
    if (!m) return false;
    working = true;
    push({ t: 'shell', id, at, text: `!${m[1].trim()}`, command: m[1].trim(), out: printed(m[2], m[3]), ...(/^Stopped before it finished\.$/m.test(m[3].trim()) ? { stopped: true } : /^(Exit code [1-9]|Stopped )/m.test(m[3].trim()) || (m[3].trim() && !m[2].trim()) ? { failed: true } : {}) });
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
      if (cmd === 'compact' && /^Compacted\b/.test(words)) words = compacted?.text ?? 'Conversation compacted';
      if (cmd === 'clear' && !words) words = 'New conversation started';
      const set = /^Set model to `?([^`\n]+?)`?(?: (?:for|and) |$)/.exec(words);
      if (set) model = set[1];
      lastOut = null;
      // A session with no terminal records a command's markdown (/context) as it is, with no copy for the session
      // marked as such: a heading with a table under it says what it is.
      const md = /^#{1,3} \S/.test(words) && /^\|[ :|-]+\|\s*$/m.test(words);
      if (words) { lastOut = { t: 'out', id, at, name: cmd, text: middle(words, OUT_MAX), ...(md ? { md: true } : {}), ...(out[1] === 'stderr' ? { failed: true } : {}) }; push(lastOut); }
      // A command that ran on its own (/model, /context) is over once it has printed: no turn of the session's
      // followed it, so the next thing said starts one.
      if (!spoke) working = false;
      return true;
    }
    // The same output again for the session to read, as markdown: that is the one a page shows.
    if (r.isMeta && r.rowSource === 'local' && !r.turnCompanion && lastOut && items[items.length - 1] === lastOut && text && !text.startsWith('<')) { lastOut.text = middle(text, OUT_MAX); lastOut.md = true; return true; }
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
      const ran = ROUTINE_RUN.exec(words);
      if (ran) push({ t: 'routine', id, at, name: ran[1], why: ran[2], text: ran[3] });
      else if (a.source === 'tasks') push({ t: 'notice', id, at, task: a.task ?? null, text: words });
      else if (ranFor(relayOf(words)?.text ?? words, id, at)) return;
      else { const rel = relayOf(words); push({ t: 'relay', id, at, via: rel?.via ?? null, channel: rel?.channel ?? null, text: rel ? rel.text : words }); }
      return;
    }
    // A line that opened with "!" ran in the session's shell: the command, then what it printed.
    const sh = SHELL_IN.exec(raw);
    if (sh) { shell = { t: 'shell', id, at, text: `!${sh[1].trim()}`, command: sh[1].trim(), out: null }; push(shell); return; }
    const so = SHELL_OUT.exec(raw);
    if (so) { if (shell) { shell.out = printed(so[1], so[2]); if (so[2].trim() && !so[1].trim()) shell.failed = true; shell = null; } return; }
    // What channels itself said to a session the host runs: a task's notice, or that it was restarted mid-turn.
    const notice = TASK_NOTICE.exec(raw);
    if (notice) { working = true; push({ t: 'notice', id, at, task: NOTICE_REF.exec(notice[1])?.[1] ?? null, text: notice[1] }); return; }
    const ran = ROUTINE_RUN.exec(raw);
    if (ran) { working = true; push({ t: 'routine', id, at, name: ran[1], why: ran[2], text: ran[3] }); return; }
    if (raw.startsWith(FROM_CHANNELS)) { working = true; push({ t: 'info', id, at, text: raw.includes('background jobs') ? 'Restarted: what it had running in the background was stopped, and it was told so.' : 'Restarted while it was working: it was told to check what was done and carry on.' }); return; }
    if (ranFor(relayOf(raw)?.text ?? raw, id, at)) return;
    if (!raw || (!kind && raw.startsWith('<'))) return;
    // Stop leaves this line in the person's name: the turn is over, and they said nothing.
    if (/^\[Request interrupted by user/.test(raw)) { working = false; settle(); push({ t: 'stopped', id, at }); return; }
    working = true;
    const rel = relayOf(raw);
    if (rel) push({ t: 'relay', id, at, via: rel.via, channel: rel.channel, text: rel.text }); else push({ t: 'me', id, at, text: raw });
  };
  // What another session sent this one with Claude Code's own messaging: shown as that session's, by its name.
  const PEER = /<cross-session-message\b[^>]*>([\s\S]*?)<\/cross-session-message>/;
  const peer = (origin, words, id, at) => {
    const text = `${typeof origin?.body === 'string' && origin.body.trim() ? origin.body : PEER.exec(words)?.[1] ?? ''}`.trim();
    if (!text) return;
    working = true;
    push({ t: 'peer', id, at, name: oneLine(`${origin?.name ?? ''}`, 80), text });
  };
  const take = (lines) => { for (const line of lines) {
    if (!line || line.length > 2_000_000) continue;
    // Lines the page never draws are skipped before they are parsed: a transcript is mostly these.
    if (line.startsWith('{"type":"api-request') || line.startsWith('{"type":"data-flow') || line.startsWith('{"type":"file-history')) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; } // a line being written
    if (r.type === 'assistant' && typeof r.effort === 'string' && (side || !r.isSidechain)) effort = r.effort;
    if (r.type === 'user' || (r.type === 'queue-operation' && r.operation === 'enqueue')) replied = false;
    if (r.type === 'custom-title' && r.customTitle) title = r.customTitle;
    else if (r.type === 'agent-name' && r.agentName) title = r.agentName;
    else if (r.type === 'attachment' && r.attachment?.type === 'model') model = r.attachment.identity?.marketingName ?? model;
    else if (r.type === 'system' && r.subtype === 'turn_duration' && (side || !r.isSidechain)) { working = false; settle(); }
    else if (r.type === 'system' && r.subtype === 'local_command' && (side || !r.isSidechain)) ran(r.content, r.uuid || `${items.length}`, r.timestamp ?? null, r);
    else if (r.type === 'system' && r.subtype === 'away_summary' && typeof r.content === 'string' && (side || !r.isSidechain)) push({ t: 'info', id: r.uuid || `${items.length}`, at: r.timestamp ?? null, text: `Recap: ${oneLine(r.content, 700)}` });
    else if (r.type === 'system' && r.subtype === 'compact_boundary' && (side || !r.isSidechain)) { census = { ids: new Set([...jobs.values()].filter((j) => j.state === 'running' && !j.fg).map((j) => j.id)), listed: false, at: r.timestamp ?? null }; compacted = { t: 'info', id: r.uuid || `${items.length}`, at: r.timestamp ?? null, text: compactedWords(r.compactMetadata?.preTokens) }; push(compacted); }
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
      const words = typeof a.prompt === 'string' ? a.prompt : textOf(a.prompt);
      if (kind === 'peer') peer(a.origin, words, r.uuid || `${items.length}`, a.timestamp ?? r.timestamp ?? null);
      else if (a.commandMode === 'prompt' && !a.isMeta && (kind === 'human' || kind === 'channel' || (!kind && (TASK_NOTICE.test(words) || words.startsWith(FROM_CHANNELS) || relayOf(clean(words)))))) said(clean(typeof a.prompt === 'string' ? a.prompt : textOf(a.prompt)), kind, r.uuid || `${items.length}`, a.timestamp ?? r.timestamp ?? null);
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
          answered(b.tool_use_id);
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
            if (a?.t === 'steps' && b?.t === 'steps') { a.steps.push(...b.steps); if (b.pics) a.pics = [...(a.pics ?? []), ...b.pics].slice(-PICS); a.line = stepsLine(a.steps); items.splice(was, 1); }
            push({ t: 'artifact', id: `${id}-p`, at, art: pub.id, url: pub.url, title: pub.title ?? old?.title ?? '', n: (old?.n ?? 0) + 1, page: pub.page, call: pub.call });
            hand(pub.id, { t: 'page', art: pub.id, url: pub.url, title: pub.title ?? old?.title ?? '', at });
          }
          // Files sent to the person (bin/sent-files.mjs): cards of their own, where they were sent.
          const call = inputs.get(b.tool_use_id);
          const sent = call?.name === SEND_TOOL && !b.is_error && results.length === 1 ? sentOf(r.toolUseResult) : null;
          if (sent) {
            const files = sent.files.map(({ name, size, kind }) => ({ name, size, kind }));
            push({ t: 'files', id: `${id}-f`, at, use: b.tool_use_id, caption: sent.caption, files });
            for (const [n, f] of sent.files.entries()) hand(f.path, { t: 'file', use: b.tool_use_id, n, name: f.name, path: f.path, size: f.size, kind: f.kind, at });
          }
          const step = calls.get(b.tool_use_id);
          if (step && b.is_error) step.failed = true;
          const group = step ? groups.get(b.tool_use_id) : null;
          if (group) for (const [n] of imagesOf(b).entries()) group.pics = [...(group.pics ?? []), { use: b.tool_use_id, n, name: step.what || 'picture' }].slice(-PICS);
          if (step?.kind === 'command') seePrs(said);
          if (step && detail) step.detail = { ...step.detail, out: middle(plainOutput(answerText(said)), OUT_MAX) };
          // A line that carries several answers has one `toolUseResult`: it can't be told whose it is.
          if (step && call && !b.is_error && results.length === 1 && r.toolUseResult && typeof r.toolUseResult === 'object') stepResult(step, call.name, call.input ?? {}, r.toolUseResult, { detail });
        }
        continue;
      }
      const kind = r.origin?.kind;
      if (noted(textOf(content), at)) continue;
      if (kind !== 'channel' && ran(textOf(content), id, at, r)) continue;
      const raw = clean(textOf(content));
      if (kind === 'channel' || raw.startsWith('<channel ')) { said(raw, 'channel', id, at); continue; }
      if (kind === 'peer') { peer(r.origin, textOf(content), id, at); continue; }
      if (r.isMeta || r.isCompactSummary || r.isVisibleInTranscriptOnly || (kind && kind !== 'human')) continue;
      said(raw, kind, id, at);
      continue;
    }
    // A request that failed for good: Claude Code says why in the session's own place, and the turn is over (it writes
    // no end for it, so without this the page would show "Working" for ever).
    if (r.isApiErrorMessage) {
      working = false;
      settle();
      counted();
      const said = textOf(content).trim();
      if (said) push({ t: 'error', id, at, kind: typeof r.error === 'string' ? r.error : null, text: oneLine(said, 600) });
      continue;
    }
    working = true; // the session is speaking or working: a turn is under way until its end is recorded
    spoke = true;
    replied = ['end_turn', 'stop_sequence'].includes(r.message?.stop_reason);
    counted();
    for (const [i, b] of (Array.isArray(content) ? content : []).entries()) {
      // What it thought, where the transcript has words for it: a folded step of the work around it.
      if (b?.type === 'thinking' && !side && b.thinking?.trim()) {
        const step = { kind: 'thought', verb: 'Thought', what: '', ...(detail ? { detail: { out: cutTo(b.thinking.trim(), 20_000) } } : {}) };
        if (!steps) { steps = { t: 'steps', id: `${id}-${i}`, at, steps: [], line: '' }; items.push(steps); }
        steps.steps.push(step);
        steps.line = stepsLine(steps.steps);
      }
      else if (b?.type === 'text' && b.text?.trim()) { seePrs(b.text); push({ t: 'ai', id: `${id}-${i}`, at, text: b.text.trim() }); }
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
        if (step.kind === 'edit' || (step.kind === 'write' && step.verb === 'Wrote')) step.path = `${b.input?.file_path ?? b.input?.notebook_path ?? ''}`;
        if (step.kind === 'agent') { if (typeof b.input?.subagent_type === 'string') step.agent = b.input.subagent_type; if (typeof b.input?.model === 'string') step.model = b.input.model; }
        if (detail) step.detail = stepDetail(b.name, b.input ?? {});
        calls.set(b.id, step);
        if (!side) {
          step.running = true;
          open.set(b.id, { use: b.id, tool: b.name, verb: step.verb, what: step.what, at, ...(b.name === 'Bash' ? { command: cutTo(b.input?.command, 2000) } : {}), ...(b.input?.run_in_background ? { background: true } : {}) });
        }
        if (b.name === 'Agent' || b.name === 'Task') {
          const job = { id: b.id, use: b.id, kind: 'agent', name: oneLine(b.input?.description, 80) || 'A helper', at, state: 'running', fg: true, seq: seq++ };
          jobs.set(job.id, job);
          byUse.set(b.id, job);
          step.job = job.id;
        }
        if (!steps) { steps = { t: 'steps', id: `${id}-${i}`, at, steps: [], line: '' }; items.push(steps); }
        steps.steps.push(step);
        steps.line = stepsLine(steps.steps);
        groups.set(b.id, steps);
      }
    }
  } };
  const result = (keep = Infinity) => {
    const more = items.length > keep;
    // What has ended though no line says so, as it stands now (more lines may yet say otherwise, so the jobs here
    // are copies): what a compaction's list left out, and a helper the turn was waiting for, which ended with it.
    const out = census?.listed ? census.ids : null;
    const list = [...jobs.values()].sort((a, b) => a.seq - b.seq).slice(-80).map((j) => {
      if (j.state !== 'running') return { ...j };
      if (out?.has(j.id)) return { ...j, state: 'stopped', ended: census.at ?? null };
      return !working && j.fg ? { ...j, state: 'stopped' } : { ...j };
    });
    return { title, model, effort, working, running: working ? [...open.values()].slice(-8) : [], turnAt: working && !replied ? turnAt : null, replied, more, cwd, branch, prs: [...prs.values()].slice(-6), todos: [...todos.values()], jobs: list, made: [...made.values()], items: more ? items.slice(-keep) : items, arts, brief: side ? null : items.find((i) => i.t === 'me')?.id ?? null };
  };
  // When the turn under way began: the time of the line that set it going.
  // A reply that has ended leaves no turn to time: the next one begins with what is said next, which the host may know
  // of before the transcript does (`turnAt` beside the host's own).
  const line = (text) => {
    if (!working) spoke = false;
    const was = working;
    const ended = replied;
    take([text]);
    if (!working) turnAt = null;
    else if (!was || !turnAt || (ended && !replied)) turnAt = /"timestamp":"([^"]+)"/.exec(text)?.[1] ?? turnAt;
  };
  return { line, result };
}

// ---------- what runs beside a conversation, as it is right now ----------
// Claude Code keeps a helper's own transcript, and a workflow's helpers, in a folder named after the session,
// beside its transcript; a command left running writes to a file the transcript names.
const HANDBACK = 'SubagentHandback';
// A shell command run for a session that has no terminal to type it into: run here, in the session's folder, and
// handed to the session in the words Claude Code itself uses for one.
// (A person's own `!` commands run through bin/web-shell.mjs, seen as they go; this is for the app's own questions.)
export const SHELL = { ms: 120_000, max: 30_000 };
const PLUGINS_MAX = 24 * 1024 * 1024; // every plugin of every marketplace, as Claude Code lists them
export function shellRun(command, cwd, { ms = SHELL.ms, max = SHELL.max } = {}) {
  return new Promise((done) => {
    const kid = spawn(process.env.SHELL || '/bin/sh', ['-c', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    kid.stdout.on('data', (d) => { if (out.length < max) out += d; });
    kid.stderr.on('data', (d) => { if (err.length < max) err += d; });
    const timer = setTimeout(() => { err += `\nStopped after ${Math.round(ms / 1000)} seconds.`; kid.kill('SIGKILL'); }, ms);
    kid.on('error', (e) => { clearTimeout(timer); done({ out, err: `${err}${e.message}` }); });
    kid.on('close', (code) => { clearTimeout(timer); done({ out: out.slice(0, max), err: err.slice(0, max), code }); });
  });
}
export const shellWords = (command, { out, err }) => `<bash-input>${command}</bash-input>\n<bash-stdout>${out}</bash-stdout><bash-stderr>${err}</bash-stderr>`;
const SHELL_BOTH = /^<bash-input>([\s\S]*?)<\/bash-input>\s*<bash-stdout>([\s\S]*?)<\/bash-stdout>\s*<bash-stderr>([\s\S]*?)<\/bash-stderr>$/;
const SHELL_IN = /^<bash-input>([\s\S]*)<\/bash-input>$/;
const SHELL_OUT = /^<bash-stdout>([\s\S]*?)<\/bash-stdout>\s*<bash-stderr>([\s\S]*?)<\/bash-stderr>$/;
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
// Read again only when the helper's transcript has grown: a helper that has ended, or is waiting, costs nothing.
const helped = new Map(); // a helper's transcript → { sig, facts }
function helperFacts(h, full = false) {
  let sig = '';
  try { const st = statSync(h.file); sig = `${st.size}:${st.mtimeMs}:${full}:${h.meta.finished === true}`; } catch { /* not started */ }
  const had = helped.get(h.file);
  if (had && had.sig === sig) return had.facts;
  const facts = helperRead(h, full);
  if (helped.size > 400) helped.clear();
  helped.set(h.file, { sig, facts });
  return facts;
}
// How many tokens a helper has used: what its latest reply read and wrote.
function tokensOf(text) {
  const at = text.lastIndexOf('"usage":{');
  if (at < 0) return null;
  const from = text.lastIndexOf('\n', at) + 1;
  try {
    const u = JSON.parse(text.slice(from, text.indexOf('\n', at) >>> 0)).message?.usage ?? {};
    return ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens'].reduce((n, k) => n + (Number(u[k]) || 0), 0) || null;
  } catch { return null; }
}
function helperRead(h, full) {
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
  // Commands it left running itself. While one is, it is waiting on it, whatever its last words were.
  const subs = (t.jobs ?? []).filter((j) => j.kind === 'command' && j.state === 'running');
  if (subs.length) ended = false;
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
  // The model its replies were made with: another record can name another one ahead of them.
  return { model: /"message":\{[^{}]*?"model":"(claude-[\w.-]+)"/.exec(text)?.[1] ?? null, doing: lines.at(-1) ?? '', steps: lines.length, ended, said: cutTo(said, 4000), subs, lines: lines.slice(-60), ...(full ? { items: t.items.slice(1), brief: cutTo(t.items.find((i) => i.t === 'me')?.text ?? '', 2000), tokens: tokensOf(text) } : {}) };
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
// The end of what a command left running has printed, read only from Claude Code's own output files.
const commandTail = (job, max) => (job.out && /\/tasks\/[\w-]+\.output$/.test(job.out) ? plainOutput(tailOf(job.out, max)) : '');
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
      const subs = (f.subs ?? []).map((s) => ({ id: s.id, name: s.name, at: s.at, command: s.command, doing: oneLine(commandTail(s, 2000).trimEnd().split('\n').pop() ?? '', 160) }));
      out[job.id] = { ...(subs.length && !f.ended ? { subs } : {}), doing: f.doing, steps: f.steps, model: f.model ?? (typeof h.meta.model === 'string' ? h.meta.model : null), ...(f.ended && !job.fg ? { state: 'done' } : {}), ...(full ? { items: f.items, said: f.said, brief: f.brief, tokens: f.tokens } : {}) };
    } else if (job.kind === 'command') {
      const tail = commandTail(job, full ? OUT_MAX : 2000);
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

// What a session on this computer has under way, for a page served elsewhere (the `task-output` far call): the output
// of the calls it waits on, and each background job as `jobsLive` tells it.
export function outputOf(home, { id, calls = [], taken = [], open = null }) {
  const file = SESSION.test(`${id}`) ? findTranscript(home, id) : null;
  if (!file) return { calls: {}, jobs: {} };
  const th = parseThread(readFileSync(file, 'utf8'));
  const was = new Set(th.jobs.filter((j) => j.state === 'running').map((j) => j.id));
  settleJobs(th.jobs, runOf(home, id));
  const jobs = jobsLive(file, th, open);
  for (const j of th.jobs) if (was.has(j.id) && j.state !== 'running') jobs[j.id] = { ...jobs[j.id], state: j.state };
  return { calls: liveOutputs(id, calls, { taken }), jobs };
}

// What a page asks about a task that is answered by this same code on the task's computer (`task-web`, bin/far.mjs).
export const FAR_WEB = {
  GET: ['files/list', 'files/find', 'files/read', 'files/raw', 'files/download', 'mention', 'steps', 'changes', 'commands', 'mcp', 'claude', 'context', 'session-usage'],
  POST: ['task-send', 'task-stop', 'task-model', 'session-set', 'job-stop', 'side', 'chat-answer', 'claude-permission', 'claude-memory', 'claude-plugin', 'queue-take', 'queue-now', 'run-background'],
};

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
const FOLDER = /^(?!\.\.?$)[A-Za-z0-9._][A-Za-z0-9._-]{0,99}$/;
const MODEL = /^[a-z0-9][a-z0-9.\[\]-]{0,60}$/i;
const MODE = /^[A-Za-z]{1,32}$/;
const EFFORT = /^(low|medium|high|xhigh|max)$/;
// Commands about a session already under way: not offered as a new task's brief.
const ABOUT_A_RUNNING_SESSION = new Set(['compact', 'context', 'model', 'effort', 'fast', 'config', 'autocompact', 'advisor', 'output-style', 'list-agents', 'reload-plugins', 'reload-skills', 'usage', 'recap']);
// Words that stand alone on the command line can't open with a dash: they would be read as an option.
const plain = (s) => `${s}`.replace(/^-+/, '');

// What the page may ask for, as the `channels` words it becomes. Each takes the request's JSON and answers
// { args, input? }, or throws with words for the person.
export const ACTIONS = {
  'task-send': ({ ref, text, later }) => ({ args: ['send', need(ref, REF, 'a task'), '--by', 'user', ...(later === true ? ['--later'] : []), '-'], input: words(text) }),
  'task-approve': ({ ref, decision, note }) => ({ args: ['approve', need(ref, REF, 'a task'), decision === 'allow' ? 'allow' : 'deny', ...(note ? ['--note', `${note}`.slice(0, 2000)] : [])] }),
  'task-dismiss': ({ ref }) => ({ args: ['dismiss', need(ref, REF, 'a task'), '--by', 'user'] }),
  'task-seen': ({ ref }) => ({ args: ['seen', need(ref, REF, 'a task')] }),
  'task-rename': ({ ref, name }) => ({ args: ['rename-task', need(ref, REF, 'a task'), plain(words(name, 120))] }),
  'task-move': ({ ref, channel }) => ({ args: ['move-task', need(ref, REF, 'a task'), need(channel, NAME, 'a channel')] }),
  // What the New task dialog picked goes as `start`'s own options; `--json` says which task it made.
  'task-start': ({ channel, name, brief, repo, machine, model, mode, effort }) => ({
    args: ['start', need(channel, NAME, 'a channel'), ...(name ? ['--name', plain(words(name, 120))] : []),
      ...(machine ? ['--machine', need(machine, NAME, 'a computer')] : []), ...(repo ? ['--repo', need(repo, FOLDER, 'a folder')] : []),
      ...(model ? ['--model', need(model, MODEL, 'a model')] : []), ...(mode ? ['--permission-mode', need(mode, MODE, 'a permission mode')] : []),
      ...(effort ? ['--effort', need(effort, EFFORT, 'an effort level')] : []), '--json', '-'],
    input: words(brief),
  }),
  'channel-create': ({ name, icon, description }) => ({ args: ['create', need(name, NAME, 'a channel name'), ...(icon ? ['--icon', plain(`${icon}`.slice(0, 16))] : []), ...(description ? ['--description', `${description}`.slice(0, 4000)] : [])] }),
  'channel-archive': ({ channel }) => ({ args: ['archive', need(channel, NAME, 'a channel')] }),
  'channel-rename': ({ channel, name }) => ({ args: ['rename', need(channel, NAME, 'a channel'), need(name, NAME, 'a channel name')] }),
  'channel-restore': ({ channel }) => ({ args: ['restore', need(channel, NAME, 'a channel')] }),
  // A channel's instructions, whole: empty clears them.
  'channel-describe': ({ channel, text }) => ({ args: ['describe', need(channel, NAME, 'a channel'), '--set', '-'], input: `${text ?? ''}`.slice(0, 20000) }),
  // When a task's news interrupts the chat, in the person's words, one rule a line: empty clears them.
  'channel-notify': ({ channel, text }) => ({ args: ['notify', need(channel, NAME, 'a channel'), '--set', '-'], input: `${text ?? ''}`.slice(0, 1500) }),
  // An update that failed, tried again.
  'update-now': () => ({ args: ['update', '--bg', '--json'] }),
  'channel-icon': ({ channel, icon }) => ({ args: ['icon', need(channel, NAME, 'a channel'), plain(`${icon ?? ''}`.slice(0, 16))] }),
  // Routines: the Routines dialog's own, said as the person's (`--by you`).
  'routine-add': ({ channel, name, schedule, prompt }) => ({ args: ['routine', 'add', need(channel, NAME, 'a channel'), need(name, ROUTINE, 'a routine name'), '--schedule', when(schedule), '-'], input: words(prompt, 20000) }),
  'routine-edit': ({ channel, name, rename, schedule, prompt }) => ({ args: ['routine', 'edit', need(channel, NAME, 'a channel'), need(name, ROUTINE, 'a routine name'), '--schedule', when(schedule), ...(rename && rename !== name ? ['--rename', need(rename, ROUTINE, 'a routine name')] : []), '--prompt', '-'], input: words(prompt, 20000) }),
  'routine-switch': ({ channel, name, on }) => ({ args: ['routine', on ? 'on' : 'off', need(channel, NAME, 'a channel'), need(name, ROUTINE, 'a routine name'), '--by', 'you'] }),
  'routine-run': ({ channel, name }) => ({ args: ['routine', 'run', need(channel, NAME, 'a channel'), need(name, ROUTINE, 'a routine name'), '--by', 'you'] }),
  'routine-remove': ({ channel, name }) => ({ args: ['routine', 'rm', need(channel, NAME, 'a channel'), need(name, ROUTINE, 'a routine name')] }),
};
const ROUTINE = /^[a-z0-9][a-z0-9_-]{0,79}$/;
// A schedule in the command's own words ("daily 09:00", "cron 0 9 * * 1-5", "manual"), never read as an option.
function when(v) { const t = `${v ?? ''}`.trim(); if (!t || t.startsWith('-')) throw new Error('That isn\'t a schedule.'); return t.slice(0, 120); }
function need(v, re, what) { if (typeof v !== 'string' || !re.test(v)) throw new Error(`That isn't ${what}.`); return v; }
function words(v, max = 100_000) { const t = `${v ?? ''}`.trim(); if (!t) throw new Error('Nothing to send.'); return t.slice(0, max); }

// Sessions waiting on something the page can't draw: Claude Code's own record says "waiting" (an MCP server's
// question, a sign-in, a dialog opened in the terminal) and no prompt of theirs is held for the page to answer. `ids`
// are the sessions the list names, `live` readLive's answer, `since` a map kept between looks: only one seen waiting
// for `after` ms is told, so a prompt whose record is still being written isn't. Answers { session: waitingFor }.
export const STUCK_MS = 4000;
export function stuckOf(ids, live, held, since, { now = Date.now(), after = STUCK_MS } = {}) {
  const asked = new Set(held.map((p) => p.session_id));
  const out = {};
  const still = new Set();
  for (const id of ids) {
    const rec = live.get(id);
    if (rec?.status !== 'waiting' || asked.has(id)) continue;
    still.add(id);
    if (!since.has(id)) since.set(id, now);
    if (now - since.get(id) >= after) out[id] = `${rec.waitingFor ?? 'something'}`.slice(0, 80);
  }
  for (const id of since.keys()) if (!still.has(id)) since.delete(id);
  return out;
}

// The server. `run(args, { input })` runs the store's `channels` command and answers { code, out, err };
// A chat's held prompt as the page draws it: a question's options, or what a permission is for.
export function promptView(p) {
  const option = (o) => ({ label: `${o.label ?? ''}`, description: `${o.description ?? ''}`, ...(o.preview ? { preview: `${o.preview}`.slice(0, 20_000) } : {}) });
  const question = (q) => ({ question: `${q.question ?? ''}`, multi: Boolean(q.multiSelect), ...(q.header ? { header: `${q.header}` } : {}), options: (q.options ?? []).map(option) });
  return {
    id: p.id, kind: p.kind, tool: p.tool, at: p.asked_at, lines: P.promptLines(p), ...(P.planOf(p) === null ? {} : { plan: P.planOf(p) }),
    questions: p.kind === 'question' ? p.input.questions.map(question) : [],
    ...(p.kind === 'question' || P.planOf(p) !== null ? {} : { ...askDetail(p.tool, p.input), ...(p.input?.description ? { description: `${p.input.description}` } : {}) }),
  };
}

// When the turn under way began, from the transcript's line that began it and the host's own (when the turn, or
// the message that starts it, reached the host). The transcript's is the truer, unless it is of a turn before.
export function turnOf(working, transcript, host) {
  if (!working) return null;
  if (!host) return transcript ?? null;
  return !transcript || Date.parse(transcript) < Date.parse(host) - 2000 ? host : transcript;
}
// A session of this computer's host, for a page. With no word of it while the host has been gone only a moment
// (`downAt`), it is `restarting`: a page says nothing of a host missing until it has stayed away.
export function hostedNow(h, { protocol = null, downAt = null, now = Date.now() } = {}) {
  return !h && downAt && now - downAt < WEB.hostGraceMs ? { down: true, restarting: true } : queueView(h, protocol);
}
// A session as its host tells it, for a page: how it stands, or that its host isn't there.
export function hostedView(h) {
  return !h ? { down: true } : {
    mode: h.mode ?? null, model: h.model ?? null, picked: h.picked ?? null, effort: h.effort ?? null, context: h.context ?? null, limit: h.limit ?? null,
    state: h.state, working: workingOf(h), live: h.live, waiting: h.waiting, failed: h.failed, blocked: h.blocked, error: h.error, draining: h.draining,
    notice: h.notice && (h.notice.kind !== 'retry' || h.notice.until > Date.now()) ? h.notice.text : null,
  };
}
// The oldest request a hosted session holds, as the page draws it: the next one shows once it is answered.
const firstAsk = (h) => { const first = h?.requests?.[0]; return first ? { ...requestView(first, h.mode), ...(h.requests.length > 1 ? { more: h.requests.length - 1 } : {}) } : null; };
// A session as `hostedView` has it, with what only a host new enough offers the page: its queue and its suggestion.
const messageParts = { relayOf, attachments, upload: UPLOAD };
const queueView = (h, protocol) => ({ ...hostedView(h), ...(h && protocol >= QUEUE_PROTOCOL ? { queued: queuedView(h, messageParts), suggestion: h.suggestion ?? null } : {}) });
// What a task's computer says of its host, for a page served elsewhere.
export function farHost(h, protocol = null) {
  const prompt = firstAsk(h);
  return { ...queueView(h, protocol), ...(prompt ? { prompt } : {}) };
}

// A request the session host holds, as the page draws it: the same, with what only the host knows of it. `mode` is
// the session's permission mode.
export function requestView(r, mode = null) {
  if (r.kind === 'elicitation') {
    const url = /^https?:\/\//i.test(r.input.url ?? '') ? r.input.url : null;
    return { id: r.id, kind: 'elicitation', tool: r.tool, at: r.asked_at, hosted: true, lines: [r.input.message || `${r.tool} asks for something.`], url, fields: url ? null : formFields(r.input.schema), questions: [] };
  }
  const always = r.kind === 'permission' ? ruleWords(sessionRules(r.suggestions, mode)) : [];
  return {
    ...promptView(r), hosted: true, ...(always.length ? { always } : {}), ...(r.reason ? { reason: `${r.reason}` } : {}),
    ...(r.title ? { title: `${r.title}` } : {}), ...(r.agent ? { agent: true } : {}), ...(r.careful ? { careful: true } : {}),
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
  return data.decision === 'allow' || data.decision === 'always' ? { decision: 'allow' } : { decision: 'deny', said: said || null };
}
// What a session reads when a call is turned down on the page.
export const denyWords = (said) => `The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). ${said ? `To tell you how to proceed, the user said:\n${said}` : 'STOP what you are doing and wait for the user to tell you how to proceed.'}`;

// `far` (bin/far.mjs) reads tasks on other machines, for a store whose command files them; `features` is what
// that command said it can do (null for this repo's own, which does everything the page offers); `promptDir` is
// where the chats' held prompts are kept, when that isn't the store's folder.
// `running` is the code this server runs ({ version, server, page }, as it was on disk when it started) and `code()`
// reads what is on disk now ({ server, page, version }): when an update has changed the server's code, `restart()` is
// called once nothing would be lost (WEB.drainMs at most for a change being saved; a `!` command, for as long as it
// runs, and the pages say so), and when it has changed only the page's, the server runs the installed version all
// the same and the open pages are told (they reload themselves). `hostCode()` is the session host's code on disk. `managed`
// is where an organization's Claude Code settings are looked for (tests pass their own).
// `ask(cwd, wants)` asks a headless Claude Code started in `cwd` (bin/slash.mjs, askClaude); `chatCwd` is the folder
// a chat runs in before it has said anything. `warm` keeps the list, and the open channels' chats, ready while no page
// is open, so the first page to open waits for neither (what `channels web` runs with).
export function createApp({ dir = null, run, home, port = WEB.port, root = ROOT, log = () => {}, sh = shellRun, origins = [], far = null, features = null, promptDir = dir, running = null, code = null, restart = null, hostCode = null, managed = undefined, selfUpdate = false, keepUpdating = false, ask = null, chatCwd = null, warm = false, host = null, startCommand = startShell, pushing = null, dictation = null }) {
  // Notifications with no page open (bin/web-push.mjs), kept in the store: a server without one sends none.
  const pushes = dir ? createPush({ dir, log, ...pushing }) : null;
  const can = (f) => !features || features.includes(f);
  // This command's own store moves a chat to the host when it is written to. A store with its own command says
  // itself which chats are hosted (runs_on): the page never moves one there.
  const ownHost = !features;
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
  // The chats the session host runs (bin/host/), each as the host says it stands. `host` is its client; without one
  // (a store with a command of its own) no chat can be written to from here.
  const hosted = new Map(); // session id → the host's summary
  const hostedIds = new Set(); // the chats and tasks the store says the host runs, whether or not the host answers
  const hostedChats = new Set();
  const partials = new Map(); // session id → the words being written now
  const doing = new Map(); // session id → what its turn is doing: thinking, writing, compacting, tokens so far
  let hostUp = false;
  // When the host was first found gone. One only restarting (an update, launchd starting it again) is back within a
  // second or two, so for a few seconds it is said to be away, not missing; a page is told again once it is past that.
  let downAt = null;
  let downTimer = null;
  const hostGone = () => {
    if (downAt) return;
    downAt = Date.now();
    downTimer = setTimeout(() => { downTimer = null; if (downAt) { for (const id of hostedIds) hostChanged(id); hostChanged(); } }, WEB.hostGraceMs);
    downTimer.unref?.();
  };
  const hostBack = () => { downAt = null; if (downTimer) { clearTimeout(downTimer); downTimer = null; } };
  let hostProtocol = null; // what the running host speaks: one from before an update can do less
  let hostRuns = null; // { code, version }: the code the running host started with
  let stopWatch = null;
  let listSoon = null;
  async function hostNow() {
    if (!host) return;
    try {
      const st = await host.status();
      hosted.clear();
      for (const h of st.sessions ?? []) hosted.set(h.id, h);
      hostProtocol = st.protocol ?? null;
      hostRuns = { code: st.code ?? null, version: st.version ?? null };
      hostUp = true;
      hostBack();
    } catch { hosted.clear(); hostUp = false; hostGone(); }
  }
    const viewHere = (h) => hostedNow(h, { protocol: hostProtocol, downAt });
  // This computer's session host still on code older than what is installed: { version it runs (null from a host too
  // old to say), installed, busy: its sessions that keep it there (working, or with something running beside them) }.
  const hostAhead = () => {
    if (!hostUp || !hostRuns?.code || !hostOnDisk || hostRuns.code === hostOnDisk) return null;
    const busy = [...hosted.values()].filter((h) => h.state !== 'idle' || h.background?.length).length;
    return { version: hostRuns.version, installed: onDisk?.version ?? running?.version ?? null, busy };
  };
  const hostChanged = (session) => {
    if (session) look(session);
    listSoon ??= setTimeout(() => { listSoon = null; if (clients.size || pushes?.watching()) lookList(); }, 60);
  };
  const sayPartial = (session) => {
    for (const c of clients) if (c.threads.has(session)) event(c.res, 'partial', { session, text: partials.get(session) ?? '' });
  };
  const sayProgress = (session) => {
    const at = doing.get(session) ?? null;
    for (const c of clients) if (c.threads.has(session)) event(c.res, 'progress', { session, ...(at ?? { phase: null }) });
  };
  // A task on another computer has no events from this computer's host: while a page shows it and a turn is under
  // way there, its computer is asked again and again for the words being written and what the turn is doing, and the
  // pages are told as they are of a task here. Nothing is asked once no page shows it, or the turn has ended.
  const turning = new Set(); // sessions being asked about
  const turnRest = new Map(); // ref → not asked before then: its computer didn't answer, or is too old to be asked
  const shown = (session) => !closed && [...clients].some((c) => c.threads.has(session));
  const busyThere = (session, ref) => shown(session) && Boolean(far.hostOf(ref)?.state) && far.workingOf(ref) === true;
  async function farTurn(session, ref) {
    if (!far?.can('task-web') || turning.has(session) || Date.now() < (turnRest.get(ref) ?? 0) || !busyThere(session, ref)) return;
    turning.add(session);
    let had = '';
    try {
      while (busyThere(session, ref)) {
        const from = Date.now();
        const d = await far.turn(ref, { had });
        if (!shown(session)) break;
        const first = !had;
        if (d.mark !== had) {
          had = d.mark;
          const words = `${d.partial ?? ''}`;
          const was = partials.get(session) ?? '';
          // A message that is done is in the transcript: that is read first, so the words never blink out.
          if (was && !words.startsWith(was)) { await far.caughtUp(ref); await look(session); }
          if (words) partials.set(session, words); else partials.delete(session);
          // The first answer is told even when it is nothing: a page may still hold words from when it last looked.
          if (first || words !== was) sayPartial(session);
          if (d.doing?.phase) { doing.set(session, d.doing); sayProgress(session); } else if (doing.delete(session) || first) sayProgress(session);
        }
        // Over there, perhaps before the transcript here says so: not asked again until it has been read once more.
        if (d.over) { turnRest.set(ref, Date.now() + FAR.syncMs); break; }
        await new Promise((done) => setTimeout(done, Math.max(0, FAR.turnMs - (Date.now() - from))).unref?.());
      }
    } catch (err) {
      // One on an older channels says so: the page shows its work as before, and it is asked again once it may have updated.
      turnRest.set(ref, Date.now() + (/older channels/.test(err.message) ? FAR.oldMs : FAR.restMs));
      log(`far turn of ${ref}: ${err.message}`);
    } finally {
      // Nothing of it is kept once it isn't being asked about; a page still showing it gets the transcript first.
      if (shown(session) && partials.has(session)) { await far.caughtUp(ref); await look(session); }
      if (partials.delete(session)) sayPartial(session);
      if (doing.delete(session)) sayProgress(session);
      turning.delete(session);
    }
  }
  function hostEvent(e) {
    if (e.type === 'progress') {
      const { type, id, ...at } = e;
      if (at.phase) doing.set(id, at); else doing.delete(id);
      sayProgress(id);
      return;
    }
    if (e.type === 'hello') { hosted.clear(); for (const h of e.sessions ?? []) hosted.set(h.id, h); hostProtocol = e.protocol ?? null; hostRuns = { code: e.code ?? null, version: e.version ?? null }; hostUp = true; hostBack(); for (const id of hosted.keys()) hostChanged(id); hostChanged(); return; }
    if (e.type === 'partial') {
      if (e.text) { partials.set(e.id, e.text); sayPartial(e.id); return; }
      partials.delete(e.id);
      // Written to the transcript: the page gets that first, so the words never blink out.
      look(e.id).then(() => sayPartial(e.id));
      return;
    }
    if (e.type === 'session') {
      const h = e.session;
      if (h.gone) hosted.delete(h.id); else hosted.set(h.id, h);
      if ((h.gone || !h.live || h.state === 'idle') && doing.delete(h.id)) sayProgress(h.id);
      hostChanged(h.id);
    }
  }

  let usageHad = null; // { at, going }
  const usageNow = (again) => {
    if (!ask) return Promise.resolve({ limits: [], error: 'Claude Code isn’t here to ask.' });
    if (again || !usageHad || Date.now() - usageHad.at > WEB.usageMs) {
      usageHad = { at: Date.now(), going: ask(chatCwd ?? home, ['get_usage']).then((a) => ({ limits: usageList(a.get_usage), plan: a.get_usage?.subscription_type ?? null }), (err) => ({ limits: [], error: err.message })) };
    }
    return usageHad.going;
  };

  // A channel with no chat yet starts one on the host: its session id, or { error }.
  async function hostChat(s) {
    const r = await run(['host', 'move', s.channel.name, '--json']);
    let how = null;
    try { how = JSON.parse(r.out.trim().split('\n').pop()); } catch { /* below */ }
    if (!how?.hosted) return { error: how?.why ?? oneLine(r.err || r.out || 'The chat couldn’t be started.', 300) };
    listAt = 0;
    return { id: how.session_id };
  }

  const hostedTaskRef = (ref) => hostedIds.has(`${ref ?? ''}`.split('/').pop());

  // The session the page speaks of: a channel's chat, or a task, with the folder it runs in and how a command
  // reaches it: 'full' (the session host runs it: any command), 'words' (only its skills, as words) or 'none'.
  async function sessionOf({ channel, ref }) {
    const data = JSON.parse(await knowing((d) => ref != null || (d.channels ?? []).some((x) => x.name === channel)));
    if (ref != null) {
      need(ref, REF, 'a task');
      const t = (data.channels ?? []).flatMap((c) => c.tasks ?? []).find((x) => (x.id ?? `${x.machine}/${x.session_id}`) === ref);
      if (!t) throw new Error('That task is gone.');
      const local = t.machine === data.machine;
      const cwd = local && t.session_id ? (await conv(t.session_id)).th?.facts().cwd ?? null : null;
      const mine = Boolean(host) && local && t.runs_on === 'host';
      const how = !local ? 'none' : mine ? 'full' : 'words';
      return { task: t, ref, hosted: mine, cwd: cwd && existsSync(cwd) ? cwd : null, how, why: !local ? `This task runs on ${t.machine}: commands can’t reach it from here.` : null };
    }
    const c = (data.channels ?? []).find((x) => x.name === need(channel, NAME, 'a channel'));
    if (!c) throw new Error('That channel is gone.');
    const cwd = (c.chat?.session_id ? (await conv(c.chat.session_id)).th?.facts().cwd : null) ?? chatCwd ?? home;
    // A chat takes commands as messages.
    return { channel: c, hosted: Boolean(host) && c.chat?.runs_on === 'host', cwd: cwd && existsSync(cwd) ? cwd : null, how: 'full', why: null };
  }
  // A task the session host doesn't run takes its skills as words through its channel, and none of Claude Code's own
  // commands.
  const listFor = (s, a) => commandList(a).filter((c) => s.how !== 'words' || c.own);
  const commandsOf = async (s) => (s.how === 'none' || !s.cwd ? null : Promise.resolve(whatIn(s.cwd)).then((a) => (a ? listFor(s, a) : null)));
  // Whether "/name args" can run in that session, before anything is typed: { error } when it can't.
  async function slashCheck(s, sl) {
    if (s.how === 'none') return { error: s.why };
    const list = await commandsOf(s).catch(() => null);
    if (!list) return s.how === 'words' ? { error: 'Claude Code didn’t say which skills this task has. Ask it in words.' } : {}; // Claude Code couldn't say: it is sent as typed
    const cmd = list.find((c) => c.name === sl.name || c.aliases.includes(sl.name));
    const what = s.task ? 'task' : 'chat';
    if (!cmd) {
      if (s.how === 'words') return { error: `/${sl.name} can’t run in this task from here: it isn’t run by the session host, so only its skills can be sent to it.` };
      return { error: SLASH[sl.name]?.no ? `/${sl.name} ${SLASH[sl.name].no}.` : `/${sl.name} isn’t a command this ${what} can run from here.` };
    }
    if (cmd.arg && !sl.args) return { error: `/${cmd.name} needs ${cmd.hint || 'an argument'}: typed bare, it opens a screen that only works in a terminal.` };
    if (cmd.form && !sl.args) return { error: `/${cmd.name} has a view of its own here: pick it from the / menu.` };
    return { cmd };
  }
  // What the New task dialog offers: the command's own word on folders and computers, and what Claude Code has in the
  // folder picked (its models, and the skills a brief can call). A store whose command can't say gets the words alone.
  async function startOptions(params, { ask: wanted = true } = {}) {
    if (!can('start-options')) return { basic: true };
    const channel = params.get('channel') ?? '';
    const r = await run(['start-options', ...(NAME.test(channel) ? [channel] : []), '--json']);
    let said;
    try { said = JSON.parse(r.out.trim().split('\n').pop()); } catch { return { basic: true, error: oneLine(r.err || r.out || 'The choices couldn’t be read.', 300) }; }
    const { root: base, ...o } = said;
    const folder = params.get('folder') ?? '';
    const cwd = base && (folder === '' ? base : said.folders?.includes(folder) ? join(base, folder) : null);
    if (!cwd || !existsSync(cwd)) return { ...o, cwd: null, models: [], commands: [] };
    const a = wanted ? await Promise.resolve(whatIn(cwd)).catch(() => null) : null;
    return { ...o, cwd, models: a ? modelList(a) : [], commands: a ? commandList(a).filter((c) => c.own || (!c.form && !ABOUT_A_RUNNING_SESSION.has(c.name))) : [] };
  }
  // Words looked for in every conversation this server can read. A task on another computer is searched once its
  // conversation has been read here; the others are counted, so the page says they weren't looked in.
  async function searchAll(q) {
    const data = JSON.parse(await knowing(() => true));
    const places = [];
    let unread = 0;
    for (const c of data.channels ?? []) {
      const chat = c.chat?.session_id ? localFile(c.chat.session_id) : null;
      if (chat) places.push({ file: chat, channel: c.name, ref: null });
      for (const t of c.tasks ?? []) {
        if (t.superseded_by || !t.session_id) continue;
        const ref = t.id ?? `${t.machine}/${t.session_id}`;
        const here = !data.machine || t.machine === data.machine;
        const file = here ? localFile(t.session_id) : far?.reads ? far.have(ref) : null;
        if (file) places.push({ file, channel: c.name, ref });
        else if (!here) unread += 1;
      }
    }
    return { hits: search.find(`${q ?? ''}`.slice(0, 200), places), unread };
  }
  // The folder and session a chat's or task's settings views are about, or why there are none here.
  async function configFor({ channel, ref }) {
    if (!can('claude-config') || !home) return { error: 'These settings are changed on the computer the session runs on.' };
    const s = await sessionOf(ref ? { ref } : { channel });
    if (s.task && s.why) return { error: s.why };
    if (!s.cwd) return { error: 'This session’s folder isn’t there.' };
    return { cwd: s.cwd, session_id: s.task ? s.task.session_id : s.channel.chat?.session_id ?? null, hosted: s.hosted };
  }
  // The `!` commands running now (bin/web-shell.mjs): the open pages are told of each as it prints.
  const shells = createShellRuns({ emit: (name, data) => { for (const c of clients) event(c.res, name, data); }, words: shellWords, log });
  // The command of a message that opens with "!", or null.
  const commandOf = (text) => { const t = `${text ?? ''}`.trimStart(); return /^!\s*\S/.test(t) ? t.replace(/^!\s*/, '').trimEnd() : null; };
  const runsIn = (cwd) => (command, on) => startCommand(command, cwd, on);
  // Hands a task what its command printed, through the store.
  const giveTask = (ref, flags = []) => async (text) => {
    const r = await run(['send', ref, '--by', 'user', ...flags, '-'], { input: text });
    lookList({ all: true });
    if (r.code !== 0) throw new Error(oneLine(r.err || r.out || 'The task didn\'t take it.', 300));
  };
  const clients = new Set(); // { res, threads: Map<session, { epoch, v, where }>: what each page holds of a conversation }
  const since = new Date().toISOString();
  let pageNow = running?.page ?? null; // the page's code on disk, as last looked
  let onDisk = running ? { server: running.server, version: running.version ?? null } : null; // the server's code on disk, and the version installed
  let moved = null; // { server, at }: the server's code on disk when it isn't what runs, and since when: restart once it has stopped changing
  let leaving = false;
  let writing = 0; // requests being answered that change something (a message, an upload): an update waits for them a while
  let holdBy = null; // what the update waits for: 'command' (a `!` command running) or 'saving' (a change on its way)
  // What it runs. The server's own code unchanged (an update that changed only the page, or nothing either reads),
  // it runs the version installed: the page it serves is read from disk. And when the server's code did change and
  // it hasn't started again on it yet, what is installed and why it waits (`behind`), so no page shows only the old number.
  // (`served`: the version installed when the server's code on disk last was its own.)
  let served = running?.version ?? null;
  const versionNow = () => served;
  const behind = () => (moved ? { version: onDisk?.version ?? null, why: leaving ? 'restarting' : holdBy ?? 'moving' } : null);
  // What every page is told when it connects, and again whenever any of it changes.
  const hello = () => ({ version: versionNow(), build: running?.server ?? null, page: pageNow, since, behind: behind(), dictation: talking?.state() ?? { on: false, why: DICTATION_OFF.nowhere } });
  let told = '';
  const sayVersion = () => {
    const h = hello();
    const k = JSON.stringify({ ...h, since: null });
    if (k === told) return;
    told = k;
    for (const c of clients) event(c.res, 'hello', h);
  };
  // Dictation through this computer's Claude Code; a page is told when it turns on or off.
  const talking = dictation ? createDictation({ ...dictation, log, onChange: () => sayVersion() }) : null;
  told = JSON.stringify({ ...hello(), since: null });
  const leave = () => {
    if (leaving || !restart) return;
    // A `!` command would die with the server: it is waited for as long as it runs, and the pages say so. A change
    // being sent or saved is waited for a while (WEB.drainMs). What is only read is not: the polls, a long poll, or
    // one a phone put away mid-answer never all end at once while pages are open, and a page asks again by itself.
    const why = shells.busy() ? 'command' : writing > 0 && Date.now() - moved.at < WEB.drainMs ? 'saving' : null;
    if (why) { holdBy = why; sayVersion(); return; }
    leaving = true;
    log(`The code under this server changed (an update${onDisk?.version ? ` to ${onDisk.version}` : ''}): starting again on it.`);
    sayVersion();
    for (const c of clients) event(c.res, 'restarting', { version: onDisk?.version ?? null });
    restart();
  };
  let hostOnDisk = null; // the session host's code on disk, as last looked
  function lookCode() {
    if (!running || !code || leaving) return;
    let now;
    try { now = code(); } catch { return; }
    if (hostCode) { try { hostOnDisk = hostCode(); } catch { /* being replaced */ } }
    pageNow = now.page;
    onDisk = { server: now.server, version: now.version ?? null };
    // An update moves the clone and then installs: the server restarts once two looks in a row find the same code.
    if (now.server === running.server) { moved = null; holdBy = null; served = now.version ?? served; } else if (moved?.server !== now.server) { moved = { server: now.server, at: Date.now() }; holdBy = null; } else leave();
    sayVersion();
  }
  // A newer release is installed as soon as it is seen, as the herdr sidebar does: once for each version (again
  // after a while, should the start have been lost), and never one whose install failed until it is asked for by hand.
  let tried = null; // { version, at }
  let updating = false;
  async function lookRelease() {
    if (!selfUpdate || updating || !(clients.size || keepUpdating)) return;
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
  let listText = null; // the store's list as last read, its mark, and when that was
  let listHash = '';
  let listAt = 0;
  let listTimer = null;
  let threadTimer = null;
  let listing = null;
  const threads = createThreads({ makeReader: () => threadReader() });

  const uploads = dir ? join(dir, 'uploads') : null;
  const marks = createMarks(dir);
  const search = createSearch({ parse: (text) => parseThread(text) });
  // "Continue when the limit resets" (bin/limit-wait.mjs): kept here, so no page has to stay open.
  const waits = createLimitWaits({ file: dir ? join(dir, 'limit-waits.json') : null, send: (w) => goOn(w), changed: () => lookList({ all: true }), log: (m) => log(m) });
  async function goOn({ channel, ref }) {
    if (channel) {
      const r = await byHost('chat-send', channel, { channel, text: WAIT.words }, null);
      if (r.code !== 200) throw new Error(r.body.error ?? 'The chat didn’t take it.');
      return;
    }
    const s = await sessionOf({ ref });
    if (!s.task.dismissed) await giveTask(s.ref, s.hosted ? ['--as-typed'] : [])(WAIT.words);
  }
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
  // A conversation's page cards as the store has them: whether there is a copy to draw, and its title. Looked at
  // again only when the conversation has published since. A task elsewhere has its files fetched first, which is
  // waited for only a moment: cards whose files come later are brought up to date when they have arrived.
  const dress = (th, now) => {
    for (const it of th.items) {
      if (it.t !== 'artifact') continue;
      const m = now.get(it.art);
      Object.assign(it, { page: Boolean(m?.page), title: m?.title || it.title || 'Untitled page', v: m?.v ?? null, behind: Boolean(m?.behind) });
    }
    th.count();
  };
  const withArts = async (th, session, away = null) => {
    const pubs = th.arts;
    if (th.kept === pubs.length) return;
    th.kept = pubs.length;
    if (!away) return dress(th, await keep(pubs));
    const kept = keep([...pubs], away).then((now) => { dress(th, now); return true; }).catch((err) => { log(`pages ${session}: ${err.message}`); return true; });
    if (!await within(kept, WEB.bootMs)) kept.then(() => look(session));
    return undefined;
  };
  const catalog = createCatalog({ dir: artDir, keep: (pubs, away) => keep(pubs, away), log });
  const found = new Map(); // a session → its transcript, once found
  let shelf = { at: 0, files: new Map() }; // every transcript on this computer, by session, as last listed
  const localFile = (session) => {
    const had = found.get(session);
    if (had && existsSync(had)) return had;
    if (Date.now() - shelf.at > 2000) {
      const files = new Map();
      const base = join(home, '.claude', 'projects');
      try { for (const d of readdirSync(base)) { try { for (const f of readdirSync(join(base, d))) if (f.endsWith('.jsonl')) files.set(f.slice(0, -6), join(base, d, f)); } catch { /* not a folder */ } } } catch { /* none yet */ }
      shelf = { at: Date.now(), files };
    }
    const file = shelf.files.get(session) ?? null;
    if (file) found.set(session, file);
    return file;
  };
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
    if (!indexed) { try { await known(); } catch { /* the list isn't there: nothing is known to be elsewhere */ } }
    return elsewhere.get(session) ?? null;
  };
  // A session's transcript as a file here: its own, or the mirror of one on another machine.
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
  // What a session is known to have published (bin/catalog.mjs); its transcript is read again, in the background,
  // when it has grown.
  const publishesOf = (session) => {
    const away = far?.reads ? elsewhere.get(session) : null;
    const file = away ? far.have(away.ref) : localFile(session);
    if (!file) return [];
    catalog.want(file, away ? { ...away } : null);
    return catalog.pubsOf(file); // with whether this session can publish, and why not (`can`, `off`, `when`)
  };
  // A channel's artifacts, newest first: each once, with the chat or task that last published it. Without a name,
  // every channel's (the archived ones too: a page outlives the channel that made it).
  // `off` is why nothing can be published here, when that is so ({ why, text }): Claude Code's settings say it, or
  // the session that last had something to say about it was refused, or has no tool to publish with.
  async function artifactsOf(name = null) {
    const data = JSON.parse(await known());
    const ch = name === null ? { everything: true, all: true } : (data.channels ?? []).find((c) => c.name === name);
    if (!ch) return { list: [], off: null };
    const said = [];
    const from = new Map();
    const sessions = [];
    const see = (session, who) => { if (session && SESSION.test(session)) sessions.push([session, who]); };
    const count = ([session, who]) => {
      const pubs = publishesOf(session);
      if (pubs.can != null) said.push(pubs);
      for (const p of pubs) {
        const was = from.get(p.id);
        if (!was || Date.parse(p.at ?? 0) >= Date.parse(was.at ?? 0)) from.set(p.id, { at: p.at, who, n: (was?.n ?? 0) + 1 }); else was.n += 1;
      }
    };
    for (const c of ch.everything ? data.channels ?? [] : [ch]) {
      if (ch.all || c === ch || !c.everything) see(c.chat?.session_id, { kind: 'chat', channel: c.name });
      if (!c.everything) for (const t of c.tasks ?? []) if ((t.machine === data.machine || (far?.reads && elsewhere.has(t.session_id))) && !t.superseded_by) see(t.session_id, { kind: 'task', channel: c.name, ref: t.id ?? `${t.machine}/${t.session_id}`, name: t.name || 'Task' });
    }
    // Transcripts that grew are read first, for as long as that is quick; a long reading carries on behind this.
    for (const [session] of sessions) publishesOf(session);
    await catalog.settled(WEB.pagesMs);
    for (const one of sessions) count(one);
    sweep().catch((err) => log(`far: ${err.message}`));
    const last = said.sort((a, b) => b.when - a.when)[0];
    const off = (far?.reads ? null : artifactsOffBySettings({ home, managed })) ?? (last?.can === false ? last.off ?? { why: 'tool', text: OFF.tool } : null);
    const rows = [];
    for (const [id, f] of [...from].sort((a, b) => Date.parse(b[1].at ?? 0) - Date.parse(a[1].at ?? 0))) {
      const m = artDir ? readMeta(artDir, id) : null;
      if (m) rows.push({ art: id, url: m.url, title: m.title || 'Untitled page', page: Boolean(m.page), behind: Boolean(m.behind), v: m.v ?? null, at: f.at, n: f.n, from: f.who });
      if (rows.length >= 60) break;
    }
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
  const squeeze = (res, data, type) => {
    if (data.length < 1024 || !/^(text\/|application\/(json|manifest\+json)|image\/svg)/.test(type)) return null;
    return /\bgzip\b/.test(`${res.req?.headers['accept-encoding'] ?? ''}`) ? gzipSync(data, { level: 5 }) : null;
  };
  const send = (res, code, body, type = 'application/json', more = {}) => {
    let data = typeof body === 'string' ? Buffer.from(body) : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const small = squeeze(res, data, type);
    if (small) data = small;
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...(small ? { 'content-encoding': 'gzip', vary: 'accept-encoding' } : {}), ...more });
    res.end(data);
  };
  const event = (res, name, data) => res.write(`event: ${name}\n${name === 'state' ? `id: ${listHash}\n` : ''}data: ${JSON.stringify(data)}\n\n`);

  // The store's list, and with it what each chat itself waits on (its prompt hook's record, bin/prompts.mjs): a
  // permission prompt or a question of the chat's own, which the page answers in place of the terminal's dialog.
  async function list() {
    const r = await run(['list', '--all', '--json']);
    if (r.code !== 0) throw new Error(oneLine(r.err || r.out || 'channels list failed', 300));
    const text = r.out.trim();
    if (!dir) return text;
    let held = [];
    try { held = promptDir ? P.pendingPrompts(promptDir) : []; } catch { /* none readable: the list alone */ }
    const data = JSON.parse(text);
    hostedIds.clear();
    hostedChats.clear();
    for (const c of data.channels ?? []) {
      if (!host) break;
      if (c.chat?.runs_on === 'host') { hostedChats.add(c.chat.session_id); hostedIds.add(c.chat.session_id); }
      // Only this computer's host: a task on another machine that its own host runs is read and written through the command.
      for (const t of c.tasks ?? []) if (t.runs_on === 'host' && !t.dismissed && (!data.machine || t.machine === data.machine)) hostedIds.add(t.session_id);
    }
    if (hostedIds.size) await hostNow();
    const stuck = stuckNow(data, held);
    if (waits.size) data.limit_waits = waits.view();
    const marked = marks.read();
    if (Object.keys(marked).length) data.marks = marked;
    // The session host takes up new code only once every session it runs is idle: while it hasn't, the page says so.
    const hostBehind = hostAhead();
    if (hostBehind) data.host = hostBehind;
    if (!held.length && !features && !far?.reads && !Object.keys(stuck).length && !hostedIds.size && !waits.size && !data.marks && !data.host) return text;
    if (Object.keys(stuck).length) data.stuck = stuck;
    if (held.length) {
      const chats = new Set((data.channels ?? []).map((c) => c.chat?.session_id).filter(Boolean));
      data.chat_prompts = Object.fromEntries(held.filter((p) => chats.has(p.session_id)).map((p) => [p.session_id, promptView(p)]));
    }
    if (hostedIds.size) {
      data.hosted = Object.fromEntries([...hostedIds].map((id) => [id, viewHere(hosted.get(id))]));
      for (const id of hostedIds) {
        // A chat's or a task's, the oldest first: the next one shows once it is answered.
        const h = hosted.get(id);
        const first = firstAsk(h);
        if (first) data.chat_prompts = { ...data.chat_prompts, [id]: first };
      }
    }
    // A task on another computer: what its host there said with the last of its transcript.
    if (far?.hostOf) {
      for (const t of (data.channels ?? []).flatMap((c) => c.tasks ?? [])) {
        if (!t.session_id || !t.machine || t.machine === data.machine || t.dismissed) continue;
        const there = far.hostOf(`${t.machine}/${t.session_id}`);
        if (!there) continue;
        const { prompt, ...view } = there;
        data.hosted = { ...data.hosted, [t.session_id]: { ...view, where: t.machine } };
        if (prompt) data.chat_prompts = { ...data.chat_prompts, [t.session_id]: prompt };
      }
    }
    // A store with a command of its own: what that command can do, and whether tasks on its other machines read here.
    if (features) data.web = { features, far: Boolean(far?.reads) };
    else if (far?.reads) data.far = true;
    if (far?.reads) index(data);
    return JSON.stringify(data);
  }
  const waitingSince = new Map();
  function stuckNow(data, held) {
    if (!home || !existsSync(join(home, '.claude', 'sessions'))) return {};
    const ids = (data.channels ?? []).flatMap((c) => [hostedIds.has(c.chat?.session_id) ? null : c.chat?.session_id, ...(c.tasks ?? []).filter((t) => !t.dismissed && (!data.machine || t.machine === data.machine)).map((t) => t.session_id)]).filter(Boolean);
    try { return stuckOf([...new Set(ids)], readLive(home), held, waitingSince); } catch { return {}; }
  }
  // The list as it is now: read again, kept, and told to every open page when it changed (`all`: or not).
  // One reading at a time.
  function fresh({ all = false } = {}) {
    const mine = listing ??= list().then((text) => {
      const hash = createHash('sha1').update(text).digest('base64url').slice(0, 12);
      const changed = hash !== listHash;
      listText = text;
      listHash = hash;
      listAt = Date.now();
      if (pushes?.watching()) pushes.look(JSON.parse(text)).catch((err) => log(`push: ${err.message}`));
      return { text, changed };
    }).finally(() => { listing = null; });
    return mine.then(({ text, changed }) => {
      if (changed || all) { const data = JSON.parse(text); for (const c of clients) { c.state = listHash; event(c.res, 'state', data); } }
      return text;
    });
  }
  // The list as last read, when that was a moment ago; else read now.
  const known = () => (listText && Date.now() - listAt < WEB.staleMs ? Promise.resolve(listText) : fresh());
  // The list, looked at again when the one in hand lacks what is asked about: made a moment ago, not gone.
  async function knowing(has) {
    const text = await known();
    if (has(JSON.parse(text))) return text;
    listAt = 0;
    return fresh();
  }
  function lookList({ all = false } = {}) {
    fresh({ all }).catch((err) => { for (const c of clients) event(c.res, 'trouble', { text: err.message }); });
  }

  // A conversation, open: its model (bin/threads.mjs) brought up to date with its transcript, and where it runs.
  // One on another machine is read from its mirror at once; the mirror is brought up to date behind that, and what
  // it gained is told to the pages that show it. Only a task never mirrored before is waited for.
  async function conv(session) {
    const away = await awayOf(session);
    let file;
    if (away) {
      file = far.have(away.ref);
      if (!file) { await far.sync(away.ref); file = far.have(away.ref); } else if (far.due(away.ref)) far.sync(away.ref).then(() => look(session));
    } else file = localFile(session);
    const where = { away: away?.machine ?? null, unreached: Boolean(away && far.troubleOf(away.ref)), catching: Boolean(away && !far.troubleOf(away.ref) && !far.synced(away.ref)) };
    // The host knows whether a turn is under way; it goes with where the session runs, over what the transcript says.
    if (hostedIds.has(session) || hosted.has(session)) where.working = workingOf(hosted.get(session));
    // On another machine, its own host says so, with the transcript's bytes.
    else if (away && far.workingOf(away.ref) !== undefined) where.working = far.workingOf(away.ref);
    if (!file) return { session, away, where, th: null, file: null };
    const th = threads.get(file);
    await th.refresh();
    await withArts(th, session, away);
    // When the turn the host says is under way began: told with where it runs, so a page learns it as the turn
    // starts, before the transcript has the line that began it.
    if (where.working !== undefined) where.turnAt = turnOf(where.working, th.facts().turnAt, away ? null : hosted.get(session)?.turnAt);
    return { session, away, where, th, file };
  }
  // What the transcript says of the session beside its items, with what has ended since settled.
  const factsOf = (cv) => { const f = cv.th.facts(); if (!cv.away) settleJobs(f.jobs, runOf(home, cv.session)); return cv.where.working === undefined ? f : { ...f, working: cv.where.working }; };
  const NONE = { missing: true, epoch: 'none', v: 0, items: [], working: false, title: '', model: null, more: false };
  // A conversation as a page is given it: a run of its items (bin/threads.mjs `view`) and the facts beside them.
  const wire = (cv, range = {}) => (cv.th ? { session: cv.session, ...cv.th.view({ limit: WEB.window, ...range }), ...factsOf(cv), ...cv.where } : { session: cv.session, ...NONE, ...cv.where });
  // Tells one page what a conversation gained since what it holds, or gives it a fresh run when that can't be told.
  function tell(c, cv) {
    const at = c.threads.get(cv.session);
    if (!at || !clients.has(c)) return;
    const where = JSON.stringify(cv.where);
    const epoch = cv.th?.epoch ?? 'none';
    const d = cv.th && at.epoch === epoch ? cv.th.since(at.epoch, at.v) : null;
    if (!d) {
      if (!cv.th && at.epoch === 'none' && at.where === where) return;
      const all = wire(cv);
      c.threads.set(cv.session, { epoch, v: all.v, where });
      event(c.res, 'thread', { ...all, fresh: true });
      return;
    }
    // A page that says what it holds hasn't said where it took the conversation to run: only a task elsewhere is told.
    if (d.v === at.v && (at.where === where || (at.where === null && !cv.away && cv.where.working === undefined))) { at.where = where; return; }
    c.threads.set(cv.session, { epoch, v: d.v, where });
    event(c.res, 'thread', { session: cv.session, epoch, v: d.v, since: at.v, items: d.items, added: d.added, gone: d.gone, ...(d.facts ? factsOf(cv) : {}), ...cv.where });
  }
  // Looks at a conversation again, for the pages that show it. One look at a time for each.
  const looks = new Map();
  const again = new Set(); // asked for while one was being taken: it may have missed what was asked about
  function look(session) {
    if (looks.has(session)) { again.add(session); return looks.get(session).then(() => looks.get(session)); }
    if (![...clients].some((c) => c.threads.has(session))) return Promise.resolve();
    const p = conv(session).then((cv) => {
      for (const c of clients) tell(c, cv);
      if (cv.away) farTurn(session, cv.away.ref).catch((err) => log(`far turn ${session}: ${err.message}`));
    }).catch((err) => log(`thread ${session}: ${err.message}`)).finally(() => { looks.delete(session); if (again.delete(session)) look(session); });
    looks.set(session, p);
    return p;
  }
  function lookThreads() {
    for (const session of new Set([...clients].flatMap((c) => [...c.threads.keys()]))) look(session);
  }
  // While a page is open the list and its conversations are looked at often. While none is, a warm server still
  // reads the list now and then, so the next page to open starts from one that is seconds old.
  let closed = false;
  let releaseTimer = null;
  function timers() {
    if (closed) return;
    if (host && !stopWatch && (clients.size || warm)) stopWatch = host.watch(hostEvent, { up: (is) => { if (hostUp === is) return; hostUp = is; if (!is) { hosted.clear(); hostGone(); } else hostBack(); for (const id of hostedIds) hostChanged(id); hostChanged(); } });
    // One that is kept running (the installer's agent) installs releases with no page open.
    const releases = clients.size || keepUpdating;
    if (releases && !releaseTimer) { releaseTimer = setInterval(lookRelease, WEB.updateMs); releaseTimer.unref?.(); lookRelease(); }
    if (!releases && releaseTimer) { clearInterval(releaseTimer); releaseTimer = null; }
    if (!listTimer && (clients.size || warm)) { listTimer = setInterval(() => { if (clients.size || Date.now() - listAt >= (pushes?.watching() ? WEB.pushMs : WEB.idleMs)) lookList(); }, WEB.listMs); listTimer.unref?.(); }
    if (clients.size && !threadTimer) { threadTimer = setInterval(lookThreads, WEB.threadMs); threadTimer.unref?.(); }
    if (!clients.size && threadTimer) { clearInterval(threadTimer); threadTimer = null; }
    if (!clients.size && listTimer && !warm) { clearInterval(listTimer); listTimer = null; }
  }
  // The open channels' chats, read before anyone asks: newest first, one at a time.
  async function warmUp() {
    try {
      const data = JSON.parse(await known());
      for (const c of (data.channels ?? []).filter((x) => !x.archived_at && x.chat?.session_id && SESSION.test(x.chat.session_id)).slice(0, 12)) { if (closed) return; await conv(c.chat.session_id); }
    } catch (err) { log(`warming up: ${err.message}`); }
  }

  // What the page asks of a chat. The session host runs it; one still marked otherwise is taken over when written to.
  // Answers { code, body }.
  async function byHost(path, channel, data, sl) {
    const done = (body, code = 200) => ({ code, body });
    if (!host) return done({ error: 'This chat can’t be reached from here.' }, 422);
    const c = (JSON.parse(await knowing((d) => (d.channels ?? []).some((x) => x.name === channel))).channels ?? []).find((x) => x.name === channel);
    if (!c) return done({ error: 'That channel is gone.' }, 422);
    const mine = c.chat?.runs_on === 'host';
    await hostNow();
    // Opening a channel starts nothing and moves nothing.
    if (path === 'chat-open') return done({ ok: true, started: false });
    if (path === 'chat-stop') {
      // Nothing of it runs, so there is nothing to stop.
      if (!mine) return done({ ok: true });
      try { await host.interrupt(c.chat.session_id); } catch (err) { return done({ error: err.message }, 502); }
      lookList({ all: true });
      return done({ ok: true });
    }
    let session = mine ? c.chat.session_id : null;
    let moved = false;
    // A chat the host doesn't know (the list is a moment old, or it was given back since) is asked about again.
    if (!mine && !ownHost) return done({ error: 'This chat can’t be reached from here.' }, 422);
    if (ownHost && (!mine || !hosted.has(session))) {
      const r = await run(['host', 'move', channel, '--json']);
      let how = null;
      try { how = JSON.parse(r.out.trim().split('\n').pop()); } catch { /* below */ }
      if (!how) return done({ error: oneLine(r.err || r.out || 'The chat couldn’t be reached.', 300) }, 502);
      if (!how.hosted) return done({ error: how.why }, how.stays ? 502 : 422);
      session = how.session_id;
      moved = !mine && Boolean(how.moved);
      listAt = 0;
      await fresh();
      await hostNow();
    }
    let text = words(data.text);
    // Kept for the turn's end: a host from before queueing would send it at once.
    if (data.later === true && !(hostProtocol >= QUEUE_PROTOCOL)) return done({ error: OLD_HOST }, 422);
    const note = moved ? { note: 'This chat runs without a terminal now.' } : {};
    const give = async (what) => {
      await host.send(session, { uuid: randomUUID(), text: what, from: 'person', ...(data.later === true && !command ? { later: true } : {}) });
      hostChanged(session);
      lookList();
    };
    const command = commandOf(text);
    if (command) {
      // A shell command: run in the chat's folder, seen as it goes; the chat is handed it when it ends.
      const { cwd } = await sessionOf({ channel });
      if (!cwd) return done({ error: 'The chat’s folder isn’t there, so the command wasn’t run.' }, 422);
      return done({ ok: true, hosted: true, shell: shells.start({ key: `chat:${channel}`, command, start: runsIn(cwd), give }), ...note });
    }
    if (sl) text = text.trim();
    try { await give(text); } catch (err) { return done({ error: err.message }, 502); }
    return done({ ok: true, hosted: true, ...note });
  }
  // The page's answer to what a hosted chat asks, or null when no such request is the host's.
  async function answerHosted(data) {
    if (!host) return null;
    await hostNow();
    for (const h of hosted.values()) {
      const record = (h.requests ?? []).find((r) => r.id === data.id);
      if (!record) continue;
      let result;
      if (record.kind === 'elicitation') {
        result = { action: data.decision === 'allow' ? 'accept' : 'decline' };
        const fields = result.action === 'accept' && !record.input.url ? formFields(record.input.schema) : null;
        if (fields) {
          const filled = formContent(fields, data.content);
          if (filled.error) return { code: 422, body: { error: filled.error } };
          result.content = filled.content;
        }
      } else {
        const answer = chatAnswer(record, data);
        result = P.decisionFor(record, answer);
        if (!result) return { code: 422, body: { error: 'Answer each of its questions.' } };
        // A call turned down here says so as Claude Code's own prompt does: words said any other way inside a tool's
        // result can read to the model as someone else's, and be left alone.
        if (result.behavior === 'deny' && record.kind !== 'question') result.message = denyWords(answer.said);
        if (result.behavior === 'allow') {
          if (!result.updatedInput) result = { ...result, updatedInput: record.input };
          // The rules come from the request the host holds, never from the page.
          const updates = record.tool === P.PLAN_TOOL
            ? (PLAN_MODES.includes(data.mode) ? [{ type: 'setMode', mode: data.mode, destination: 'session' }] : [])
            : data.decision === 'always' ? sessionRules(record.suggestions, h.mode) : [];
          if (data.decision === 'always' && !updates.length) return { code: 422, body: { error: 'There is no rule to add for this one. Allow it once.' } };
          if (updates.length) result = { ...result, updatedPermissions: updates };
        }
      }
      try { await host.answer(h.id, record.id, result); } catch (err) { return { code: 409, body: { error: err.message } }; }
      // A task's question was news for its channel: the store takes that back.
      const machine = listText ? JSON.parse(listText).machine : null;
      if (!features && machine && !hostedChats.has(h.id)) await run(['answered', `${machine}/${h.id}`]).catch((err) => log(err.message));
      lookList({ all: true });
      return { code: 200, body: { ok: true } };
    }
    return null;
  }

  // The task on another computer a request is about, when that computer can be asked: by its session or ref.
  const farTask = async (named) => (far?.can('task-web') && typeof named === 'string' ? awayOf(named.split('/').pop()) : null);
  // Asks it there, and answers the page with what it said. What was changed there is read back at once.
  async function onward(res, away, method, path, query, data) {
    const r = await far.web(away.ref, { method, path, query, data });
    if (method === 'POST') {
      const session = away.ref.split('/').pop();
      await far.sync(away.ref, { ms: 0 });
      look(session);
      lookList({ all: true });
    }
    let out = r.body;
    // A download over what one answer from there holds is said as that.
    if (path === 'files/download' && r.code === 422 && /too big to show/.test(`${out}`)) out = Buffer.from(JSON.stringify({ error: `That file is too big to download from ${away.ref.split('/')[0]}: about 3 MB compressed is the most from another computer.` }));
    // What it says of "this computer" is that one. A downloaded file's bytes are left as they are.
    if (path !== 'files/download' && r.type.startsWith('application/json')) {
      try {
        const said = JSON.parse(`${out}`);
        const named = ['error', 'why'].filter((k) => typeof said?.[k] === 'string' && said[k].includes('this computer'));
        if (named.length) { for (const k of named) said[k] = said[k].replace(/this computer/g, away.ref.split('/')[0]); out = Buffer.from(JSON.stringify(said)); }
      } catch { /* sent as it came */ }
    }
    // A downloaded file keeps its name: only its bytes and kind came back.
    const as = path === 'files/download' && r.code === 200 ? { 'content-disposition': disposition(`${query.path ?? ''}`.split('/').pop() || 'file', r.type !== 'application/octet-stream') } : {};
    send(res, r.code, out, r.type, { 'cross-origin-resource-policy': 'same-origin', ...as });
    return r.code;
  }

  // Dictation (bin/dictate.mjs): the page sends what its microphone hears, this computer's Claude Code writes it down.
  async function dictateApi(req, res, op, url) {
    if (req.method !== 'POST') return send(res, 405, { error: 'Not something this page can do.' });
    if (!talking) return send(res, 200, { error: DICTATION_OFF.nowhere, done: true });
    const id = url.searchParams.get('id') ?? '';
    if (op === 'start') return send(res, 200, await talking.begin());
    if (op === 'stop') return send(res, 200, await talking.stop(id));
    if (op === 'cancel') return send(res, 200, talking.cancel(id));
    if (op !== 'audio') return send(res, 404, { error: 'Not something this page can do.' });
    let size = 0;
    const parts = [];
    for await (const chunk of req) { size += chunk.length; if (size > DICTATE.bodyMax) throw new Error('That is too much sound at once.'); parts.push(chunk); }
    return send(res, 200, await talking.audio(id, Buffer.concat(parts)));
  }

  async function body(req) {
    let size = 0;
    const parts = [];
    for await (const chunk of req) { size += chunk.length; if (size > WEB.bodyMax) throw new Error('That is too long to send.'); parts.push(chunk); }
    const text = Buffer.concat(parts).toString('utf8');
    return text ? JSON.parse(text) : {};
  }

  // The page's side of notifications with no page open: the server's key, this browser's subscription, and whether
  // a page is being looked at.
  async function pushApi(req, res, path) {
    if (!pushes) return send(res, 422, { error: 'This server has nowhere to keep subscriptions, so it can’t send notifications.' });
    if (req.method === 'GET' && path === 'push') return send(res, 200, { key: pushes.publicKey() });
    if (req.method !== 'POST') return send(res, 405, { error: 'Not something this page can do.' });
    const data = await body(req);
    const endpoint = `${data.endpoint ?? ''}`;
    if (path === 'push-presence') { pushes.presence(data.page, data.visible === true); return send(res, 200, { ok: true }); }
    if (path === 'push-status') return send(res, 200, pushes.status(endpoint));
    if (path === 'push-subscribe') {
      const first = !pushes.watching();
      const from = `${req.headers.origin ?? ''}`.startsWith('https://') ? req.headers.origin : null;
      const said = pushes.subscribe(data, { from });
      // What is already so isn't news to the one who just asked: where things stand is taken now.
      if (first) await fresh().then((text) => pushes.look(JSON.parse(text))).catch((err) => log(`push: ${err.message}`));
      return send(res, 200, said);
    }
    if (path === 'push-unsubscribe') return send(res, 200, pushes.unsubscribe(endpoint));
    if (path === 'push-test') { const r = await pushes.test(endpoint); return send(res, r.ok ? 200 : 502, r); }
    return send(res, 404, { error: 'No such thing.' });
  }

  async function api(req, res, url) {
    const path = url.pathname.slice('/api/'.length);
    if (req.method === 'GET' && path === 'state') return send(res, 200, await fresh());
    if (req.method === 'GET' && path === 'version') return send(res, 200, hello());
    if (path === 'push' || path.startsWith('push-')) return pushApi(req, res, path);
    if (path.startsWith('dictate/')) return dictateApi(req, res, path.slice('dictate/'.length), url);
    let farTrouble = null;
    if (req.method === 'GET' && FAR_WEB.GET.includes(path)) {
      const away = await farTask(url.searchParams.get('ref') ?? url.searchParams.get('session'));
      if (away) {
        try { return await onward(res, away, 'GET', path, Object.fromEntries(url.searchParams), null); } catch (err) {
          log(`far ${path} of ${away.ref}: ${err.message}`);
          // Its folded steps and its edits are in the transcript kept here too: those are still shown, below.
          if (path !== 'steps' && path !== 'changes') return send(res, path.startsWith('files/') ? 422 : 200, { error: err.message, how: 'none', why: err.message, commands: [], models: [], servers: [] });
          farTrouble = err.message;
        }
      }
    }
    if (req.method === 'GET' && (path === 'routine-preview' || path === 'routine-runs')) {
      // For the Routines dialog: a schedule's next times, and one routine's runs, newest first.
      let args;
      try {
        args = path === 'routine-preview' ? ['routine', 'preview', when(url.searchParams.get('schedule')), '--json']
          : ['routine', 'runs', need(url.searchParams.get('channel'), NAME, 'a channel'), need(url.searchParams.get('name'), ROUTINE, 'a routine name'), '--limit', url.searchParams.get('all') ? '100' : '8', '--json'];
      } catch (err) { return send(res, 400, { error: err.message }); }
      const r = await run(args);
      try { return send(res, 200, JSON.parse(r.out.trim().split('\n').pop())); } catch { return send(res, 422, { error: oneLine(r.err || r.out || 'No answer.', 400) }); }
    }
    if (req.method === 'GET' && path === 'thread') {
      // A run of a conversation: its end; `from` an item on (a link to a message, or where the person was reading);
      // or, with `before`, the items before one the page already holds (older ones, as the person scrolls up).
      const session = url.searchParams.get('session') ?? '';
      if (!SESSION.test(session)) return send(res, 400, { error: 'No such conversation.' });
      const cv = await conv(session);
      const before = url.searchParams.get('before');
      // `all` with `before`: everything older at once, for finding something in the whole conversation.
      if (before && cv.th) { const v = cv.th.view({ limit: url.searchParams.has('all') ? Number.MAX_SAFE_INTEGER : WEB.window, before }); return send(res, 200, { session, epoch: v.epoch, items: v.items, more: v.more }); }
      return send(res, 200, wire(cv, { from: url.searchParams.get('from') }));
    }
    if (req.method === 'GET' && path === 'picture') {
      const session = url.searchParams.get('session') ?? '';
      const use = url.searchParams.get('use') ?? '';
      if (!SESSION.test(session) || !/^[\w-]{1,128}$/.test(use)) return send(res, 400, { error: 'No such picture.' });
      const { file } = await conv(session);
      const picture = file ? pictureOf(readFileSync(file, 'utf8'), use, Number(url.searchParams.get('n')) || 0) : null;
      if (!picture) return send(res, 404, { error: 'That picture is gone.' });
      res.writeHead(200, { 'content-type': picture.type, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
      return res.end(picture.data);
    }
    if (req.method === 'GET' && path === 'sent') {
      // A file the session sent the person: only one its own transcript says it sent.
      const session = url.searchParams.get('session') ?? '';
      const use = url.searchParams.get('use') ?? '';
      const n = Number(url.searchParams.get('n')) || 0;
      if (!SESSION.test(session) || !/^[\w-]{1,128}$/.test(use)) return send(res, 400, { error: 'No such file.' });
      const cv = await conv(session);
      let at = cv.file ? sentPath(readFileSync(cv.file, 'utf8'), use, n) : null;
      if (!at) return send(res, 404, { error: 'This conversation didn’t send that file.' });
      const name = basename(at);
      // A task on another computer: the file is fetched from there, once.
      if (cv.away) {
        const into = join(dir, 'far', 'sent', createHash('sha1').update(`${session}\n${use}\n${n}`).digest('hex').slice(0, 16), name);
        if (!existsSync(into)) {
          const got = await far.fetch(cv.away.ref, at, into);
          if (got.trouble) return send(res, 502, { error: `${cv.away.machine} didn’t answer, so the file couldn’t be fetched.` });
        }
        at = into;
      }
      if (sendFile(res, at, { name, view: url.searchParams.has('view') })) return undefined;
      return send(res, 404, { error: cv.away ? `That file isn’t on ${cv.away.machine} any more, or is too big to bring from there: about 3 MB compressed at most.` : 'That file isn’t there any more.' });
    }
    if (req.method === 'GET' && path.startsWith('files/')) {
      // The session's folder (bin/web-files.mjs): list it, find a file in it, read one. Only on this computer.
      const session = url.searchParams.get('session') ?? '';
      if (!SESSION.test(session)) return send(res, 400, { error: 'No such conversation.' });
      const cv = await conv(session);
      if (cv.away) return send(res, 422, { error: `This runs on ${cv.away.machine}, so its files can’t be opened from here.` });
      const cwd = cv.th?.facts().cwd;
      if (!cwd) return send(res, 422, { error: 'There’s no folder for this conversation on this computer yet.' });
      const what = path.slice('files/'.length);
      const want = url.searchParams.get('path') ?? '';
      try {
        if (what === 'list') return send(res, 200, { root: cwd, ...(await listDir(cwd, want, home)) });
        if (what === 'find') return send(res, 200, { root: cwd, ...(await findFiles(cwd, url.searchParams.get('q') ?? '')) });
        if (what === 'read') return send(res, 200, { root: cwd, ...(await readFileAt(cwd, want, home)) });
        if (what === 'download') {
          const f = fileAt(cwd, want, home);
          if (sendFile(res, f.path, { name: f.name, view: url.searchParams.has('view') })) return undefined;
        }
        if (what === 'raw') {
          const picture = pictureAt(cwd, want, home);
          res.writeHead(200, { 'content-type': picture.type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin' });
          return res.end(picture.data);
        }
      } catch (err) {
        if (err instanceof BrowseError) return send(res, 422, { error: err.message });
        log(`files ${what}: ${err.message}`);
        return send(res, 422, { error: 'That couldn’t be read.' });
      }
      return send(res, 404, { error: 'No such thing.' });
    }
    if (req.method === 'GET' && path === 'steps') {
      // One folded run of work, opened: its steps with what each did in full.
      const session = url.searchParams.get('session') ?? '';
      if (!SESSION.test(session)) return send(res, 400, { error: 'No such conversation.' });
      const { th, file } = await conv(session);
      const id = url.searchParams.get('id');
      const run = th?.items.find((i) => i.t === 'steps' && i.id === id) ?? null;
      // Only the lines the run came from are read again, in full this time; when those can't be told (the run was
      // joined from two), the whole transcript is.
      const detailed = async (from, to) => { const r = threadReader({ detail: true }); await readLines(file, from, (line) => r.line(line), { upTo: to }); return r.result().items.filter((i) => i.t === 'steps'); };
      const span = run ? th.spanOf(id) : null;
      let steps = span ? (await detailed(span.from, span.to)).flatMap((g) => g.steps) : null;
      if (run && steps?.length !== run.steps.length) steps = (await detailed(0, Infinity)).find((g) => g.id === id)?.steps ?? null;
      const whole = th ? { jobs: th.facts().jobs } : null;
      const group = steps ? { id, steps } : null;
      // A helper's step opens onto what the helper did, and what it reported.
      for (const s of group?.steps ?? []) {
        const job = s.job ? whole.jobs.find((j) => j.id === s.job) : null;
        // A command left running printed to a file of its own: what the call answered with says only that.
        if (job?.kind === 'command') { s.detail = { ...s.detail, out: job.out && /\/tasks\/[\w-]+\.output$/.test(job.out) ? plainOutput(tailOf(job.out, OUT_MAX)).trim() : '' }; continue; }
        if (job?.kind === 'workflow') { s.detail = { ...s.detail, command: job.summary || s.detail?.command, out: '' }; continue; }
        if (job?.kind !== 'agent') continue;
        const f = jobsLive(file, { jobs: [job] }, job.id)[job.id] ?? {};
        const lines = (f.items ?? []).filter((i) => i.t === 'steps').flatMap((g) => g.steps.map((x) => `${x.verb} ${x.what}`.trim()));
        s.detail = { ...s.detail, did: lines.filter((l) => l !== `Used ${HANDBACK}`).slice(-60), out: f.said ?? '' };
      }
      return group ? send(res, 200, { id: group.id, steps: group.steps }) : send(res, 404, { error: 'Those steps are gone.' });
    }
    if (req.method === 'GET' && path === 'changes') {
      // Every change: the edits the conversation records, and, on this computer, what git has of its folder.
      const session = url.searchParams.get('session') ?? '';
      if (!SESSION.test(session)) return send(res, 400, { error: 'No such conversation.' });
      const cv = await conv(session);
      if (!cv.file) return send(res, 200, { session, cwd: null, edits: [], git: { why: 'Nothing has been done here yet.' } });
      const cwd = cv.th.facts().cwd;
      const edits = await editsIn(cv.file);
      const git = cv.away ? { why: farTrouble ? `${farTrouble} Only the edits made in the conversation are listed.` : `The folder is on ${cv.away.machine}: only the edits made here are listed.` } : cwd && existsSync(cwd) ? await gitChanges(cwd) : { why: 'The folder it worked in is gone.' };
      return send(res, 200, { session, cwd, edits, git });
    }
    if (req.method === 'GET' && path === 'search') return send(res, 200, await searchAll(url.searchParams.get('q')));
    if (req.method === 'GET' && path === 'start-options') return send(res, 200, await startOptions(url.searchParams));
    if (req.method === 'GET' && path === 'mention' && url.searchParams.has('folder')) {
      // "@" in the New task dialog: the files of the folder the task would start in.
      const o = await startOptions(url.searchParams, { ask: false });
      if (!o.cwd) return send(res, 200, { items: [], error: 'The files there can’t be listed from here. Type the path.' });
      const about = await Promise.race([Promise.resolve(whatIn(o.cwd)).catch(() => null), new Promise((done) => { setTimeout(() => done(null), 1500).unref?.(); })]);
      try { return send(res, 200, await mentionList(o.cwd, url.searchParams.get('q'), { agents: about?.agents, home })); } catch { return send(res, 200, { items: [], error: 'The folder couldn’t be read.' }); }
    }
    if (req.method === 'GET' && path === 'mention') {
      // What "@" offers in a message box.
      const s = await sessionOf(url.searchParams.has('ref') ? { ref: url.searchParams.get('ref') } : { channel: url.searchParams.get('channel') }).catch((err) => ({ how: 'none', why: err.message }));
      if (s.how === 'none' || !s.cwd) return send(res, 200, { items: [], error: s.task?.machine && s.how === 'none' ? `This task runs on ${s.task.machine}, so its files can’t be listed from here. Type the path.` : s.why ?? 'There’s no folder for this conversation on this computer yet.' });
      // Its agents are Claude Code's to say, asked the first time: the files don't wait long for them.
      const about = await Promise.race([Promise.resolve(whatIn(s.cwd)).catch(() => null), new Promise((done) => { setTimeout(() => done(null), 1500).unref?.(); })]);
      try { return send(res, 200, await mentionList(s.cwd, url.searchParams.get('q'), { agents: about?.agents, home })); } catch (err) {
        if (!(err instanceof BrowseError)) log(`mention: ${err.message}`);
        return send(res, 200, { items: [], error: err instanceof BrowseError ? err.message : 'The folder couldn’t be read.' });
      }
    }
    if (req.method === 'GET' && path === 'jobs') {
      // What runs beside a conversation, as it is now; `open` asks for one of them in full.
      const session = url.searchParams.get('session') ?? '';
      if (!SESSION.test(session)) return send(res, 400, { error: 'No such conversation.' });
      const cv = await conv(session);
      const file = cv.file;
      if (!file) return send(res, 200, { session, jobs: {} });
      const th = cv.th.facts();
      const local = !cv.away;
      const was = new Set(th.jobs.filter((j) => j.state === 'running').map((j) => j.id));
      if (local) settleJobs(th.jobs, runOf(home, session));
      const jobs = jobsLive(file, th, url.searchParams.get('open'));
      for (const j of th.jobs) if (was.has(j.id) && j.state !== 'running') jobs[j.id] = { ...jobs[j.id], state: j.state };
      // What the commands it waits on have printed so far: from this computer's files, or asked of the task's.
      const waited = (th.running ?? []).filter((c) => c.tool === 'Bash' && !c.background).map(({ use, at }) => ({ use, at }));
      const taken = th.jobs.filter((j) => j.kind === 'command').map((j) => j.id);
      let calls = {};
      let unseen = null;
      if (local) calls = liveOutputs(session, waited, { taken });
      else if (waited.length || was.size || url.searchParams.get('open')) {
        // The files are on the task's computer: it is asked, and what can't be had is said, never left as "Starting".
        try {
          if (!far?.can('task-output')) throw new Error('its store has no task-output');
          const d = await far.output(cv.away.ref, { calls: waited, taken, open: url.searchParams.get('open') });
          calls = d.calls;
          for (const [id, f] of Object.entries(d.jobs)) jobs[id] = { ...jobs[id], ...f };
        } catch (err) { unseen = cv.away.machine; log(`far output of ${cv.away.ref}: ${err.message}`); }
      }
      return send(res, 200, { session, jobs, calls, ...(unseen ? { unseen } : {}) });
    }
    if (req.method === 'POST' && path === 'job-stop') {
      // One command, helper or workflow left running, stopped: only the host that runs the session can.
      const data = await body(req);
      const session = `${data.session ?? ''}`;
      const job = `${data.job ?? ''}`;
      if (!SESSION.test(session) || !/^[\w-]{1,64}$/.test(job)) return send(res, 400, { error: 'No such background job.' });
      const there = await farTask(session);
      if (there) return onward(res, there, 'POST', path, {}, data);
      if (!host || !hosted.has(session)) return send(res, 422, { error: 'This one can only be stopped where it runs.' });
      try { await host.stopJob(session, job); } catch (err) { return send(res, 422, { error: err.message === 'The host has no such call.' ? OLD_HOST : err.message }); }
      return send(res, 200, { ok: true });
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
      // `reading`: transcripts are still being read for what they published, so there may be more to come.
      return send(res, 200, { ...(channel === null ? {} : { channel }), artifacts, off, reading: catalog.busy });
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
      return send(res, 200, { how: s.how, why: s.why ?? null, commands: a ? listFor(s, a) : [], models: a && s.how === 'full' ? modelList(a) : [] });
    }
    if (req.method === 'GET' && path === 'claude') {
      // /status, /permissions, /memory, /hooks, /plugin: what the session in this chat or task reads and runs with.
      const s = await configFor({ channel: url.searchParams.get('channel'), ref: url.searchParams.get('ref') });
      if (s.error) return send(res, 200, { error: s.error });
      const view = url.searchParams.get('view');
      try {
        if (view === 'permissions') return send(res, 200, { cwd: s.cwd, files: permissions(s.cwd, home) });
        if (view === 'memory') {
          const files = memoryFiles(s.cwd, home);
          const path = url.searchParams.get('file') || files.find((f) => f.there)?.path || files[0].path;
          return send(res, 200, { cwd: s.cwd, files, ...readMemory(s.cwd, home, path) });
        }
        if (view === 'hooks') return send(res, 200, { cwd: s.cwd, ...hooksOf(s.cwd, home) });
        if (view === 'plugins' && url.searchParams.get('q')) {
          const r = await sh('claude plugin list --available --json', s.cwd, { max: PLUGINS_MAX });
          try { return send(res, 200, { found: availablePlugins(JSON.parse(r.out), url.searchParams.get('q')) }); } catch { return send(res, 200, { error: oneLine(r.err || r.out || 'Claude Code didn’t list what can be installed.', 300) }); }
        }
        if (view === 'plugins') {
          const r = await sh('claude plugin list --json', s.cwd);
          try { return send(res, 200, { cwd: s.cwd, plugins: pluginList(JSON.parse(r.out)) }); } catch { return send(res, 200, { error: oneLine(r.err || r.out || 'Claude Code didn’t list its plugins.', 300) }); }
        }
        if (view === 'status') {
          const [version, auth] = await Promise.all([sh('claude --version', s.cwd), sh('claude auth status --json', s.cwd)]);
          let account = null;
          try { const a = JSON.parse(auth.out); account = { signedIn: Boolean(a.loggedIn), how: a.subscriptionType ?? a.authMethod ?? null, email: a.email ?? null, org: a.orgName ?? null }; } catch { /* it couldn't say */ }
          const facts = s.session_id ? (await conv(s.session_id)).th?.facts() ?? {} : {};
          const mode = (s.hosted ? hosted.get(s.session_id)?.mode : null) ?? permissions(s.cwd, home).find((f) => f.mode)?.mode ?? 'default';
          const file = s.session_id ? (await conv(s.session_id)).file : null;
          return send(res, 200, { cwd: s.cwd, version: version.out.trim().split(' ')[0] || null, account, session_id: s.session_id, model: facts.model ?? null, effort: (s.hosted ? hosted.get(s.session_id)?.effort : null) ?? facts.effort ?? null, started: file ? startedIn(file) : null, mode, hosted: s.hosted });
        }
        return send(res, 404, { error: 'No such view.' });
      } catch (err) {
        if (!(err instanceof ConfigError)) throw err;
        return send(res, 200, { error: err.message });
      }
    }
    if (req.method === 'GET' && path === 'usage') {
      // The message box asks often, and each asking starts a Claude Code: the answer is kept a while. `now` asks again.
      return send(res, 200, await usageNow(url.searchParams.has('now')));
    }
    if (req.method === 'GET' && path === 'context') {
      // What fills a session's context, as the session itself counts it.
      const s = await sessionOf({ channel: url.searchParams.get('channel'), ref: url.searchParams.get('ref') });
      const sid = s.task ? s.task.session_id : s.channel.chat?.session_id;
      if (!s.hosted || !sid) return send(res, 200, { error: 'Only a session this computer’s host runs says what fills its context. Type /context.' });
      try {
        const a = await host.ask(sid, 'context');
        const rows = (a?.categories ?? []).filter((c) => c.kind !== 'deferred' && c.tokens > 0).map((c) => ({ name: `${c.name}`, tokens: c.tokens, kind: c.kind ?? 'used' }));
        return send(res, 200, { percentage: Math.round(a?.percentage ?? 0), total: a?.totalTokens ?? 0, max: a?.maxTokens ?? 0, rows });
      } catch (err) { return send(res, 200, { error: err.message }); }
    }
    if (req.method === 'GET' && path === 'session-usage') {
      // What the session itself has used: its cost, time, lines and tokens, as Claude Code counts them.
      const s = await sessionOf({ channel: url.searchParams.get('channel'), ref: url.searchParams.get('ref') });
      const sid = s.task ? s.task.session_id : s.channel.chat?.session_id;
      if (!s.hosted || !sid) return send(res, 200, { error: !sid ? 'Nothing used yet: your first message starts the session.' : 'Only a session this computer’s host runs says what it has used.' });
      try { return send(res, 200, { session: (await host.ask(sid, 'usage'))?.session ?? null }); } catch (err) { return send(res, 200, { error: err.message }); }
    }
    if (req.method === 'GET' && path === 'find') {
      // Which folded runs of work hold the words looked for: their commands, output and edits aren't on the page
      // until a run is opened.
      const session = url.searchParams.get('session') ?? '';
      const q = (url.searchParams.get('q') ?? '').slice(0, 200).toLowerCase();
      if (!SESSION.test(session)) return send(res, 400, { error: 'No such conversation.' });
      const { file } = await conv(session);
      if (!file || q.trim().length < 2) return send(res, 200, { runs: [] });
      const reader = threadReader({ detail: true });
      await readLines(file, 0, (line) => reader.line(line));
      return send(res, 200, { runs: foundIn(reader.result().items, q) });
    }
    if (req.method === 'POST' && path === 'side') {
      // A question aside (/btw): the session answers from what it has, and its conversation is left as it was.
      const data = await body(req);
      const question = `${data.question ?? ''}`.trim();
      if (!question || question.length > 8000) return send(res, 400, { error: question ? 'That is too long to ask aside.' : 'Nothing to ask.' });
      const there = await farTask(data.ref);
      if (there) return onward(res, there, 'POST', path, {}, data);
      const s = await sessionOf(data.ref ? { ref: data.ref } : { channel: data.channel });
      const sid = s.task ? s.task.session_id : s.channel.chat?.session_id;
      if (!sid) return send(res, 422, { error: 'There is no session yet to ask about: send it a message first.' });
      if (!s.hosted) return send(res, 422, { error: s.why ?? 'A side question needs a session this computer’s host runs.' });
      const history = (Array.isArray(data.history) ? data.history : []).slice(-12).filter((h) => typeof h?.question === 'string' && typeof h?.response === 'string').map(({ question: q, response }) => ({ question: q, response }));
      try { return send(res, 200, await host.side(sid, question, history)); } catch (err) { return send(res, 422, { error: err.message === 'The host has no such call.' ? OLD_HOST : err.message }); }
    }
    if (req.method === 'GET' && path === 'describe') {
      const channel = url.searchParams.get('channel') ?? '';
      if (!NAME.test(channel)) return send(res, 400, { error: 'No such channel.' });
      const r = await run(['describe', channel]);
      return r.code === 0 ? send(res, 200, { text: r.out }) : send(res, 502, { error: oneLine(r.err || r.out, 300) });
    }
    if (req.method === 'GET' && path === 'notify') {
      const channel = url.searchParams.get('channel') ?? '';
      if (!NAME.test(channel)) return send(res, 400, { error: 'No such channel.' });
      const r = await run(['notify', channel, '--json']);
      try { return send(res, 200, { text: JSON.parse(r.out.trim().split('\n').pop()).notify ?? '' }); } catch { return send(res, 502, { error: oneLine(r.err || r.out || 'No answer.', 300) }); }
    }
    if (req.method === 'GET' && path === 'events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      // A page says what it already holds: the list by its mark (`state`), and each conversation as
      // <session>~<epoch>~<v>. It is sent only what differs.
      const c = { res, threads: new Map(), state: url.searchParams.get('state') ?? '' };
      for (const t of url.searchParams.getAll('thread')) { const [s, epoch = null, v = '0'] = t.split('~'); if (SESSION.test(s)) c.threads.set(s, { epoch, v: Number(v) || 0, where: null }); }
      clients.add(c);
      const ping = setInterval(() => res.write(': ping\n\n'), WEB.pingMs);
      req.on('close', () => { clearInterval(ping); clients.delete(c); timers(); });
      timers();
      event(res, 'hello', hello());
      for (const [session, text] of partials) if (c.threads.has(session)) event(res, 'partial', { session, text });
      for (const [session, at] of doing) if (c.threads.has(session)) event(res, 'progress', { session, ...at });
      if (listText && c.state !== listHash) { c.state = listHash; event(res, 'state', JSON.parse(listText)); }
      // A page has just opened: the list is read now, not at the next round.
      if (!listText || Date.now() - listAt > 500) lookList();
      { const mine = shells.all(); if (mine.length) event(res, 'shells', mine); }
      lookThreads();
      return undefined;
    }
    if (req.method === 'GET' && path.startsWith('file/')) {
      const id = decodeURIComponent(path.slice('file/'.length));
      const at = uploads && UPLOAD.test(id) ? join(uploads, id) : null;
      if (!at || !existsSync(at)) return send(res, 404, { error: 'That file is gone.' });
      if (sendFile(res, at, { name: id.slice(13), view: url.searchParams.has('view'), cache: 'private, max-age=86400' })) return undefined;
      return send(res, 404, { error: 'That file is gone.' });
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
    if (path === 'mark') {
      try { marks.set(data.key, data); } catch (err) { return send(res, 422, { error: err.message }); }
      await fresh({ all: true });
      return send(res, 200, { ok: true });
    }
    // A new task's files go with its brief, which is read where it starts: on this computer.
    if (path === 'task-start' && data.files?.length && data.machine) return send(res, 422, { error: 'Files can’t go with a task on another computer yet. Remove them, or start it here.' });
    if (QUEUE_ACTIONS.has(path)) {
      const there = await farTask(data.session);
      if (there) return onward(res, there, 'POST', path, {}, data);
      await hostNow();
      const r = await queueAction(path, data, { host, hosted, protocol: hostProtocol, parts: messageParts });
      lookList({ all: true });
      return send(res, r.code, r.body);
    }
    // A running command: typed to, stopped, handed over again, or put away.
    if (path === 'shell-input' || path === 'shell-stop' || path === 'shell-retry' || path === 'shell-dismiss') {
      const id = `${data.id ?? ''}`;
      try {
        if (path === 'shell-input') shells.input(id, data);
        else if (path === 'shell-stop') shells.stop(id);
        else if (path === 'shell-retry') shells.retry(id);
        else shells.dismiss(id);
      } catch (err) { return send(res, 422, { error: err.message }); }
      return send(res, 200, { ok: true });
    }
    // Before anything else is done with it: words that would swap or end the session are answered, never typed.
    const never = path === 'chat-send' || path === 'task-send' ? refusal(data.text) : path === 'task-start' ? refusal(data.brief) : null;
    if (never) return send(res, 422, { error: never });
    if (path === 'limit-wait') {
      // Carry on when the usage limit is over, or take that back.
      const ref = data.ref ? need(data.ref, REF, 'a task') : null;
      const channel = ref ? null : need(data.channel, NAME, 'a channel');
      const key = ref ? `task:${ref}` : `chat:${channel}`;
      if (data.on === false) { waits.cancel(key); return send(res, 200, { ok: true }); }
      const s = await sessionOf(ref ? { ref } : { channel });
      await hostNow();
      // A task on another computer: what its own host said of the limit.
      const limit = hosted.get(s.task ? s.task.session_id : s.channel.chat?.session_id)?.limit ?? (ref ? far?.hostOf?.(ref)?.limit : null);
      const at = resetOf({ limit, limits: (await usageNow(true)).limits });
      if (!at) return send(res, 422, { error: 'Claude Code didn’t say when this limit resets. /usage shows the limits.' });
      waits.add(key, { channel, ref, at });
      return send(res, 200, { ok: true, at });
    }
    // The person wrote first: nothing is sent for them later.
    if (path === 'chat-send' && typeof data.channel === 'string') waits.cancel(`chat:${data.channel}`);
    if (path === 'task-send' && typeof data.ref === 'string') waits.cancel(`task:${data.ref}`);
    // For a task on another computer, these are done there: by this code, with its host and its folder.
    if (['task-stop', 'task-model', 'session-set', 'claude-permission', 'claude-memory', 'claude-plugin'].includes(path)
      || (path === 'task-send' && !data.files?.length && slashOf(`${data.text ?? ''}`))) {
      const there = await farTask(data.ref);
      if (there) return onward(res, there, 'POST', path, {}, data);
    }
    const asker = path === 'chat-answer' && typeof data.id === 'string' ? far?.askedBy?.(data.id) : null;
    if (asker) {
      // Its question was news for its channel here too: that is taken back.
      if (await onward(res, { ref: asker }, 'POST', path, {}, data) === 200 && !features) await run(['answered', asker]).catch((err) => log(err.message));
      return undefined;
    }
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
      if (path === 'task-start') data.brief = withFiles(data.brief, files); else data.text = withFiles(data.text, files);
    }
    // Held for the turn's end: only the host that runs a task can, so one on another computer is asked there.
    if (path === 'task-send' && data.later === true && !commandOf(data.text)) {
      const there = await farTask(data.ref);
      const { files: _, ...rest } = data;
      if (there) return onward(res, there, 'POST', path, {}, rest);
    }
    if (path === 'chat-model' || path === 'task-model') {
      // The model, for this session only.
      const s = await sessionOf(path === 'task-model' ? { ref: data.ref } : { channel: data.channel });
      if (s.how !== 'full') return send(res, 422, { error: s.why ?? 'The model can’t be switched from here.' });
      const models = s.cwd ? modelList(await Promise.resolve(whatIn(s.cwd)).catch(() => null)) : [];
      // The picker sends the model's value; a name is taken too.
      const m = models.find((x) => x.value === data.model) ?? models.find((x) => x.name === data.model);
      if (!m) return send(res, 422, { error: 'That isn’t a model this session offers.' });
      let id = s.task ? s.task.session_id : s.channel.chat?.session_id ?? null;
      // A chat the host doesn’t run yet is started on it first.
      if (!s.task && !s.hosted && host && ownHost) {
        const made = await hostChat(s);
        if (made.error) return send(res, 422, { error: made.error });
        id = made.id;
      } else if (!s.hosted) return send(res, 422, { error: 'The model can’t be switched from here.' });
      try { await host.model(id, m.value); } catch (err) { return send(res, 502, { error: err.message }); }
      return send(res, 200, { ok: true });
    }
    if (path === 'session-set') {
      // The permission mode or the effort of a session the host runs.
      const s = await sessionOf(data.ref ? { ref: data.ref } : { channel: data.channel });
      let id = s.task ? s.task.session_id : s.channel.chat?.session_id;
      if (host && ownHost && !s.hosted && !s.task && !id) {
        const made = await hostChat(s);
        if (made.error) return send(res, 422, { error: made.error });
        id = made.id;
      } else if (!host || !s.hosted) return send(res, 422, { error: s.why ?? 'This one doesn’t run on this computer’s session host, so it can’t be changed from here.' });
      try {
        if (data.mode !== undefined) await host.mode(id, `${data.mode}`);
        else await host.effort(id, data.effort ?? null);
      } catch (err) {
        return send(res, 422, { error: /no such call/.test(err.message) ? 'The session host is still the old version. It takes the new one once every session is idle: try again then.' : err.message });
      }
      lookList();
      return send(res, 200, { ok: true });
    }
    if (path === 'chat-send' || path === 'chat-stop' || path === 'chat-open') {
      const channel = need(data.channel, NAME, 'a channel');
      const text = path === 'chat-send' ? words(data.text) : null;
      // A slash command: checked against what the chat has before it is sent.
      const sl = text && !data.files?.length ? slashOf(text) : null;
      if (sl) { const ok = await slashCheck(await sessionOf({ channel }), sl); if (ok.error) return send(res, 422, { error: ok.error }); }
      const own = await byHost(path, channel, data, sl);
      return send(res, own.code, own.body);
    }
    if (path === 'task-send' || path === 'task-stop') {
      // A task the session host runs.
      const s = host ? await sessionOf({ ref: need(data.ref, REF, 'a task') }).catch(() => null) : null;
      if (s?.hosted) {
        if (path === 'task-stop') {
          try { await host.interrupt(s.task.session_id); } catch (err) { return send(res, 502, { error: err.message }); }
          lookList({ all: true });
          return send(res, 200, { ok: true });
        }
        const typed = `${data.text ?? ''}`.trim();
        const command = commandOf(typed);
        const give = giveTask(s.ref, ['--as-typed', ...(data.later === true && !command ? ['--later'] : [])]);
        // A shell command is run here, seen as it goes, and the task handed what it printed when it ends.
        if (command) {
          if (!s.cwd) return send(res, 422, { error: 'The task’s folder isn’t there, so the command wasn’t run.' });
          return send(res, 200, { ok: true, shell: shells.start({ key: `task:${data.ref}`, command, start: runsIn(s.cwd), give }) });
        }
        // A slash command goes as it was typed.
        const sl = data.files?.length ? null : slashOf(typed);
        if (sl) {
          const ok = await slashCheck(s, sl);
          if (ok.error) return send(res, 422, { error: ok.error });
          try { await give(typed); } catch (err) { return send(res, 422, { error: err.message }); }
          return send(res, 200, { ok: true });
        }
      }
    }
    if (path === 'task-send' && !hostedTaskRef(data.ref) && commandOf(data.text)) {
      // Run in the folder the task works in, on the computer it works on, seen as it goes; the task is handed the
      // command and what it printed when it ends.
      const ref = need(data.ref, REF, 'a task');
      const command = commandOf(words(data.text));
      const away = await awayOf(ref.split('/').pop());
      let start = null;
      if (away) {
        if (!far.can('task-shell') && !far.can('task-shell-live')) return send(res, 422, { error: 'A shell command can\'t run for a task on another computer here.' });
        start = (c, on) => far.startShell(away.ref, c, on);
      } else {
        const cwd = (await conv(ref.split('/').pop())).th?.facts().cwd ?? null;
        if (cwd && existsSync(cwd)) start = runsIn(cwd);
      }
      // A far task the host there runs gets it as typed, as one here does, so it shows as a command.
      const typed = away && far.hostOf?.(away.ref)?.state ? ['--as-typed'] : [];
      if (start) return send(res, 200, { ok: true, shell: shells.start({ key: `task:${ref}`, command, start, give: giveTask(ref, typed) }) });
      return send(res, 422, { error: 'A shell command can only run in a task that works on this computer.' });
    }
    if (path === 'task-send' && !hostedTaskRef(data.ref) && !data.files?.length && slashOf(`${data.text ?? ''}`)) {
      // A slash command for a task the host doesn't run: one of its skills, as words.
      const sl = slashOf(data.text);
      const s = await sessionOf({ ref: data.ref });
      const ok = await slashCheck(s, sl);
      if (ok.error) return send(res, 422, { error: ok.error });
      const r = await run(['send', s.ref, '--by', 'user', '-'], { input: `${words(data.text)}\n\n${AS_SKILL}` });
      return r.code === 0 ? send(res, 200, { ok: true }) : send(res, 422, { error: oneLine(r.err || r.out || 'The task didn\'t take it.', 300) });
    }
    if (path === 'task-stop') return send(res, 422, { error: 'That task can’t be stopped from here: the session host doesn’t run it.' });
    if (path === 'chat-answer') {
      const own = await answerHosted(data);
      if (own) return send(res, own.code, own.body);
      if (!promptDir) return send(res, 404, { error: 'Not something this page can do.' });
      const record = P.pendingPrompts(promptDir).find((p) => p.id === data.id && SESSION.test(p.session_id));
      if (!record) return send(res, 409, { error: 'That was already answered.' });
      if (data.decision === 'always' || data.mode) return send(res, 422, { error: 'This session’s terminal only takes yes or no from here.' });
      const answer = chatAnswer(record, data);
      let result;
      try { result = await P.deliverAnswer(promptDir, record, answer); } catch (err) { return send(res, 422, { error: oneLine(err.message, 300) }); }
      lookList({ all: true });
      return result === 'applied' || result === 'answered_elsewhere' ? send(res, 200, { ok: true }) : send(res, 422, { error: 'The chat didn\'t take the answer. Try again.' });
    }
    if (path === 'claude-permission' || path === 'claude-memory' || path === 'claude-plugin') {
      const s = await configFor({ channel: data.channel, ref: data.ref });
      if (s.error) return send(res, 422, { error: s.error });
      try {
        if (path === 'claude-permission') changePermission(s.cwd, home, { scope: data.scope, list: data.list, value: data.value, remove: Boolean(data.remove) });
        else if (path === 'claude-memory') writeMemory(s.cwd, home, { path: `${data.file ?? ''}`, text: data.text, was: data.was });
        else if (data.install) {
          // Only what a marketplace already added offers, and never with -y: one that installs by running a command
          // of its own is refused by Claude Code here, and has to be looked at in a terminal.
          const listed = await sh('claude plugin list --available --json', s.cwd, { max: PLUGINS_MAX });
          const plugin = (JSON.parse(listed.out).available ?? []).find((p) => p?.pluginId === data.id);
          if (!plugin || !/^[\w.-]+@[\w.-]+$/.test(plugin.pluginId)) return send(res, 422, { error: 'No marketplace added here offers that plugin.' });
          const r = await sh(`claude plugin install '${plugin.pluginId}' --scope user --json`, s.cwd);
          if (r.code !== 0) return send(res, 422, { error: /shownCommand/.test(r.out) ? 'This one installs by running a command of its own, which has to be read and approved in a terminal: claude plugin install.' : oneLine(r.err || r.out || 'That didn’t install.', 300) });
        }
        else {
          const known = await sh('claude plugin list --json', s.cwd);
          const plugin = pluginList(JSON.parse(known.out)).find((p) => p.id === data.id);
          if (!plugin || !/^[\w.-]+(@[\w.-]+)?$/.test(plugin.id)) return send(res, 422, { error: 'That plugin isn’t installed.' });
          const r = await sh(`claude plugin ${data.on ? 'enable' : 'disable'} '${plugin.id}'`, s.cwd);
          if (r.code !== 0) return send(res, 422, { error: oneLine(r.err || r.out || 'That didn’t work.', 300) });
        }
      } catch (err) {
        if (!(err instanceof ConfigError)) throw err;
        return send(res, 422, { error: err.message });
      }
      return send(res, 200, { ok: true });
    }
    const action = ACTIONS[path];
    if (!action) return send(res, 404, { error: 'Not something this page can do.' });
    const { args, input } = action(data);
    const r = await run(args, { input });
    lookList({ all: true });
    // A start that worked and still had something to say (an older channels on another computer) is passed on.
    return r.code === 0 ? send(res, 200, { ok: true, said: r.out.trim(), ...(path === 'task-start' && r.err?.trim() ? { note: oneLine(r.err, 300) } : {}) }) : send(res, 422, { error: oneLine(r.err || r.out || 'That didn\'t work.', 400) });
  }

  // The app's own files. Each is known by a mark of what it holds: the page names them by it, so a browser keeps
  // them for good and a reload asks for none of them again; a changed file has a new mark, and so a new address.
  const assets = new Map(); // path → { mtimeMs, size, body, mark, br, gz }
  const asset = (path) => {
    let st;
    try { st = statSync(path); } catch { return null; }
    if (!st.isFile()) return null;
    const had = assets.get(path);
    if (had && had.mtimeMs === st.mtimeMs && had.size === st.size) return had;
    const body = readFileSync(path);
    const a = { mtimeMs: st.mtimeMs, size: st.size, body, mark: createHash('sha1').update(body).digest('base64url').slice(0, 12), br: null, gz: null };
    assets.set(path, a);
    return a;
  };
  const TEXT = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest']);
  function file(req, res, url) {
    const rel = normalize(url.pathname).replace(/^\/+/, '');
    const path = join(root, rel);
    const a = path.startsWith(root) && extname(rel) ? asset(path) : null;
    if (!a) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    const etag = `"${a.mark}"`;
    const head = { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream', 'x-content-type-options': 'nosniff', etag, 'cache-control': url.searchParams.get('v') === a.mark ? 'public, max-age=31536000, immutable' : 'no-cache' };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, head); return res.end(); }
    let body = a.body;
    if (TEXT.has(extname(path)) && a.size > 1024) {
      const takes = `${req.headers['accept-encoding'] ?? ''}`;
      head.vary = 'accept-encoding';
      if (/\bbr\b/.test(takes)) { body = a.br ??= brotliCompressSync(a.body, { params: { [zlib.BROTLI_PARAM_QUALITY]: 9 } }); head['content-encoding'] = 'br'; }
      else if (/\bgzip\b/.test(takes)) { body = a.gz ??= gzipSync(a.body, { level: 9 }); head['content-encoding'] = 'gzip'; }
    }
    res.writeHead(200, head);
    return res.end(body);
  }
  // index.html with every file it loads named by its mark, the scripts that app.js loads in turn named too (an
  // import map sends each to its marked address, and each is fetched at once, not when app.js asks).
  let shellHtml = { sig: '', html: '' };
  function shell() {
    // The service worker is registered at its own address, never loaded by the page.
    const names = readdirSync(root).filter((n) => /\.(js|css)$/.test(n) && n !== 'sw.js').sort();
    const marks = Object.fromEntries(names.map((n) => [n, asset(join(root, n))?.mark]).filter(([, m]) => m));
    const page = asset(join(root, 'index.html'));
    const sig = `${page?.mark}:${JSON.stringify(marks)}`;
    if (sig === shellHtml.sig) return shellHtml.html;
    const marked = (n) => `/${n}?v=${marks[n]}`;
    const others = Object.keys(marks).filter((n) => n.endsWith('.js') && n !== 'app.js');
    const html = `${page.body}`
      .replace(/(href|src)="\/([\w.-]+\.(?:js|css))"/g, (all, attr, n) => (marks[n] ? `${attr}="${marked(n)}"` : all))
      .replace('<script type="module"', `<script type="importmap">${JSON.stringify({ imports: Object.fromEntries(others.map((n) => [`/${n}`, marked(n)])) })}</script>\n${others.map((n) => `<link rel="modulepreload" href="${marked(n)}">`).join('\n')}\n<script type="module"`);
    shellHtml = { sig, html };
    return html;
  }
  // What a page opens with, inside the page itself: the list, and the conversations its address shows (the
  // channel's chat, the task beside it), each as far as it is ready within a moment. The page draws them at once
  // and asks for nothing first; the stream of events then brings whatever differs.
  const within = (p, ms) => Promise.race([p, new Promise((done) => { setTimeout(() => done(null), ms).unref?.(); })]).catch(() => null);
  async function boot(url) {
    const text = listText && Date.now() - listAt < WEB.staleMs ? listText : await within(fresh(), WEB.bootMs);
    if (!text) return null;
    const data = JSON.parse(text);
    const all = data.channels ?? [];
    const m = /^\/c\/([^/]+)\/?$/.exec(url.pathname);
    let name = null;
    try { name = m ? decodeURIComponent(m[1]) : null; } catch { /* not a name */ }
    const everything = all.find((c) => c.everything && !c.archived_at);
    const channel = url.pathname === '/pages' ? null : url.pathname === '/everything' ? everything : name ? all.find((c) => c.name === name) : everything ?? all.find((c) => !c.archived_at);
    const ref = url.pathname === '/pages' ? null : url.searchParams.get('task');
    const task = ref ? all.flatMap((c) => c.tasks ?? []).find((t) => (t.id ?? `${t.machine}/${t.session_id}`) === ref) : null;
    const local = (t) => t.machine === data.machine || Boolean(far?.reads && t.machine !== 'cloud');
    const want = [[channel?.chat?.session_id, url.searchParams.get('m')], [task && local(task) ? task.session_id : null, null]].filter(([sid]) => sid && SESSION.test(sid));
    const got = await Promise.all(want.map(([sid, from]) => within(conv(sid).then((cv) => wire(cv, { from })), WEB.bootMs)));
    return `{"hash":${JSON.stringify(listHash)},"at":${listAt},"state":${text},"threads":${JSON.stringify(got.filter(Boolean))}}`;
  }
  async function page(res, url) {
    const data = await boot(url).catch((err) => { log(`boot: ${err.message}`); return null; });
    // The page carries the id of the code it was drawn from, so it can tell when the server has newer. And "<"
    // never appears as itself in what is put inside the page.
    const html = shell().replace('<head>', () => (pageNow ? `<head>\n<meta name="channels-page" content="${pageNow}">` : '<head>')).replace('</head>', () => `${data ? `<script id="boot" type="application/json">${data.replace(/</g, '\\u003c')}</script>\n` : ''}</head>`);
    return send(res, 200, html, 'text/html; charset=utf-8');
  }

  const codeTimer = running && code ? setInterval(lookCode, WEB.codeMs) : null;
  codeTimer?.unref();
  const waitTimer = setInterval(() => { if (waits.size) waits.tick(); }, WAIT.everyMs);
  waitTimer.unref?.();
  const app = createServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') { writing += 1; res.once('close', () => { writing -= 1; if (moved && !writing) setImmediate(lookCode); }); }
    try {
      const url = new URL(req.url, `http://127.0.0.1:${port}`);
      const framed = url.pathname.startsWith('/artifact/');
      if (!allowed(req, port, { framed, origins })) return send(res, 403, { error: 'This page only answers this computer.' });
      if (framed) return artifact(req, res, url);
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (req.method !== 'GET') return send(res, 405, 'No', 'text/plain');
      timers();
      // Every address without an extension is the app.
      return extname(url.pathname) ? file(req, res, url) : await page(res, url);
    } catch (err) {
      log(`${req.method} ${req.url}: ${err.message}`);
      if (!res.headersSent) send(res, 400, { error: err.message }); else res.end();
      return undefined;
    }
  });
  app.on('listening', () => { if (warm) { timers(); warmUp(); } });
  app.once('close', () => { closed = true; shells.close(); stopWatch?.(); clearTimeout(listSoon); clearInterval(codeTimer); clearInterval(waitTimer); clearInterval(listTimer); clearInterval(threadTimer); clearInterval(releaseTimer); catalog.flush(); talking?.close(); });
  app.lookCode = lookCode; // one look, as the timer takes (tests)
  // One request answered without listening, for another computer's page (`worker serve`): { code, type, body }.
  app.answer = async ({ method = 'GET', path, query = {}, data = null }) => {
    const url = new URL(`http://127.0.0.1/api/${path}?${new URLSearchParams(query)}`);
    const req = Object.assign(Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []), { method, headers: {} });
    const out = { code: 500, type: 'application/json', body: Buffer.alloc(0) };
    // A stream, as a response is: a file is piped into it.
    const parts = [];
    const res = new Writable({ write: (part, _, done) => { parts.push(part); done(); } });
    res.writeHead = (code, headers) => { out.code = code; out.type = headers['content-type']; res.headersSent = true; };
    try {
      // The list and the host as they are now: the one kept may be from long ago.
      listAt = 0;
      await fresh();
      await api(req, res, url);
    } catch (err) {
      log(`${method} ${path}: ${err.message}`);
      if (!res.headersSent) send(res, 400, { error: err.message });
    }
    await finished(res).catch(() => {});
    out.body = Buffer.concat(parts);
    return out;
  };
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
// `installed()` reads the version installed now (the store's build record), as `version` was when it started.
export async function web({ dir = null, run, home, port = WEB.port, open = false, opener = null, origins = [], far = null, features = null, promptDir = dir, listen = '127.0.0.1', again = false, version = null, installed = null, ask = null, chatCwd = null, dictation = null }) {
  const running = { version: cloneVersion(CODE) ?? version, ...codeOf() };
  // The code on disk with the version it is: the clone is asked (git) only when the code changed.
  let seen = { key: `${running.server}:${running.page}`, version: running.version };
  const onDisk = () => {
    const now = codeOf();
    const key = `${now.server}:${now.page}`;
    if (key !== seen.key) seen = { key, version: cloneVersion(CODE) };
    let v = null;
    try { v = installed?.() ?? null; } catch { /* being written */ }
    return { ...now, version: v ?? seen.version ?? null };
  };
  let restart = null;
  const asked = new Promise((done) => { restart = () => done(RESTART); });
  const app = createApp({ dir, run, home, port, origins, far, features, promptDir, ask, chatCwd, dictation, warm: true, host: (!features || features.includes('session-host')) && dir ? hostClient(dir) : null, log: (m) => console.error(m), running, code: onDisk, hostCode: dir && (!features || features.includes('session-host')) ? hostCode : null, restart, selfUpdate: !features && Boolean(dir), keepUpdating: Boolean(process.env.CHANNELS_WEB_SERVICE) });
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
