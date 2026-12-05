// How a reply is cut into what a chat shows: its prose in one bubble, a table, code or picture standing on its own,
// and the same cut at every point while the reply is being written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inline, linker, mdHtml, pieces } from '../web/text.js';
import { tidyPartial } from '../web/stream.js';

const SAMPLE = [
  'Started the work; here is where it stands.',
  '',
  '## Math helpers',
  '',
  'The helpers so far:',
  '',
  '| Function | Signature | Status |',
  '|---|---|---|',
  '| `add` | `add(a, b)` | Exists |',
  '| `subtract` | `subtract(a, b)` | In progress |',
  '',
  '```js',
  'function subtract(a, b) {',
  '  return a - b;',
  '}',
  '```',
  '',
  '1. Read `math.js`',
  '2. Add `subtract` next to `add`',
  '   - with a test',
  '',
  '> Kept as it was.',
  '',
  '---',
  '',
  '![chart](chart.png)',
  '',
  'That is all for now.',
].join('\n');

const kinds = (text) => pieces(text).map((p) => (p.card ? (/class="tw"/.test(p.html) ? 'table' : /class="code[ "]/.test(p.html) ? 'code' : 'pic') : 'prose'));

test('a reply\'s prose is one piece, and a table, code or picture stands on its own between pieces', () => {
  assert.deepEqual(kinds(SAMPLE), ['prose', 'table', 'code', 'prose', 'pic', 'prose']);
  const [first, , , list] = pieces(SAMPLE);
  // The heading, the paragraphs around it and the lead-in are one bubble; so are the list, the quote and the rule.
  assert.match(first.html, /^<p>Started[^]*<h3>Math helpers<\/h3><p>The helpers so far:<\/p>$/);
  assert.match(list.html, /^<ol>[^]*<\/ol><blockquote>Kept as it was\.<\/blockquote><hr>$/);
  assert.deepEqual(kinds('Just words.\n\nAnd more words.'), ['prose']);
  assert.deepEqual(kinds('```\nx\n```'), ['code']);
  // Code inside a list item stays in the list.
  assert.deepEqual(kinds('1. Install:\n   ```sh\n   npm i\n   ```\n2. Run it'), ['prose']);
  // As HTML: prose in the box asked for, cards bare.
  assert.match(mdHtml('Hi.\n\n```\nx\n```', (s) => s, 'bub prose'), /^<div class="bub prose"><p>Hi\.<\/p><\/div><div class="code bare">/);
});

test('a reply being written is cut as the finished one is, at every point', () => {
  const final = pieces(SAMPLE);
  for (let n = 1; n <= SAMPLE.length; n++) {
    const now = pieces(tidyPartial(SAMPLE.slice(0, n)));
    const at = `after ${n} characters: ${JSON.stringify(SAMPLE.slice(Math.max(0, n - 30), n))}`;
    assert.ok(now.length <= final.length, at);
    // Every piece but the last is already as it will be; the last is the same kind as the finished one there.
    for (let i = 0; i < now.length - 1; i++) assert.equal(now[i].html, final[i].html, at);
    if (now.length) assert.equal(Boolean(now.at(-1).card), Boolean(final[now.length - 1].card), at);
    // A card being written already has its own frame: a block of code its language, a table its head.
    const open = (h) => /^<(\w+)(?: class="([^"]*)")?/.exec(h).slice(1).join(' ');
    if (now.at(-1)?.card) assert.equal(open(now.at(-1).html), open(final[now.length - 1].html), at);
  }
});

test('a task named and then given by its id is one link, not two', () => {
  const REF = 'studio/d579b3a2-64ec-4f07-897f-d98bfbfa06ec';
  const run = (text) => { const l = linker({ tasks: [{ ref: REF, name: 'Add subtract' }], taskHtml: (t) => `[T:${t.name}]`, channelHtml: (c) => c }); return inline(text, l.link); };
  assert.equal(run(`Started **Add subtract** (${REF}) in \`demo\`.`), 'Started [T:Add subtract] in <code class="c">demo</code>.');
  assert.equal(run(`Started "Add subtract" (${REF}).`), 'Started [T:Add subtract].');
  assert.equal(run(`Started Add subtract (${REF}).`), 'Started [T:Add subtract].');
  assert.equal(run(`Started ${REF}, then Add subtract again later.`), 'Started [T:Add subtract], then [T:Add subtract] again later.');
});
