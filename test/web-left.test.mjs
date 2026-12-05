// What the web app adds inside a conversation: /status and /usage, the side chat's history, pins and reading aloud,
// colours in diffs, indented code, find in folded work, and a helper's own commands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { foundIn, jobsLive, parseThread } from '../bin/web.mjs';
import { pageCommand } from '../web/commands.js';
import { diffHtml } from '../web/diff.js';
import { highlightLines } from '../web/highlight.js';
import { serversLine, sessionHtml, statusSections, statusText, usageText } from '../web/info.js';
import { createPins, createReader, speakable, titleOf } from '../web/marks.js';
import { historyOf, listHtml, SIDE } from '../web/side.js';
import { blockHtml, blocksOf } from '../web/text.js';
import { workHtml } from '../web/work.js';

test('/status has the Claude app’s sections, with the session id to copy', () => {
  const d = { version: '2.1.337', model: 'Sonnet 5.5', effort: 'medium', mode: 'auto', session_id: 'abc', cwd: '/p', hosted: true, account: { signedIn: true, email: 'a@example.com', how: 'max', org: 'Org' } };
  const sections = statusSections(d, { servers: [{ name: 'one', state: 'connected' }, { name: 'two', state: 'pending' }] }, 'studio');
  assert.deepEqual(sections.map((s) => s.title), ['Conversation', 'Environment', 'Account']);
  const text = statusText(sections);
  for (const want of ['Model: Sonnet 5.5 · Medium', 'Conversation ID: abc', 'MCP servers: 1 connected (one) · 1 connecting (two)', 'Organization: Org']) assert.ok(text.includes(want), want);
  assert.equal(serversLine([]), 'None');
});

test('/usage says what the session cost and where its tokens went', () => {
  const session = { total_cost_usd: 0.16, total_api_duration_ms: 16_000, total_duration_ms: 18_000, total_lines_added: 11, total_lines_removed: 1, model_usage: { 'claude-sonnet-5-5': { inputTokens: 12, outputTokens: 1300, cacheReadInputTokens: 960, cacheCreationInputTokens: 28, costUSD: 0.16 } } };
  const html = sessionHtml({ session });
  for (const want of ['$0.16', '+11', 'Cache hit', '96%', '100%', '1.3K']) assert.ok(html.includes(want), want);
  assert.match(usageText({ limits: [{ label: 'This week', percent: 4 }], session }), /This week: 4%[\s\S]*Cost: \$0\.16[\s\S]*Output: 1300/);
  assert.match(sessionHtml({ why: 'Not here.' }), /Not here\./);
});

test('/btw is the page’s own, and a side question carries what was answered before', () => {
  assert.deepEqual(pageCommand('/btw what folder?'), { what: 'btw', name: 'btw', args: 'what folder?' });
  assert.deepEqual(historyOf([{ q: 'a', a: 'b' }, { q: 'c', a: null, error: 'x' }]), [{ question: 'a', response: 'b' }]);
  assert.equal(historyOf(Array.from({ length: 40 }, () => ({ q: 'q', a: 'a' }))).length, SIDE.keep);
  assert.match(listHtml([{ q: '<i>', a: null }], (s) => s), /&lt;i&gt;[\s\S]*Asking…/);
});

test('a message is pinned under its first words, kept, and taken off again', () => {
  const kept = new Map();
  const store = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) };
  assert.equal(titleOf('## The **plan**\n\nmore'), 'The plan');
  assert.equal(createPins(store).toggle('s', { id: 'm1', text: 'Done: all of it', at: '2' }), true);
  const again = createPins(store);
  assert.deepEqual(again.of('s').map((p) => p.title), ['Done: all of it']);
  assert.equal(again.toggle('s', { id: 'm1', text: '' }), false);
  assert.deepEqual(createPins(store).of('s'), []);
});

test('reading aloud says one thing at a time, and says when it can’t', () => {
  assert.match(createReader({}).toggle('a', 'words'), /can’t read aloud/);
  const spoken = [];
  const win = { speechSynthesis: { speak: (u) => spoken.push(u.text), cancel() {} }, SpeechSynthesisUtterance: function Utterance(text) { this.text = text; } };
  const reader = createReader(win);
  assert.equal(reader.toggle('a', 'See [the docs](https://x.example).\n```js\nlet a\n```'), 'reading');
  assert.equal(reader.now, 'a');
  assert.equal(reader.toggle('a', 'x'), 'stopped');
  assert.equal(speakable('`x`'), 'x');
  assert.match(spoken[0], /See the docs\.[\s\S]*Code block/);
});

test('a diff is in its file’s colours, over lines too, and says the same text', () => {
  const lines = highlightLines('/* one\ntwo */ const a = 1;', 'js');
  assert.equal(lines.length, 2);
  for (const l of lines) assert.equal(l.split('<span').length, l.split('</span>').length);
  const html = diffHtml([{ oldStart: 1, newStart: 1, lines: ['-const a = 1;', '+const a = "<b>";'] }], { file: 'x.js' });
  assert.match(html, /class="tk-k">const</);
  assert.match(html, /&quot;&lt;b&gt;&quot;/);
  assert.doesNotMatch(diffHtml([{ oldStart: 1, newStart: 1, lines: ['+const a'] }]), /tk-/);
});

