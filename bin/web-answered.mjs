// The answers pages sent to held prompts, by the prompt's id: so that an answer sent again (the page didn't hear back,
// or it loaded again before it did) is taken as done and never delivered twice. Each answer carries an id the page
// made for it (`aid`); the same prompt and the same aid is the same answer. Kept beside the store (web-answered.json),
// so a server started again in the middle of an answer still knows it.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const ANSWERED = { keepMs: 2 * 86_400_000, max: 400 };
const AID = /^[\w-]{6,64}$/;

export const aidOf = (data) => (typeof data?.aid === 'string' && AID.test(data.aid) ? data.aid : null);

// What is kept, pruned: none older than `keepMs`, and only the newest `max`.
export function pruneAnswered(all, now = Date.now(), { keepMs = ANSWERED.keepMs, max = ANSWERED.max } = {}) {
  const live = Object.entries(all ?? {}).filter(([, e]) => e && typeof e.at === 'number' && now - e.at < keepMs);
  return Object.fromEntries(live.sort((a, b) => b[1].at - a[1].at).slice(0, max));
}

// What an answer to `id` with `aid` gets before anything is done with it: { code, body } when it is settled already,
// else null (it goes on). `going` holds the answers this server is delivering now.
export function answeredBefore(all, going, id, aid) {
  const e = all[id];
  if (e?.state === 'done') return aid && e.aid === aid ? { code: 200, body: { ok: true, already: true } } : { code: 409, body: { error: 'That was already answered.', gone: true } };
  const now = going.get(id);
  if (now && now.aid !== aid) return { code: 409, body: { error: 'An answer to that is on its way from somewhere else. Wait a moment.', going: true } };
  return null;
}

// After an answer went: what is said of it. A prompt found gone after this aid's answer had started on its way
// (this server, or one before a restart, was delivering it) was taken by that answer: said as done.
export function answeredAfter(before, code, body) {
  if (code === 409 && before?.state === 'going') return { code: 200, body: { ok: true, already: true } };
  return { code, body };
}

export function createAnswered(dir, { now = Date.now } = {}) {
  const file = dir ? join(dir, 'web-answered.json') : null;
  const going = new Map(); // id → { aid, done: Promise }: delivering now, in this server
  let all = {};
  try { all = pruneAnswered(JSON.parse(readFileSync(file, 'utf8')), now()); } catch { /* none yet */ }
  const save = () => {
    if (!file) return;
    all = pruneAnswered(all, now());
    try { writeFileSync(`${file}.tmp`, `${JSON.stringify(all)}\n`, { mode: 0o600 }); renameSync(`${file}.tmp`, file); } catch { /* kept in memory */ }
  };
  // Runs `deliver` (which answers { code, body }) once for this prompt and answer: the same answer sent again while
  // it goes waits for it, and one sent again after gets what it got.
  async function once(id, aid, deliver) {
    const same = going.get(id);
    if (same && aid && same.aid === aid) {
      const r = await same.done;
      return r.code === 200 ? { code: 200, body: { ok: true, already: true } } : r;
    }
    const settled = answeredBefore(all, going, id, aid);
    if (settled) return settled;
    const before = aid && all[id]?.aid === aid ? all[id] : null;
    if (aid) { all[id] = { aid, state: 'going', at: now() }; save(); }
    const done = (async () => {
      let r;
      try { const d = await deliver(); r = answeredAfter(before, d.code, d.body); } catch (err) { r = { code: 503, body: { error: err.message, maybe: true } }; }
      if (aid && r.code === 200) all[id] = { aid, state: 'done', at: now() };
      // One that may have gone (`maybe`: it was handed on, and no answer came back) is still on its way.
      else if (aid && all[id]?.aid === aid && !r.body?.maybe) delete all[id];
      if (aid) save();
      return r;
    })();
    going.set(id, { aid, done });
    try { return await done; } finally { if (going.get(id)?.done === done) going.delete(id); }
  }
  return { once, read: () => all };
}
