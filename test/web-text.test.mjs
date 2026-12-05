// How the web app draws what a session wrote, finds text in a conversation, and reads the session's files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { age, blockHtml, blocksOf, codeHtml, fileRef, inline, running, sameWords, standingUnknown } from '../web/text.js';
import { hostedNow, WEB } from '../bin/web.mjs';
import { highlight, langOfFile } from '../web/highlight.js';
import { fileHtml, listHtml } from '../web/files.js';
import { matchesIn } from '../web/find.js';
import { findFiles, listDir, pictureAt, readFileAt } from '../bin/web-files.mjs';
import { createApp } from '../bin/web.mjs';

const html = (md) => blockHtml(md).html;
const plain = (h) => h.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

test('checklists, headings, rules, strikethrough, quotes and footnotes are drawn', () => {
  const list = html('- [x] done\n- [ ] to do');
  assert.match(list, /<li class="check done"><span class="cbx"[^>]*aria-checked="true"[^>]*>✓<\/span>done<\/li>/);
  assert.match(list, /<li class="check"><span class="cbx"[^>]*aria-checked="false"[^>]*><\/span>to do<\/li>/);
  assert.equal(html('# One\n## Two\n### Three'), '<h3>One</h3><h4>Two</h4><h5>Three</h5>');
  assert.equal(html('Title\n---'), '<h4>Title</h4>');
  assert.equal(html('---'), '<hr>');
  assert.equal(html('* * *'), '<hr>');
  assert.deepEqual(blocksOf('a\n\n---\n\nb'), ['a', '---\nb']);
  assert.equal(inline('~~gone~~ ***both*** __bold__ \\*not\\*'), '<s>gone</s> <b><i>both</i></b> <b>bold</b> *not*');
  assert.equal(html('> - a\n> - b'), '<blockquote><ul><li>a</li><li>b</li></ul></blockquote>');
  assert.equal(html('> > deep'), '<blockquote><blockquote>deep</blockquote></blockquote>');
  assert.match(html('Said.[^1]'), /Said\.<sup class="fnref">1<\/sup>/);
  assert.match(html('[^1]: Where.'), /<p class="fn"><sup>1<\/sup> Where\.<\/p>/);
  assert.match(html('| a | b |\n|:-:|--:|\n| 1 | 2 |'), /<th class="al-c">a<\/th><th class="al-r">b<\/th>/);
  // A fence closes only on its own mark, so one can hold another.
  assert.equal(html('````\n```\nx\n```\n````'), codeHtml('```\nx\n```'));
  assert.equal(html('~~~\ny\n~~~'), codeHtml('y'));
  assert.match(inline('see www.example.com/a.'), /href="https:\/\/www\.example\.com\/a"[^>]*>www\.example\.com\/a<\/a>\.$/);
});

test('a picture from the web is a link, one of the session is drawn, and nothing becomes markup', () => {
  assert.doesNotMatch(inline('![chart](https://example.com/c.png)'), /<img/);
  assert.match(inline('![chart](https://example.com/c.png)'), /href="https:\/\/example\.com\/c\.png"[^>]*>chart<\/a>/);
  assert.match(inline('![shot](out/shot.png)'), /<img class="mdimg" data-local-src="out\/shot\.png" alt="shot">/);
  for (const bad of ['<img src=x onerror=alert(1)>', '[a" onmouseover="x](src/a.js)', '![" onerror="x](a.png)', '`"><script>.js`', '```js\n</pre><script>1</script>\n```', '> <script>', '- [x] <b>', '# <i onclick=1>']) {
    assert.doesNotMatch(blockHtml(bad).html, /<script|<img src=x|<i onclick|" on\w+="/, bad);
  }
  assert.doesNotMatch(inline('[x](javascript:alert(1))'), /href|data-path/);
});

test('a path in a reply opens the file; a name that only looks like one does not', () => {
  assert.deepEqual(fileRef('math.js:3'), { path: 'math.js', line: 3 });
  assert.deepEqual(fileRef('src/a.json#L10-L12'), { path: 'src/a.json', line: 10 });
  assert.equal(fileRef('npm test'), null);
  const paths = (md) => [...inline(md).matchAll(/data-path="([^"]*)"(?: data-line="(\d+)")?/g)].map((m) => (m[2] ? `${m[1]}:${m[2]}` : m[1]));
  assert.deepEqual(paths('see math.js:3.'), ['math.js:3']);
  assert.deepEqual(paths('In `math.js` and **src/cart/badge.ts**, not Node.js or e.g. this.'), ['math.js', 'src/cart/badge.ts']);
  assert.deepEqual(paths('(web/app.js:12:4) and "docs/a.md"'), ['web/app.js:12', 'docs/a.md']);
  assert.deepEqual(paths('[the cart](src/cart.ts#L4)'), ['src/cart.ts:4']);
  assert.deepEqual(paths('https://example.com/a/b.js and example.com/x.html and [`a.js`](https://example.com)'), []);
});

