// What the web server did with each message a page sent with an id of its own (web/outbox.js): so the same message
// sent again, because the answer to the first try was lost, is never sent twice. Kept on disk, so it holds across the
// server starting again for an update.
//
// An id is `going` from just before the message is sent until the server has its outcome, then `done` with the answer
// the page was given (a refusal isn't kept: the page may try again). A repeat of one that is done gets that answer
// again; one still going in this server waits for it; one left going by a server that stopped mid-send is sent again
// only when the way it went can't send twice (`safe`), and otherwise answered as maybe sent, for the person to decide.
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';

export const SENT = { max: 500, keepMs: 3 * 86_400_000 };
export const SENT_PATHS = new Set(['chat-send', 'task-send', 'task-start', 'chat-answer']);
export const sentId = (v) => (typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/.test(v) ? v : null);
export const MAYBE = 'This may already have been sent: Channels stopped while sending it. Check the conversation.';

export function createSentLedger({ file = null, now = Date.now, max = SENT.max, keepMs = SENT.keepMs, log = () => {} } = {}) {
  let ids = {};
  try { const j = JSON.parse(readFileSync(file, 'utf8')); if (j && typeof j.ids === 'object' && j.ids) ids = j.ids; } catch { /* none yet */ }
  const going = new Map(); // id → promise of { code, body }, in this server
  const save = () => {
    // Bounded: by age, then by count (the oldest go first).
    const t = now();
    const keep = Object.entries(ids).filter(([, r]) => t - r.at < keepMs).sort((a, b) => a[1].at - b[1].at).slice(-max);
    ids = Object.fromEntries(keep);
    if (!file) return;
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.tmp`;
      const fd = openSync(tmp, 'w', 0o600);
      try { writeSync(fd, JSON.stringify({ ids })); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(tmp, file);
    } catch (err) { log(`sent ledger: ${err.message}`); }
  };
  return {
    get: (id) => ids[id] ?? null,
    get size() { return Object.keys(ids).length; },
    // Sends `go` (which answers { code, body }) once for the id. `safe`: sending it again can't send it twice.
    async once(id, { path, safe = false }, go) {
      const had = ids[id];
      if (had?.state === 'done') return { code: had.code, body: { ...had.body, again: true } };
      if (going.has(id)) return going.get(id);
      if (had?.state === 'going' && !had.safe) return { code: 409, body: { error: MAYBE, maybe: true } };
      ids[id] = { at: now(), path, state: 'going', safe: Boolean(safe) };
      save();
      const p = (async () => {
        let out;
        try { out = await go(); } catch (err) { out = { code: 400, body: { error: err.message } }; }
        // Said yes to: kept with its answer. Said no to: forgotten, so it may be sent again.
        if (out.code >= 200 && out.code < 300) ids[id] = { at: now(), path, state: 'done', code: out.code, body: out.body };
        else delete ids[id];
        save();
        return out;
      })();
      going.set(id, p);
      try { return await p; } finally { going.delete(id); }
    },
  };
}
