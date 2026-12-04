// A `!` command from the web app, run so that what it prints is seen as it prints it, and so that it can be typed
// to. Three pieces, none of which knows about the web app:
//
//   startShell       runs the command under a pseudo-terminal, as a terminal would: a program prints line by line
//                    instead of keeping its output back, a progress bar draws, and a password or a yes/no can be
//                    answered. Node has no pseudo-terminal of its own, so a few lines of Python hold it; where that
//                    can't start, the command runs on plain pipes and gets no input.
//   createTerm       what such output looks like: lines of plain text, with a rewritten line rewritten and the
//                    colour codes gone.
//   createShellHost  keeps commands running for someone on another computer who asks for what is new, again and
//                    again (bin/far.mjs): another store's command on that computer uses it as it is.
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { randomUUID } from 'node:crypto';

export const TERM = { cols: 100, rows: 40, keep: 2000, head: 200, width: 4000 };
export const STOP = { hangMs: 2000, killMs: 4000 };

// Runs `argv[1] -c argv[2]` on a pseudo-terminal of argv[3] rows by argv[4] columns. stdin: one JSON order a line
// ({"i": text}, {"stop": true}, {"kill": true}); its end stops the command. stdout: what the terminal shows.
// fd 3: one JSON line when it has started, and each time the terminal's echo or line mode changes.
const BRIDGE = `
import os, sys, pty, select, signal, struct, fcntl, termios, json, time
shell, command, rows, cols = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
def tell(o):
    try: os.write(3, (json.dumps(o) + "\\n").encode())
    except OSError: pass
pid, fd = pty.fork()
if pid == 0:
    try:
        os.close(3)
        fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
        os.execvp(shell, [shell, "-c", command])
    except Exception as e:
        os.write(2, str(e).encode())
        os._exit(127)
tell({"started": True})
def to_all(sig):
    groups = {pid}
    try: groups.add(os.tcgetpgrp(fd))
    except OSError: pass
    for g in groups:
        try:
            if g > 1: os.killpg(g, sig)
        except OSError: pass
steps = []
def stop():
    if steps: return
    try: os.write(fd, b"\\x03")
    except OSError: pass
    now = time.time()
    steps[:] = [(now + ${STOP.hangMs / 1000}, signal.SIGHUP), (now + ${STOP.killMs / 1000}, signal.SIGKILL)]
def on_signal(n, f): stop()
for s in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP): signal.signal(s, on_signal)
def out(data):
    while data:
        try: data = data[os.write(1, data):]
        except OSError:
            to_all(signal.SIGKILL)
            os._exit(1)
buf, mode, status, ended, listening, open_ = b"", None, None, 0, True, True
while True:
    try: r = select.select(([fd] if open_ else []) + ([0] if listening else []), [], [], 0.05)[0]
    except InterruptedError: continue
    if fd in r:
        try: data = os.read(fd, 65536)
        except OSError: data = b""
        if data: out(data)
        else: open_ = False
    if 0 in r:
        d = os.read(0, 65536)
        if not d:
            listening = False
            stop()
        buf += d
        while b"\\n" in buf:
            line, buf = buf.split(b"\\n", 1)
            try:
                o = json.loads(line)
                if "i" in o: os.write(fd, o["i"].encode())
                elif o.get("stop"): stop()
                elif o.get("kill"): to_all(signal.SIGKILL)
            except (ValueError, OSError): pass
    if open_ and status is None:
        try:
            a = termios.tcgetattr(fd)
            m = (bool(a[3] & termios.ECHO), bool(a[3] & termios.ICANON))
            if m != mode:
                mode = m
                tell({"echo": m[0], "raw": not m[1]})
        except termios.error: pass
    while steps and time.time() >= steps[0][0]: to_all(steps.pop(0)[1])
    if status is None:
        p, st = os.waitpid(pid, os.WNOHANG)
        if p: status, ended = st, time.time()
    if status is not None and (fd not in r or time.time() - ended > 0.5): break
sys.exit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status))
`;

// What a command is run with: a terminal that draws, and nothing that would open a pager and sit in it.
export const shellEnv = (env = process.env, { cols = TERM.cols, rows = TERM.rows } = {}) => ({ ...env, TERM: 'xterm-256color', COLUMNS: `${cols}`, LINES: `${rows}`, PAGER: 'cat', GIT_PAGER: 'cat', GH_PAGER: 'cat', AWS_PAGER: '', MANPAGER: 'cat', SYSTEMD_PAGER: 'cat' });

