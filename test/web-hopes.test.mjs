// What a click shows before the server has done it (web/hopes.js), and the card an answered request folds to (web/ask.js).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as H from '../web/hopes.js';
import { answeredHtml, answeredWords, askHtml, askState, SKIPPED } from '../web/ask.js';

const list = () => ({
  machine: 'studio',
  marks: {},
  channels: [
    { id: 'ch_a', name: 'alpha', archived_at: null, routines: [{ name: 'daily', enabled: true }], tasks: [{ id: 'studio/1', machine: 'studio', session_id: '1', name: 'One', dismissed: false, unread: true }] },
    { id: 'ch_b', name: 'beta', archived_at: null, tasks: [] },
  ],
});
const clock = () => { let t = 1000; return { now: () => t, go: (ms) => { t += ms; } }; };

test('a change shows on every list the server sends until a list shows it itself', () => {
  const c = clock();
  const hopes = H.createHopes({ now: c.now });
  const h = hopes.add(H.resolving('studio/1'));
  // A list read before the change landed: the task still shows resolved.
  assert.equal(H.task(hopes.apply(list()), 'studio/1').dismissed, true);
  hopes.took(h);
  assert.equal(H.task(hopes.apply(list()), 'studio/1').dismissed, true);
  // The server's list has it: the change is done with, and a later list (reopened elsewhere) is shown as it is.
  const done = list();
  done.channels[0].tasks[0].dismissed = true;
  hopes.apply(done);
  assert.equal(hopes.size, 0);
  assert.equal(H.task(hopes.apply(list()), 'studio/1').dismissed, false);
});

test('a change the server took but its list never shows gives way after a while; one never answered, later', () => {
  const c = clock();
  const hopes = H.createHopes({ now: c.now });
  const took = hopes.add(H.renaming('studio/1', 'Two'));
  hopes.add(H.marking('task:studio/1', { pinned: true }));
  hopes.took(took);
  c.go(H.LATE + 1);
  const d = hopes.apply(list());
  assert.equal(H.task(d, 'studio/1').name, 'One');
  assert.equal(d.marks['task:studio/1'].pinned, true);
  c.go(H.MAX);
  assert.equal(hopes.apply(list()).marks['task:studio/1'], undefined);
  assert.equal(hopes.size, 0);
});

test('a refused change is dropped, and the list is the server’s again', () => {
  const hopes = H.createHopes();
  const h = hopes.add(H.archiving('alpha'));
  assert.ok(hopes.apply(list()).channels[0].archived_at);
  hopes.drop(h);
  assert.equal(hopes.apply(list()).channels[0].archived_at, null);
});

test('each change the page makes, on a list', () => {
  const put = (hope) => { const d = list(); hope.put(d); return d; };
  assert.equal(H.task(put(H.moving('studio/1', 'beta')), 'studio/1') !== null, true);
  assert.deepEqual(put(H.moving('studio/1', 'beta')).channels.map((c) => c.tasks.length), [0, 1]);
  assert.ok(H.moving('studio/1', 'beta').done(put(H.moving('studio/1', 'beta'))));
  assert.equal(H.task(put(H.seeing('studio/1')), 'studio/1').unread, null);
  assert.equal(put(H.marking('channel:ch_a', { unread: false })).marks['channel:ch_a'].unread, false);
  assert.ok(H.marking('channel:ch_a', { unread: false }).done(list()), 'no mark is the same as not unread');
  assert.equal(put(H.archiving('alpha', false)).channels[0].archived_at, null);
  const renamed = put(H.channelSet('ch_a', { name: 'gamma', icon: '🛒' }));
  assert.deepEqual([renamed.channels[0].name, renamed.channels[0].icon], ['gamma', '🛒']);
  assert.ok(H.channelSet('ch_a', { name: 'gamma', icon: '🛒' }).done(renamed));
  const made = put(H.creating('delta'));
  assert.deepEqual(made.channels.at(-1), { id: 'new:delta', name: 'delta', icon: null, archived_at: null, chat: null, tasks: [], routines: [], creating: true });
  assert.equal(put(H.creating('alpha')).channels.length, 2, 'a name the list has already is not made twice');
  assert.equal(put(H.switching('alpha', 'daily', false)).channels[0].routines[0].enabled, false);
});

test('a task being started is a row until the list has the task the server says it made', () => {
  const row = { id: 'starting:1', name: 'Fix it', at: '2026-12-04T10:00:00.000Z', machine: '', ref: null };
  const hope = H.starting('alpha', row);
  const d = list();
  hope.put(d);
  const t = d.channels[0].tasks.at(-1);
  assert.deepEqual([t.id, t.name, t.starting, t.machine, t.standing], ['starting:1', 'Fix it', true, 'studio', 'working']);
  assert.equal(hope.done(d), false);
  // Answered: the row goes by the task's own ref, so the task opened by it is found until the list has it.
  row.ref = 'studio/9';
  const e = list();
  hope.put(e);
  assert.equal(H.task(e, 'studio/9').starting, true);
  const real = list();
  real.channels[0].tasks.push({ id: 'studio/9', machine: 'studio', session_id: '9', name: 'Fix it' });
  assert.ok(hope.done(real));
  hope.put(real);
  assert.equal(real.channels[0].tasks.length, 2, 'not drawn twice');
});

test('an answered request folds to what was answered, saying it is on its way until it is taken', () => {
  const perm = { id: 'p1', kind: 'permission', tool: 'Bash', lines: ['ls'] };
  assert.equal(answeredWords(perm, { decision: 'allow' }), 'Allowed');
  assert.equal(answeredWords(perm, { decision: 'always' }), 'Always allowed');
  assert.equal(answeredWords(perm, { decision: 'deny', said: 'use  git\nstatus' }), 'Denied: “use git status”');
  assert.equal(answeredWords({ ...perm, plan: 'Do it' }, { decision: 'allow', mode: 'acceptEdits' }), 'Starting on the plan');
  assert.equal(answeredWords({ ...perm, plan: 'Do it' }, { decision: 'deny' }), 'Keep planning');
  assert.equal(answeredWords({ id: 'e', kind: 'elicitation', tool: 'x' }, { decision: 'deny' }), 'Declined');
  const q = { id: 'q1', kind: 'question', questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }, { question: 'And?', options: [{ label: 'C' }] }] };
  assert.equal(answeredWords(q, { answers: ['A', SKIPPED] }), 'You answered: A · skipped');
  assert.equal(answeredWords(q, { said: 'neither' }), 'You answered: “neither”');
  assert.equal(answeredWords(q, { decision: 'deny' }), 'Skipped');
  const state = { ...askState(), sent: { words: 'Allowed', took: false } };
  const html = askHtml(perm, { who: 'The chat', state });
  assert.equal(html, answeredHtml('Allowed'));
  assert.match(html, /Allowed/);
  assert.match(html, /Sending…/);
  assert.doesNotMatch(html, /data-act/, 'no button left to press twice');
  assert.doesNotMatch(askHtml(perm, { who: 'The chat', state: { ...state, sent: { words: 'Allowed', took: true } } }), /Sending/);
});
