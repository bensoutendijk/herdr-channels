// The `!` commands the web app is running: each one's output as it comes, told to the open pages, typed to or
// stopped from them, and handed to its session when it ends. A command is kept here and not in a page, so a page
// that reloads, or a second one, sees it as it stands.
import { randomUUID } from 'node:crypto';
import { createTerm, middle } from './shell.mjs';

export const SHELLS = { flushMs: 120, quietMs: 1500, keepMs: 10 * 60_000, handMax: 30_000, typedMax: 10_000, most: 8 };
// A question asked without a new line: it ends the way questions do.
const ASKING = /(?:[:?>\]]|\(y\/n\)|\[y\/n\])\s*$/i;
const KEYS = { enter: '\r', up: '\x1b[A', down: '\x1b[B', space: ' ', tab: '\t', eof: '\x04' };

// `emit(name, data)` tells the open pages; `words(command, { out, err })` is what the session is handed.
export function createShellRuns({ emit, words, log = () => {}, flushMs = SHELLS.flushMs, quietMs = SHELLS.quietMs }) {
  const runs = new Map(); // id → run
  const asks = (r) => r.state === 'running' && r.pty && (!r.echo || r.raw || (ASKING.test(r.term.asking()) && Date.now() - r.said >= quietMs));
  const facts = (r) => ({ id: r.id, key: r.key, command: r.command, at: r.at, state: r.state, pty: r.pty, live: r.live, echo: r.echo, raw: r.raw, waiting: asks(r), full: r.term.full, stopping: r.stopping, stoppable: !r.handle?.cantStop, code: r.code, why: r.why });
  const whole = (r) => ({ ...facts(r), ...r.term.snapshot() });
  function flush(r) {
    clearTimeout(r.timer);
    r.timer = null;
    if (!runs.has(r.id)) return;
    const delta = r.term.delta();
    const now = facts(r);
    const sig = JSON.stringify(now);
    if (delta || sig !== r.sig) { r.sig = sig; emit('shell', { ...now, ...(delta ?? {}) }); }
  }
  const soon = (r) => { r.timer ??= setTimeout(() => flush(r), flushMs); };
  const drop = (id) => {
    const r = runs.get(id);
    if (!r) return;
    clearTimeout(r.timer);
    clearTimeout(r.quiet);
    clearTimeout(r.forget);
    runs.delete(id);
    emit('shell-gone', { id, key: r.key });
  };
  async function hand(r) {
    r.state = 'sending';
    r.why = null;
    flush(r);
    const out = r.term.text(r.max);
    // A `cd` on its own changes nothing a person can see: said, so it doesn't look as if it had worked.
    const cd = !r.code && /^cd(\s+[^;&|\n]*)?$/.test(r.command) ? 'Each ! command starts in the conversation’s folder, so this cd doesn’t carry over to the next.' : null;
    const err = [r.note, r.stopped ? 'Stopped before it finished.' : r.code ? `Exit code ${r.code}` : null].filter(Boolean).join('\n');
    try {
      await r.give(words(r.command, { out: out || cd ? `${[out, cd].filter(Boolean).join('\n')}\n` : '', err: middle(err, 2000) }));
      r.state = 'sent';
      // The page drops it once the conversation shows it; a session busy with something else takes it later.
      r.forget = setTimeout(() => drop(r.id), SHELLS.keepMs);
      r.forget.unref?.();
    } catch (e) {
      r.state = 'unsent';
      r.why = e.message;
      log(`shell: not handed to ${r.key}: ${e.message}`);
    }
    flush(r);
  }
  return {
    // Starts one: `start(command, handlers)` runs it (bin/shell.mjs, or bin/far.mjs for another computer), and
    // `give(text)` hands the session what it printed, throwing when the session didn't take it.
    start({ key, command, start, give, max = SHELLS.handMax }) {
      if ([...runs.values()].filter((r) => r.state === 'running').length >= SHELLS.most) throw new Error('Too many commands are running. Stop one first.');
      const r = { id: randomUUID(), key, command, at: new Date().toISOString(), state: 'running', pty: true, live: true, echo: true, raw: false, stopping: false, stopped: false, code: null, why: null, note: null, said: Date.now(), give, max, sig: '', timer: null, quiet: null, forget: null, handle: null, term: null };
      r.term = createTerm({ reply: (s) => r.handle?.write(s) });
      runs.set(r.id, r);
      // Looked at again once it has been quiet a while: that is when a question shows as one.
      const quiet = () => { clearTimeout(r.quiet); r.quiet = setTimeout(() => flush(r), quietMs + 50); r.quiet.unref?.(); };
      r.handle = start(command, {
        onData: (s) => { r.said = Date.now(); r.term.write(s); soon(r); quiet(); },
        onMode: (m) => { Object.assign(r, { pty: m.pty, echo: m.echo, raw: m.raw, live: m.live !== false }); soon(r); },
        onExit: ({ code, note }) => {
          if (!runs.has(r.id)) return;
          clearTimeout(r.quiet);
          r.code = code;
          r.note = note;
          r.stopped = r.stopping;
          hand(r);
        },
      });
      flush(r);
      return r.id;
    },
    // What a person typed or pressed, for a running command. A hidden answer is never kept or logged here.
    input(id, { text, key }) {
      const r = runs.get(id);
      if (!r || r.state !== 'running') throw new Error('That command has ended.');
      if (!r.pty) throw new Error('This command can’t be given input.');
      const keys = key != null ? KEYS[key] : null;
      if (key != null && !keys) throw new Error('That isn’t a key this page sends.');
      r.handle.write(keys ?? `${`${text ?? ''}`.slice(0, 2000)}\r`);
      r.said = Date.now();
    },
    stop(id) {
      const r = runs.get(id);
      if (!r || r.state !== 'running') return;
      if (r.handle.cantStop) throw new Error('That computer can’t stop it from here. It ends by itself after two minutes.');
      r.stopping = true;
      r.handle.stop();
      flush(r);
    },
    // One the session didn't take: tried again, or put away.
    retry(id) { const r = runs.get(id); if (r?.state === 'unsent') hand(r); },
    dismiss(id) { const r = runs.get(id); if (r && r.state !== 'running') drop(id); },
    all: () => [...runs.values()].map(whole),
    busy: () => [...runs.values()].some((r) => r.state === 'running' || r.state === 'sending'),
    close() { for (const r of [...runs.values()]) { if (r.state === 'running') r.handle?.kill(); clearTimeout(r.timer); clearTimeout(r.quiet); clearTimeout(r.forget); runs.delete(r.id); } },
  };
}
