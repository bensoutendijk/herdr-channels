// The session host's core: the sessions it runs, each one's messages and what it waits on, and what brings them back
// after the host is killed (docs/programmatic-sessions-research.md, "Nothing lost"). It knows nothing about channels:
// a client gives each session a `spec` (folder, program, prompt, settings) and the host runs it. The service around
// it is bin/host/main.mjs, its API bin/host/server.mjs.
//
// One owner: the host is the only thing that opens its sessions, and it opens none that another process holds.
//
// Nothing lost: every message is in the journal before the client is told yes, and leaves it only when the session
// has taken it. A host that starts again ends what the old one left, resumes each session that had something under
// way, tells it what happened, and sends again what its transcript doesn't have.
//
// Whose words: a message from the person goes at once, mid-turn too (it steers the turn), unless they asked for it
// to wait for the turn's end (`later`). Anything else (a task's
// notice, a routine) waits until the session is idle, because mid-turn the session reads any message as the person's.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, sep } from 'node:path';
import { cleanEnv, findTranscript, readLive } from '../harness/claude.mjs';
import { alive, killLeft } from './procs.mjs';
import { createRunner } from './runner.mjs';
import { readJournal, writeJournal } from './store.mjs';

// The permission modes the person can switch to, and the effort levels.
export const MODES = ['default', 'acceptEdits', 'plan', 'auto'];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

export const HOST = { retries: 3, againMs: 2000, heldMs: 5000, heldForMs: 3_600_000, backgroundMs: 4000, protocol: 4 };

// What a session that was cut off is told. The words are the host's, never the person's.
export const RESUMED = '[from channels, not the user] This session was restarted while a turn was running. Nobody has sent anything new. Check what was already done before repeating any step, then finish the work.';
export const lostWords = (background) => `[from channels, not the user] This session was restarted. These background jobs were still running and are gone, with no result: ${background.map((b) => b.description || b.id).join('; ')}. Check what they did, and start again what the work still needs.`;

export class HostError extends Error {}

// The checkout a folder inside an isolation worktree belongs to (the folder itself when it is in none). Claude Code
// refuses to resume from inside a worktree it can't vouch for; resumed from the checkout, it goes back in by itself.
export const checkoutOf = (dir) => {
  const at = dir.indexOf(`${sep}.claude${sep}worktrees${sep}`);
  return at > 0 ? dir.slice(0, at) : dir;
};

// An SDK error in the words worth showing: without its wrapping, and said once.
const plain = (error) => `${error ?? ''}`.replace(/^Claude Code returned an error result: /, '').split(/ (?=Error: )/)[0].replace(/^Error: /, '').trim().replace(/[^.!?]$/, '$&.');
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Who a message is from. 'person': the owner's own words, and the only kind that counts as theirs. 'chat': the
// channel's chat, another session: handed over at once like the person's, mid-turn too, but never as their words
// (protocol 4). 'other': channels' own notices, given once the session is idle. 'host': the host's own.
const FROM = new Set(['person', 'chat', 'other', 'host']);
// Sent to the session by someone, not noted by channels: it goes at once, and is a new try at a session given up.
export const direct = (from) => from === 'person' || from === 'chat';
const COMMAND = /^\/[A-Za-z0-9_][\w:.-]*(\s|$)/;

