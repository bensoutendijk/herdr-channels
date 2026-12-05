// Stop, as the page holds it: shown the moment it is clicked, before the server has answered, and kept until the
// session's own news agrees, so that nothing older than the Stop puts the stopped turn back on the screen.
//
// A stop is { at, phase: 'asking' | 'done', done, n, late }: asked at `at`; answered at `done`, when the host's own
// view of the session then was stamped `n` (bin/web.mjs keepHosted). Pure: tested in test/web-stop.test.mjs.

// `lateMs`: a stop not answered by then says so; `holdMs`: how long an answered stop outweighs news that still says
// working, when nothing newer than the stop can be told apart from older (a task on another computer).
export const STOP = { lateMs: 10_000, holdMs: 8000 };

// What the page draws of a session given its stop: 'stopping' (asked, not answered: "Stopping…"), 'stopped' (answered:
// drawn as not working, whatever older news says), or null (no stop, or the session's own news has taken over).
// `busy`: whether its news says a turn is under way; `hosted`: the host's latest view of it, if any.
export function stopShown(stop, { busy, hosted = null, now = Date.now() }) {
  if (!stop) return null;
  if (stop.phase === 'asking') return stop.late ? null : 'stopping';
  // Its own news agrees it isn't working: that news is the screen from now on.
  if (!busy) return null;
  // The host said so after the stop, and says it is working: a new turn (a message that waited, one sent since).
  if (hosted && !hosted.down && stop.n != null && hosted.n != null && hosted.n > stop.n && hosted.working) return null;
  if (now - (stop.done ?? stop.at) > STOP.holdMs) return null;
  return 'stopped';
}

// The host's views of its sessions as the page keeps them: each the newest it was told of, by the list or by an event.
// One without a stamp (an older server, a task on another computer) is taken as it comes.
export function newerHosted(had, next) {
  if (!next) return had ?? null;
  if (!had) return next;
  return had.n != null && next.n != null && had.n > next.n ? had : next;
}
export function mergeHosted(had = {}, next = {}) {
  const out = { ...next };
  for (const [id, h] of Object.entries(next ?? {})) out[id] = newerHosted(had?.[id], h);
  return out;
}
