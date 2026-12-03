// Claude artifacts in the web app: a publish read out of a transcript, the copy the store keeps of its page, and
// the frame's own address that serves it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { artifactsIn, keepArtifacts, pageHtml, pagePolicy, publishOf, titleOf } from '../bin/artifacts.mjs';
import { createApp, parseThread, stepOf } from '../bin/web.mjs';

const SID = 'e350c233-7594-4135-b290-406b603cb84b';
const TASK = 'aaaaaaaa-7594-4135-b290-406b603cb84b';
const ART = 'QRQy2adGZUnfRrpVcKDPjb';
const LINK = `https://claude.ai/artifact/${ART}`;
const line = (o) => JSON.stringify(o);
let clock = 0;
const stamp = () => new Date(Date.UTC(2026, 0, 5, 10, 0, clock++)).toISOString();
const said = (...content) => line({ type: 'assistant', uuid: `a${clock}`, timestamp: stamp(), cwd: '/work', message: { content } });
const use = (id, name, input) => ({ type: 'tool_use', id, name, input });
const result = (id, content, extra = {}) => line({ type: 'user', uuid: `r${id}`, timestamp: stamp(), cwd: '/work', message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...extra }] } });
const published = (file, n = 1) => `Published ${file} at ${LINK} (Version ${n}, version id 1796068024-03ad)\n\nLive subscription: arming.`;

test('a tool call that publishes is told from one that only reads or lists', () => {
  assert.equal(publishOf('Artifact', { action: 'read', url: LINK }), null);
  assert.equal(publishOf('Artifact', { action: 'quickstart', intent: 'other' }), null);
  assert.equal(publishOf('Artifact', { file_path: '/w/pic.png', url: LINK, asset: true }), null);
  assert.equal(publishOf('Read', { file_path: '/w/a.html' }), null);
  assert.equal(publishOf('Artifact', { file_path: '/w/report.html', icon: 'chart' }).page, true);
  assert.equal(publishOf('Artifact', { action: 'publish', type_url: 'https://claude.ai/artifact/T', title: 'Mock' }).page, false);
  assert.equal(publishOf('Artifact', { url: LINK, root: '.mock', file_path: '/w/.mock/project/canvas.json' }).page, false);
  assert.equal(publishOf('mcp__claude-artifacts__publish_version', { title: 'T', content: '<!doctype html><p>x' }).content, '<!doctype html><p>x');
  assert.equal(publishOf('mcp__claude-artifacts__publish_files', { files: [{ as: 'index.html', path: '/w/i.html' }, { as: 'data.csv', path: '/w/d.csv' }] }).file, '/w/i.html');
  assert.equal(publishOf('mcp__claude-artifacts__edit_version', { slug: 's', edits: [{ old_text: 'a', new_text: 'b' }] }).edits[0].new, 'b');
  assert.deepEqual(stepOf('Artifact', { file_path: '/w/out/report.html' }), { kind: 'write', verb: 'Published', what: 'out/report.html' });
  assert.equal(stepOf('Artifact', { action: 'read', url: LINK }).verb, 'Used');
});

test('a conversation shows each artifact once, where it was last published', () => {
  const text = [
    said(use('p1', 'Artifact', { file_path: '/work/report.html', icon: 'chart' })),
    result('p1', published('/work/report.html')),
    said({ type: 'text', text: 'Here it is.' }),
    said(use('x1', 'Artifact', { action: 'read', url: LINK })),
    result('x1', `[Artifact … ${LINK}]`),
    said(use('p2', 'Artifact', { file_path: '/work/report.html', edits: [{ old_str: 'a', new_str: 'b' }] })),
    result('p2', published('/work/report.html', 2)),
    said(use('p3', 'Artifact', { file_path: '/work/gone.html' })),
    result('p3', '<tool_use_error>outside the working directory</tool_use_error>', { is_error: true }),
    said(use('p4', 'Artifact', { action: 'publish', type_url: 'https://claude.ai/artifact/TypeTypeType', title: 'Shop mock' })),
    result('p4', 'Created a new Artifact at https://claude.ai/artifact/DsTpY6PTPip8kgQZ8zouc5 (version 1794892043-8c59) from the Artifact type https://claude.ai/artifact/TypeTypeType.'),
    said(use('p5', 'Artifact', { url: 'https://claude.ai/artifact/DsTpY6PTPip8kgQZ8zouc5', root: 'mock', file_path: '/work/mock/project/Main.dc.html' })),
    result('p5', 'Updated the Artifact at https://claude.ai/artifact/DsTpY6PTPip8kgQZ8zouc5 (Version 3, version id 1-a) with /work/mock/project/Main.dc.html (served at "project/Main.dc.html") and any `files` listed.'),
  ].join('\n');
  const th = parseThread(text);
  const arts = th.items.filter((i) => i.t === 'artifact');
  assert.deepEqual(arts.map((a) => [a.art, a.n, a.page, a.call]), [[ART, 2, true, 'p2'], ['DsTpY6PTPip8kgQZ8zouc5', 2, false, 'p5']]);
  assert.equal(arts[1].title, 'Shop mock');
  // The page's card sits after the words that came before its last publish.
  assert.deepEqual(th.items.map((i) => i.t), ['steps', 'ai', 'steps', 'artifact', 'steps', 'artifact']);
  assert.equal(th.arts.length, 4);
  assert.deepEqual(artifactsIn(text).map((p) => p.call), ['p1', 'p2', 'p4', 'p5']);
  assert.equal(artifactsIn(text)[0].src.file, '/work/report.html');
});

