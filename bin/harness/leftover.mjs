// A task that is still in a hidden terminal from before the session host ran tasks. Nothing starts or opens such a
// terminal any more; until the host takes the task over (bin/hosted.mjs, moveTask), where it stands is read here from
// what Claude Code writes: its running process's record (~/.claude/sessions) and its transcript, whose last message is
// read the way Claude Code's background worker reads it (endOf).
import { existsSync, readFileSync, statSync } from 'node:fs';

const oneLine = (s) => `${s ?? ''}`.replace(/\s+/g, ' ').trim();
const cut = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

// ---------- where a session with no job stands ----------

// How a finished turn's last message reads, as Claude Code's background worker reads it (2.1.332): a "failed: …" line
// is a failure; "needs input: …", "blocked: …" or "I'm blocked: …" is a question for the user, unless it says nothing
// is needed from them; a message that ends with a question asks it (its last sentence); a "please confirm"-style ask
// in its last sentence asks too. Anything else is done, with "result: …" as its result when it gives one.
// Answers { state: 'done' | 'blocked' | 'failed', needs?, detail, result? }.
const MARK = (word) => new RegExp(String.raw`(?:^|\n)\s*${word}\s*[:—–-]\s*(.{3,200}?)(?=\n|$)`, 'gi');
const ASK_VERB = /\b(please (?:run|provide|confirm|clarify|choose|let me know)|let me know (?:which|what|how|when)|which (?:option|approach|one)|should I (?:proceed|continue|use))\b/i;
const NOTHING_NEEDED = /\bnothing (?:needed|required) from you\b|\bno(?: user)? action (?:needed|required)\b/i;
const stripFences = (s) => s.replace(/```[\s\S]*?(?:```|$)/g, (m) => ' '.repeat(m.length));
export function endOf(text) {
  const all = `${text ?? ''}`.trim();
  if (!all) return { state: 'done', detail: '' };
  const plain = stripFences(all);
  const tail = plain.slice(-800);
  const lastOf = (re) => { let hit = null; for (const m of tail.matchAll(re)) hit = m; return hit; };
  const result = lastOf(/(?:^|\n)\s*result:\s*(.+?)\s*(?=\n|$)/gi);
  const failed = lastOf(MARK('failed'));
  const blocked = [MARK('needs input'), MARK('blocked'), /\bI'?m blocked\s*[:—–-]\s*(.{3,200}?)(?=\n|$)/gi].map(lastOf).filter(Boolean).sort((a, b) => b.index - a.index)[0] ?? null;
  const resultText = result ? cut(result[1].trim(), 200) : null;
  const marker = [failed && { state: 'failed', m: failed }, blocked && { state: 'blocked', m: blocked }].filter(Boolean).sort((a, b) => b.m.index - a.m.index)[0];
  if (marker && (!result || marker.m.index > result.index)) {
    const said = cut(marker.m[1].trim(), 200);
    if (marker.state === 'failed') return { state: 'failed', detail: said };
    if (!NOTHING_NEEDED.test(tail)) return { state: 'blocked', needs: said, detail: said };
  }
  if (resultText) return { state: 'done', detail: resultText, result: resultText };
  if (/[?？]\s*$/.test(tail) && tail.replace(/[?？\s]+$/, '').length >= 4) {
    const at = Math.max(tail.lastIndexOf('\n'), tail.lastIndexOf('. '), tail.lastIndexOf('! '), tail.lastIndexOf('? ', tail.length - 2));
    const q = cut(tail.slice(at + 1).trim(), 200);
    return { state: 'blocked', needs: q, detail: q };
  }
  const at = Math.max(0, tail.lastIndexOf('. '), tail.lastIndexOf('! '), tail.lastIndexOf('? '), tail.lastIndexOf('\n'));
  const last = tail.slice(at).replace(/^[.!?\s]+/, '');
  const ask = ASK_VERB.exec(last);
  if (ask) { const q = cut(last.slice(ask.index).trim(), 200); return { state: 'blocked', needs: q, detail: q }; }
  return { state: 'done', detail: cut(oneLine(all.split('\n').filter((l) => l.trim()).pop() ?? ''), 200) };
}

// The record a background job would keep, for a session that runs (or ran) in a terminal: the fields readJobs gives.
// `live` is its process's record (readLive), `file` its transcript, `turn` turnEnd(file) and `last` its last message
// (parseTranscript's). Working while its process says busy and its turn hasn't ended; once the turn has ended, what
// its last message says (endOf); a turn cut off with no process left, stopped. `work` grows with the transcript, as a
// job's timeline grows with its work.
export function termJob({ sessionId, live = null, file = null, turn = { ended: null, at: null, touchedAt: null }, last = null }) {
  let size = 0;
  try { size = file ? statSync(file).size : 0; } catch { size = 0; }
  const base = { job: null, terminal: true, cwd: live?.cwd ?? null, name: live?.name ?? '', nameSource: live?.nameSource ?? null, inFlight: 0, transcript: file && existsSync(file) ? file : null, bridge: live?.bridge ?? null, work: size, sessionId };
  const at = turn.at ?? (turn.touchedAt ? new Date(turn.touchedAt).toISOString() : null);
  // A turn under way: its process busy (or on a dialog) before the turn's end is written. One idle with no end
  // written (a turn the user interrupted) is over.
  if (turn.ended !== true && live && live.status !== 'idle') return { ...base, state: 'working', detail: '', needs: null, result: null, updatedAt: at };
  if (turn.ended === false && !live) return { ...base, state: 'stopped', detail: 'Its terminal closed in the middle of a turn', needs: null, result: null, updatedAt: at };
  if (turn.ended == null && !last) return { ...base, state: 'done', detail: '', needs: null, result: null, updatedAt: at };
  const end = endOf(last?.text ?? '');
  return { ...base, state: end.state, detail: end.detail ?? '', needs: end.needs ?? null, result: end.state === 'done' ? (end.result ?? last?.text ?? null) : null, updatedAt: at };
}

// Read once for each look: the session's transcript, its end, and its last message. Kept by session id and
// transcript size, so a list or a tick that looks at many tasks reads each transcript only when it grew.
const seen = new Map();
export function termJobOf({ home, sessionId, live, findTranscript, turnEnd, parseTranscript }) {
  const file = findTranscript(home, sessionId);
  let key = null;
  try { const st = statSync(file); key = `${st.size}:${st.mtimeMs}`; } catch { key = null; }
  const was = seen.get(sessionId);
  let turn;
  let last;
  if (was && key && was.key === key && was.idle === (live?.status === 'idle')) ({ turn, last } = was);
  else {
    turn = turnEnd(file);
    last = null;
    if (turn.ended === true || (live && live.status === 'idle')) { try { last = parseTranscript(readFileSync(file, 'utf8')).last; } catch { last = null; } }
    if (key) seen.set(sessionId, { key, turn, last, idle: live?.status === 'idle' });
  }
  return termJob({ sessionId, live, file, turn, last });
}
