// What the last pass over the conversation found (bin/web.mjs, web/ask.js).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { denyWords, stepOf } from '../bin/web.mjs';
import { answersAsk, saidAnswer } from '../web/ask.js';

test('typed words answer what is asked, and a ! line or a tool server’s request is left alone', () => {
  const permission = { id: 'p1', kind: 'permission' };
  assert.ok(answersAsk(permission, 'use the other file'));
  assert.ok(!answersAsk(permission, '! ls'));
  assert.ok(!answersAsk({ id: 'e', kind: 'elicitation' }, 'hello'));
  assert.ok(!answersAsk(null, 'hello'));
  assert.deepEqual(saidAnswer(permission, 'no'), { id: 'p1', decision: 'deny', said: 'no' });
  assert.deepEqual(saidAnswer({ id: 'q1', kind: 'question' }, 'blue'), { id: 'q1', said: 'blue' });
});

test('a call turned down on the page reads as Claude Code’s own refusal does', () => {
  assert.match(denyWords('keep dist'), /^The user doesn't want to proceed.*the user said:\nkeep dist$/s);
  assert.match(denyWords(null), /STOP what you are doing/);
});

test('the plan a session writes for itself is no edit of yours', () => {
  const file_path = '/home/x/.claude/plans/add-a-line.md';
  assert.deepEqual(stepOf('Write', { file_path }), { kind: 'tool', verb: 'Wrote', what: 'the plan' });
  assert.deepEqual(stepOf('Edit', { file_path }), { kind: 'tool', verb: 'Updated', what: 'the plan' });
  assert.equal(stepOf('Edit', { file_path: '/home/x/plans/notes.md' }).kind, 'edit');
});