test('the store keeps a copy of each page, and brings it up to date', (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'art-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const dir = join(tmp, 'artifacts');
  const file = join(tmp, 'report.html');
  writeFileSync(file, '<!doctype html><title>Drop-off &amp; why</title><p>one</p>');
  writeFileSync(join(tmp, 'd.csv'), 'a,b');
  const pub = (call, at, src, more = {}) => ({ call, at, id: ART, url: LINK, version: 1, title: null, page: true, src: { file: null, content: null, edits: null, path: null, beside: false, files: [], ...src }, ...more });
  let m = keepArtifacts(dir, [pub('c1', '2026-01-05T10:00:00Z', { file, files: [{ as: 'data/d.csv', path: join(tmp, 'd.csv') }, { as: 'meta.json', path: join(tmp, 'd.csv') }] })]).get(ART);
  assert.equal(m.page, true);
  assert.equal(m.title, 'Drop-off & why');
  assert.equal(readFileSync(join(dir, ART, 'data', 'd.csv'), 'utf8'), 'a,b');
  assert.match(readFileSync(join(dir, ART, 'meta.json'), 'utf8'), /"call":"c1"/);
  const v1 = m.v;
  // Seen again: nothing is copied a second time, even though the file has changed since.
  writeFileSync(file, '<!doctype html><title>Drop-off</title><p>two</p>');
  m = keepArtifacts(dir, [pub('c1', '2026-01-05T10:00:00Z', { file })]).get(ART);
  assert.equal(m.v, v1);
  assert.match(readFileSync(join(dir, ART, 'index.html'), 'utf8'), /one/);
  // A later publish takes the file as it is now; one that sends replacements changes the copy.
  m = keepArtifacts(dir, [pub('c1', '2026-01-05T10:00:00Z', { file }), pub('c2', '2026-01-05T10:05:00Z', { file }), pub('c3', '2026-01-05T10:06:00Z', { edits: [{ old: 'two', new: 'three $& done' }] })]).get(ART);
  assert.notEqual(m.v, v1);
  assert.equal(m.title, 'Drop-off');
  assert.match(readFileSync(join(dir, ART, 'index.html'), 'utf8'), /three \$& done/);
  assert.equal(m.behind, false);
  // The page's own text, sent in the call.
  m = keepArtifacts(dir, [pub('c4', '2026-01-05T10:07:00Z', { content: '<!doctype html><title>Whole</title>' })]).get(ART);
  assert.equal(m.title, 'Whole');
  // A publish whose file is gone leaves the last copy, and says claude.ai is ahead of it.
  m = keepArtifacts(dir, [pub('c5', '2026-01-05T10:08:00Z', { file: join(tmp, 'gone.html') })]).get(ART);
  assert.deepEqual([m.page, m.behind, m.call], [true, true, 'c5']);
  // A replacement that doesn't fit the copy isn't applied.
  m = keepArtifacts(dir, [pub('c6', '2026-01-05T10:09:00Z', { edits: [{ old: 'Whole', new: 'Half' }] })]).get(ART);
  assert.match(readFileSync(join(dir, ART, 'index.html'), 'utf8'), /Whole/);
  assert.equal(m.behind, true);
  // Nothing to draw: never seen while its file was there, a type's artifact, or a page that needs claude.ai itself.
  assert.equal(keepArtifacts(dir, [{ ...pub('d1', '2026-01-05T10:00:00Z', { file: join(tmp, 'gone.html') }), id: 'NeverSeenNeverSeen00' }]).get('NeverSeenNeverSeen00').page, false);
  const typed = keepArtifacts(dir, [{ call: 'e1', at: '2026-01-05T10:00:00Z', id: 'TypedTypedTypedTyped', url: 'https://claude.ai/artifact/TypedTypedTypedTyped', version: null, title: 'Shop mock', page: false, src: null }]).get('TypedTypedTypedTyped');
  assert.deepEqual([typed.page, typed.title], [false, 'Shop mock']);
  assert.equal(keepArtifacts(dir, [{ ...pub('f1', '2026-01-05T10:00:00Z', { content: '<!doctype html><script>window.claude.db.get("x")</script>' }), id: 'NeedsClaudeNeedsClaude' }]).get('NeedsClaudeNeedsClaude').page, false);
  // Without a store folder nothing is kept.
  assert.equal(keepArtifacts(null, [pub('g1', '2026-01-05T11:00:00Z', { file })]).get(ART).page, false);
  assert.equal(keepArtifacts(dir, [{ ...pub('h1', '2026-01-05T10:00:00Z', { file }), id: '../../etc' }]).size, 0);
});

