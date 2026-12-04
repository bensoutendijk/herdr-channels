import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveOutputs, plainOutput, turnNow } from '../bin/live.mjs';
import { parseThread } from '../bin/web.mjs';
import { middle } from '../bin/shell.mjs';

const SID = '7d4c2627-3b99-4653-88ea-328553714c03';
const line = (o) => JSON.stringify(o);
const at = () => new Date().toISOString();
const asked = (words) => line({ type: 'user', uuid: 'u1', timestamp: at(), message: { content: words } });
const call = (id, input) => line({ type: 'assistant', uuid: `a-${id}`, timestamp: at(), message: { content: [{ type: 'tool_use', id, name: 'Bash', input }] } });
const answer = (id, out) => line({ type: 'user', uuid: `r-${id}`, timestamp: at(), message: { content: [{ type: 'tool_result', tool_use_id: id, content: out }] } });

test('a call still under way is told apart from one that answered, and from a turn that is over', () => {
  const going = parseThread([asked('go'), call('c1', { command: 'login' })].join('\n'));
  assert.equal(going.working, true);
  assert.ok(going.turnAt);
  assert.deepEqual(going.running.map((c) => [c.use, c.verb, c.command]), [['c1', 'Ran', 'login']]);
  assert.equal(going.items.at(-1).steps[0].running, true);
  const done = parseThread([asked('go'), call('c1', { command: 'login' }), answer('c1', 'ok')].join('\n'));
  assert.deepEqual(done.running, []);
  assert.equal(done.items.at(-1).steps[0].running, undefined);
  const stopped = parseThread([asked('go'), call('c1', { command: 'login' }), asked('[Request interrupted by user]')].join('\n'));
  assert.deepEqual(stopped.running, []);
  assert.equal(stopped.items.find((i) => i.t === 'steps').steps[0].running, undefined);
});

test('what a running command has printed is read from the file made for it, and not from an older one', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'live-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = join(base, '-p', SID, 'tasks');
  mkdirSync(dir, { recursive: true });
  const started = new Date().toISOString();
  writeFileSync(join(dir, 'bold.output'), 'left running\n');
  writeFileSync(join(dir, 'bnew.output'), 'code 48213\r\n10%\r100%\n\u001b[32mdone\u001b[0m\n');
  assert.deepEqual(liveOutputs(SID, [{ use: 'c1', at: started }], { base, taken: ['bold'] }), { c1: { out: 'code 48213\n100%\ndone\n' } });
  assert.deepEqual(liveOutputs(SID, [{ use: 'c1', at: new Date(Date.now() + 60_000).toISOString() }], { base }), {});
  assert.deepEqual(liveOutputs('../etc', [{ use: 'c1', at: started }], { base }), {});
});

test('long output keeps its start and more of its end', () => {
  const long = `FIRST\n${'x'.repeat(100_000)}\nerror: LAST`;
  const cut = middle(long, 1000);
  assert.ok(cut.startsWith('FIRST') && cut.endsWith('error: LAST') && cut.length < 1100);
  assert.match(cut, /characters left out/);
  assert.equal(middle('short', 1000), 'short');
  assert.equal(plainOutput('a\u001b]0;title\u0007b'), 'ab');
});

test('another computer is answered with what each helper is on, read from its own files', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'live-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, '.claude', 'projects', '-p');
  mkdirSync(join(dir, SID, 'subagents'), { recursive: true });
  const use = { type: 'tool_use', id: 'g1', name: 'Agent', input: { description: 'count lines' } };
  writeFileSync(join(dir, `${SID}.jsonl`), [
    asked('go'),
    line({ type: 'assistant', uuid: 'a1', timestamp: at(), message: { content: [use] } }),
    line({ type: 'user', uuid: 'r1', timestamp: at(), toolUseResult: { status: 'async_launched', isAsync: true, agentId: 'abc123' }, message: { content: [{ type: 'tool_result', tool_use_id: 'g1', content: 'ok' }] } }),
  ].join('\n'));
  writeFileSync(join(dir, SID, 'subagents', 'agent-abc123.meta.json'), '{"toolUseId":"g1"}');
  writeFileSync(join(dir, SID, 'subagents', 'agent-abc123.jsonl'), [asked('count'), call('s1', { command: 'wc -l math.js' })].join('\n'));
  const { outputOf } = await import('../bin/web.mjs');
  const said = outputOf(home, { id: SID });
  assert.match(said.jobs.abc123.doing, /wc -l math\.js/);
  assert.deepEqual(outputOf(home, { id: '../x' }), { calls: {}, jobs: {} });
});

test('a turn asked about from elsewhere is watched only while the call waits', async () => {
  let open = 0;
  const client = (events) => ({ watch: (on) => { open += 1; setImmediate(() => events.forEach(on)); return () => { open -= 1; }; } });
  const hello = (state) => ({ type: 'hello', sessions: [{ id: SID, state, live: true }] });
  const words = [hello('working'), { type: 'partial', id: SID, text: 'Half' }, { type: 'partial', id: 'another', text: 'no' }, { type: 'progress', id: SID, phase: 'writing', tokens: 3 }];
  const first = await turnNow(client(words), SID, { wait: 1000, settleMs: 5 });
  assert.deepEqual([first.partial, first.doing, first.over], ['Half', { phase: 'writing', tokens: 3 }, false]);
  // Nothing new: it waits out the time asked, and says the same.
  const same = await turnNow(client(words), SID, { had: first.mark, wait: 30, settleMs: 5 });
  assert.equal(same.mark, first.mark);
  assert.equal((await turnNow(client([hello('idle')]), SID, { wait: 1000, settleMs: 5 })).over, true);
  // No host there to watch: there is no turn to ask about again.
  const none = { watch: (_, { up }) => { setImmediate(() => up(false)); return () => {}; } };
  assert.equal((await turnNow(none, SID, { wait: 1000 })).over, true);
  assert.equal(open, 0);
});
