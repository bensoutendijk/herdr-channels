// "Continue when the limit resets": a conversation stopped by a usage limit is told to carry on once the limit is
// over. The web server keeps the waits (and writes them down, so an update or a restart doesn't lose one), and
// sends the words itself, so no page has to stay open.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';

export const WAIT = { words: 'Continue where you left off.', after: 60_000, again: 5 * 60_000, tries: 3, everyMs: 20_000, longest: 8 * 24 * 3_600_000 };

// When a limit is over, in ms: what the session itself said of it, else the fullest limit of the account. Null when
// neither says a time still to come.
export function resetOf({ limit = null, limits = [], now = Date.now() } = {}) {
  const said = limit?.resetsAt ? limit.resetsAt * (limit.resetsAt < 1e12 ? 1000 : 1) : null;
  const full = limits.filter((l) => l.percent >= 100 && l.resets).map((l) => Date.parse(l.resets));
  // Every full limit has to be over: the last of them.
  const at = said && said > now ? said : full.length ? Math.max(...full) : null;
  return at && at > now && at - now <= WAIT.longest ? at : null;
}

// `send({ key, channel, ref })` writes WAIT.words to the conversation, or throws with why it couldn't.
export function createLimitWaits({ file = null, send, changed = () => {}, log = () => {}, now = () => Date.now() }) {
  const waits = new Map(); // key (chat:<channel> | task:<ref>) → { channel?, ref?, at, due, tries, error? }
  try { for (const [k, w] of Object.entries(JSON.parse(readFileSync(file, 'utf8')))) if (Number.isFinite(w?.at)) waits.set(k, w); } catch { /* none yet */ }
  const save = () => {
    if (!file) return;
    try { writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(waits)), { mode: 0o600 }); renameSync(`${file}.tmp`, file); } catch (err) { log(`limit waits: ${err.message}`); }
  };
  const done = () => { save(); changed(); };
  const going = new Set();
  async function tick() {
    for (const [key, w] of [...waits]) {
      if (w.error && w.tries >= WAIT.tries) continue;
      if (now() < w.due || going.has(key)) continue;
      going.add(key);
      try {
        await send({ key, channel: w.channel, ref: w.ref });
        if (waits.get(key) === w) waits.delete(key);
      } catch (err) {
        w.tries += 1;
        w.error = err.message;
        w.due = now() + WAIT.again;
        log(`limit wait ${key}: ${err.message}`);
      } finally { going.delete(key); }
      done();
    }
  }
  return {
    tick,
    add(key, { channel, ref, at }) { waits.set(key, { ...(ref ? { ref } : { channel }), at, due: at + WAIT.after, tries: 0 }); done(); },
    // Taken back, or the person wrote first.
    cancel(key) { if (waits.delete(key)) done(); },
    get size() { return waits.size; },
    // What a page is told: when each will continue, and why one couldn't.
    view: () => Object.fromEntries([...waits].map(([k, w]) => [k, { at: w.at, ...(w.error && w.tries >= WAIT.tries ? { error: w.error } : {}) }])),
  };
}
