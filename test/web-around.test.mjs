import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseThread, stepOf } from '../bin/web.mjs';
import { commandList } from '../bin/slash.mjs';
import { controlOf } from '../web/controls.js';
import { commandRank } from '../web/commands.js';
import { arrowHead, markedName } from '../web/markup.js';
import { sentFor } from '../web/preview.js';
import { blockHtml } from '../web/text.js';

const line = (o) => JSON.stringify(o);

test('the command named just that comes first, and one that only mentions the word comes last', () => {
  const c = (name, about = '') => ({ name, aliases: [], about });
  const list = [c('plugin-authoring'), c('plugin'), c('tasks', 'Background commands and workflows')];
  const order = (q) => list.map((x) => ({ x, r: commandRank(x, q) })).filter((e) => e.r >= 0).sort((a, b) => a.r - b.r).map((e) => e.x.name);
  assert.deepEqual(order('plugin'), ['plugin', 'plugin-authoring']);
  assert.equal(commandRank(list[2], 'workflows'), 5);
});

test('/plan is in the menu and works the mode', () => {
  assert.equal(commandList({ commands: [{ name: 'compact', builtin: true }] }).find((c) => c.name === 'plan')?.form, 'plan');
  assert.deepEqual(controlOf('/plan a thing'), { plan: true, rest: 'a thing' });
});

test('what a command printed as markdown is drawn as markdown', () => {
  const user = (content) => line({ type: 'user', uuid: 'u', timestamp: '2026-01-01T00:00:00Z', message: { role: 'user', content } });
  const out = (content) => line({ type: 'system', subtype: 'local_command', uuid: 'o', content: `<local-command-stdout>${content}</local-command-stdout>` });
  const of = (printed) => parseThread([user('<command-name>/context</command-name>'), out(printed)].join('\n')).items.find((i) => i.t === 'out');
  assert.equal(of('## Context Usage\n\n| a | b |\n|---|---|\n| 1 | 2 |').md, true);
  assert.equal(of('Output style: Concise\n\n- default').md, undefined);
});

test('a file you attached reads under its own name in the work', () => {
  assert.equal(stepOf('Read', { file_path: '/s/uploads/0123456789ab-shot.png' }).what, 'shot.png');
  assert.equal(stepOf('Read', { file_path: '/w/src/0123456789ab-shot.png' }).what, 'src/0123456789ab-shot.png');
});

test('a sent file is found by its path, or a bare name by the latest so named', () => {
  const made = [{ t: 'file', name: 'n.md', path: '/s/1/n.md', use: 'a' }, { t: 'page', url: 'x' }, { t: 'file', name: 'n.md', path: '/s/2/n.md', use: 'b' }];
  assert.equal(sentFor(made, '/s/1/n.md').use, 'a');
  assert.equal(sentFor(made, 'n.md').use, 'b');
  assert.equal(sentFor(made, 'src/n.md'), null);
});

test('a path in a reply is a link that wraps with its line, not a button', () => {
  const { html } = blockHtml('see src/math.js:2');
  assert.match(html, /<a href="#" class="tl path" data-act="open-file" data-path="src\/math.js" data-line="2"/);
});

test('a marked picture is a PNG under its old name, and an arrow has two strokes behind its point', () => {
  assert.equal(markedName('shot.jpg'), 'shot.png');
  assert.equal(markedName('Pasted image'), 'Pasted image.png');
  for (const p of arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 10)) assert.ok(p.x < 100 && Math.abs(p.y) > 0);
});

test('on a Mac only ⌘ takes the page’s shortcuts, so Control still edits text', () => {
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  assert.match(app, /const cmdKey = \(e\) => \(MAC \? e\.metaKey : /);
});
