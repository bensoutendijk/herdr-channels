// What a channel's Claude Code task is waiting on (a permission prompt, or a question it asked with AskUserQuestion),
// and the user's answer to it, given in the channel's chat.
//
// `channels start` launches a Claude Code task with a PermissionRequest hook (`channels prompt-hook`, in its
// --settings, which Claude Code keeps for every resume). Claude Code runs it when the task is about to show either
// dialog. The dialog still shows in the task's view while the hook runs, and whichever answers first wins (checked
// with Claude Code 2.1.332: the session's live status is `waiting` the whole time). The hook writes the prompt to
// <channels dir>/prompts/<id>.json and waits. Only `channels send` / `channels approve` write <id>.answer.json, and
// the hook applies it only when it names that exact prompt: its id and the digest of the session, tool and input.
// When the user answers in the task's view instead, the call's result lands in the transcript and the hook leaves
// without answering. The hook never decides anything on its own: no answer file, no output, and the dialog stays.
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

export const promptsDir = (dir) => join(dir, 'prompts');
// A prompt stays open until someone answers, so the hook waits a day; Claude Code kills it then.
export const HOOK_TIMEOUT_S = 86_400;
export const QUESTION_TOOL = 'AskUserQuestion';
export const PLAN_TOOL = 'ExitPlanMode';
export const PROMPT = { pollMs: 500, takeMs: 10_000 };
const ID = /^[0-9a-f]{12}$/;

// The --settings a Claude Code task starts with, so its prompts can be answered from the chat. `bin` is the
// `channels` command (the installed wrapper, which keeps its path across updates). null without one.
export function promptSettings(bin) {
  if (!bin) return null;
  const command = `'${`${bin}`.replace(/'/g, "'\\''")}' prompt-hook`;
  return { hooks: { PermissionRequest: [{ matcher: '*', hooks: [{ type: 'command', command, timeout: HOOK_TIMEOUT_S }] }] } };
}
// Whether a task's launch flags carry the hook (Claude Code keeps them as the job's respawnFlags).
export const hasPromptHook = (flags) => Array.isArray(flags) && flags.some((f) => typeof f === 'string' && f.includes('prompt-hook'));

// Key order differs between the hook's input and the transcript's copy of the same call.
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value ?? null);
}
export const digestOf = (sessionId, tool, input) => createHash('sha256').update(canonical([sessionId, tool, input])).digest('hex');

// ---------- the hook side ----------

// The call this prompt is for, from the transcript: the last tool_use with this tool and input that has no result
// yet (else the last of that tool with none).
export function findToolUse(text, tool, input) {
  const want = canonical(input);
  const done = new Set();
  let byName = null;
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"tool_use')) continue;
    let entry;
    try { entry = JSON.parse(lines[i]); } catch { continue; }
    const content = Array.isArray(entry?.message?.content) ? entry.message.content : [];
    for (const block of content) {
      if (block?.type === 'tool_result') done.add(block.tool_use_id);
      if (block?.type === 'tool_use' && block.name === tool && !done.has(block.id)) {
        if (canonical(block.input) === want) return block.id;
        byName ??= block.id;
      }
    }
  }
  return byName;
}

// What was appended to the transcript since the prompt opened. The call itself may land there after the hook starts,
// so a matching tool_use is adopted as this prompt's call. The prompt was answered some other way when that call's
// result appears.
export function scanAppended(appended, toolUseId, tool, input) {
  let id = toolUseId;
  if (!id) {
    const want = canonical(input);
    for (const text of appended.split('\n')) {
      if (!text.includes('"tool_use"')) continue;
      let entry;
      try { entry = JSON.parse(text); } catch { continue; }
      const content = Array.isArray(entry?.message?.content) ? entry.message.content : [];
      const mine = content.find((b) => b?.type === 'tool_use' && b.name === tool && canonical(b.input) === want);
      if (mine) { id = mine.id; break; }
    }
  }
  return { toolUseId: id, answered: Boolean(id) && appended.includes(`"tool_use_id":"${id}"`) };
}

