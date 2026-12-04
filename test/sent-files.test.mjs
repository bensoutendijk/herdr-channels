// Files a session sends the person (bin/sent-files.mjs) and how the page shows and previews files (web/preview.js).
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { sendFile, sentOf, sentPath } from '../bin/sent-files.mjs';
import { fileAt } from '../bin/web-files.mjs';
import { parseThread } from '../bin/web.mjs';
import { fileHtml } from '../web/files.js';
import { fileCard, outputsHtml, parseTable, richHtml, sentHtml } from '../web/preview.js';

const line = (o) => JSON.stringify(o);
const result = { caption: 'The report', attachments: [{ path: '/w/chart.png', size: 9, isImage: true }, { path: '/w/report.md', size: 4, pathValidated: true }] };
const call = (id, name = 'SendUserFile') => line({ type: 'assistant', uuid: `a-${id}`, message: { content: [{ type: 'tool_use', id, name, input: { files: ['chart.png', 'report.md'] } }] } });
const answer = (id, extra = {}, tr = result) => line({ type: 'user', uuid: `u-${id}`, toolUseResult: tr, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', ...extra }] } });

test('files a session sends are cards where it sent them, and listed as what it handed over', () => {
  const t = parseThread([call('s1'), answer('s1')].join('\n'));
  const card = t.items.find((i) => i.t === 'files');
  assert.equal(card.use, 's1');
  assert.equal(card.caption, 'The report');
  assert.deepEqual(card.files, [{ name: 'chart.png', size: 9, kind: 'image' }, { name: 'report.md', size: 4, kind: 'file' }]);
  assert.equal(t.items.find((i) => i.t === 'steps').line, 'Sent you a file');
  assert.deepEqual(t.made.map((m) => [m.name, m.n]), [['chart.png', 0], ['report.md', 1]]);
  assert.equal(parseThread([call('s1'), answer('s1', { is_error: true })].join('\n')).items.some((i) => i.t === 'files'), false);
});

test('a path is answered only for what that session’s SendUserFile call sent', () => {
  const text = [call('s1'), answer('s1')].join('\n');
  assert.equal(sentPath(text, 's1', 1), '/w/report.md');
  assert.equal(sentPath(text, 's1', 2), null);
  assert.equal(sentPath(text, 'other', 0), null);
  // Another tool's result that only looks like it sends nothing.
  assert.equal(sentPath([call('x', 'mcp__a__b'), answer('x')].join('\n'), 'x', 0), null);
  assert.equal(sentPath([call('s1'), answer('s1', { is_error: true })].join('\n'), 's1', 0), null);
  assert.equal(sentOf({ attachments: [{ path: 'relative' }, { path: '/w/a', pathValidated: false }] }), null);
});

test('a file goes out as a download, a picture as itself, a PDF only when it is asked to be seen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sent-'));
  const head = async (name, opts) => {
    writeFileSync(join(dir, name), 'x');
    let got = null;
    const res = new Writable({ write(c, e, cb) { cb(); } });
    res.writeHead = (status, h) => { got = h; };
    assert.equal(sendFile(res, join(dir, name), opts), true);
    await new Promise((done) => res.on('finish', done));
    return got;
  };
  assert.equal((await head('a.html', { view: true }))['content-type'], 'application/octet-stream');
  assert.match((await head('a.svg'))['content-disposition'], /^attachment/);
  assert.equal((await head('a.png'))['content-type'], 'image/png');
  assert.match((await head('a.pdf'))['content-disposition'], /^attachment/);
  assert.equal((await head('a.pdf', { view: true }))['content-type'], 'application/pdf');
  assert.match((await head('q"é.txt'))['content-disposition'], /filename="q__.txt"; filename\*=UTF-8''q%22%C3%A9\.txt/);
  assert.equal(sendFile(null, join(dir, 'nope')), false);
  assert.equal(fileAt(dir, 'a.pdf').name, 'a.pdf');
  assert.throws(() => fileAt(dir, '/etc/hosts'), /outside/);
});

test('markdown and tables are read as such, and nothing in a file becomes the page’s own markup', () => {
  assert.deepEqual(parseTable('a,b\r\n1,"x, ""y"""\n'), [['a', 'b'], ['1', 'x, "y"']]);
  assert.match(richHtml('t.csv', 'a\n<i>'), /<td>&lt;i&gt;<\/td>/);
  assert.match(richHtml('r.md', '# Hi <script>'), /<h\d>Hi &lt;script&gt;/);
  assert.doesNotMatch(richHtml('r.md', '# Hi', { source: true }), /<h\d>/);
  assert.match(fileCard({ name: '"<a>.txt', url: '/u' }), /data-name="&quot;&lt;a&gt;\.txt"/);
  const h = sentHtml('s', { use: 'u', caption: '<b>', files: [{ name: 'p.png', kind: 'image' }, { name: 'd.csv', kind: 'file', size: 3 }] });
  assert.match(h, /&lt;b&gt;/);
  assert.match(h, /data-act="zoom" data-url="\/api\/sent\?session=s&amp;use=u&amp;n=0"/);
  assert.match(h, /download="d\.csv"/);
  assert.match(outputsHtml('s', [{ t: 'page', title: 'Plan', url: 'https://claude.ai/code/artifact/abc' }]), /Plan/);
});

test('the file view offers a download, and opens a PDF', () => {
  const o = { session: 's', why: null, lists: new Map(), line: null };
  assert.match(fileHtml({ ...o, file: { path: 'a/doc.pdf', binary: true } }), /view=1" target="_blank"[^>]*>Open<\/a>.*download="doc\.pdf"/);
  assert.match(fileHtml({ ...o, file: { path: 'r.md', text: '# T\n' } }), /data-act="fv-source"/);
  assert.match(fileHtml({ ...o, line: 1, file: { path: 'r.md', text: '# T\n' } }), /fv-nums/);
});