test('code is coloured without changing what it says', () => {
  const code = 'const a = "x<y"; // note\nif (a) go(1);';
  const out = highlight(code, 'ts');
  assert.equal(plain(out), code);
  assert.match(out, /<span class="tk-k">const<\/span>/);
  assert.match(out, /<span class="tk-c">\/\/ note<\/span>/);
  assert.match(out, /<span class="tk-f">go<\/span>/);
  for (const [lang, src] of [['sh', 'cd /tmp && grep -rn "$HOME" . # why'], ['py', 'def f(x):\n    """doc"""\n    return None'], ['json', '{"a": [1, true]}'], ['yaml', 'a: 1\n- b: "c"'], ['html', '<a href="x">y</a>'], ['css', '.a{color:#fff}'], ['sql', 'SELECT * FROM t -- x'], ['toml', '[a]\nb = 1'], ['diff', '@@ -1 +1 @@\n-a\n+b']]) {
    assert.equal(plain(highlight(src, lang)), src, lang);
    assert.match(highlight(src, lang), /tk-/, lang);
  }
  assert.equal(highlight('<x>', 'brainfog'), '&lt;x&gt;');
  assert.equal(highlight('x', 'constructor'), 'x');
  assert.equal(langOfFile('a/b.tsx'), 'js');
  assert.equal(langOfFile('Makefile'), 'sh');
});

test('finding looks across the pieces a word is drawn in', () => {
  assert.deepEqual(matchesIn(['Say con', 'st twice: Const'], 'const'), [{ from: [0, 4], to: [1, 2] }, { from: [1, 10], to: [1, 15] }]);
  assert.deepEqual(matchesIn(['abc'], ''), []);
  assert.deepEqual(matchesIn([], 'a'), []);
});

