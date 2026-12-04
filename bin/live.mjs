// What a session's running commands have printed so far. Claude Code writes each command's output to a file as it
// runs, `<tmp>/claude-<uid>/<folder>/<session>/tasks/<id>.output`, for one it waits on as for one left running. Only
// a command left running is named in the transcript, and only once it has answered; for one still waited on, its
// file is the one made after the call. Plain functions over a folder, knowing nothing of the web app: the computer a
// task runs on can use them to answer for it (bin/far.mjs `task-output`).
import { createHash } from 'node:crypto';
import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const LIVE = { bytes: 16_000, early: 1500, calls: 8 };

// Where Claude Code keeps a running session's files on this computer.
export const claudeTmp = ({ env = process.env, platform = process.platform, uid = process.getuid?.() ?? 0 } = {}) => join(env.CLAUDE_CODE_TMPDIR || (platform === 'darwin' ? '/private/tmp' : '/tmp'), `claude-${uid}`);

// The session's folders of output files: one for each folder it has worked in.
export function taskDirs(session, base = claudeTmp()) {
  if (!/^[\w-]{8,64}$/.test(session)) return [];
  let names = [];
  try { names = readdirSync(base); } catch { return []; }
  return names.map((n) => join(base, n, session, 'tasks')).filter((d) => { try { return statSync(d).isDirectory(); } catch { return false; } });
}

// The end of a file: its last `bytes`, from a whole line where there is one.
export function tailOf(file, bytes = LIVE.bytes) {
  try {
    const size = statSync(file).size;
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(Math.min(size, bytes));
      readSync(fd, buf, 0, buf.length, size - buf.length);
      const text = buf.toString('utf8');
      if (size <= bytes) return text;
      const nl = text.indexOf('\n');
      return `… earlier output left out\n${nl >= 0 && nl < text.length - 1 ? text.slice(nl + 1) : text}`;
    } finally { closeSync(fd); }
  } catch { return ''; }
}

// A progress bar rewrites its line, and tools colour their words: what a page shows is how it would read in a
// terminal, as plain text.
export const plainOutput = (s) => `${s ?? ''}`
  .replace(/\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)/g, '')
  .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
  .replace(/\r+\n/g, '\n')
  .replace(/[^\n]*\r(?!$)/g, '');

const filesIn = (dirs) => dirs.flatMap((d) => {
  let names = [];
  try { names = readdirSync(d); } catch { return []; }
  return names.filter((n) => /^[\w-]+\.output$/.test(n)).map((n) => {
    try { const st = statSync(join(d, n)); return { id: n.slice(0, -7), file: join(d, n), born: st.birthtimeMs || st.ctimeMs }; } catch { return null; }
  }).filter(Boolean);
});

// What each running command has printed: `calls` are those under way ({ use, at }), `taken` the ids of the files
// already spoken for (commands left running). Answers { use: { out } } for the calls whose file is there.
export function liveOutputs(session, calls, { taken = [], base = claudeTmp(), bytes = LIVE.bytes } = {}) {
  const wanted = (calls ?? []).filter((c) => typeof c?.use === 'string' && Number.isFinite(Date.parse(c.at ?? ''))).slice(-LIVE.calls).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (!wanted.length) return {};
  const used = new Set(taken);
  const files = filesIn(taskDirs(session, base)).filter((f) => !used.has(f.id)).sort((a, b) => a.born - b.born);
  const out = {};
  for (const c of wanted) {
    const i = files.findIndex((f) => f.born >= Date.parse(c.at) - LIVE.early);
    if (i < 0) continue;
    const [f] = files.splice(i, 1);
    out[c.use] = { out: plainOutput(tailOf(f.file, bytes)) };
  }
  return out;
}

export const TURN = { settleMs: 100, waitMs: 15_000 };

// The reply a hosted session is writing and what its turn is doing (bin/host/progress.mjs), for someone who asks
// again and again (another computer's web app, through bin/remote.mjs): answered once it differs from `had`, the
// mark of the last answer, or after `wait` ms, as { mark, partial, doing, over }; `over` when there is no turn to
// watch. `client` is the session host's; it is watched only while a call waits, so nothing is left running between
// calls or after the last.
export function turnNow(client, id, { had = '', wait = 0, settleMs = TURN.settleMs } = {}) {
  return new Promise((done) => {
    let partial = '';
    let doing = null;
    let over = false;
    let ready = false;
    let ended = false;
    let stop = null;
    let timer = null;
    let settle = null;
    const markOf = () => createHash('sha1').update(JSON.stringify([partial, doing, over])).digest('hex').slice(0, 16);
    const answer = () => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      clearTimeout(settle);
      stop?.();
      done({ mark: markOf(), partial, doing, over });
    };
    const changed = () => { if (ready && (over || markOf() !== had)) answer(); };
    const idle = (h) => !h || h.gone || !h.live || h.state === 'idle';
    const end = () => { over = true; partial = ''; doing = null; };
    stop = client.watch((e) => {
      if (e.type === 'hello') {
        if (idle(e.sessions?.find((h) => h.id === id))) end();
        // What is being written and done now follows the hello at once: a moment for it to arrive.
        settle = setTimeout(() => { ready = true; changed(); }, settleMs);
        return;
      }
      if (e.type === 'session') {
        if (e.session?.id !== id || !idle(e.session)) return;
        end();
      } else if (e.id !== id) return;
      else if (e.type === 'partial') partial = `${e.text ?? ''}`;
      else if (e.type === 'progress') {
        const { type: _, id: __, ...at } = e;
        doing = at.phase ? at : null;
      } else return;
      changed();
    }, { up: (is) => { if (!is) { end(); answer(); } } });
    if (ended) stop();
    else timer = setTimeout(answer, Math.max(settleMs * 2, Math.min(Number(wait) || 0, TURN.waitMs)));
  });
}
