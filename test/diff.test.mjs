// Changes to files and the steps of work, as the web app reads and draws them (web/diff.js, bin/changes.mjs and
// the transcript reader in bin/web.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { byFile, countHtml, countOf, diffHtml, diffLines, hunksOf } from '../web/diff.js';
import { modelName, took } from '../web/text.js';
import { gitChanges, parsePatch } from '../bin/changes.mjs';
import { editsIn, parseThread, stepOf, stepsLine } from '../bin/web.mjs';

const AT = '2026-01-05T10:00:00.000Z';
const line = (r) => JSON.stringify({ timestamp: AT, uuid: `u${Math.random()}`, ...r });
const use = (id, name, input) => line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
const result = (id, content, toolUseResult, more = {}) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...more }] }, toolUseResult });
const steps = (th) => th.items.filter((i) => i.t === 'steps').flatMap((i) => i.steps);

test('only the changed lines of a rewritten text are marked', () => {
  assert.deepEqual(diffLines('a\nb\nc\n', 'a\nB\nc\nd\n'), [' a', '-b', '+B', ' c', '+d']);
  const before = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
  const hunks = hunksOf(before, before.replace('line 20', 'line twenty'), { placed: true });
  assert.deepEqual(hunks.map((h) => [h.oldStart, h.newStart, h.lines.length]), [[18, 18, 8]]);
  assert.deepEqual(countOf(hunks), { add: 1, del: 1 });
  assert.deepEqual(hunksOf('same', 'same'), []);
});

test('a diff is drawn with line numbers where they are known, and escaped', () => {
  const html = diffHtml([{ oldStart: 7, newStart: 7, lines: [' keep', '-<old>', '+new'] }]);
  assert.match(html, /<i class="no">7<\/i>.*keep/);
  assert.match(html, /<span class="dl del"><i class="no">8<\/i>.*&lt;old&gt;/);
  assert.match(html, /<span class="dl add"><i class="no">8<\/i>.*new/);
  assert.doesNotMatch(diffHtml(hunksOf('a', 'b')), /class="no"/);
  assert.match(diffHtml([{ oldStart: 0, newStart: 1, lines: ['+1', '+2', '+3'] }], { max: 2 }), /1 more line not shown</);
  assert.equal(diffHtml([]), '');
  assert.match(countHtml({ add: 3, del: 1 }), /\+3.*−1/);
});

test('the edits of one file are one entry', () => {
  assert.deepEqual(byFile([{ file: 'a', add: 1, del: 0 }, { file: 'b', add: 2, del: 2 }, { file: 'a', add: 3, del: 1 }]).map((f) => [f.file, f.add, f.del]), [['a', 4, 1], ['b', 2, 2]]);
});

const PATCH = [{ oldStart: 3, oldLines: 2, newStart: 3, newLines: 2, lines: [' x', '-a = 1', '+a = 2'] }];
const transcript = [
  use('e1', 'Edit', { file_path: '/p/src/cart.js', old_string: 'a = 1', new_string: 'a = 2' }),
  result('e1', 'Updated.', { filePath: '/p/src/cart.js', structuredPatch: PATCH }),
  use('w1', 'Write', { file_path: '/p/new.js', content: 'one\ntwo\n' }),
  result('w1', 'Created.', { type: 'create', content: 'one\ntwo\n', structuredPatch: [] }),
  use('w2', 'Write', { file_path: '/p/src/cart.js', content: 'x\na = 3\n' }),
  result('w2', 'Updated.', { type: 'update', content: 'x\na = 3\n', structuredPatch: [{ oldStart: 1, newStart: 1, lines: [' x', '-a = 2', '+a = 3'] }] }),
  use('e2', 'Edit', { file_path: '/p/gone.js', old_string: 'q', new_string: 'r' }),
  result('e2', '<tool_use_error>File does not exist.</tool_use_error>', 'Error', { is_error: true }),
].join('\n');

test('an edit step says how many lines it added and took out, and opens onto the numbered change', () => {
  const [edit, made, rewrite, failed] = steps(parseThread(transcript));
  assert.deepEqual([edit.path, edit.add, edit.del, made.add, made.del, rewrite.add, rewrite.del], ['/p/src/cart.js', 1, 1, 2, 0, 1, 1]);
  assert.equal(failed.add, undefined);
  assert.equal(edit.detail, undefined);
  const full = steps(parseThread(transcript, { detail: true }));
  assert.deepEqual(full[0].detail.hunks, PATCH);
  assert.equal(full[0].detail.before, undefined);
  assert.deepEqual(full[1].detail.hunks[0].lines, ['+one', '+two']);
  assert.equal(full[3].detail.before, 'q');
  assert.equal(full[3].detail.out, 'File does not exist.');
});

