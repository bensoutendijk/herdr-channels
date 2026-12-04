// What a session waits on, as the page draws it and answers it (bin/asks.mjs, web/ask.js).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askDetail, formContent, formFields, ruleWords, sessionRules } from '../bin/asks.mjs';
import { createRunner } from '../bin/host/runner.mjs';
import { requestView } from '../bin/web.mjs';
import { answerOf, answersOf, askHtml, askState, formValues, SKIPPED } from '../web/ask.js';

const at = '2026-01-05T10:00:00.000Z';
const rule = { type: 'addRules', behavior: 'allow', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }], destination: 'localSettings' };

test('a permission shows its command whole and an edit its lines before and after', () => {
  const command = `echo ${'a'.repeat(900)}\n  echo two`;
  assert.deepEqual(askDetail('Bash', { command }), { command });
  assert.deepEqual(askDetail('Edit', { file_path: '/p/a.js', old_string: 'one', new_string: 'two' }), { file: '/p/a.js', changes: [{ before: 'one', after: 'two' }] });
  assert.deepEqual(askDetail('Write', { file_path: '/p/b', content: 'new' }).changes, [{ before: '', after: 'new' }]);
  assert.match(askDetail('mcp__x__send', { to: 'y' }).input, /"to": "y"/);
  const view = requestView({ id: 't1', kind: 'permission', tool: 'Edit', input: { file_path: '/p/a.js', old_string: '<b>', new_string: 'c' }, asked_at: at });
  const html = askHtml(view, { who: 'The chat' });
  assert.match(html, /class="del">- &lt;b&gt;/);
  assert.match(html, /class="add">\+ c/);
});

test('"Always allow" offers Claude Code’s rules for this session only, and nothing that narrows or lifts it', () => {
  const mode = { type: 'setMode', mode: 'acceptEdits', destination: 'session' };
  const all = [rule, mode, { ...rule, behavior: 'deny' }, { type: 'setMode', mode: 'bypassPermissions', destination: 'session' }];
  assert.deepEqual(sessionRules(all, 'default'), [{ ...rule, destination: 'session' }, mode]);
  assert.deepEqual(sessionRules(all, 'auto'), [{ ...rule, destination: 'session' }]);
  assert.deepEqual(ruleWords(sessionRules(all, 'default')), ['Bash(npm test:*)', 'every file edit (accept edits mode)']);
  const record = { id: 't1', kind: 'permission', tool: 'Bash', input: { command: 'npm test' }, asked_at: at, suggestions: [rule] };
  assert.match(askHtml(requestView(record, 'default'), { who: 'The chat' }), /data-act="ask-always".*|Bash\(npm test:\*\)/s);
  assert.doesNotMatch(askHtml(requestView({ ...record, suggestions: undefined }), { who: 'The chat' }), /ask-always/);
  assert.doesNotMatch(askHtml(requestView({ ...record, careful: true }), { who: 'The chat' }), /data-go/, 'one key never approves such a call');
});

test('questions: numbered options, their preview, your own words, and skipping', () => {
  const view = requestView({ id: 'q1', kind: 'question', tool: 'AskUserQuestion', asked_at: at, input: { questions: [
    { question: 'Which layout?', header: 'Layout', options: [{ label: 'Wide', preview: '[----]' }, { label: 'Tall' }] },
    { question: 'Which days?', multiSelect: true, options: [{ label: 'Mon' }, { label: 'Tue' }] },
  ] } });
  const state = askState();
  const html = askHtml(view, { who: 'The chat', state });
  for (const part of ['data-pick="2"', '[----]', 'ask-skip', 'Layout', 'data-typed="q1:own:0"']) assert.ok(html.includes(part), part);
  state.answers[0] = 'Tall';
  state.answers[1] = ['Mon'];
  assert.equal(answerOf(view, state, { 'q1:own:0': ' Round ' }, 0), 'Round', 'words typed take the place of the pick');
  assert.deepEqual(answersOf(view, state, { 'q1:own:1': 'Friday' }), ['Tall', 'Mon, Friday']);
  state.skipped[0] = true;
  assert.deepEqual(answersOf(view, state, {}), [SKIPPED, 'Mon']);
  state.skipped[1] = true;
  assert.equal(answersOf(view, state, {}), null, 'all skipped: the question is declined');
});

test('a plan can be started in a mode, or sent back with a note', () => {
  const view = requestView({ id: 'p1', kind: 'plan', tool: 'ExitPlanMode', input: { plan: '# Do it' }, asked_at: at });
  const html = askHtml(view, { who: 'This task', state: { ...askState(), note: true } });
  for (const part of ['data-mode="acceptEdits"', 'data-mode="default"', 'Keep planning', 'data-typed="p1:note"']) assert.ok(html.includes(part), part);
});

test('an MCP server’s form is drawn, filled in and checked', () => {
  const schema = { required: ['name'], properties: { name: { type: 'string', title: 'Name' }, count: { type: 'integer' }, ok: { type: 'boolean' }, size: { type: 'string', enum: ['s', 'l'] }, tags: { type: 'array', items: { enum: ['a', 'b'] } } } };
  const view = requestView({ id: 'e1', kind: 'elicitation', tool: 'shop', input: { message: 'Details', schema }, asked_at: at });
  assert.equal(view.fields.length, 5);
  assert.match(askHtml(view, { who: 'The chat' }), /data-act="ask-submit"/);
  const values = formValues(view, { 'e1:f:name': 'x', 'e1:f:count': '3', 'e1:f:ok': true, 'e1:f:size': 'l', 'e1:f:tags:b': true });
  assert.deepEqual(formContent(view.fields, values), { content: { name: 'x', count: 3, ok: true, size: 'l', tags: ['b'] } });
  assert.match(formContent(view.fields, {}).error, /Name/);
  assert.match(formContent(view.fields, { name: 'x', count: '1.5' }).error, /whole number/);
  assert.equal(formFields({ properties: { deep: { type: 'object' } } }), null);
  const old = requestView({ id: 'e2', kind: 'elicitation', tool: 'shop', input: { message: 'Details' }, asked_at: at });
  assert.match(askHtml(old, { who: 'The chat' }), /can only be declined/, 'a host from before sends no form');
});

test('the runner keeps what a permission suggests and the form a server asks with', async () => {
  const seen = [];
  let options;
  const query = (args) => { options = args.options; return { async *[Symbol.asyncIterator]() { await new Promise(() => {}); }, close() {} }; };
  createRunner({ query, options: {}, on: { request: (r) => seen.push(r) } });
  const signal = new AbortController().signal;
  options.canUseTool('Bash', { command: 'x' }, { toolUseID: 't1', signal, suggestions: [rule] });
  options.canUseTool('Bash', { command: 'y' }, { toolUseID: 't2', signal, suggestions: [rule], suppressAlwaysAllowRule: true, defaultToNo: true });
  options.onElicitation({ serverName: 's', message: 'm', requestedSchema: { properties: {} } }, { requestId: 'e1', signal });
  assert.deepEqual(seen[0].suggestions, [rule]);
  assert.deepEqual([seen[1].suggestions, seen[1].careful], [undefined, true]);
  assert.deepEqual(seen[2].input.schema, { properties: {} });
});