// Starts `command` in `cwd`. `onData(text)` as it prints; `onMode({ pty, echo, raw })` when what it can be typed to
// changes; `onExit({ code, note })` once. Answers { write(text), stop(), kill() }.
export function startShell(command, cwd, { onData, onMode = () => {}, onExit, env = process.env, shell = process.env.SHELL || '/bin/sh', python = 'python3', cols = TERM.cols, rows = TERM.rows } = {}) {
  const run = { kid: null, pty: false, done: false, stopping: false };
  const text = new StringDecoder('utf8');
  const give = (d) => { const s = text.write(d); if (s) onData(s); };
  const finish = (code, note = null) => {
    if (run.done) return;
    run.done = true;
    const rest = text.end();
    if (rest) onData(rest);
    onExit({ code, note });
  };
  const codeOf = (code, signal) => code ?? (signal === 'SIGINT' ? 130 : signal === 'SIGKILL' ? 137 : 143);

  // No pseudo-terminal: pipes, and nothing to read from.
  function plain() {
    if (run.done) return;
    const kid = spawn(shell, ['-c', command], { cwd, env: shellEnv(env, { cols, rows }), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    run.kid = kid;
    run.pty = false;
    onMode({ pty: false, echo: true, raw: false });
    kid.stdout.on('data', give);
    kid.stderr.on('data', give);
    kid.on('error', (e) => finish(127, e.message));
    kid.on('close', (code, signal) => finish(codeOf(code, signal)));
    if (run.stopping) stop();
  }
  function terminal() {
    let started = false;
    let kid;
    try { kid = spawn(python, ['-I', '-c', BRIDGE, shell, command, `${rows}`, `${cols}`], { cwd, env: shellEnv(env, { cols, rows }), stdio: ['pipe', 'pipe', 'pipe', 'pipe'] }); } catch { return plain(); }
    run.kid = kid;
    let said = '';
    let trouble = '';
    kid.stdin.on('error', () => {});
    kid.stdio[3].on('data', (d) => {
      said += d;
      for (let at = said.indexOf('\n'); at >= 0; at = said.indexOf('\n')) {
        let m = null;
        try { m = JSON.parse(said.slice(0, at)); } catch { /* not ours */ }
        said = said.slice(at + 1);
        if (m?.started) { started = true; run.pty = true; onMode({ pty: true, echo: true, raw: false }); } else if (m && 'echo' in m) onMode({ pty: true, echo: m.echo, raw: m.raw });
      }
    });
    kid.stdout.on('data', give);
    kid.stderr.on('data', (d) => { trouble += d; });
    let failed = false;
    kid.on('error', () => { failed = true; plain(); });
    kid.on('close', (code, signal) => {
      if (failed) return;
      if (!started && !run.stopping) return plain();
      return finish(codeOf(code, signal), code === 1 && /Traceback/.test(trouble) ? 'The terminal it ran in failed.' : null);
    });
    return undefined;
  }
  const order = (o) => { if (run.pty && !run.done) run.kid.stdin.write(`${JSON.stringify(o)}\n`); };
  const group = (sig) => { try { process.kill(-run.kid.pid, sig); } catch { /* gone */ } };
  function stop() {
    if (run.done) return;
    run.stopping = true;
    if (run.pty) return order({ stop: true });
    if (!run.kid?.pid) return undefined;
    group('SIGINT');
    setTimeout(() => { if (!run.done) group('SIGKILL'); }, STOP.hangMs).unref?.();
    return undefined;
  }
  if (python) terminal(); else plain();
  return {
    write: (s) => order({ i: `${s}` }),
    stop,
    kill: () => { if (run.done) return; run.stopping = true; if (run.pty) { order({ kill: true }); run.kid.stdin.end(); } else if (run.kid?.pid) group('SIGKILL'); },
  };
}

// ---------- what the output looks like ----------
// Enough of a terminal for what commands print: new lines, a return to the start of the line, backspace, tabs, the
// cursor moves and erasing that progress bars and pickers use, and every colour code and title dropped. A program
// that asks where the cursor is (Go's pickers do) is answered through `reply`. A full-screen program (an editor)
// switches to a screen of its own, which `full` says: it can't be shown here.
export function createTerm({ keep = TERM.keep, head = TERM.head, rows = TERM.rows, width = TERM.width, reply = () => {} } = {}) {
  let lines = [''];
  let first = 0; // the number of lines[0], counting every line ever
  let row = 0;
  let col = 0;
  let dirty = 0;
  let pending = ''; // a code cut off by the end of a chunk
  let full = false;
  const top = []; // the first lines, kept when they scroll out of what is kept
  const touch = (r) => { dirty = Math.min(dirty, first + r); };
  const trim = () => {
    while (lines.length > keep) {
      const gone = lines.shift();
      if (top.length < head && top.length === first) top.push(gone);
      first += 1;
      row = Math.max(0, row - 1);
    }
  };
  const down = (n) => { row += n; while (lines.length <= row) { lines.push(''); touch(lines.length - 1); } trim(); };
  const screen = () => Math.max(0, lines.length - rows);
  const put = (s) => {
    let rest = s;
    while (rest) {
      if (col >= width) { down(1); col = 0; }
      const piece = rest.slice(0, width - col);
      rest = rest.slice(piece.length);
      const line = lines[row].length < col ? lines[row].padEnd(col) : lines[row];
      lines[row] = line.slice(0, col) + piece + line.slice(col + piece.length);
      col += piece.length;
      touch(row);
    }
  };
  const csi = (params, code) => {
    if (params.startsWith('?')) { if (/^\?(1049|1047|47)$/.test(params)) full = code === 'h'; return; }
    const [a, b] = params.split(';').map((x) => Number.parseInt(x, 10));
    const n = a > 0 ? a : 1;
    if (code === 'A') row = Math.max(screen(), row - n);
    else if (code === 'B') down(Math.min(n, rows));
    else if (code === 'C') col = Math.min(width, col + n);
    else if (code === 'D') col = Math.max(0, col - n);
    else if (code === 'E') { down(Math.min(n, rows)); col = 0; }
    else if (code === 'F') { row = Math.max(screen(), row - n); col = 0; }
    else if (code === 'G') col = Math.min(width, n - 1);
    else if (code === 'H' || code === 'f') { const at = screen() + Math.min(n, rows) - 1; if (at > row) down(at - row); else row = at; col = Math.min(width, (b > 0 ? b : 1) - 1); }
    else if (code === 'K') { lines[row] = a === 1 ? ' '.repeat(col) + lines[row].slice(col) : a === 2 ? '' : lines[row].slice(0, col); touch(row); }
    else if (code === 'J') {
      if (a === 2) { const at = screen(); for (let i = at; i < lines.length; i++) lines[i] = ''; lines.length = at + 1; row = at; col = 0; touch(at); } else if (!a) { lines[row] = lines[row].slice(0, col); lines.length = row + 1; touch(row); }
    } else if (code === 'n' && a === 6) reply(`\x1b[${row - screen() + 1};${col + 1}R`);
  };
  function write(chunk) {
    const s = pending + chunk;
    pending = '';
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === '\x1b') {
        const rest = s.slice(i);
        const m = /^\x1b\[([0-?]*)[ -/]*([@-~])/.exec(rest) ?? /^\x1b\](?:[^\x07\x1b]*)(?:\x07|\x1b\\)/.exec(rest) ?? /^\x1b[()#%][\x20-\x7e]/.exec(rest) ?? /^\x1b[^[\]()#%]/.exec(rest);
        if (!m) {
          // Not whole yet, unless it is too long to be a code at all.
          if (rest.length < 256) { pending = rest; return; }
          i += 1;
          continue;
        }
        if (m[2]) csi(m[1], m[2]);
        i += m[0].length;
      } else if (c === '\n') { down(1); col = 0; i += 1; }
      else if (c === '\r') { col = 0; i += 1; }
      else if (c === '\b') { col = Math.max(0, col - 1); i += 1; }
      else if (c === '\t') { put(' '.repeat(8 - (col % 8))); i += 1; }
      else if (c < ' ' || c === '\x7f') i += 1;
      else {
        let j = i + 1;
        while (j < s.length && s[j] >= ' ' && s[j] !== '\x7f') j += 1;
        put(s.slice(i, j));
        i = j;
      }
    }
  }
  const clean = (l) => l.replace(/\s+$/, '');
  return {
    write,
    get full() { return full; },
    // Whether the cursor sits after words on its line: a question asked without a new line leaves it there.
    asking: () => lines[row].slice(0, col),
    // What changed since the last look, or null: the lines from line `from` on (`first`: the oldest still kept).
    delta() {
      if (!Number.isFinite(dirty)) return null;
      const from = Math.max(dirty, first);
      dirty = Infinity;
      return { from, first, lines: lines.slice(from - first).map(clean) };
    },
    snapshot: () => ({ from: first, first, lines: lines.map(clean) }),
    // The whole of it, as the session is given it: its start and its end when it is longer than `max`.
    text(max = 30_000) {
      const left = first - top.length;
      const all = [...(first ? [...top, ...(left > 0 ? [`… ${left} lines left out …`] : [])] : []), ...lines].map(clean).join('\n').replace(/\n+$/, '');
      return middle(all, max);
    },
  };
}
export const middle = (s, max) => (s.length <= max ? s : `${s.slice(0, Math.floor(max / 3))}\n… ${s.length - max} characters left out …\n${s.slice(s.length - (max - Math.floor(max / 3)))}`);

// ---------- commands kept running for someone on another computer ----------
// One call at a time, each answered with JSON:
//   { command }               → { run }                             started, in `cwd`
//   { run, from, wait }       → { from, to, data, pty, echo, raw, done, code, note }
//                               what it printed from byte `from` on (base64), waiting up to `wait` ms for some
//   { run, input }            → { ok }                               typed to it
//   { run, stop: true }       → { ok }
// and { gone: true } for a run it doesn't have. A run nobody has asked after for `leaseMs` is stopped: the one who
// started it is no longer there to see it, or to stop it.
export function createShellHost({ start = startShell, leaseMs = 90_000, keepBytes = 1_000_000, now = Date.now } = {}) {
  const runs = new Map();
  const wake = (r) => { for (const w of r.waiting.splice(0)) w(); };
  const sweep = () => {
    for (const [id, r] of runs) {
      if (now() - r.seen < leaseMs) continue;
      if (!r.done) r.handle.kill();
      runs.delete(id);
    }
    if (!runs.size && timer) { clearInterval(timer); timer = null; }
  };
  let timer = null;
  function begin(command, cwd) {
    const id = randomUUID();
    const r = { buf: Buffer.alloc(0), base: 0, pty: true, echo: true, raw: false, done: false, code: null, note: null, seen: now(), waiting: [], handle: null };
    runs.set(id, r);
    r.handle = start(command, cwd, {
      onData: (s) => {
        r.buf = Buffer.concat([r.buf, Buffer.from(s)]);
        if (r.buf.length > keepBytes) { r.base += r.buf.length - keepBytes; r.buf = r.buf.subarray(r.buf.length - keepBytes); }
        wake(r);
      },
      onMode: (m) => { Object.assign(r, m); wake(r); },
      onExit: ({ code, note }) => { Object.assign(r, { done: true, code, note }); wake(r); },
    });
    timer ??= setInterval(sweep, Math.min(leaseMs, 5000));
    timer.unref?.();
    return { run: id };
  }
  async function call(a = {}, { cwd } = {}) {
    if (typeof a.command === 'string') return begin(a.command, cwd);
    const r = runs.get(a.run);
    if (!r) return { gone: true };
    r.seen = now();
    if (typeof a.input === 'string') { r.handle.write(a.input.slice(0, 4000)); return { ok: true }; }
    if (a.stop) { r.handle.stop(); return { ok: true }; }
    const from = Number.isInteger(a.from) && a.from > 0 ? a.from : 0;
    const there = () => r.base + r.buf.length;
    const mode = `${r.pty}${r.echo}${r.raw}`;
    const wait = Math.min(Number(a.wait) || 0, 20_000);
    if (wait && there() <= from && !r.done && `${a.mode ?? mode}` === mode) {
      await new Promise((done) => { const t = setTimeout(done, wait); r.waiting.push(() => { clearTimeout(t); done(); }); });
      // A moment more, so a burst of lines is one answer.
      await new Promise((done) => setTimeout(done, 40));
    }
    r.seen = now();
    const at = Math.min(Math.max(from, r.base), there());
    const piece = r.buf.subarray(at - r.base, at - r.base + 512 * 1024);
    const to = at + piece.length;
    return { from: at, to, data: piece.toString('base64'), pty: r.pty, echo: r.echo, raw: r.raw, done: r.done && to === there(), code: r.code, note: r.note };
  }
  return { call, size: () => runs.size, close: () => { for (const r of runs.values()) if (!r.done) r.handle.kill(); runs.clear(); clearInterval(timer); timer = null; } };
}