test('every change a transcript records, with the run it was in', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'diff-'));
  try {
    writeFileSync(join(dir, 't.jsonl'), `${transcript}\n`);
    const edits = await editsIn(join(dir, 't.jsonl'));
    assert.deepEqual(edits.map((e) => [e.file, e.add, e.del]), [['/p/src/cart.js', 1, 1], ['/p/new.js', 2, 0], ['/p/src/cart.js', 1, 1]]);
    assert.ok(edits.every((e) => e.run && e.hunks.length));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the folded line names one file and counts several, each once', () => {
  const of = (...calls) => stepsLine(calls.map(([name, input]) => stepOf(name, input)));
  assert.equal(of(['Read', { file_path: '/p/math.js' }], ['Read', { file_path: '/p/math.js' }]), 'Read math.js');
  assert.equal(of(['Read', { file_path: '/p/a.js' }], ['Read', { file_path: '/p/b.js' }], ['MultiEdit', { file_path: '/p/a.js' }], ['Write', { file_path: '/p/c.js' }]), 'Read 2 files, edited a.js, wrote c.js');
  assert.equal(of(['WebFetch', { url: 'https://example.com' }], ['Skill', { skill: 'github' }]), 'Read a web page, used the github skill');
});

test('a helper step says its model and how long it took', () => {
  const [waited] = steps(parseThread([
    use('a1', 'Agent', { description: 'Look around', prompt: 'Look.', subagent_type: 'Explore' }),
    result('a1', 'Done.', { status: 'completed', agentId: 'abc', agentType: 'Explore', resolvedModel: 'claude-sonnet-5-5', totalDurationMs: 123_000 }),
  ].join('\n')));
  assert.deepEqual([waited.agent, waited.model, waited.ms], ['Explore', 'claude-sonnet-5-5', 123_000]);
  const later = parseThread([
    use('a2', 'Agent', { description: 'Later', prompt: 'x', run_in_background: true }),
    result('a2', 'Launched.', { status: 'async_launched', isAsync: true, agentId: 'def', resolvedModel: 'claude-haiku-4-5-20251001' }),
    line({ type: 'user', timestamp: '2026-01-05T10:02:00.000Z', message: { content: '<task-notification><task-id>def</task-id><status>completed</status></task-notification>' } }),
  ].join('\n'));
  assert.equal(steps(later)[0].ms, 120_000);
  assert.equal(later.jobs[0].model, 'claude-haiku-4-5-20251001');
  assert.equal(modelName('claude-sonnet-5-5'), 'Sonnet 5.5');
  assert.equal(modelName('claude-haiku-4-5-20251001'), 'Haiku 4.5');
  assert.equal(modelName('claude-sonnet-4-20250514'), 'Sonnet 4');
  assert.equal(modelName('opus'), 'Opus');
  assert.equal(modelName(undefined), '');
  assert.equal(took(123_000), '2m 3s');
});

test('other steps say what they found, and open onto something', () => {
  const log = [
    use('r1', 'Read', { file_path: '/p/a.js' }), result('r1', '1→x', { type: 'text', file: { numLines: 40, startLine: 1, totalLines: 40 } }),
    use('g1', 'Grep', { pattern: 'x' }), result('g1', 'a.js', { mode: 'files_with_matches', numFiles: 2 }),
    use('s1', 'WebSearch', { query: 'q' }), result('s1', 'Links: …', { results: [{ content: [{ title: 'One', url: 'https://example.com/1' }] }, 'words'] }),
    use('t1', 'ToolSearch', { query: 'select:X' }), result('t1', [{ type: 'tool_reference', tool_name: 'X' }], { matches: ['X'] }),
    use('n1', 'NotebookEdit', { notebook_path: '/p/n.ipynb', new_source: 'print(1)' }), result('n1', 'Updated.', { new_source: 'print(1)' }),
  ].join('\n');
  const [read, grep, search, tools, book] = steps(parseThread(log, { detail: true }));
  assert.equal(read.note, '40 lines');
  assert.equal(grep.note, '2 files');
  assert.deepEqual(search.detail.links, [{ title: 'One', url: 'https://example.com/1' }]);
  assert.deepEqual(tools.detail.did, ['X']);
  assert.deepEqual([book.add, book.detail.hunks[0].lines], [1, ['+print(1)']]);
});

test('git’s changes: against where the branch left, new files included, links not followed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'changes-'));
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'pipe' });
  try {
    assert.match((await gitChanges(dir)).why, /isn’t a git repository/);
    git('init', '-q', '-b', 'main');
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n');
    git('add', '.');
    git('commit', '-q', '-m', 'one');
    git('checkout', '-q', '-b', 'work');
    writeFileSync(join(dir, 'a.txt'), 'one\n2\n');
    git('commit', '-q', '-am', 'two');
    writeFileSync(join(dir, 'new.txt'), 'hello\n');
    symlinkSync('/etc/hosts', join(dir, 'link'));
    const got = await gitChanges(dir);
    assert.equal(got.base, 'main');
    assert.deepEqual(got.files.map((f) => [f.file, f.add, f.del, Boolean(f.made), Boolean(f.binary)]), [['a.txt', 1, 1, false, false], ['link', 0, 0, true, true], ['new.txt', 1, 0, true, false]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a patch names a deleted and a binary file', () => {
  const files = parsePatch('diff --git a/x b/x\ndeleted file mode 100644\n--- a/x\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\ndiff --git a/p.png b/p.png\nBinary files a/p.png and b/p.png differ\n');
  assert.deepEqual(files.map((f) => [f.file, Boolean(f.gone), Boolean(f.binary), f.hunks.length]), [['x', true, false, 1], ['p.png', false, true, 0]]);
});
