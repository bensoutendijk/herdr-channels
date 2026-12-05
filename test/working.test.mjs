// What is seen while a session works: the reply as it streams, the line under the turn (thinking, tokens,
// compacting), and the strip of what runs beside it and what has finished.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProgress } from '../bin/host/progress.mjs';
import { parseThread, threadReader, turnOf } from '../bin/web.mjs';
import { advance, createPacer, tidyPartial, turnLine } from '../web/stream.js';
import { headline, jobsOf, workHtml } from '../web/work.js';

const ev = (event) => ({ type: 'stream_event', event });
const delta = (d) => ev({ type: 'content_block_delta', delta: d });

test('a turn’s progress: thinking with its words, then writing, tokens counted, and compacting', () => {
  let t = 0;
  const p = createProgress({ now: () => ++t });
  assert.equal(p.take(ev({ type: 'content_block_start', content_block: { type: 'thinking' } })).phase, 'thinking');
  assert.equal(p.take(delta({ type: 'thinking_delta', thinking: 'Checking the sum.' })).thought, 'Checking the sum.');
  assert.equal(p.take({ type: 'system', subtype: 'thinking_tokens', estimated_tokens_delta: 40 }).tokens, 40);
  const writing = p.take(ev({ type: 'content_block_start', content_block: { type: 'text' } }));
  assert.deepEqual([writing.phase, writing.thought], ['writing', '']);
  assert.equal(p.take(ev({ type: 'message_delta', usage: { output_tokens: 151 } })).tokens, 151);
  assert.equal(p.take(delta({ type: 'text_delta', text: 'x'.repeat(40) })).tokens, 161);
  // A helper's stream is not the turn's.
  assert.equal(p.take({ type: 'stream_event', parent_tool_use_id: 'toolu_1', event: { type: 'content_block_start', content_block: { type: 'text' } } }), null);
  assert.equal(p.take({ type: 'system', subtype: 'status', status: 'compacting' }).phase, 'compacting');
  assert.equal(p.take({ type: 'system', subtype: 'status', status: null }).phase, null);
  p.take(ev({ type: 'content_block_start', content_block: { type: 'text' } }));
  assert.deepEqual([p.take({ type: 'result' }).phase, p.now.tokens], [null, 0]);
});

test('markdown still being written shows no half marks', () => {
  assert.equal(tidyPartial('Here is a **bold'), 'Here is a **bold**');
  assert.equal(tidyPartial('Run `npm te'), 'Run `npm te`');
  assert.equal(tidyPartial('See [the docs](https://exa'), 'See the docs');
  assert.equal(tidyPartial('Done.\n\n##'), 'Done.\n\n');
  assert.equal(tidyPartial('Table:\n\n| a | b |'), 'Table:\n');
  assert.equal(tidyPartial('| a | b |\n|---|---|\n| 1 | 2'), '| a | b |\n|---|---|\n| 1 | 2 |');
  assert.equal(tidyPartial('```js\nconst a = `x'), '```js\nconst a = `x', 'code is left alone');
});

test('words are paced onto the page, and a burst is caught up', () => {
  const frames = [];
  const drawn = [];
  const pacer = createPacer({ draw: (k) => drawn.push(pacer.text(k).length), frame: (f) => frames.push(f), still: () => false });
  pacer.set('s', 'a'.repeat(100));
  assert.equal(pacer.text('s'), '');
  while (frames.length) frames.shift()();
  assert.equal(pacer.text('s').length, 100);
  assert.ok(drawn.length > 5 && drawn[0] < 20);
  assert.equal(advance(99, 100), 100);
  pacer.set('s', '');
  assert.equal(pacer.text('s'), '');
});

test('the line under a turn says what it is doing, and opens onto the thinking', () => {
  assert.match(turnLine({ sid: 's', spin: '', clock: '' }), /Working/);
  assert.match(turnLine({ sid: 's', spin: '', clock: '', at: { phase: 'writing', tokens: 1234 } }), /Writing.*1\.2K tokens/);
  assert.match(turnLine({ sid: 's', spin: '', clock: '', at: { phase: 'compacting' } }), /Compacting the conversation/);
  assert.doesNotMatch(turnLine({ sid: 's', spin: '', clock: '', at: { phase: 'thinking', thought: 'hm' } }), /thought-now/);
  assert.match(turnLine({ sid: 's', spin: '', clock: '', open: true, at: { phase: 'thinking', thought: '<hm>' } }), /thought-now[^>]*>&lt;hm&gt;/);
});

const now = Date.parse('2026-12-04T12:00:00Z');
const th = { working: false, todos: [], jobs: [
  { id: 'a', kind: 'agent', name: 'Count files', at: '2026-12-04T11:59:00Z', state: 'running' },
  { id: 'b', kind: 'command', name: 'Serve', command: 'npm run serve', at: '2026-12-04T11:59:00Z', state: 'running' },
  { id: 'c', kind: 'command', name: 'Build', command: 'npm run build', at: '2026-12-04T11:50:00Z', ended: '2026-12-04T11:50:26Z', state: 'done' },
  { id: 'd', kind: 'agent', name: 'Old one', at: '2026-12-02T11:50:00Z', ended: '2026-12-02T11:51:00Z', state: 'done' },
] };

test('finished work is counted and listed with how long it took, until it is cleared or old', () => {
  const at = jobsOf(th, {}, { now });
  assert.deepEqual([at.running.map((j) => j.id), at.finished.map((j) => j.id)], [['a', 'b'], ['c']]);
  assert.equal(headline(at.running), '1 helper working, 1 command running');
  assert.deepEqual(jobsOf(th, { a: { state: 'done' } }, { now }).finished.map((j) => j.id), ['a', 'c']);
  assert.deepEqual(jobsOf(th, {}, { now, cleared: now }).finished, []);
  const shut = workHtml({ sid: 's', th, now });
  assert.match(shut, /1 finished/);
  assert.doesNotMatch(shut, /npm run build|>Build</);
  const open = workHtml({ sid: 's', th, now, open: { 's:finished': true, 's:c': true }, live: { c: { command: 'npm run build', out: 'built <ok>' } } });
  assert.match(open, />Build<[\s\S]*>26s<[\s\S]*\$ npm run build[\s\S]*built &lt;ok&gt;/);
});

