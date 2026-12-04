import test from 'node:test';
import assert from 'node:assert/strict';
import { asksContext } from '../web/controls.js';

test('a running session with no figure is asked how full it is, and again each time it comes to rest', () => {
  const info = { live: true, state: 'idle', context: null };
  assert.equal(asksContext(info, undefined), true);
  assert.equal(asksContext(info, { stale: false }), false);
  assert.equal(asksContext(info, { stale: true, percentage: 4 }), true);
});

test('one still working since it was asked, not running, or has said its figure is not asked', () => {
  assert.equal(asksContext({ live: true, state: 'running' }, { stale: true }), false);
  assert.equal(asksContext({ live: false, state: 'idle' }, undefined), false);
  assert.equal(asksContext({ live: true, state: 'idle', context: { percentage: 3 } }, undefined), false);
  assert.equal(asksContext(null, undefined), false);
});