function folder(t) {
  const base = mkdtempSync(join(tmpdir(), 'web-files-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = join(base, 'repo');
  mkdirSync(join(cwd, 'src'), { recursive: true });
  mkdirSync(join(base, 'repo-other'));
  writeFileSync(join(cwd, 'src', 'math.js'), 'export const two = 2;\n');
  writeFileSync(join(cwd, 'logo.png'), Buffer.from([137, 80, 78, 71]));
  writeFileSync(join(cwd, 'page.svg'), '<svg onload="x"/>');
  writeFileSync(join(cwd, 'blob.bin'), Buffer.from([1, 0, 2]));
  writeFileSync(join(base, 'secret.txt'), 'no');
  writeFileSync(join(base, 'repo-other', 'x.txt'), 'no');
  symlinkSync(join(base, 'secret.txt'), join(cwd, 'out.txt'));
  symlinkSync(base, join(cwd, 'up'));
  return { base, cwd };
}

test('a session’s files are listed, found and read, and never from outside its folder', async (t) => {
  const { base, cwd } = folder(t);
  assert.deepEqual((await listDir(cwd)).entries.slice(0, 2), [{ name: 'src', dir: true }, { name: 'up', dir: true }]);
  assert.deepEqual((await findFiles(cwd, 'math')).files, ['src/math.js']);
  assert.equal((await readFileAt(cwd, 'src/math.js')).text, 'export const two = 2;\n');
  assert.equal((await readFileAt(cwd, 'math.js')).path, 'src/math.js');
  assert.equal((await readFileAt(cwd, join(cwd, 'src/math.js'))).path, 'src/math.js');
  assert.equal((await readFileAt(cwd, '~/repo/src/math.js', base)).path, 'src/math.js');
  assert.equal((await readFileAt(cwd, 'blob.bin')).binary, true);
  assert.equal((await readFileAt(cwd, 'src')).folder, true);
  assert.equal(pictureAt(cwd, 'logo.png').type, 'image/png');
  assert.throws(() => pictureAt(cwd, 'page.svg'), /picture/);
  for (const out of ['../secret.txt', join(base, 'secret.txt'), 'out.txt', 'up/secret.txt', '../repo-other/x.txt', 'src/../../secret.txt']) await assert.rejects(readFileAt(cwd, out), /outside/, out);
  await assert.rejects(listDir(cwd, '..'), /outside/);
  await assert.rejects(listDir(cwd, 'up'), /outside/);
  await assert.rejects(readFileAt(cwd, 'nothing.js'), /no nothing\.js/);
  await assert.rejects(readFileAt(cwd, '../nothing.js'), /no /);
  mkdirSync(join(cwd, 'test'));
  writeFileSync(join(cwd, 'test', 'math.js'), '');
  assert.deepEqual((await readFileAt(cwd, 'math.js')).choose.sort(), ['src/math.js', 'test/math.js']);
});

test('the server reads a session’s files for its own page only', async (t) => {
  const { cwd, base } = folder(t);
  const sid = 'e350c233-7594-4135-b290-406b603cb84b';
  const home = join(base, 'home');
  mkdirSync(join(home, '.claude', 'projects', 'p'), { recursive: true });
  writeFileSync(join(home, '.claude', 'projects', 'p', `${sid}.jsonl`), `${JSON.stringify({ type: 'user', uuid: 'u1', cwd, origin: { kind: 'human' }, message: { content: 'hi' } })}\n`);
  const list = JSON.stringify({ machine: 'studio', channels: [] });
  const make = (port) => createApp({ run: async () => ({ code: 0, out: list, err: '' }), hc: async () => ({ code: 0, out: '', err: '' }), home, port });
  const probe = make(0);
  await new Promise((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address();
  probe.close();
  const app = make(port);
  await new Promise((done) => app.listen(port, '127.0.0.1', done));
  t.after(() => { app.close(); app.closeAllConnections?.(); });
  const at = `http://127.0.0.1:${port}/api/files`;
  const get = async (what, q = '', headers = {}) => { const r = await fetch(`${at}/${what}?session=${sid}${q}`, { headers }); return { status: r.status, type: r.headers.get('content-type'), body: await r.text() }; };
  assert.equal(JSON.parse((await get('read', '&path=src/math.js')).body).text, 'export const two = 2;\n');
  assert.ok(JSON.parse((await get('list')).body).entries.some((e) => e.name === 'src'));
  assert.deepEqual(JSON.parse((await get('find', '&q=math')).body).files, ['src/math.js']);
  assert.equal((await get('raw', '&path=logo.png')).type, 'image/png');
  const out = await get('read', '&path=..%2Fsecret.txt');
  assert.equal(out.status, 422);
  assert.match(out.body, /outside/);
  assert.equal((await get('raw', '&path=out.txt')).status, 422);
  for (const origin of ['https://evil.example', 'null']) assert.equal((await get('read', '&path=src/math.js', { origin })).status, 403, origin);
  assert.equal((await fetch(`${at}/read?session=nope&path=x`)).status, 400);
});

test('the files dialog says what it shows, and why when there is nothing', () => {
  const o = { session: 's', why: null, q: '', found: null, lists: new Map([['', { entries: [{ name: 'src', dir: true }, { name: '<a>.js', dir: false }] }]]), openDirs: new Set(), file: null, line: null };
  assert.match(listHtml(o), /data-act="fv-dir" data-path="src"/);
  assert.match(listHtml(o), /&lt;a&gt;\.js/);
  const file = fileHtml({ ...o, file: { path: 'math.js', size: 20, text: 'const a = 1;\nconst b = 2;\n' }, line: 2 });
  assert.match(file, /class="fv-at" style="top:28px"/);
  assert.match(file, /<pre class="fv-nums" aria-hidden="true">1\n2<\/pre>/);
  assert.match(fileHtml({ ...o, file: { path: 'a', text: 'x' }, line: 9 }), /there is no line 9/);
  assert.match(fileHtml({ ...o, why: 'This task runs on box, so its files can’t be opened from here.' }), /runs on box/);
  assert.match(fileHtml({ ...o, file: { path: 'a.bin', binary: true } }), /isn’t text/);
});

test('how long ago and how long for count whole units gone by, never rounded up', () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  const ago = (ms) => new Date(now - ms).toISOString();
  assert.deepEqual([age(ago(36_000), now), age(ago(59_900), now), age(ago(60_000), now), age(ago(119_000), now)], ['now', 'now', '1m', '1m']);
  assert.deepEqual([age(ago(89 * 60_000), now), age(ago(36 * 3_600_000), now), age(ago(60 * 3_600_000), now)], ['1h', '36h', '2d']);
  assert.deepEqual([running(ago(59_700), now), running(ago(60_000), now)], ['59s', '1m 00s']);
});

test('a task whose standing isn’t known yet is starting for two minutes, then unknown; never taken for finished', () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  const t = (more) => ({ standing: null, state: null, added_at: new Date(now - 3000).toISOString(), ...more });
  assert.equal(standingUnknown(t(), now), 'starting');
  assert.equal(standingUnknown(t({ added_at: new Date(now - 10 * 60_000).toISOString() }), now), 'unknown');
  assert.equal(standingUnknown(t({ added_at: undefined }), now), 'unknown');
  assert.deepEqual([t({ standing: 'ready' }), t({ standing: 'working' }), t({ state: 'failed' }), t({ dismissed: true })].map((x) => standingUnknown(x, now)), [null, null, null, null]);
  assert.equal(sameWords('Working', 'Working'), true);
  assert.equal(sameWords('working…', 'Working'), true);
  assert.equal(sameWords('Running the tests', 'Working'), false);
});

test('a host gone a moment is restarting; one that stays away is down', () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  assert.deepEqual(hostedNow(undefined, { downAt: now - 300, now }), { down: true, restarting: true });
  assert.deepEqual(hostedNow(undefined, { downAt: now - WEB.hostGraceMs, now }), { down: true });
  assert.deepEqual(hostedNow(undefined, { now }), { down: true });
  assert.equal(hostedNow({ state: 'idle', queue: [] }, { downAt: now - 300, now }).state, 'idle');
});