test('a helper opens onto what it was asked, its steps, its report and what it used', () => {
  const html = workHtml({ sid: 's', th: { ...th, jobs: [{ ...th.jobs[0], state: 'done', ended: '2026-12-04T11:59:40Z' }] }, now, open: { 's:finished': true, 's:a': true }, live: { a: { brief: 'Count them', model: 'claude-haiku-5-5', steps: 1, tokens: 63400, said: 'Nine.', items: [{ t: 'steps', steps: [{ verb: 'Ran', what: 'ls' }] }, { t: 'ai', text: 'Nine.' }] } } });
  assert.match(html, /Count them[\s\S]*Ran ls[\s\S]*<p>Nine\.<\/p>[\s\S]*Haiku 5\.5 · 1 step · 63\.4K tokens/);
});

const line = (r) => JSON.stringify(r);
const user = (text, at) => line({ type: 'user', uuid: at, timestamp: at, origin: { kind: 'human' }, message: { role: 'user', content: text } });
const said = (content, stop, at) => line({ type: 'assistant', uuid: at, timestamp: at, message: { role: 'assistant', content, stop_reason: stop } });

test('a session with no recorded turn ends counts each turn from its own message', () => {
  const r = threadReader();
  r.line(user('one', '2026-12-04T10:00:00Z'));
  r.line(said([{ type: 'text', text: 'ok' }], 'end_turn', '2026-12-04T10:00:05Z'));
  assert.equal(r.result().replied, true);
  r.line(user('two', '2026-12-04T11:00:00Z'));
  assert.deepEqual([r.result().replied, r.result().turnAt], [false, '2026-12-04T11:00:00Z']);
});

test('a turn that ended is timed no more, and a command on its own is no turn for the next message to inherit', () => {
  const r = threadReader();
  const q = (content, at) => line({ type: 'queue-operation', operation: 'enqueue', timestamp: at, content });
  r.line(q('/model sonnet', '2026-12-04T10:00:00Z'));
  r.line(line({ type: 'user', uuid: 'c', timestamp: '2026-12-04T10:00:00Z', message: { role: 'user', content: '<command-name>/model</command-name>' } }));
  r.line(line({ type: 'system', subtype: 'local_command', uuid: 'o', timestamp: '2026-12-04T10:00:00Z', content: '<local-command-stdout>Set model to Sonnet</local-command-stdout>' }));
  assert.deepEqual([r.result().working, r.result().turnAt], [false, null]);
  r.line(q('hi', '2026-12-04T10:00:40Z'));
  r.line(user('hi', '2026-12-04T10:00:40Z'));
  assert.equal(r.result().turnAt, '2026-12-04T10:00:40Z', 'from its own message, not the command before it');
  r.line(said([{ type: 'text', text: 'Hello.' }], 'end_turn', '2026-12-04T10:00:41Z'));
  assert.equal(r.result().turnAt, null, 'the reply ended: the next turn has no line yet');
  r.line(q('bye', '2026-12-04T10:01:30Z'));
  assert.equal(r.result().turnAt, '2026-12-04T10:01:30Z');
});

test('the host’s word on when a turn began stands in until the transcript has the turn', () => {
  assert.equal(turnOf(false, '2026-12-04T10:00:00Z', '2026-12-04T10:00:00Z'), null);
  assert.equal(turnOf(true, null, '2026-12-04T10:05:00Z'), '2026-12-04T10:05:00Z');
  assert.equal(turnOf(true, '2026-12-04T10:00:00Z', '2026-12-04T10:05:00Z'), '2026-12-04T10:05:00Z', 'the transcript’s is of a turn before');
  assert.equal(turnOf(true, '2026-12-04T10:05:00.300Z', '2026-12-04T10:05:00Z'), '2026-12-04T10:05:00.300Z');
  assert.equal(turnOf(true, '2026-12-04T10:00:00Z', null), '2026-12-04T10:00:00Z');
});

test('thinking that has words is a folded step, and a compaction says from how much', () => {
  const text = [user('hi', '2026-12-04T10:00:00Z'), said([{ type: 'thinking', thinking: 'Add them up.' }], 'end_turn', '2026-12-04T10:00:02Z'), said([{ type: 'text', text: '4' }], 'end_turn', '2026-12-04T10:00:03Z'), line({ type: 'system', subtype: 'compact_boundary', uuid: 'c', compactMetadata: { preTokens: 112_200 } })].join('\n');
  const t = parseThread(text, { detail: true });
  assert.deepEqual(t.items.map((i) => i.t), ['me', 'steps', 'ai', 'info']);
  assert.equal(t.items[1].line, 'Thought');
  assert.equal(t.items[1].steps[0].detail.out, 'Add them up.');
  assert.equal(parseThread(text).items[1].steps[0].detail, undefined);
  assert.equal(t.items[3].text, 'Conversation compacted · from 112.2K tokens');
  const typed = [text, line({ type: 'user', uuid: 'u', message: { role: 'user', content: '<command-name>/compact</command-name>' } }), line({ type: 'user', uuid: 'v', message: { role: 'user', content: '<local-command-stdout>Compacted </local-command-stdout>' } })].join('\n');
  assert.equal(parseThread(typed).items.at(-1).text, 'Conversation compacted · from 112.2K tokens');
});