test('four spaces in is a block of code, blank lines and all, but not inside a list or paragraph', () => {
  const draw = (md) => blocksOf(md).map((b) => blockHtml(b, (s) => s).html).join('');
  const html = draw('Run:\n\n    npm test\n\n    npm run build\n\nDone.');
  assert.equal(html.split('<pre>').length, 2);
  assert.match(html, /npm[\s\S]*test[\s\S]*npm[\s\S]*build/);
  assert.doesNotMatch(draw('- a\n\n    more of a'), /<pre>/);
  assert.doesNotMatch(draw('words\n    carried on'), /<pre>/);
});

test('find knows which folded work holds the words', () => {
  const items = [{ t: 'steps', id: 'a', steps: [{ what: 'tests', detail: { command: 'npm test', out: 'all PASSED' } }] }, { t: 'steps', id: 'b', steps: [{ what: 'x.js', detail: { edits: [{ before: 'old', after: 'new' }] } }] }, { t: 'ai', id: 'c', text: 'passed' }];
  assert.deepEqual(foundIn(items, 'passed'), ['a']);
  assert.deepEqual(foundIn(items, 'new'), ['b']);
});

test('a helper waiting on its own background command is still working, with the command under it', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'channels-sub-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const at = new Date().toISOString();
  const r = (o) => `${JSON.stringify({ timestamp: at, isSidechain: true, uuid: `u${Math.random()}`, ...o })}\n`;
  const file = join(root, 's.jsonl');
  writeFileSync(file, '');
  mkdirSync(join(root, 's', 'subagents'), { recursive: true });
  const own = join(root, 's', 'subagents', 'agent-h1.jsonl');
  writeFileSync(join(root, 's', 'subagents', 'agent-h1.meta.json'), JSON.stringify({ toolUseId: 't1', description: 'helper' }));
  writeFileSync(own, [
    r({ type: 'user', message: { content: 'go' } }),
    r({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'sleep 99', description: 'wait', run_in_background: true } }] } }),
    r({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'b1', content: 'Command running in background with ID: bg9. Output is being written to: /tmp/x/bg9.output. You will be notified when it completes.' }] } }),
    r({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Waiting for it.' }] } }),
  ].join(''));
  const th = { jobs: [{ id: 'h1', use: 't1', kind: 'agent', name: 'helper', at, state: 'running' }], working: true };
  const live = jobsLive(file, th).h1;
  assert.equal(live.state, undefined);
  assert.deepEqual(live.subs.map((s) => [s.id, s.name]), [['bg9', 'wait']]);
  assert.match(workHtml({ sid: 's', th, live: { h1: live }, stoppable: () => true }), /data-job="bg9"/);
  appendFileSync(own, r({ type: 'user', message: { content: '<task-notification>\n<task-id>bg9</task-id>\n<status>completed</status>\n</task-notification>' }, origin: { kind: 'task-notification' } }) + r({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } }));
  const after = jobsLive(file, th).h1;
  assert.equal(after.state, 'done');
  assert.equal(after.subs, undefined);
});

test('a helper said to be completed while its own command runs is not over', () => {
  const r = (o) => JSON.stringify({ timestamp: new Date().toISOString(), uuid: `u${Math.random()}`, ...o });
  const note = (extra) => r({ type: 'user', origin: { kind: 'task-notification' }, message: { content: `<task-notification>\n<task-id>h1</task-id>\n<tool-use-id>t1</tool-use-id>\n<status>completed</status>\n${extra}\n</task-notification>` } });
  const lines = [
    r({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Agent', input: { description: 'helper', run_in_background: true } }] } }),
    r({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'launched' }] }, toolUseResult: { isAsync: true, agentId: 'h1' } }),
    note('<note>This agent stopped with background work of its own still running. It may resume.</note>'),
  ];
  const state = (more = []) => parseThread([...lines, ...more].join('\n')).jobs[0].state;
  assert.equal(state(), 'running');
  assert.equal(state([note('<note>Done.</note>')]), 'done');
});

test('a helper’s model is the one that wrote its replies, not one another record names first', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'channels-model-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const at = new Date().toISOString();
  mkdirSync(join(root, 's', 'subagents'), { recursive: true });
  const file = join(root, 's.jsonl');
  writeFileSync(file, '');
  writeFileSync(join(root, 's', 'subagents', 'agent-h1.meta.json'), JSON.stringify({ toolUseId: 't1' }));
  writeFileSync(join(root, 's', 'subagents', 'agent-h1.jsonl'), `${JSON.stringify({ type: 'api-request-shape', shape: { model: 'claude-opus-1' } })}\n${JSON.stringify({ type: 'assistant', isSidechain: true, uuid: 'a', timestamp: at, message: { model: 'claude-sonnet-1', content: [{ type: 'text', text: 'ok' }] } })}\n`);
  assert.equal(jobsLive(file, { jobs: [{ id: 'h1', use: 't1', kind: 'agent', name: 'helper', at, state: 'running' }] }).h1.model, 'claude-sonnet-1');
});