test('the page goes to its frame whole, dark, and with links that open outside it', () => {
  assert.equal(titleOf('<html><head><title> A  &lt;b&gt; </title>'), 'A <b>');
  const bare = pageHtml('<h1>Hi</h1>');
  assert.match(bare, /^<!doctype html><html lang="en" data-theme="dark"><head>.*<body><h1>Hi<\/h1><\/body><\/html>$/s);
  const whole = pageHtml('<!DOCTYPE html>\n<html lang="en">\n<head>\n<title>T</title></head><body>x</body></html>');
  assert.match(whole, /<html data-theme="dark" lang="en">\n<head><script>/);
  assert.match(pageHtml('<html data-theme="light"><body>x'), /<html data-theme="light"><head><script>/);
  const policy = pagePolicy('http://localhost:4780/artifact/abc/');
  assert.match(policy, /^sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox; default-src 'none'/);
  assert.doesNotMatch(policy, /allow-same-origin/);
  assert.match(policy, /connect-src http:\/\/localhost:4780\/artifact\/abc\/;/);
});

test('the server shows a conversation\'s artifacts, lists a channel\'s, and serves each page to its frame only', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'web-art-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, 'web');
  mkdirSync(root);
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>Channels</title>');
  const projects = join(home, '.claude', 'projects', '-tmp');
  mkdirSync(projects, { recursive: true });
  const file = join(home, 'report.html');
  writeFileSync(file, '<!doctype html><html><head><title>Where checkout loses people</title></head><body>numbers</body></html>');
  writeFileSync(join(projects, `${SID}.jsonl`), [said(use('p1', 'Artifact', { file_path: file })), result('p1', published(file))].join('\n'));
  writeFileSync(join(projects, `${TASK}.jsonl`), [said(use('q1', 'mcp__claude-artifacts__create_from_type', { slug: 'x', title: 'Shop mock' })), result('q1', [{ type: 'text', text: '{"seq":1,"url":"https://claude.ai/artifact/DsTpY6PTPip8kgQZ8zouc5"}' }])].join('\n'));
  const dir = join(home, 'store');
  const list = JSON.stringify({ machine: 'studio', channels: [{ id: 'ch_1', name: 'storefront', chat: { session_id: SID }, tasks: [{ machine: 'studio', session_id: TASK, name: 'Mock the shop' }, { machine: 'attic', session_id: SID, name: 'Elsewhere' }] }] });
  const make = (port) => createApp({ dir, run: async () => ({ code: 0, out: list, err: '' }), hc: async () => ({ code: 0, out: '', err: '' }), home, root, port });
  const probe = make(0);
  await new Promise((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address();
  probe.close();
  const app = make(port);
  await new Promise((done) => app.listen(port, '127.0.0.1', done));
  t.after(() => { app.close(); app.closeAllConnections?.(); });
  const at = `http://127.0.0.1:${port}`;
  const th = await (await fetch(`${at}/api/thread?session=${SID}`)).json();
  const card = th.items.find((i) => i.t === 'artifact');
  assert.deepEqual([card.art, card.page, card.title, card.n], [ART, true, 'Where checkout loses people', 1]);
  assert.equal(th.arts, undefined);
  assert.ok(existsSync(join(dir, 'artifacts', ART, 'index.html')));
  const all = (await (await fetch(`${at}/api/artifacts?channel=storefront`)).json()).artifacts;
  assert.deepEqual(all.map((a) => [a.title, a.page, a.from.kind]).sort(), [['Shop mock', false, 'task'], ['Where checkout loses people', true, 'chat']]);
  assert.equal((await fetch(`${at}/api/artifacts?channel=..`)).status, 400);
  // Every channel's, for the pages browser: each says which channel and which chat or task it is from.
  const every = (await (await fetch(`${at}/api/artifacts`)).json()).artifacts;
  assert.deepEqual(every.map((a) => [a.title, a.from.channel, a.from.kind, a.from.name ?? null]).sort(), [['Shop mock', 'storefront', 'task', 'Mock the shop'], ['Where checkout loses people', 'storefront', 'chat', null]]);
  // The page, as a frame with an origin of its own asks for it.
  const page = await fetch(`${at}/artifact/${ART}/?v=1`, { headers: { origin: 'null' } });
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /^sandbox allow-scripts/);
  assert.match(await page.text(), /<html data-theme="dark"><head><script>.*numbers/s);
  assert.equal((await fetch(`${at}/artifact/${ART}`, { redirect: 'manual' })).status, 302);
  for (const bad of [`${ART}/meta.json`, `${ART}/..%2f..%2fchannels.json`, `${ART}/nope.js`, 'NoSuchArtifact00/', '..%2f/']) assert.equal((await fetch(`${at}/artifact/${bad}`)).status, 404, bad);
  assert.equal((await fetch(`${at}/artifact/${ART}/`, { method: 'POST', headers: { origin: 'null' } })).status, 403);
  // That frame still can't reach the app itself.
  assert.equal((await fetch(`${at}/api/state`, { headers: { origin: 'null' } })).status, 403);
});
