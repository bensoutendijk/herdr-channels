// Where the person was in the web app, kept through a reload or a reopened tab (web/place.js): the pure parts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bubbleOf, editsOf, lastPlace, PLACE, placeIn, placeOfUrl, putPlace, sameView, viewBack, viewOf } from '../web/place.js';

const DAY = 86_400_000;

test('a reading place is kept per conversation, and one read at its end keeps nothing', () => {
  let m = putPlace(null, 's1', { id: 'm1', n: 2, off: -812.6 }, 1000);
  assert.deepEqual(m, { s1: { id: 'm1', n: 2, off: -813, at: 1000 } });
  assert.deepEqual(placeIn(m, 's1', 2000), { id: 'm1', n: 2, off: -813 });
  assert.equal(placeIn(m, 's2', 2000), null);
  m = putPlace(m, 's1', null, 3000);
  assert.deepEqual(m, {});
  // Rubbish in storage is dropped, not trusted.
  assert.deepEqual(putPlace({ x: 5, y: { id: 3 }, s: { id: 'ok', off: 1, at: 900 } }, 's1', null, 1000), { s: { id: 'ok', off: 1, at: 900 } });
  assert.equal(placeIn('nonsense', 's1'), null);
});

test('places are bounded: the newest 50, none older than 30 days', () => {
  let m = {};
  const now = 100 * DAY;
  for (let i = 0; i < 60; i++) m = putPlace(m, `s${i}`, { id: `m${i}`, off: 0 }, now + i);
  assert.equal(Object.keys(m).length, PLACE.keep);
  assert.ok(!m.s0 && !m.s9 && m.s10 && m.s59, 'the oldest go first');
  const old = putPlace({ gone: { id: 'a', off: 0, at: now - 31 * DAY }, kept: { id: 'b', off: 0, at: now - 29 * DAY } }, 'new', { id: 'c', off: 0 }, now);
  assert.deepEqual(Object.keys(old).sort(), ['kept', 'new']);
  assert.equal(placeIn({ s: { id: 'a', off: 0, at: now - 31 * DAY } }, 's', now), null);
});

test('a reply drawn as several bubbles is found by which bubble it was', () => {
  assert.equal(bubbleOf(['a', 'b', 'c'], 1), 'b');
  assert.equal(bubbleOf(['a', 'b'], 7), 'b', 'fewer bubbles now: the last');
  assert.equal(bubbleOf([], 0), null);
});

test('the address kept is the place without a linked message; / is no place', () => {
  assert.equal(placeOfUrl('/c/demo?pane=tasks&task=studio%2Fabc&m=x1'), '/c/demo?pane=tasks&task=studio%2Fabc');
  assert.equal(placeOfUrl('/everything'), '/everything');
  assert.equal(placeOfUrl('/pages?in=demo'), '/pages?in=demo');
  assert.equal(placeOfUrl('/'), null);
  assert.equal(placeOfUrl('/api/x'), null);
});

test('/ opens the place open last, unless it has gone', () => {
  const data = { channels: [
    { name: 'demo', tasks: [{ machine: 'studio', session_id: 't1' }, { id: 'cloud/x', superseded_by: 'cloud/y' }] },
    { name: 'old', archived_at: '2026-12-01', tasks: [] },
    { name: 'everything', everything: true, tasks: [] },
  ] };
  assert.equal(lastPlace('/c/demo?pane=tasks&task=studio%2Ft1', data), '/c/demo?pane=tasks&task=studio%2Ft1');
  assert.equal(lastPlace('/c/demo?pane=tasks&task=studio%2Fgone', data), '/c/demo?pane=tasks', 'a task gone: its channel, list open');
  assert.equal(lastPlace('/c/demo?pane=tasks&task=cloud%2Fx', data), '/c/demo?pane=tasks', 'a task copied on: not the old copy');
  assert.equal(lastPlace('/c/old', data), null, 'archived');
  assert.equal(lastPlace('/c/nobody', data), null);
  assert.equal(lastPlace('/everything', data), '/everything');
  assert.equal(lastPlace('/pages', data), '/pages');
  assert.equal(lastPlace(null, data), null);
  assert.equal(lastPlace('/c/demo', null), null, 'nothing known yet: nowhere');
  assert.equal(lastPlace('/c/%E0%A4%A', data), null, 'a name that isn’t one');
});

test('the dialogs that are places, and only those', () => {
  assert.deepEqual(viewOf({ kind: 'files', session: 's1', file: { path: 'a/b.js', text: '' }, line: 4 }, { task: 't1' }), { kind: 'files', in: 'chat', session: 's1', path: 'a/b.js', line: 4 });
  assert.deepEqual(viewOf({ kind: 'files', session: 't1', file: null, line: null }, { task: 't1' }), { kind: 'files', in: 'task', session: 't1', path: null, line: null });
  assert.equal(viewOf({ kind: 'files', session: null, why: 'No folder.' }), null);
  assert.deepEqual(viewOf({ kind: 'diff', session: 's1', runs: ['r1'], file: '/p/a.js', tab: 'edits', d: {} }), { kind: 'diff', session: 's1', runs: ['r1'], file: '/p/a.js', tab: 'edits' });
  assert.deepEqual(viewOf({ kind: 'outputs', session: 's1' }), { kind: 'outputs', session: 's1' });
  assert.deepEqual(viewOf({ kind: 'edit-channel', was: 'demo', loading: true }), { kind: 'edit-channel', channel: 'demo' });
  for (const kind of ['new-channel', 'pages', 'usage', 'mcp', 'claude', 'routines', 'rename-task', 'page-command']) assert.equal(viewOf({ kind, session: 's1' }), null, kind);
  assert.equal(viewOf(null), null);
  assert.ok(sameView({ kind: 'outputs', session: 's1', top: 40 }, { kind: 'outputs', session: 's1' }));
  assert.ok(!sameView({ kind: 'outputs', session: 's1' }, null));
});

test('after a reload, the dialog comes back as it was left, if it is the one the history entry names', () => {
  const named = { kind: 'files', in: 'chat', session: 's1', path: null, line: null };
  const left = { view: { ...named, path: 'big.js', top: 3000 }, at: 1000 };
  assert.deepEqual(viewBack(named, left, 2000), left.view);
  assert.deepEqual(viewBack(named, { ...left, view: { ...left.view, session: 's2' } }, 2000), named, 'another session’s');
  assert.deepEqual(viewBack(named, left, 1000 + PLACE.focusMs + 1), named, 'long ago');
  assert.equal(viewBack(null, left, 2000), null, 'closed before the reload');
  assert.deepEqual(viewBack(named, null), named);
});

test('what is typed in Channel settings is kept only while it differs from what is saved', () => {
  const o = { kind: 'edit-channel', was: 'demo', name: 'demo', icon: '', description: 'Old', had: 'Old', notify: '', notifyWas: '' };
  assert.equal(editsOf(o, { name: 'demo', icon: '', description: 'Old', notify: '' }), null);
  assert.deepEqual(editsOf(o, { name: 'demo', icon: '', description: 'New words', notify: '' }), { channel: 'demo', name: 'demo', icon: '', description: 'New words', notify: '' });
  assert.deepEqual(editsOf(o, { name: 'demo2', icon: '🛒', description: 'Old' }).name, 'demo2');
  assert.equal(editsOf({ ...o, loading: true }, { description: 'x' }), null, 'not yet read: nothing typed over it');
  assert.equal(editsOf({ kind: 'files' }, {}), null);
});
