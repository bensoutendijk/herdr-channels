// Dictation through Claude Code's own system: the page records, and a headless Claude Code on this computer turns
// the sound into words with its `dictate` request (the service and the sign-in of /voice). Nothing here talks to a
// speech service or reads a sign-in itself.
//
// Claude Code answers that request only for programs it chooses to (in 2.1.337, its VS Code extension), so each
// version is asked once whether it answers this one. While it doesn't, dictation is off and `state()` says why.
import { spawn, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';

export const DICTATE = { checkMs: 10 * 60_000, retryMs: 60_000, answerMs: 20_000, idleMs: 20_000, frame: 64_000, most: 3, maxSeconds: 600, bodyMax: 2_000_000 };

const ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--strict-mcp-config'];

// Why there is no dictation, in words for the person.
export const OFF = {
  closed: 'Dictation is off for now: Claude Code keeps its dictation for its own apps. It comes back here by itself when a Claude Code update opens it.',
  provider: 'Claude’s dictation needs a Claude.ai sign-in, and Claude Code on this computer uses another provider.',
  not_signed_in: 'Claude’s dictation needs Claude Code on this computer signed in with a Claude.ai account.',
  policy: 'Dictation is turned off by your organization’s policy.',
  nonessential_traffic: 'Dictation is off because Claude Code is set to send only essential traffic.',
  not_available_here: 'Claude Code can’t dictate on this computer.',
  launcher_started: 'Claude Code can’t dictate on this computer.',
  started_by_session: 'Claude Code can’t dictate on this computer.',
  silent: 'Claude Code on this computer didn’t answer, so there is no dictation right now.',
  nowhere: 'This page’s server has no Claude Code to dictate with.',
  looking: 'Checking whether Claude Code can dictate here.',
};
// Why one dictation ended early.
const ENDED = {
  limits_pending: 'Claude’s speech service wasn’t ready. Try again.',
  connection_failed: 'Claude’s speech service couldn’t be reached. Try again.',
  not_started: 'Listening stopped: it went too long without sound reaching Claude Code.',
};

// One headless Claude Code to send requests to. `request(body)` answers { ok, response } or { ok: false, error }.
export function openHelper({ bin, cwd, env = process.env, spawner = spawn, answerMs = DICTATE.answerMs }) {
  const kid = spawner(bin, ARGS, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
  const waiting = new Map();
  let n = 0;
  let buf = '';
  let gone = false;
  const settle = (id, answer) => { const w = waiting.get(id); if (!w) return; waiting.delete(id); clearTimeout(w.timer); w.done(answer); };
  const over = (error) => { gone = true; for (const id of [...waiting.keys()]) settle(id, { ok: false, error, silent: true }); };
  kid.on('error', (err) => over(err.message));
  kid.on('exit', () => over('Claude Code stopped.'));
  kid.stdin.on('error', () => {});
  kid.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      let r;
      try { r = JSON.parse(line); } catch { continue; }
      if (r?.type !== 'control_response') continue;
      const a = r.response ?? {};
      settle(a.request_id, a.subtype === 'success' ? { ok: true, response: a.response ?? {} } : { ok: false, error: `${a.error ?? 'refused'}` });
    }
  });
  return {
    request: (body) => new Promise((done) => {
      if (gone) { done({ ok: false, error: 'Claude Code stopped.', silent: true }); return; }
      const id = `dictate:${++n}`;
      waiting.set(id, { done, timer: setTimeout(() => settle(id, { ok: false, error: 'Claude Code didn’t answer.', silent: true }), answerMs) });
      try { kid.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: id, request: body })}\n`); } catch { settle(id, { ok: false, error: 'Claude Code stopped.', silent: true }); }
    }),
    close: () => {
      if (gone) return;
      gone = true;
      try { kid.stdin.end(); } catch { /* gone */ }
      setTimeout(() => { try { kid.kill(); } catch { /* gone */ } }, 500).unref?.();
    },
  };
}

const versionOf = (bin, env) => new Promise((done) => {
  execFile(bin, ['--version'], { env, timeout: 15_000 }, (err, out) => done(err ? null : `${out}`.trim() || null));
});

// `bin` is the Claude Code to ask, started in `cwd`. `onChange` is called when dictation turns on or off.
export function createDictation({ bin, cwd, env = process.env, spawner = spawn, version = () => versionOf(bin, env), log = () => {}, onChange = () => {}, now = Date.now, ...times }) {
  const T = { ...DICTATE, ...times };
  const open = () => openHelper({ bin, cwd, env, spawner, answerMs: T.answerMs });
  let known = { on: false, why: OFF.looking, version: undefined, at: 0, firm: false };
  let looking = null;
  const live = new Map(); // id → { helper, timer, chain }

  const set = (next) => {
    const changed = next.on !== known.on || next.why !== known.why;
    known = { ...next, at: now() };
    if (changed) { log(`dictation: ${next.on ? 'on' : `off (${next.why})`}`); onChange(state()); }
  };
  const state = () => ({ on: known.on, why: known.on ? null : known.why });

  // Whether this Claude Code answers a dictation started by this program: one is started and thrown away.
  async function probe(v) {
    let helper;
    try { helper = open(); } catch (err) { log(`dictation: ${err.message}`); return { on: false, why: OFF.silent, version: v, firm: false }; }
    try {
      const r = await helper.request({ subtype: 'dictate', op: 'start', max_seconds: 5 });
      if (!r.ok) return r.silent ? { on: false, why: OFF.silent, version: v, firm: false } : { on: false, why: OFF.closed, version: v, firm: true };
      if (r.response.status === 'ok') { await helper.request({ subtype: 'dictate', op: 'cancel' }); return { on: true, why: null, version: v, firm: true }; }
      const reason = r.response.reason;
      // The service being out of reach for a moment says nothing about whether dictation is there.
      if (ENDED[reason]) return { on: true, why: null, version: v, firm: false };
      return { on: false, why: OFF[reason] ?? OFF.not_available_here, version: v, firm: true };
    } finally { helper.close(); }
  }
  // Asked again when Claude Code's version changes, and now and then besides (a sign-in or a policy can change).
  function look({ force = false } = {}) {
    if (looking) return looking;
    if (!force && known.version !== undefined && now() - known.at < (known.firm ? T.checkMs : T.retryMs)) return Promise.resolve(state());
    looking = (async () => {
      try {
        const v = await version().catch(() => null);
        if (!force && v && v === known.version && known.firm && known.why === OFF.closed) { known.at = now(); return state(); }
        set(await probe(v));
      } catch (err) { log(`dictation: ${err.message}`); set({ on: false, why: OFF.silent, version: null, firm: false }); }
      return state();
    })().finally(() => { looking = null; });
    return looking;
  }

  const end = (id) => { const d = live.get(id); if (!d) return; live.delete(id); clearTimeout(d.timer); d.helper.close(); };
  const touch = (id) => { const d = live.get(id); if (!d) return; clearTimeout(d.timer); d.timer = setTimeout(() => end(id), T.idleMs); d.timer.unref?.(); };
  // What the page is told of one answer: the words so far, and whether it is over.
  const told = (id, r) => {
    if (!r.ok) { end(id); return { text: '', interim: '', done: true, error: r.silent ? OFF.silent : OFF.closed }; }
    const a = r.response;
    if (a.status === 'ok') { if (a.done) end(id); return { text: `${a.text ?? ''}`, interim: `${a.interim ?? ''}`, done: Boolean(a.done) }; }
    end(id);
    const text = `${a.text ?? ''}`;
    return { text, interim: '', done: true, ...(text && a.reason === 'not_started' ? {} : { error: ENDED[a.reason] ?? OFF[a.reason] ?? 'Listening stopped.' }) };
  };
  // One request at a time for each dictation, in the order asked.
  const next = (id, run) => {
    const d = live.get(id);
    if (!d) return Promise.resolve({ text: '', interim: '', done: true, error: ENDED.not_started });
    touch(id);
    const p = d.chain.then(run);
    d.chain = p.catch(() => {});
    return p;
  };

  return {
    state: () => { look().catch(() => {}); return state(); },
    look,
    live: () => live.size,
    async begin({ language = null } = {}) {
      if (!(await look()).on) return { error: known.why };
      if (live.size >= T.most) return { error: 'Too many dictations are going at once. Finish one first.' };
      const id = randomUUID();
      let helper;
      try { helper = open(); } catch { return { error: OFF.silent }; }
      live.set(id, { helper, timer: null, chain: Promise.resolve() });
      const out = await next(id, async () => {
        const r = await helper.request({ subtype: 'dictate', op: 'start', max_seconds: T.maxSeconds, ...(language ? { language } : {}) });
        // A Claude Code that stopped answering this program (an update, between two looks) turns dictation off.
        if (!r.ok && !r.silent) set({ on: false, why: OFF.closed, version: null, firm: false });
        return told(id, r);
      });
      return out.error ? out : { id, ...out };
    },
    // Sound: 16 kHz, one channel, 16-bit little-endian samples.
    audio: (id, pcm) => next(id, async () => {
      const d = live.get(id);
      let out = { text: '', interim: '', done: false };
      const even = pcm.length - (pcm.length % 2);
      for (let at = 0; at < even && live.has(id); at += T.frame) {
        out = told(id, await d.helper.request({ subtype: 'dictate', op: 'audio', pcm: pcm.subarray(at, Math.min(even, at + T.frame)).toString('base64') }));
      }
      return out;
    }),
    stop: (id) => next(id, async () => {
      const out = told(id, await live.get(id).helper.request({ subtype: 'dictate', op: 'stop' }));
      end(id);
      return { ...out, done: true };
    }),
    cancel: (id) => { const d = live.get(id); if (d) { d.helper.request({ subtype: 'dictate', op: 'cancel' }).catch(() => {}); end(id); } return { text: '', interim: '', done: true }; },
    close: () => { for (const id of [...live.keys()]) end(id); },
  };
}