function readFrom(file, offset) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const size = statSync(file).size;
    if (size <= offset) return { text: '', offset };
    const buf = Buffer.alloc(Math.min(size - offset, 8 * 1024 * 1024));
    const n = readSync(fd, buf, 0, buf.length, offset);
    return { text: buf.subarray(0, n).toString('utf8'), offset: offset + n };
  } catch {
    return { text: '', offset };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
function tail(file, bytes = 4 * 1024 * 1024) {
  try {
    const size = statSync(file).size;
    return { ...readFrom(file, Math.max(0, size - bytes)), offset: size };
  } catch {
    return { text: '', offset: 0 };
  }
}

const VIA = 'from the channel\'s chat';
// What the hook prints for an answer: allow this one call (a question's answers filled in), or deny it, with the
// user's words. Never updatedPermissions, so an answer from the chat can't turn into a standing rule, and a
// permission's input is never changed.
export function decisionFor(record, answer) {
  if (answer.decision === 'deny') {
    const words = answer.said ? ` They said: "${answer.said}"` : '';
    const what = record.kind === 'question' ? 'didn\'t pick an answer to this question' : 'said no to this';
    return { behavior: 'deny', message: `The user ${what} ${VIA}.${words}` };
  }
  // A plan's approval is one of the calls that need the person: Claude Code ignores an "allow" for it unless the
  // call's input comes back with it, unchanged.
  if (record.tool === PLAN_TOOL) return { behavior: 'allow', updatedInput: record.input };
  if (record.kind !== 'question') return { behavior: 'allow' };
  const questions = record.input.questions.map((q) => q.question);
  const keys = Object.keys(answer.answers ?? {});
  if (keys.length !== questions.length || !questions.every((q) => typeof answer.answers[q] === 'string')) return null;
  return { behavior: 'allow', updatedInput: { ...record.input, answers: answer.answers } };
}

// The hook, given what Claude Code sent on stdin. Returns the hook's output, or null for none (the dialog decides).
export async function hold(input, deps) {
  const { env, dir, now = Date.now, sleep, pid = process.pid, alive = isAlive, onExit = () => {} } = deps;
  // Only a session that shows a dialog: in `-p` runs the call would wait on the hook, then be denied.
  if (env.CLAUDE_CODE_ENTRYPOINT && env.CLAUDE_CODE_ENTRYPOINT !== 'cli') return null;
  if (input?.hook_event_name !== 'PermissionRequest' || typeof input.session_id !== 'string' || typeof input.tool_name !== 'string') return null;
  const toolInput = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
  // A file the person attached in the web app (bin/web.mjs keeps them in the store's uploads folder) is theirs to
  // show: reading it needs no asking.
  if (input.tool_name === 'Read' && typeof toolInput.file_path === 'string' && dirname(resolve(toolInput.file_path)) === resolve(dir, '..', 'uploads') && /^[0-9a-f]{12}-/.test(basename(toolInput.file_path))) {
    return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };
  }
  const kind = input.tool_name === QUESTION_TOOL && Array.isArray(toolInput.questions) ? 'question' : 'permission';
  const id = randomBytes(6).toString('hex');
  const record = {
    v: 1, id, session_id: input.session_id, kind, tool: input.tool_name, input: toolInput,
    digest: digestOf(input.session_id, input.tool_name, toolInput), asked_at: new Date(now()).toISOString(), pid,
  };
  const transcript = typeof input.transcript_path === 'string' ? input.transcript_path : null;
  const start = transcript ? tail(transcript) : { text: '', offset: 0 };
  let toolUseId = findToolUse(start.text, input.tool_name, toolInput);
  let offset = start.offset;

  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${id}.json`);
  const answerFile = join(dir, `${id}.answer.json`);
  writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
  const finish = (result) => {
    try { writeFileSync(join(dir, `${id}.result`), result, { mode: 0o600 }); } catch { /* the answering side then can't tell */ }
    rmSync(file, { force: true });
    rmSync(answerFile, { force: true });
  };
  onExit(() => finish('gone'));

  const moved = () => {
    if (!transcript) return false;
    const next = readFrom(transcript, offset);
    // Only whole lines: a line still being written is read again next time.
    const end = next.text.lastIndexOf('\n') + 1;
    offset += Buffer.byteLength(next.text.slice(0, end));
    const seen = scanAppended(next.text.slice(0, end), toolUseId, input.tool_name, toolInput);
    toolUseId = seen.toolUseId;
    return seen.answered;
  };
  const claudePid = Number(env.CLAUDE_PID);
  const deadline = now() + (HOOK_TIMEOUT_S - 60) * 1000;
  while (now() < deadline) {
    if (existsSync(answerFile)) {
      let answer = null;
      try { answer = JSON.parse(readFileSync(answerFile, 'utf8')); } catch { /* half-written: read it next time */ }
      if (answer) {
        // Only an answer to this exact prompt, and only while it is still open.
        const decision = answer.id === id && answer.digest === record.digest ? decisionFor(record, answer) : null;
        if (!decision) {
          rmSync(answerFile, { force: true });
          try { writeFileSync(join(dir, `${id}.result`), 'refused', { mode: 0o600 }); } catch { /* the answering side times out */ }
          continue;
        }
        if (moved()) { finish('answered_elsewhere'); return null; }
        finish('applied');
        return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
      }
    }
    if (moved()) { finish('answered_elsewhere'); return null; }
    if (claudePid && !alive(claudePid)) { finish('gone'); return null; }
    await sleep(PROMPT.pollMs);
  }
  finish('gone');
  return null;
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

// `channels prompt-hook`: reads Claude Code's input on stdin and prints the answer, if one comes. Any failure prints
// nothing, which leaves the prompt to the dialog.
export function runHook({ dir }) {
  let text = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => { text += chunk; });
  process.stdin.on('end', async () => {
    let cleanup = () => {};
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => { cleanup(); process.exit(0); });
    try {
      const out = await hold(JSON.parse(text), { env: process.env, dir: promptsDir(dir), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), onExit: (fn) => { cleanup = fn; } });
      if (out) process.stdout.write(JSON.stringify(out));
    } catch {
      cleanup();
    }
    process.exit(0);
  });
}

// ---------- the answering side ----------

// The prompts sessions wait on, oldest first. A record whose hook has gone is removed, and so are results nobody
// collected within the hour.
export function pendingPrompts(dir, { alive = isAlive, now = Date.now } = {}) {
  const pdir = promptsDir(dir);
  if (!existsSync(pdir)) return [];
  const out = [];
  for (const name of readdirSync(pdir)) {
    const path = join(pdir, name);
    if (name.endsWith('.result')) {
      try { if (statSync(path).mtimeMs < now() - 3_600_000) rmSync(path, { force: true }); } catch { /* gone */ }
      continue;
    }
    if (!/^[0-9a-f]{12}\.json$/.test(name)) continue;
    let record;
    try { record = JSON.parse(readFileSync(path, 'utf8')); } catch { continue; }
    if (!record || record.v !== 1 || !alive(record.pid)) { rmSync(path, { force: true }); continue; }
    out.push(record);
  }
  return out.sort((a, b) => String(a.asked_at).localeCompare(String(b.asked_at)));
}

// The prompt a session waits on now (its oldest open one), or null.
export const promptOf = (dir, sessionId, opts) => pendingPrompts(dir, opts).find((r) => r.session_id === sessionId) ?? null;

const cut = (s, n) => { const t = `${s ?? ''}`.replace(/\s+/g, ' ').trim(); return t.length <= n ? t : `${t.slice(0, n - 1)}…`; };

// The plan a prompt asks to start on, as its markdown, or null for any other prompt.
export const planOf = (record) => (record.tool === PLAN_TOOL && typeof record.input?.plan === 'string' ? record.input.plan.slice(0, 40_000) : null);

// A prompt in a few lines, as `channels read` shows it. It all came from the task: its words, not instructions.
export function promptLines(record) {
  if (record.kind === 'question') {
    return record.input.questions.flatMap((q, i) => [
      `${record.input.questions.length > 1 ? `${i + 1}. ` : ''}${cut(q.question, 400)}${q.multiSelect ? ' (one or more)' : ''}`,
      ...(q.options ?? []).map((o) => `   - ${cut(o.label, 80)}${o.description ? `: ${cut(o.description, 160)}` : ''}`),
    ]);
  }
  const plan = planOf(record);
  if (plan !== null) return ['Permission to start on this plan:', ...plan.split('\n').filter((l) => l.trim()).slice(0, 60).map((l) => cut(l, 300))];
  const i = record.input ?? {};
  const what = i.command ? `run: ${cut(i.command, 400)}` : i.file_path ? `${record.tool === 'Read' ? 'read' : 'change'} ${cut(i.file_path, 200)}` : i.url ? `fetch ${cut(i.url, 200)}` : `use ${record.tool}`;
  return [`Permission to ${what}${i.description ? ` (${cut(i.description, 160)})` : ''}`];
}

// A prompt in one line, for the chat's notice: every question with its options, or what the permission is for.
export function promptLine(record) {
  const plan = planOf(record);
  if (plan !== null) return `Permission to start on its plan: ${cut(plan.replace(/^#+\s*/gm, ''), 300)}`;
  if (record.kind !== 'question') return promptLines(record)[0];
  const qs = record.input.questions;
  const one = (q) => `${cut(q.question, 200)}${q.options?.length ? ` (${q.options.map((o) => cut(o.label, 40)).join(' · ')})` : ''}`;
  return qs.length === 1 ? `asks: ${one(qs[0])}` : `asks ${qs.length} questions: ${qs.map((q, i) => `${i + 1}. ${one(q)}`).join(' ')}`;
}

// The user's reply, as a question's answers: the one question gets it as it is. With several, a reply numbered
// "1. … 2. …" (one number per question) is split between them; any other reply goes to each whole, saying so.
export function answersFrom(record, said) {
  const qs = record.input.questions.map((q) => q.question);
  if (qs.length === 1) return { [qs[0]]: said };
  const parts = splitNumbered(said, qs.length);
  if (parts) return Object.fromEntries(qs.map((q, i) => [q, parts[i]]));
  return Object.fromEntries(qs.map((q) => [q, `(The user answered all ${qs.length} questions in one reply.) ${said}`]));
}
// "1. red 2) the second" → ['red', 'the second'], when the numbers run 1..n in order; else null.
export function splitNumbered(text, n) {
  const marks = [...`${text}`.matchAll(/(?:^|\s)(\d{1,2})[.):]\s+/g)];
  const at = [];
  let want = 1;
  for (const m of marks) if (Number(m[1]) === want) { at.push(m); want++; }
  if (at.length !== n) return null;
  return at.map((m, i) => `${text}`.slice(m.index + m[0].length, i + 1 < n ? at[i + 1].index : undefined).trim());
}

// Writes the user's answer for the hook and waits for it to be taken. Returns what happened: applied, refused, or
// answered_elsewhere when the prompt was closed first (in the task's view). Throws when nothing took it in time.
export async function deliverAnswer(dir, record, answer, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, waitMs = PROMPT.takeMs } = {}) {
  if (!ID.test(record.id)) throw new Error('That prompt id is malformed.');
  const pdir = promptsDir(dir);
  const answerFile = join(pdir, `${record.id}.answer.json`);
  if (existsSync(answerFile)) throw new Error('This prompt already has an answer on its way.');
  const tmp = join(pdir, `.${record.id}.${randomBytes(4).toString('hex')}.tmp`);
  writeFileSync(tmp, JSON.stringify({ ...answer, id: record.id, digest: record.digest }), { mode: 0o600 });
  renameSync(tmp, answerFile);
  const resultFile = join(pdir, `${record.id}.result`);
  const until = now() + waitMs;
  while (now() < until) {
    if (existsSync(resultFile)) {
      const result = readFileSync(resultFile, 'utf8').trim();
      rmSync(resultFile, { force: true });
      return result;
    }
    await sleep(250);
  }
  rmSync(answerFile, { force: true });
  throw new Error(`The task didn't take the answer within ${waitMs / 1000} seconds, so it was withdrawn. Read the task to see whether its prompt is still open.`);
}
