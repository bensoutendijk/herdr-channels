// Tasks on other machines, for the web app (`channels web --command …`, see "The web app on a server" in the README).
//
// The web app reads a conversation from its transcript, a file on the computer the session runs on. A store whose
// command files tasks from several machines (its `list --json` gives each task's `machine`) can hand the app those
// files too, when its `capabilities --json` lists these features. Each is one command, and each prints one line of
// JSON:
//
//   transcript   <command> transcript <task> --from <n>   → { from, to, size, gz }
//                The transcript's bytes from `from` up to `to`, gzipped, as base64; `size` is the whole file's. `from`
//                is the `n` asked for, or 0 when the file is shorter than that (it was written again: start over).
//                With `working` (true or false) when something there knows whether a turn is under way.
//   task-file    <command> task-file <task> <path>        → { size, gz } | { gone: true }
//                One file on the task's machine that its conversation names (a page it published).
//   task-put     <command> task-put <task> <name>         → { path }
//                Keeps the bytes on stdin as a file on the task's machine, under <name>, and says where.
//   task-shell   <command> task-shell <task> -            → { out, err }
//                Runs the shell command on stdin in the folder the task works in, on its machine, and answers when it
//                has ended.
//   task-shell-live <command> task-shell-live <task> -   → as bin/shell.mjs `createShellHost` answers
//                One call about a command that is running there: the JSON on stdin starts one ({"command"}), asks
//                for what it printed since ({"run","from","wait"}), types to it ({"run","input"}) or stops it
//                ({"run","stop"}). The computer the task runs on keeps it: createShellHost is that keeper. A machine
//                that can't may run {"command"} to its end and answer { out, err }, as task-shell does.
//   task-output  <command> task-output <task> -           → { calls, jobs }
//                What the task has under way, as it is now. The JSON on stdin asks: { calls: [{ use, at }] the
//                commands it waits on, taken: [ids] output files already spoken for, open: a job asked for in full }.
//                bin/web.mjs `outputOf` is the answer, run on the task's machine.
//   task-web     <command> task-web <task> -              → { code, type, gz }
//                One of the app's own requests about the task, answered by the app's code on the task's machine: the
//                JSON on stdin is { method, path, query, data }, bin/web.mjs `FAR_WEB` names the paths. So stopping
//                it, answering what it asks, its commands, settings, files and changes are what they are here. With
//                `task-web`, a `transcript` answer also has `host`: how the session host there says it stands. The
//                path `turn` asks for the reply being written there and what the turn is doing (bin/live.mjs
//                `turnNow`), while a page shows a task that is working: a long poll, with nothing kept between calls.
//
// A transcript is mirrored: kept as a file in the store's `far` folder and brought up to date by its new bytes
// only, so everything that reads a transcript on this computer reads the mirror the same way. This module names no
// particular store command, and nothing here runs for a store on this computer.
import { appendFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { StringDecoder } from 'node:string_decoder';

export const FAR = { turnMs: 700, oldMs: 10 * 60_000, syncMs: 1500, restMs: 20_000, rounds: 400, putMax: 2 * 1024 * 1024, fileMax: 16 * 1024 * 1024, waitMs: 10_000, retryMs: 2000, retries: 8 };
export const FAR_FEATURES = ['transcript', 'task-file', 'task-put', 'task-shell', 'task-shell-live', 'task-output', 'task-web'];
// What the task's computer said of its host stands this long: after that it may have been answered or ended there.
const HOST_MS = 30_000;
const REF = /^(\w[\w.-]*)\/([0-9a-f][0-9a-f-]{7,63})$/i;
const oneLine = (s, n = 200) => { const t = `${s ?? ''}`.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const lastJson = (out) => { try { return JSON.parse(`${out ?? ''}`.trim().split('\n').pop()); } catch { return null; } };
const unzip = (gz) => (typeof gz === 'string' && gz ? gunzipSync(Buffer.from(gz, 'base64')) : Buffer.alloc(0));

// `run(args, { input })` runs the store's command; `features` is what it said it can do; `dir` is the store's folder.
export function createFar({ dir, run, features = [], log = () => {}, now = Date.now }) {
  const can = (f) => features.includes(f);
  const home = join(dir, 'far');
  const state = new Map(); // ref → { at, busy, trouble, stamp }
  const of = (ref) => { let s = state.get(ref); if (!s) { s = { at: 0, busy: null, trouble: null, stamp: null }; state.set(ref, s); } return s; };
  const fileOf = (ref) => { const m = REF.exec(ref); return m ? join(home, m[1], `${m[2]}.jsonl`) : null; };
  const sizeOf = (file) => { try { return statSync(file).size; } catch { return 0; } };

  // One pass: the mirror grows by what the transcript has that it lacks.
  async function pull(ref) {
    const file = fileOf(ref);
    if (!file || !can('transcript')) return;
    for (let i = 0; i < FAR.rounds; i++) {
      const have = sizeOf(file);
      const r = await run(['transcript', ref, '--from', `${have}`]);
      const d = r.code === 0 ? lastJson(r.out) : null;
      if (!d || !Number.isInteger(d.from) || !Number.isInteger(d.to)) throw new Error(oneLine(r.err || r.out || 'no answer'));
      of(ref).working = typeof d.working === 'boolean' ? d.working : undefined;
      of(ref).host = d.host && typeof d.host === 'object' ? d.host : undefined;
      const bytes = unzip(d.gz);
      if (d.from === 0 && (have > 0 || bytes.length)) { mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); writeFileSync(file, bytes, { mode: 0o600 }); }
      else if (d.from === have && bytes.length) appendFileSync(file, bytes);
      else if (d.from !== have) throw new Error('the transcript moved');
      if (!bytes.length || d.to >= (d.size ?? d.to)) return;
    }
  }

  return {
    can,
    reads: can('transcript'),
    fileOf,
    // The mirror, if there is one yet.
    // Whether a turn is under way there, when the task's machine said at the last pass.
    workingOf: (ref) => state.get(ref)?.working,
    // How the session host there said the task stands at the last pass (bin/web.mjs `farHost`), while that is fresh;
    // { old: true } for a computer whose channels says only whether it is working; null when there is nothing to say.
    hostOf(ref) {
      const s = state.get(ref);
      if (!s || s.trouble || !(now() - s.at < HOST_MS)) return null;
      return s.host ?? (typeof s.working === 'boolean' && can('task-web') ? { old: true } : null);
    },
    // The task that asks the request with this id.
    askedBy: (id) => [...state].find(([, s]) => s.host?.prompt?.id === id)?.[0] ?? null,
    // One of the app's requests about the task, answered on its computer: { code, type, body }.
    async web(ref, what) {
      const machine = REF.exec(ref)?.[1] ?? 'Its computer';
      if (!can('task-web')) throw new Error('This can’t be done for a task on another computer here.');
      const r = await run(['task-web', ref, '-'], { input: JSON.stringify(what) });
      const d = r.code === 0 ? lastJson(r.out) : null;
      if (!Number.isInteger(d?.code)) {
        const why = oneLine(r.err || r.out || 'no answer', 300);
        throw new Error(/too old to web/.test(why) ? `${machine} runs an older channels, so this can’t be done from here until it updates.` : why);
      }
      return { code: d.code, type: `${d.type}`, body: unzip(d.gz) };
    },
    // The reply being written there and what the turn is doing, once it differs from `had`: as `turnNow` answers.
    async turn(ref, { had = '', wait = FAR.waitMs } = {}) {
      const r = await this.web(ref, { method: 'GET', path: 'turn', query: { had, wait }, data: null });
      const d = r.code === 200 ? lastJson(`${r.body}`) : null;
      if (!d) throw new Error('no answer');
      return d;
    },
    // A pass that starts after this is asked, not one already under way: what was just written there is in it.
    caughtUp(ref) { return Promise.resolve(of(ref).busy).then(() => this.sync(ref, { ms: 0 })); },
    have: (ref) => { const f = fileOf(ref); return f && existsSync(f) ? f : null; },
    troubleOf: (ref) => state.get(ref)?.trouble ?? null,
    // Brings a task's mirror up to date: at most once every `ms`, and one pass at a time. Never throws: what went
    // wrong is kept for troubleOf, and a machine that didn't answer is left alone for a while.
    sync(ref, { ms = FAR.syncMs } = {}) {
      const s = of(ref);
      if (s.busy) return s.busy;
      if (now() - s.at < (s.trouble ? Math.max(ms, FAR.restMs) : ms)) return Promise.resolve();
      s.busy = pull(ref).then(() => { s.trouble = null; s.ok = true; }, (err) => { s.trouble = err.message; log(`far ${ref}: ${err.message}`); }).finally(() => { s.at = now(); s.busy = null; });
      return s.busy;
    },
    // A machine that is back: its tasks that didn't answer are asked again at once, not after their rest.
    wake(machine) { for (const [ref, s] of state) if (s.trouble && ref.startsWith(`${machine}/`)) s.at = 0; },
    // Whether `sync` would ask the task's machine now, rather than answer at once.
    due(ref, { ms = FAR.syncMs } = {}) { const s = of(ref); return !s.busy && now() - s.at >= (s.trouble ? Math.max(ms, FAR.restMs) : ms); },
    // Whether the mirror has been brought up to date at least once since this started: until then it is the
    // conversation as some earlier run left it.
    synced: (ref) => Boolean(state.get(ref)?.ok),
    // Whether a task has changed since its mirror was last brought up to date for `stamp` (what the list says of it).
    stale(ref, stamp) { return of(ref).stamp !== stamp; },
    stamped(ref, stamp) { of(ref).stamp = stamp; },

    // A file on the task's machine, as a file here: { path } | { gone: true } | { trouble }.
    async fetch(ref, path, into) {
      if (!can('task-file')) return { gone: true };
      const r = await run(['task-file', ref, path]);
      const d = r.code === 0 ? lastJson(r.out) : null;
      if (d?.gone) return { gone: true };
      if (!d || typeof d.gz !== 'string') return { trouble: oneLine(r.err || r.out || 'no answer') };
      const bytes = unzip(d.gz);
      if (bytes.length > FAR.fileMax) return { gone: true };
      mkdirSync(dirname(into), { recursive: true, mode: 0o700 });
      writeFileSync(into, bytes, { mode: 0o600 });
      return { path: into };
    },
    // The files a session's publishes were made from, brought here before the store keeps its copy of each page:
    // every publish in `pubs` that `kept(pub)` says isn't kept yet has its files fetched and its paths pointed at
    // them. Answers the publishes to keep now; one whose machine didn't answer is left out, to be tried again.
    async stage(ref, pubs, kept) {
      const out = [];
      const m = REF.exec(ref);
      for (const p of pubs) {
        if (!p.page || !p.src || p.staged || kept(p) || (!p.src.file && !p.src.files?.length)) { out.push(p); continue; }
        const base = join(home, m[1], 'files', createHash('sha1').update(`${ref}\n${p.call}`).digest('hex').slice(0, 16));
        let trouble = false;
        const bring = async (path, n) => {
          const got = await this.fetch(ref, path, join(base, `${n}-${basename(path)}`));
          if (got.trouble) { trouble = true; log(`far ${ref}: ${path}: ${got.trouble}`); }
          return got.path ?? join(base, 'gone'); // a path that isn't there: the page is drawn without it
        };
        const src = { ...p.src, files: [] };
        if (p.src.file) src.file = await bring(p.src.file, 0);
        for (const [i, f] of (p.src.files ?? []).slice(0, 64).entries()) { if (trouble) break; src.files.push({ as: f.as, path: await bring(f.path, i + 1) }); }
        if (trouble) { rmSync(base, { recursive: true, force: true }); continue; }
        p.src = src;
        p.staged = base;
        out.push(p);
      }
      return out;
    },
    // Staged files are done with once the store has kept its copy.
    unstage(pubs) { for (const p of pubs) if (typeof p.staged === 'string') { rmSync(p.staged, { recursive: true, force: true }); p.staged = true; } },

    // A file the person attached, put on the task's machine: the path it has there.
    async put(ref, name, bytes) {
      if (!can('task-put')) throw new Error('Files can\'t be attached to a task on another computer here.');
      if (bytes.length > FAR.putMax) throw new Error('That file is too big for a task on another computer: 2 MB at most.');
      const r = await run(['task-put', ref, name], { input: bytes });
      const d = r.code === 0 ? lastJson(r.out) : null;
      if (typeof d?.path !== 'string' || !d.path) throw new Error(oneLine(r.err || r.out || 'The file didn\'t reach the task\'s computer.', 300));
      return d.path;
    },
    // A shell command, run in the task's folder on its machine: { out, err }.
    async shell(ref, command) {
      if (!can('task-shell')) throw new Error('A shell command can\'t run for a task on another computer here.');
      const r = await run(['task-shell', ref, '-'], { input: command });
      const d = r.code === 0 ? lastJson(r.out) : null;
      if (!d) throw new Error(oneLine(r.err || r.out || 'The command didn\'t run.', 300));
      return { out: `${d.out ?? ''}`, err: `${d.err ?? ''}` };
    },
    // The same, seen as it runs: as bin/shell.mjs `startShell`, on the task's machine. A store that can only answer
    // at the end is said so through `onMode({ live: false })`.
    startShell(ref, command, { onData, onMode = () => {}, onExit }) {
      const machine = REF.exec(ref)?.[1] ?? 'its computer';
      const text = new StringDecoder('utf8');
      let over = false;
      let stopped = false;
      const finish = (code, note = null) => { if (over) return; over = true; const rest = text.end(); if (rest) onData(rest); onExit({ code, note }); };
      const ask = async (what) => {
        const r = await run(['task-shell-live', ref, '-'], { input: JSON.stringify(what) });
        const d = r.code === 0 ? lastJson(r.out) : null;
        if (!d) throw new Error(oneLine(r.err || r.out || 'no answer', 300));
        return d;
      };
      const onlyAtEnd = () => onMode({ pty: false, echo: true, raw: false, live: false });
      const atEnd = (d) => { const all = `${d.out ?? ''}${d.err ?? ''}`; if (all) onData(all); finish(null); };
      if (!can('task-shell-live')) {
        onlyAtEnd();
        this.shell(ref, command).then(atEnd, (err) => finish(127, err.message));
        return { write: () => {}, stop: () => {}, kill: () => {}, cantStop: true };
      }
      const id = ask({ command });
      const order = async (what) => { try { const d = await id; if (d.run && !over) await ask({ run: d.run, ...what }); } catch (err) { log(`far ${ref}: ${err.message}`); } };
      (async () => {
        let started;
        try { started = await id; } catch (err) { return finish(127, err.message); }
        if (!started.run) { onlyAtEnd(); return atEnd(started); }
        let from = 0;
        let mode = '';
        let failures = 0;
        while (!over) {
          let d;
          try {
            d = await ask({ run: started.run, from, wait: FAR.waitMs, ...(mode ? { mode } : {}) });
            failures = 0;
          } catch (err) {
            if (++failures > FAR.retries) return finish(null, `${machine} stopped answering, so what the command did after this isn’t known.`);
            log(`far ${ref}: ${err.message}`);
            await new Promise((done) => setTimeout(done, FAR.retryMs));
            continue;
          }
          if (d.gone) return finish(null, `${machine} no longer has this command: its client restarted, and the command ended with it.`);
          const now = `${d.pty}${d.echo}${d.raw}`;
          if (now !== mode) { mode = now; onMode({ pty: d.pty, echo: d.echo, raw: d.raw }); }
          if (d.from > from && from > 0) onData('\n… some output was left out …\n');
          const bytes = Buffer.from(d.data ?? '', 'base64');
          from = d.to ?? from;
          const s = bytes.length ? text.write(bytes) : '';
          if (s) onData(s);
          if (d.done) return finish(d.code, d.note ?? null);
        }
        return undefined;
      })();
      const stop = () => { if (stopped) return; stopped = true; order({ stop: true }); };
      return { write: (s) => order({ input: `${s}` }), stop, kill: stop };
    },
    // What the task's running commands have printed so far: { calls: { use: { out } }, jobs: { id: out } }.
    async output(ref, what) {
      const r = await run(['task-output', ref, '-'], { input: JSON.stringify(what) });
      const d = r.code === 0 ? lastJson(r.out) : null;
      if (!d) throw new Error(oneLine(r.err || r.out || 'no answer', 300));
      return { calls: d.calls ?? {}, jobs: d.jobs ?? {} };
    },
  };
}