export function createHost({ dir, home, env = () => process.env, query, log = () => {}, runner = createRunner, againMs = HOST.againMs, backgroundMs = HOST.backgroundMs, heldMs = HOST.heldMs, heldForMs = HOST.heldForMs, live = readLive, kill = killLeft }) {
  const journal = readJournal(dir);
  const run = new Map(); // id → what isn't journalled: the runner, what was pushed to it, whether its spec moved on
  const listeners = new Set();
  const timers = new Set();
  let draining = false;
  let stopped = false;

  const save = () => writeJournal(dir, journal);
  const emit = (event) => { for (const f of listeners) { try { f(event); } catch { /* a client gone */ } } };
  const rt = (id) => {
    let x = run.get(id);
    if (!x) run.set(id, x = { runner: null, opening: null, closing: null, pushed: new Set(), started: new Set(), stale: false, blocked: null, error: null, notice: null, model: null, mode: null, limit: null, heldSince: null, suggestion: null });
    return x;
  };
  const record = (id) => {
    const r = journal.sessions[id];
    if (!r) throw new HostError('The host doesn’t run that session.');
    return r;
  };
  const summary = (id) => {
    const r = journal.sessions[id];
    if (!r) return { id, gone: true };
    const x = rt(id);
    return {
      id, name: r.name, tag: r.tag ?? null, state: r.state, live: Boolean(x.runner), model: x.model, mode: (x.runner ? x.mode : null) ?? r.mode ?? r.spec?.permissionMode ?? null,
      picked: r.model ?? null, effort: r.effort ?? null, context: r.context ?? null, limit: x.limit,
      requests: x.runner?.requests() ?? [], turnAt: turnAt(r), background: r.background, waiting: r.queue.filter((i) => !x.pushed.has(i.uuid)).length,
      queue: r.queue.map((i) => ({ uuid: i.uuid, from: i.from })), queued: unread(r, x), suggestion: r.state === 'idle' ? x.suggestion : null, failed: r.failed ?? null, stalled: Boolean(r.stalled), off: Boolean(r.off), blocked: x.blocked, error: x.error, notice: x.notice, draining,
    };
  };
  // When the turn under way began, or the one about to: the moment the message that starts it was sent.
  const turnAt = (r) => (r.state !== 'idle' ? r.turnAt ?? null : r.queue.find((i) => i.from === 'person' && !i.later)?.at ?? null);
  const changed = (id) => emit({ type: 'session', session: summary(id) });
  // The person's own messages the session hasn't read yet: those can still be taken back, or sent now.
  const unread = (r, x) => r.queue.filter((i) => i.from === 'person' && !x.started.has(i.uuid)).map((i) => ({ uuid: i.uuid, at: i.at, later: Boolean(i.later), text: i.text.slice(0, 8000) }));
  const READ = 'It has already been read.';
  // The mode a session is in, kept only while it differs from what its spec asks for, so a restart comes back in it.
  const keepMode = (r, mode) => { if (mode === (r.spec?.permissionMode ?? 'default')) delete r.mode; else r.mode = mode; };
  // How full its context is, asked of the session after each turn.
  const measure = (id) => {
    const r = journal.sessions[id];
    Promise.resolve(rt(id).runner?.context?.()).then((u) => {
      if (!u || journal.sessions[id] !== r || !Number.isFinite(u.percentage)) return;
      r.context = { percentage: Math.round(u.percentage), total: u.totalTokens ?? null, max: u.maxTokens ?? null };
      save();
      changed(id);
    }).catch(() => { /* the session closed first: the last figure stands */ });
  };
  const later = (ms, fn) => {
    const t = setTimeout(() => { timers.delete(t); if (!stopped) fn(); }, ms);
    t.unref?.();
    timers.add(t);
  };

  // Idle: nothing under way that a restart would take with it.
  const quiet = (id) => {
    const r = journal.sessions[id];
    const x = rt(id);
    return !r || (r.state === 'idle' && !r.background.length && !x.pushed.size && !x.opening && !(x.runner?.requests().length));
  };
  const allQuiet = () => Object.keys(journal.sessions).every((id) => quiet(id));
  const nothingWaits = () => allQuiet() && Object.values(journal.sessions).every((r) => r.failed || r.off || !r.queue.length);

  // No more tries: what waits stays in the journal, for the next message from the person.
  const giveUp = (id, why) => {
    const r = journal.sessions[id];
    Object.assign(r, { failed: why, failedAt: new Date().toISOString(), stalled: false, state: 'idle' });
    save();
    log(`${r.name}: given up: ${why}`);
    changed(id);
  };

  const sessionEnv = (spec) => {
    const base = cleanEnv(env());
    // Claude Code leaves the to-do tools off in a session with no terminal; the page draws the list, as the Claude app does.
    const out = { CLAUDE_CODE_ENABLE_TODO_TOOLS: '1', ...base, ...(spec.env ?? {}), CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1', CLAUDE_CODE_ARTIFACT: '1', CLAUDE_CODE_ATTACHMENTS_BY_PATH: '1' };
    if (spec.pathPrefix?.length) out.PATH = [...spec.pathPrefix, out.PATH ?? ''].join(delimiter);
    return out;
  };
  const programIn = (name, path) => {
    if (isAbsolute(name)) return name;
    for (const d of `${path ?? ''}`.split(delimiter)) if (d && existsSync(join(d, name))) return join(d, name);
    throw new HostError(`\`${name}\` isn’t on this computer’s PATH.`);
  };

  // Which claude is on disk: an update (Claude Code's own, or a package's) changes the file or where it leads.
  const stamp = (program) => {
    try { const file = realpathSync(program); const st = statSync(file); return `${file}:${st.size}:${st.mtimeMs}`; } catch { return null; }
  };
  const outdated = (x) => {
    if (!x.program) return false;
    const now = stamp(x.program.path);
    return now !== null && now !== x.program.stamp;
  };

  const inTranscript = (id) => {
    const file = findTranscript(home, id);
    let text = '';
    try { text = file ? readFileSync(file, 'utf8') : ''; } catch { /* none to read */ }
    return (uuid) => text.includes(uuid);
  };

  // Another process that holds the session (a terminal chat that is still open): the host waits for it to go.
  const heldBy = (id) => {
    const rec = live(home).get(id);
    return rec && alive(rec.pid) && rec.pid !== rt(id).runner?.pid ? rec.pid : null;
  };

  function open(id) {
    const x = rt(id);
    if (x.runner) return Promise.resolve(x.runner);
    x.opening ??= (async () => {
      const r = record(id);
      if (x.closing) await x.closing;
      // A claude left by a host that died writes the same transcript: it goes first.
      if (r.child) { if (await kill(r.child)) log(`${r.name}: ended the claude (pid ${r.child.pid}) an earlier host left`); r.child = null; save(); }
      const held = heldBy(id);
      if (held) throw Object.assign(new HostError(`This session is open somewhere else (pid ${held}). It starts here once that closes.`), { held: true });
      const spec = r.spec;
      const resume = Boolean(findTranscript(home, id));
      const checkout = resume ? checkoutOf(spec.cwd) : spec.cwd;
      const cwd = checkout !== spec.cwd && existsSync(checkout) ? checkout : spec.cwd;
      const e = sessionEnv(spec);
      if (cwd && !existsSync(cwd)) mkdirSync(cwd, { recursive: true });
      const program = programIn(spec.claude ?? 'claude', e.PATH);
      x.program = { path: program, stamp: stamp(program) };
      const options = {
        cwd, env: e, pathToClaudeCodeExecutable: program,
        ...(resume ? { resume: id } : { sessionId: id }),
        ...(r.model ?? spec.model ? { model: r.model ?? spec.model } : {}),
        ...(r.mode ?? spec.permissionMode ? { permissionMode: r.mode ?? spec.permissionMode } : {}),
        ...(r.effort ? { effort: r.effort } : {}),
        systemPrompt: { type: 'preset', preset: 'claude_code', ...(spec.append ? { append: spec.append } : {}) },
        ...(spec.settings ? { settings: spec.settings } : {}),
        ...(spec.extraArgs ? { extraArgs: spec.extraArgs } : {}),
        // A question's options may come with a preview (a layout, a snippet), shown beside the choice.
        toolConfig: { askUserQuestion: { previewFormat: 'markdown' } },
      };
      const sdk = await query();
      let made = null;
      const current = (fn) => (...args) => { if (x.runner === made && journal.sessions[id] === r) fn(...args); };
      made = runner({
        query: sdk, options,
        autoAllow: (tool, input) => tool === 'Read' && typeof input?.file_path === 'string' && (spec.readable ?? []).some((d) => input.file_path.startsWith(`${d}/`) && !input.file_path.includes('/../')),
        on: {
          spawned: (child) => { r.child = child; save(); },
          init: current((m) => { x.model = m.model ?? null; x.mode = m.mode ?? null; changed(id); }),
          // Changed from inside, as when a plan is approved.
          mode: current((mode) => { x.mode = mode; keepMode(r, mode); save(); changed(id); }),
          limit: current((info) => { x.limit = info?.status && info.status !== 'allowed' ? { status: info.status, type: info.rateLimitType ?? null, used: info.utilization ?? null, resetsAt: info.resetsAt ?? null } : null; changed(id); }),
          state: current((state) => onState(id, state)),
          lifecycle: current((uuid, state) => onLifecycle(id, uuid, state)),
          partial: current((text) => emit({ type: 'partial', id, text })),
          progress: current((at) => emit({ type: 'progress', id, ...at })),
          background: current((list) => { r.background = list; save(); changed(id); settle(id); }),
          info: current((info) => { x.notice = { ...info, at: Date.now() }; changed(id); }),
          request: current(() => { r.state = 'waiting'; r.requests = made.requests(); save(); changed(id); }),
          requestGone: current(() => { r.requests = made.requests(); save(); changed(id); }),
          suggestion: current((text) => { x.suggestion = text; changed(id); }),
          result: current((res) => { x.notice = null; if (res.ok) { r.recoveries = 0; r.stalled = false; save(); } measure(id); emit({ type: 'result', id, ...res }); }),
          exit: (end) => { if (x.runner === made) onExit(id, end); },
        },
      });
      x.runner = made;
      x.mode = null;
      x.stale = false;
      x.blocked = null;
      x.heldSince = null;
      x.error = null;
      log(`${r.name}: ${options.resume ? 'resumed' : 'started'} ${id}`);
      changed(id);
      return made;
    })().finally(() => { x.opening = null; });
    return x.opening;
  }

  function close(id) {
    const x = rt(id);
    const was = x.runner;
    if (!was) return x.closing ?? Promise.resolve();
    x.runner = null;
    x.pushed.clear();
    x.started.clear();
    x.closing = was.close().finally(() => {
      x.closing = null;
      const r = journal.sessions[id];
      if (r) { r.child = null; save(); changed(id); }
    });
    return x.closing;
  }

  // Sends the session what waits for it, as far as it may take it now.
  async function pump(id) {
    const r = journal.sessions[id];
    if (!r || draining || stopped || r.failed) return;
    const x = rt(id);
    // Dismissed: nothing is started for it.
    if (r.off && !x.runner) return;
    // A session left running across a Claude Code update takes its next message on the new one.
    if (x.runner && outdated(x)) x.stale = true;
    if (x.stale && x.runner && quiet(id)) await close(id);
    const waiting = () => r.queue.filter((i) => !x.pushed.has(i.uuid));
    const free = () => r.state === 'idle' && !x.pushed.size;
    const due = () => {
      const now = [];
      for (const item of waiting()) {
        if (item.from === 'other' || item.later) continue;
        // A slash command is only run as a message of its own, between turns; what was said after it waits behind it.
        if (COMMAND.test(item.text)) {
          if (!now.length && free()) return [item];
          break;
        }
        now.push(item);
      }
      if (now.length) return now;
      if (!free()) return [];
      // What the person left for the turn's end goes next, together, up to a slash command; then anything else.
      const later = waiting().filter((i) => i.later);
      const cut = later.findIndex((i) => COMMAND.test(i.text));
      if (later.length) return cut < 0 ? later : later.slice(0, Math.max(cut, 1));
      return waiting().filter((i) => i.from === 'other').slice(0, 1);
    };
    if (!due().length) return;
    let live_;
    try { live_ = await open(id); } catch (err) {
      if (journal.sessions[id] !== r) return;
      if (err.held) {
        x.heldSince ??= Date.now();
        if (Date.now() - x.heldSince >= heldForMs) {
          x.heldSince = null;
          x.blocked = null;
          giveUp(id, `${err.message.replace(/ It starts here once that closes\.$/, '')} It stayed open too long to keep waiting. Its messages are kept: close it there, then send one to try again.`);
          return;
        }
        x.blocked = err.message;
        if (!r.stalled) { r.stalled = true; save(); }
        changed(id);
        later(heldMs, () => pump(id));
        return;
      }
      log(`${r.name}: didn’t start: ${err.message}`);
      giveUp(id, err.message);
      return;
    }
    // Dismissed while it was starting.
    if (r.off) { await close(id); return; }
    if (draining || stopped || x.runner !== live_) return;
    for (const item of due()) {
      x.pushed.add(item.uuid);
      live_.push(item);
    }
    changed(id);
  }

  // After something ended: send what waited, or leave an outdated process.
  function settle(id) {
    const x = rt(id);
    pump(id).then(() => { if (x.stale && x.runner && quiet(id)) return close(id); return undefined; }).catch((err) => log(`${id}: ${err.message}`));
  }

  function drop(id, uuids) {
    const r = journal.sessions[id];
    const x = rt(id);
    r.queue = r.queue.filter((i) => !uuids.has(i.uuid));
    for (const u of uuids) { x.pushed.delete(u); x.started.delete(u); }
  }

  function onState(id, state) {
    const r = record(id);
    r.state = state;
    if (state === 'running') { r.stalled = false; rt(id).suggestion = null; r.turnAt ??= r.queue.find((i) => !i.later && i.from !== 'other')?.at ?? new Date().toISOString(); }
    if (state === 'idle') { drop(id, new Set(rt(id).started)); r.endedAt = new Date().toISOString(); r.requests = []; delete r.turnAt; }
    save();
    changed(id);
    if (state === 'idle') settle(id);
  }

  function onLifecycle(id, uuid, state) {
    const x = rt(id);
    if (!record(id).queue.some((i) => i.uuid === uuid)) return;
    if (state === 'started') { x.started.add(uuid); changed(id); return; }
    if (state === 'queued') return;
    drop(id, new Set([uuid]));
    save();
    changed(id);
  }

  function onExit(id, { expected, error }) {
    const r = journal.sessions[id];
    const x = rt(id);
    // A claude that ends before it takes what waits has failed too, though the session never left idle.
    const busy = r && (r.state !== 'idle' || r.background.length || r.queue.length);
    x.runner = null;
    x.pushed.clear();
    x.started.clear();
    if (!r) return;
    r.child = null;
    r.requests = [];
    if (expected) { save(); changed(id); return; }
    // Nothing was under way, yet messages wait: it failed to start, and is not working while it is tried again.
    if (!r.failed && !r.off && r.state === 'idle' && !r.background.length && r.queue.length) r.stalled = true;
    log(`${r.name}: its claude ended${error ? `: ${error}` : ''}`);
    x.error = error;
    save();
    changed(id);
    if (busy) later(againMs, () => recover(id, { died: true, error }).catch((err) => log(`${r.name}: ${err.message}`)));
  }

  // A session whose process went with something under way: told what happened, and sent what it never got.
  async function recover(id, { died = false, error = null } = {}) {
    const r = journal.sessions[id];
    if (!r) return;
    const x = rt(id);
    if (x.runner || x.opening) return;
    if (r.child) { if (await kill(r.child)) log(`${r.name}: ended the claude (pid ${r.child.pid}) an earlier host left`); r.child = null; }
    const lost = r.background;
    const busy = r.state !== 'idle';
    const has = r.queue.length ? inTranscript(id) : () => false;
    // The host's own earlier words are replaced by what is true now.
    r.queue = r.queue.filter((i) => i.from !== 'host' && !has(i.uuid));
    r.background = [];
    r.requests = [];
    r.state = 'idle'; delete r.turnAt;
    if (!r.queue.length) r.stalled = false;
    // Given up already, or dismissed: tidied, and left.
    if (r.failed || r.off) { save(); changed(id); return undefined; }
    // Its claude ended with messages still waiting and no turn under way: a start that failed. Counted like the rest.
    const never = died && !busy && !lost.length && r.queue.length > 0;
    if (!busy && !lost.length && !never) { save(); changed(id); return pump(id); }
    r.recoveries = (r.recoveries ?? 0) + 1;
    if (r.recoveries > HOST.retries) {
      const why = plain(error);
      giveUp(id, never
        ? `It didn’t start, ${r.recoveries} times in a row${why ? `: ${why}` : '.'} Its messages are kept; send one to try again.`
        : `It was brought back ${HOST.retries} times and stopped each time before finishing${why ? `: ${why}` : '.'} Send a message to try again.`);
      return undefined;
    }
    if (never) { save(); changed(id); return pump(id); }
    const mine = [...(busy ? [RESUMED] : []), ...(lost.length ? [lostWords(lost)] : [])].map((text) => ({ uuid: randomUUID(), text, from: 'host', at: new Date().toISOString() }));
    r.queue = [...mine, ...r.queue];
    r.state = 'running'; r.turnAt = new Date().toISOString();
    save();
    changed(id);
    log(`${r.name}: bringing it back${busy ? ' (a turn was under way)' : ''}${lost.length ? ` (${lost.length} background jobs lost)` : ''}`);
    return pump(id);
  }

  return {
    summary,
    list: () => Object.keys(journal.sessions).map(summary),
    has: (id) => Boolean(journal.sessions[id]),
    spec: (id) => journal.sessions[id]?.spec ?? null,
    partial: (id) => run.get(id)?.runner?.partial ?? '',
    progress: (id) => run.get(id)?.runner?.progress ?? null,
    on(f) { listeners.add(f); return () => listeners.delete(f); },
    get draining() { return draining; },
    quiet: nothingWaits,

    // Whatever was under way when the last host stopped carries on.
    async start() {
      for (const id of Object.keys(journal.sessions)) {
        try { await recover(id); } catch (err) { log(`${id}: couldn’t bring it back: ${err.message}`); }
      }
    },

    // The host runs this session from now on, as `spec` says. Given again with another spec, the session takes it up
    // the next time it is idle.
    register(id, { name, tag = null, spec }) {
      if (!SESSION.test(`${id}`)) throw new HostError('That isn’t a session id.');
      if (!spec || typeof spec.cwd !== 'string') throw new HostError('A session needs a folder.');
      const was = journal.sessions[id];
      if (!was) {
        journal.sessions[id] = { name: name ?? id.slice(0, 8), tag, spec, state: 'idle', queue: [], background: [], child: null, recoveries: 0, failed: null };
        save();
      } else {
        const moved = JSON.stringify(was.spec) !== JSON.stringify(spec);
        if (!moved && was.name === (name ?? was.name) && JSON.stringify(was.tag) === JSON.stringify(tag ?? was.tag)) return summary(id);
        Object.assign(was, { spec, name: name ?? was.name, tag: tag ?? was.tag });
        // Told to run it another way: what waits may go through now.
        const again = moved && Boolean(was.failed);
        if (again) { was.failed = null; was.recoveries = 0; }
        save();
        if (moved) {
          const x = rt(id);
          x.stale = Boolean(x.runner || x.opening);
          if (again || (x.runner && quiet(id))) settle(id);
        }
      }
      changed(id);
      return summary(id);
    },

    // One message for a session. The same uuid twice is once.
    send(id, { uuid = randomUUID(), text, from = 'person', later = false }) {
      const r = record(id);
      if (typeof text !== 'string' || !text.trim()) throw new HostError('Nothing to send.');
      if (!FROM.has(from)) throw new HostError('A message is from the person, the chat or something else.');
      if (!r.queue.some((i) => i.uuid === uuid)) {
        // Typed, these replace what was picked: a restart mustn't put the old pick back over them.
        if (from === 'person') {
          const set = /^\/(model|effort)\s+(\S+)\s*$/.exec(text.trim());
          if (set?.[1] === 'model') delete r.model;
          else if (set && EFFORTS.includes(set[2])) r.effort = set[2];
          else if (set?.[2] === 'auto') delete r.effort;
        }
        r.queue.push({ uuid, text, from, at: new Date().toISOString(), ...(later && direct(from) ? { later: true } : {}) });
        rt(id).suggestion = null;
        // The person or the chat writing again is a new try at a session that had been given up.
        if (direct(from)) { r.failed = null; r.recoveries = 0; r.stalled = false; r.off = false; rt(id).heldSince = null; }
        save();
      }
      changed(id);
      pump(id).catch((err) => log(`${r.name}: ${err.message}`));
      return { uuid, state: r.state, draining };
    },

    // Stop, as Esc: the turn ends, and a stopped turn is not brought back.
    async interrupt(id) {
      const r = record(id);
      const x = rt(id);
      r.state = 'idle'; delete r.turnAt;
      save();
      if (x.runner) await x.runner.interrupt();
      changed(id);
      return summary(id);
    },

    // A message the session hasn't read yet, taken out again. Answers its words.
    async takeBack(id, uuid) {
      const r = record(id);
      const x = rt(id);
      const item = r.queue.find((i) => i.uuid === uuid && i.from === 'person');
      if (!item || x.started.has(uuid)) throw new HostError(READ);
      // One already handed to the session is withdrawn from its own queue, while it still can be.
      if (x.pushed.has(uuid) && x.runner && !(await x.runner.cancel(uuid))) throw new HostError(READ);
      drop(id, new Set([uuid]));
      save();
      changed(id);
      settle(id);
      return { ok: true, text: item.text };
    },

    // A message that waits, read now: the turn under way ends, as with Stop, and the message is the next one.
    async sendNow(id, uuid) {
      const r = record(id);
      const x = rt(id);
      const item = r.queue.find((i) => i.uuid === uuid && i.from === 'person');
      if (!item || x.started.has(uuid)) throw new HostError(READ);
      delete item.later;
      save();
      if (x.runner && r.state !== 'idle') await this.interrupt(id);
      settle(id);
      return { ok: true };
    },

    // A command or helper the turn is waiting on, left running beside it (Ctrl+B in a terminal), so the turn goes on.
    // Claude Code takes a command only once it has run a moment: asked again until then.
    async background(id, use) {
      record(id);
      const until = Date.now() + backgroundMs;
      for (;;) {
        const x = rt(id);
        if (!x.runner) throw new HostError('Nothing of that session is running.');
        let done = false;
        try { done = await x.runner.background(use); } catch (err) { throw new HostError(plain(err.message)); }
        if (done) return { ok: true };
        if (Date.now() >= until) throw new HostError('That has already finished, or can’t run in the background.');
        await new Promise((go) => setTimeout(go, Math.min(500, backgroundMs)));
      }
    },

    answer(id, request, result) {
      record(id);
      if (!rt(id).runner?.answer(`${request}`, result)) throw new HostError('That was already answered.');
      return { ok: true };
    },

    async setModel(id, model) {
      const r = record(id);
      const x = rt(id);
      if (x.runner) await x.runner.setModel(model);
      r.model = model;
      x.model = model;
      save();
      changed(id);
      return { ok: true };
    },

    // The permission mode, for this session. One that isn't running starts in it.
    async setMode(id, mode) {
      const r = record(id);
      const x = rt(id);
      if (!MODES.includes(mode)) throw new HostError('That isn’t a permission mode.');
      if (x.opening) await x.opening.catch(() => {});
      let now = mode;
      if (x.runner) {
        try { now = (await x.runner.setPermissionMode(mode))?.mode ?? mode; } catch (err) { throw new HostError(plain(err.message)); }
        x.mode = now;
      }
      keepMode(r, now);
      save();
      changed(id);
      return { ok: true, mode: now };
    },

    // The effort level, for this session (`null`: the model's default).
    async setEffort(id, effort) {
      const r = record(id);
      const x = rt(id);
      if (effort !== null && !EFFORTS.includes(effort)) throw new HostError('That isn’t an effort level.');
      if (x.opening) await x.opening.catch(() => {});
      if (x.runner) {
        try { await x.runner.setEffort(effort); } catch (err) { throw new HostError(plain(err.message)); }
      }
      if (effort) r.effort = effort; else delete r.effort;
      save();
      changed(id);
      return { ok: true };
    },

    async stopJob(id, job) {
      record(id);
      const x = rt(id);
      if (!x.runner) throw new HostError('Nothing of that session is running.');
      await x.runner.stopTask(job);
      return { ok: true };
    },

    // What the session itself says it has: its commands and models, its MCP servers, how full its context is.
    async ask(id, what) {
      record(id);
      const calls = { init: (q) => q.initializationResult(), mcp: (q) => q.mcpServerStatus(), context: (q) => q.getContextUsage(), usage: (q) => q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }) };
      if (!calls[what]) throw new HostError('The host can’t ask that.');
      const x = rt(id);
      if (!x.runner) await open(id);
      return calls[what](x.runner.q);
    },

    // A question beside the conversation. It starts the session if it isn't running, and changes nothing in it.
    async side(id, { question, history = [] }) {
      record(id);
      if (typeof question !== 'string' || !question.trim()) throw new HostError('Nothing to ask.');
      const x = rt(id);
      if (!x.runner) await open(id);
      let a = null;
      try { a = await x.runner.side(question, history); } catch (err) { throw new HostError(plain(err.message)); }
      if (!a) throw new HostError('There’s nothing in this conversation to ask about yet.');
      return { answer: `${a.response ?? ''}` };
    },

    // Dismissed at `since`: no resume or retry is made for it until the person writes again. A turn that is running
    // finishes; what waits is kept. Heard once for each dismissal, so a message sent after it is not stopped.
    async rest(id, { since }) {
      const r = journal.sessions[id];
      if (!r || r.rested === since || r.queue.some((i) => direct(i.from) && i.at > since)) return { ok: true };
      Object.assign(r, { rested: since, off: true, stalled: false });
      save();
      const x = rt(id);
      x.blocked = null;
      x.heldSince = null;
      if (x.runner && r.state === 'idle' && !r.background.length) await close(id);
      changed(id);
      return { ok: true };
    },

    // The session is no longer the host's: its process ends first. Answers { busy: true } while it has work under way,
    // unless forced.
    async forget(id, { force = false } = {}) {
      if (!journal.sessions[id]) return { ok: true };
      const r = journal.sessions[id];
      if (!force && (!quiet(id) || r.queue.length)) return { busy: true };
      await close(id);
      if (r.child) await kill(r.child);
      delete journal.sessions[id];
      run.delete(id);
      save();
      emit({ type: 'session', session: { id, gone: true } });
      return { ok: true };
    },

    // An asked-for stop: no new turn, and every turn and background job is waited for.
    async drain({ pollMs = 500 } = {}) {
      draining = true;
      for (const id of Object.keys(journal.sessions)) changed(id);
      while (!allQuiet() && !stopped) await new Promise((done) => setTimeout(done, pollMs));
      await Promise.all(Object.keys(journal.sessions).map((id) => close(id)));
    },

    // Ends now, leaving the journal as it is: what a kill does (tests), and what a second stop signal asks for.
    stop() {
      stopped = true;
      for (const t of timers) clearTimeout(t);
      timers.clear();
    },
  };
}
