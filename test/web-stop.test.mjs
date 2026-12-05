// Stop as the page holds it (web/stop.js): shown at once, held against older news, let go when the session's own news
// agrees or a new turn starts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeHosted, newerHosted, STOP, stopShown } from '../web/stop.js';

const now = 1_000_000;

test('asked and not answered: "Stopping…", whatever the news says, until it is late', () => {
  const stop = { at: now, phase: 'asking' };
  assert.equal(stopShown(stop, { busy: true, now }), 'stopping');
  assert.equal(stopShown(stop, { busy: false, now }), 'stopping');
  assert.equal(stopShown({ ...stop, late: true }, { busy: true, now: now + STOP.lateMs + 1 }), null, 'a late one shows the session as it is');
  assert.equal(stopShown(null, { busy: true, now }), null);
});

test('answered: drawn as stopped while older news still says working, and let go once the news agrees', () => {
  const stop = { at: now, phase: 'done', done: now + 30, n: 500 };
  assert.equal(stopShown(stop, { busy: true, hosted: { n: 400, working: true }, now: now + 40 }), 'stopped', 'a view from before the stop');
  assert.equal(stopShown(stop, { busy: true, hosted: { n: 600, working: false }, now: now + 40 }), 'stopped', 'the host agrees; the conversation hasn’t caught up');
  assert.equal(stopShown(stop, { busy: false, hosted: { n: 600, working: false }, now: now + 40 }), null, 'all agree');
  assert.equal(stopShown(stop, { busy: true, now: now + 30 + STOP.holdMs + 1 }), null, 'not held for ever');
});

test('a new turn after the stop shows as working at once', () => {
  const stop = { at: now, phase: 'done', done: now + 30, n: 500 };
  assert.equal(stopShown(stop, { busy: true, hosted: { n: 501, working: true }, now: now + 40 }), null);
  // Without stamps (a task on another computer) only its news agreeing, or the hold running out, lets it go.
  assert.equal(stopShown({ ...stop, n: null }, { busy: true, hosted: { working: true }, now: now + 40 }), 'stopped');
  assert.equal(stopShown(stop, { busy: true, hosted: { n: 900, working: true, down: true }, now: now + 40 }), 'stopped', 'a host that isn’t there says nothing');
});

test('the host’s views: the newest of each is kept, by the list or by an event', () => {
  const a = { n: 10, working: true };
  const b = { n: 20, working: false };
  assert.equal(newerHosted(a, b), b);
  assert.equal(newerHosted(b, a), b);
  assert.equal(newerHosted(undefined, a), a);
  assert.equal(newerHosted(a, null), a);
  const far = { working: true, where: 'laptop' };
  assert.equal(newerHosted(b, far), far, 'one without a stamp is taken as it comes');
  assert.deepEqual(mergeHosted({ s1: b, gone: a }, { s1: a, s2: far }), { s1: b, s2: far }, 'one the list no longer has is dropped');
  assert.deepEqual(mergeHosted(undefined, { s1: a }), { s1: a });
});
