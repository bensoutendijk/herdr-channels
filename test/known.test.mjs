// What the page says of a task on another computer, from how fresh what it knows is: one whose computer can't be
// reached isn't drawn as working, what runs beside it is drawn as last seen, and "Starting" is said only at the start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KNOWN, knownOf, standOf } from '../web/text.js';
import { awayLine, jobLine, workHtml, WORK } from '../web/work.js';
import { reachOf } from '../bin/remote.mjs';
import { createFar } from '../bin/far.mjs';

const now = Date.parse('2026-12-04T12:00:00Z');
const ago = (ms) => new Date(now - ms).toISOString();
const far = { machine: 'mac2', session_id: 's1', standing: 'working' };

test('what is known of a task: as it is here, as its computer last said elsewhere', () => {
  assert.equal(knownOf({ machine: 'hub' }, { here: 'hub', now }).far, false);
  assert.equal(knownOf({ machine: 'cloud' }, { here: 'hub', now }).far, false);
  // The list says the computer is away: the task's own word wins over the machines list.
  assert.equal(knownOf(far, { here: 'hub', machines: [{ name: 'mac2', connected: false }], now }).down, true);
  assert.equal(knownOf({ ...far, reach: { connected: true, heard_at: ago(5000) } }, { here: 'hub', machines: [{ name: 'mac2', connected: false }], now }).down, false);
  // Nothing said either way: not taken as away.
  assert.equal(knownOf(far, { here: 'hub', now }).down, false);
  const old = knownOf({ ...far, reach: { connected: true, heard_at: ago(KNOWN.oldMs + 1000) } }, { here: 'hub', now });
  assert.deepEqual([old.down, old.old], [false, true]);
});

test('one last seen working on a computer out of reach isn’t working: it says so, with a still ring', () => {
  const k = knownOf({ ...far, reach: { connected: false, heard_at: ago(3 * 60_000) } }, { here: 'hub', now });
  const s = standOf(far, k, now);
  assert.equal(s.words, 'Can’t reach mac2 · was working 3m ago');
  assert.deepEqual([s.busy, s.ring, s.away], [false, 'a', true]);
  // Just cut off.
  assert.equal(standOf(far, { ...k, heard: ago(10_000) }, now).words, 'Can’t reach mac2 · was working just now');
  // One that had finished keeps that, and says it is as of the last look once that is old.
  const ready = { ...far, standing: 'ready' };
  assert.equal(standOf(ready, { ...k, old: false }, now).words, 'Ready for review');
  assert.equal(standOf(ready, { ...k, old: true }, now).words, 'Ready for review · as of 3m ago');
  assert.equal(standOf({ ...far, standing: 'needs' }, { ...k, old: true }, now).words, 'Needs you · as of 3m ago');
  // Reachable and fresh: as before.
  assert.deepEqual(standOf(far, { far: true, down: false, old: false }, now), { words: 'Working', cls: 'acc-tx', ring: 'w', busy: true });
  assert.equal(standOf(far, { far: true, down: false, old: true, heard: ago(4 * 60_000) }, now).words, 'Working · as of 4m ago');
  assert.equal(standOf({ ...far, dismissed: true }, k, now).words, 'Resolved');
});

test('the list row says whether its computer answers, and when it last said where the task stands', () => {
  const cache = { machines: [{ name: 'mac2', connected: true }, { name: 'mac3', connected: false }], tasks: { 'mac2/s1': { row: {} } }, at: { mac2: ago(4000) }, errors: {} };
  assert.deepEqual(reachOf(cache, { machine: 'mac2', session_id: 's1' }), { connected: true, heard_at: ago(4000) });
  assert.deepEqual(reachOf(cache, { machine: 'mac2', session_id: 's2' }), { connected: true, heard_at: null });
  assert.deepEqual(reachOf(cache, { machine: 'mac3', session_id: 's1' }), { connected: false, heard_at: null });
  // Said to be connected, but it didn't answer the look.
  assert.equal(reachOf({ ...cache, errors: { mac2: 'timed out' } }, { machine: 'mac2', session_id: 's1' }).connected, false);
  assert.equal(reachOf({ machines: [], tasks: {}, at: {} }, { machine: 'mac2', session_id: 's1' }).connected, null);
});

test('"Starting" only in a helper’s first seconds; after that, with no word, that is what is said', () => {
  const j = { id: 'h1', kind: 'agent', name: 'helper', at: ago(3000), state: 'running' };
  assert.equal(jobLine(j, {}, null, now), 'Starting');
  assert.equal(jobLine({ ...j, at: ago(WORK.startMs + 1000) }, {}, null, now), 'No word from it yet');
  assert.equal(jobLine({ ...j, at: ago(86_000) }, {}, 'mac2', now), 'mac2 isn’t sending what it does');
  assert.equal(jobLine(j, { steps: 2 }, null, now), 'Thinking · 2 steps');
});

test('the strip of a session whose computer can’t be reached is as last seen: no clocks, no spinners', () => {
  const th = { session: 's1', working: true, jobs: [
    { id: 'h1', kind: 'agent', name: 'helper', at: ago(86_000), state: 'running' },
    { id: 'c1', kind: 'command', name: 'ticks', command: 'sleep 40', at: ago(60_000), state: 'running' },
  ] };
  const live = { h1: { doing: 'Ran ls', steps: 1 }, c1: { doing: 'tick 3' } };
  const shown = workHtml({ sid: 's1', th, live, now });
  assert.match(shown, /1 helper working, 1 command running/);
  assert.match(shown, /data-since/);
  const away = workHtml({ sid: 's1', th, live, now, unseen: 'mac2', away: { machine: 'mac2', heard: ago(60_000) } });
  assert.match(away, /Can’t reach mac2 · as last seen 1m ago, 1 helper and 1 command were running/);
  assert.doesNotMatch(away, /data-since|st-w/);
  assert.match(away, /Ran ls/);
  assert.match(away, /tick 3/);
  assert.equal(awayLine([th.jobs[1]], { machine: 'mac2' }, now), 'Can’t reach mac2 · as last seen, 1 command was running');
});

test('a computer that is back has its tasks asked again at once, not after their rest', async () => {
  let up = false;
  let asked = 0;
  const f = createFar({ dir: '/nonexistent-far-test', features: ['transcript'], run: async () => { asked += 1; return up ? { code: 0, out: JSON.stringify({ from: 0, to: 0, size: 0, gz: '' }) } : { code: 1, out: '', err: 'offline' }; } });
  await f.sync('mac2/abcdef01');
  assert.ok(f.troubleOf('mac2/abcdef01'));
  assert.equal(f.due('mac2/abcdef01'), false);
  up = true;
  f.wake('mac3');
  assert.equal(f.due('mac2/abcdef01'), false);
  f.wake('mac2');
  assert.equal(f.due('mac2/abcdef01'), true);
  await f.sync('mac2/abcdef01');
  assert.equal(f.troubleOf('mac2/abcdef01'), null);
  assert.equal(asked, 2);
});
