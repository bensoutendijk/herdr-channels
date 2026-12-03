// Conversations held open (bin/threads.mjs), the pages catalog (bin/catalog.mjs), and what a page opens with:
// a transcript is read once and then only by what it gained, and a page is sent only what changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, parseThread, threadReader, WEB } from '../bin/web.mjs';
import { createThreads, readLines, Thread, THREADS } from '../bin/threads.mjs';
import { createCatalog } from '../bin/catalog.mjs';
import { gained } from '../web/text.js';

const SID = 'e350c233-7594-4135-b290-406b603cb84b';
const TASK = '0b7d8a52-1f0e-4a8e-9a5e-0d6f3c2b1a90';
let n = 0;
const line = (o) => JSON.stringify(o);
const at = () => new Date(Date.UTC(2026, 0, 5, 10, 0, n)).toISOString();
const user = (text) => line({ type: 'user', uuid: `u${n++}`, timestamp: at(), origin: { kind: 'human' }, cwd: '/work', message: { content: text } });
const said = (text) => line({ type: 'assistant', uuid: `a${n++}`, timestamp: at(), message: { content: [{ type: 'text', text }] } });
const use = (id, name, input) => line({ type: 'assistant', uuid: `a${n++}`, timestamp: at(), cwd: '/work', message: { content: [{ type: 'tool_use', id, name, input }] } });
const result = (id, text, extra = {}) => line({ type: 'user', uuid: `r${n++}`, timestamp: at(), cwd: '/work', message: { content: [{ type: 'tool_result', tool_use_id: id, content: text, ...extra }] } });
const turnEnd = () => line({ type: 'system', subtype: 'turn_duration', uuid: `d${n++}` });
const published = (file, id, v = 1) => `Published ${file} at https://claude.ai/artifact/${id} (Version ${v}, version id 1-a)`;

// A conversation with everything that changes an item after it was made: a run of work that grows, a step that
// fails, a shell command whose output comes later, a page published twice (its card moves, the work either side of
// where it was joins up), a line too long to read, and filler the page never draws.
function story() {
  const out = [line({ type: 'agent-name', agentName: '#storefront' }), line({ type: 'attachment', attachment: { type: 'model', identity: { marketingName: 'Opus' } } })];
  for (let turn = 0; turn < 40; turn++) {
    out.push(user(`Question ${turn}?`));
    for (let i = 0; i < 1 + (turn % 4); i++) {
      const id = `t${turn}-${i}`;
      out.push(use(id, i % 2 ? 'Read' : 'Bash', i % 2 ? { file_path: `/work/src/f${i}.ts` } : { command: `ls ${i}`, description: `List ${i}` }));
      out.push(result(id, `out ${turn} ${i} `.repeat(20), turn % 7 === 3 && i === 0 ? { is_error: true } : {}));
    }
    if (turn % 9 === 2) { out.push(user('<bash-input>git status</bash-input>')); out.push(user('<bash-stdout>clean</bash-stdout><bash-stderr></bash-stderr>')); }
    if (turn === 5 || turn === 20) {
      out.push(use(`w${turn}`, 'Bash', { command: 'make report' }), result(`w${turn}`, 'ok'));
      out.push(use(`p${turn}`, 'Artifact', { file_path: '/work/report.html' }), result(`p${turn}`, published('/work/report.html', 'DsTpY6PTPip8kgQZ8zouc5', turn)));
      out.push(use(`x${turn}`, 'Bash', { command: 'echo after' }), result(`x${turn}`, 'after'));
    }
    if (turn === 11) out.push(`{"type":"file-history-snapshot","blob":"${'z'.repeat(3_000_000)}"}`, '{"type":"api-request-blob","x":1}');
    out.push(said(`Answer ${turn}, with **words** and a list:\n\n- one\n- two é😀`));
    out.push(turnEnd());
  }
  out.push(user('And one more, still going.'), use('last', 'Bash', { command: 'sleep 9' }));
  return out;
}
const plain = (x) => JSON.parse(JSON.stringify(x));

test('a file is read a piece at a time, whole lines only, from where the last reading ended', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'threads-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'a.jsonl');
  const lines = ['{"a":1}', 'é'.repeat(700), '', 'x'.repeat(5000), '{"last":"é😀"}'];
  writeFileSync(file, `${lines.join('\n')}\n{"half":`);
  for (const chunk of [7, 64, 1024, 1 << 20]) {
    const got = [];
    const end = await readLines(file, 0, (text, from, to) => got.push([text, from, to]), { chunk });
    assert.deepEqual(got.map((g) => g[0]), lines.filter(Boolean), `chunk ${chunk}`);
    // Each line says which bytes it came from, and the reading ends before the line still being written.
    const bytes = readFileSync(file);
    for (const [text, from, to] of got) assert.equal(bytes.subarray(from, to).toString('utf8').trim(), text);
    assert.equal(bytes.subarray(end).toString('utf8'), '{"half":');
  }
  // A line too long to keep is passed over; the lines after it are read.
  const got = [];
  await readLines(file, 0, (text) => got.push(text), { chunk: 512, lineMax: 2000 });
  assert.deepEqual(got, ['{"a":1}', 'é'.repeat(700), '{"last":"é😀"}']);
  // A last line that is whole is taken though its line end isn't written yet.
  writeFileSync(file, '{"a":1}\n{"b":2}');
  const two = [];
  assert.equal(await readLines(file, 0, (text) => two.push(text)), 15);
  assert.deepEqual(two, ['{"a":1}', '{"b":2}']);
});

test('a conversation read as its transcript grows is the conversation read whole, and a page is told only what changed', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'threads-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'chat.jsonl');
  const lines = story();
  writeFileSync(file, '');
  const th = new Thread(file, () => threadReader());
  await th.refresh();
  // Two pages: one holds the conversation's end from the start, one opens later and then reads further back.
  let page = { session: SID, ...th.view({ limit: 30 }), ...th.facts() };
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let sent = 0;
  let small = 0;
  for (let i = 0; i < lines.length;) {
    const k = 1 + Math.floor(rnd() * 6);
    // Sometimes the last line of a round is only half written.
    const half = rnd() < 0.3 && i + k < lines.length ? lines[i + k].slice(0, 9) : '';
    appendFileSync(file, `${lines.slice(i, i + k).join('\n')}\n${half}`);
    const was = th.v;
    assert.equal(await th.refresh(), th.v !== was);
    if (half) { appendFileSync(file, `${lines[i + k].slice(9)}\n`); await th.refresh(); i += 1; }
    i += k;
    const d = th.since(page.epoch, page.v);
    assert.ok(d, 'what changed can be told');
    sent += 1;
    if (d.items.length + d.added.length <= 8) small += 1;
    page = gained(page, { session: SID, ...d, ...(d.facts ? th.facts() : {}) });
    // What the page holds is what a whole reading gives, for the run it holds.
    const whole = parseThread(readFileSync(file, 'utf8'), { keep: Infinity });
    assert.deepEqual(plain(th.items), plain(whole.items));
    const from = whole.items.findIndex((it) => it.id === page.items[0]?.id);
    assert.deepEqual(plain(page.items), plain(whole.items.slice(Math.max(0, from))), `after line ${i}`);
    assert.deepEqual([page.working, page.title, page.model, page.brief], [whole.working, whole.title, whole.model, whole.brief]);
    assert.deepEqual(plain(page.jobs), plain(whole.jobs));
  }
  assert.ok(small / sent > 0.9, 'nearly every round sends a handful of items, never the conversation');
  assert.equal(page.working, true);
  assert.equal(th.since(page.epoch, page.v).added.length, 0);

  // A page that opens now gets the end of the conversation, and older runs when it asks, to the very first item.
  const whole = parseThread(readFileSync(file, 'utf8'), { keep: Infinity }).items;
  let late = th.view({ limit: 25 });
  assert.equal(late.items.length, 25);
  assert.equal(late.more, true);
  assert.deepEqual(plain(late.items), plain(whole.slice(-25)));
  const held = [...late.items];
  for (let more = late.more; more;) { const run = th.view({ limit: 25, before: held[0].id }); held.unshift(...run.items); more = run.more; }
  assert.deepEqual(plain(held), plain(whole));
  // One linked message far back: the run from a little before it, to the end.
  const far = whole[10];
  late = th.view({ limit: 25, from: far.id });
  assert.equal(late.items[0].id, whole[0].id);
  assert.equal(th.view({ limit: 25, from: 'no-such-message' }).items.length, 25);

  // The page's card for the artifact is one, at its last publish; the work either side of where it was is one run.
  assert.equal(whole.filter((i) => i.t === 'artifact').length, 1);
  assert.equal(whole.find((i) => i.t === 'artifact').n, 2);

  // The bytes a run of work came from give its steps in full without reading the rest.
  const run = whole.filter((i) => i.t === 'steps')[30];
  const span = th.spanOf(run.id);
  assert.ok(span && span.to > span.from && span.to - span.from < 5000);
  const r = threadReader({ detail: true });
  await readLines(file, span.from, (text) => r.line(text), { upTo: span.to });
  const again = r.result().items.filter((i) => i.t === 'steps').flatMap((g) => g.steps);
  assert.equal(again.length, run.steps.length);
  assert.match(again[0].detail.out, /^out /);

  // Nothing new: nothing read, nothing changed.
  const v = th.v;
  assert.equal(await th.refresh(), false);
  assert.equal(th.v, v);

  // The file written again from its start (a mirror started over) is a new reading: pages are given a fresh run.
  const epoch = th.epoch;
  writeFileSync(file, `${[user('Starting over.'), said('From the top.')].join('\n')}\n`);
  await th.refresh();
  assert.notEqual(th.epoch, epoch);
  assert.equal(th.since(page.epoch, page.v), null);
  assert.deepEqual(th.items.map((i) => i.t), ['me', 'ai']);
  assert.equal(gained(page, { session: SID, epoch: th.epoch, v: 1, since: 0, items: [], added: [], gone: [] }), null);
});

test('conversations are held open up to a number, the least lately used let go', () => {
  let now = 0;
  const all = createThreads({ makeReader: () => threadReader(), max: 3, now: () => now++ });
  const a = all.get('/a');
  all.get('/b');
  all.get('/c');
  assert.equal(all.get('/a'), a);
  all.get('/d');
  assert.deepEqual([all.has('/a'), all.has('/b'), all.has('/c'), all.has('/d')], [true, false, true, true]);
  assert.ok(THREADS.open >= 16);
});

test('what every session published is found once, in the background, and remembered', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'catalog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'chat.jsonl');
  const filler = Array.from({ length: 200 }, (_, i) => said(`nothing published here ${i}`));
  writeFileSync(file, `${[...filler, use('p1', 'Artifact', { file_path: '/work/a.html' }), result('p1', published('/work/a.html', 'AAAAAAAAAAAAAAAAAAAAAA')), ...filler, use('p2', 'Artifact', { file_path: '/work/b.html' })].join('\n')}\n`);
  const kept = [];
  const make = () => createCatalog({ dir: join(dir, 'artifacts'), keep: async (pubs, away) => { kept.push(...pubs.map((p) => [p.id, Boolean(p.src), away])); } });
  let cat = make();
  assert.deepEqual([...cat.pubsOf(file)], []);
  cat.want(file);
  cat.want(file);
  assert.equal(cat.busy, true);
  await cat.settled();
  assert.deepEqual(cat.pubsOf(file).map((p) => [p.id, p.page, p.src]), [['AAAAAAAAAAAAAAAAAAAAAA', true, undefined]]);
  assert.deepEqual(kept, [['AAAAAAAAAAAAAAAAAAAAAA', true, null]]);
  // The answer to a call that was still waiting arrives: found, though its call was read the time before.
  appendFileSync(file, `${[result('p2', published('/work/b.html', 'BBBBBBBBBBBBBBBBBBBBBB')), said('done')].join('\n')}\n`);
  cat.want(file);
  await cat.settled();
  assert.deepEqual(cat.pubsOf(file).map((p) => p.id), ['AAAAAAAAAAAAAAAAAAAAAA', 'BBBBBBBBBBBBBBBBBBBBBB']);
  // Unchanged: not read again. And a catalog made later starts from what was written down.
  cat.want(file);
  assert.equal(cat.busy, false);
  cat.flush();
  assert.ok(existsSync(join(dir, 'artifacts', 'scans.json')));
  cat = make();
  assert.deepEqual(cat.pubsOf(file).map((p) => p.id), ['AAAAAAAAAAAAAAAAAAAAAA', 'BBBBBBBBBBBBBBBBBBBBBB']);
  cat.want(file);
  assert.equal(cat.busy, false);
  assert.equal(kept.length, 2);
  // What grew is read from where the last reading ended: an earlier publish is not found twice.
  appendFileSync(file, `${[use('p3', 'Artifact', { file_path: '/work/a.html' }), result('p3', published('/work/a.html', 'AAAAAAAAAAAAAAAAAAAAAA', 2))].join('\n')}\n`);
  cat.want(file, { ref: 'attic/x' });
  await cat.settled();
  assert.deepEqual(cat.pubsOf(file).map((p) => p.call), ['p1', 'p2', 'p3']);
  assert.deepEqual(kept[2], ['AAAAAAAAAAAAAAAAAAAAAA', true, { ref: 'attic/x' }]);
});

// A server over a store of one channel with a long chat and a task; `calls` counts what the store's command ran.
async function serving(t, { turns = 60, warm = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'web-boot-'));
  const projects = join(home, '.claude', 'projects', '-work');
  mkdirSync(projects, { recursive: true });
  const chat = join(projects, `${SID}.jsonl`);
  const talk = [];
  for (let i = 0; i < turns; i++) talk.push(user(`Question ${i}?`), use(`c${i}`, 'Bash', { command: `ls ${i}` }), result(`c${i}`, `listing ${i}`), said(`Answer ${i} </script><b>not markup</b>`), turnEnd());
  writeFileSync(chat, `${talk.join('\n')}\n`);
  writeFileSync(join(projects, `${TASK}.jsonl`), `${[user('The brief: fix the badge.'), said('On it.'), turnEnd()].join('\n')}\n`);
  const calls = [];
  const state = { machine: 'studio', channels: [{ id: 'ch_1', name: 'storefront', chat: { session_id: SID }, tasks: [{ machine: 'studio', session_id: TASK, name: 'Fix the badge', standing: 'ready' }] }, { id: 'ch_2', name: 'ops', tasks: [] }] };
  const run = async (args) => { calls.push(args.join(' ')); return { code: 0, out: JSON.stringify(state), err: '' }; };
  const make = (port) => createApp({ dir: join(home, 'store'), run, hc: async () => ({ code: 0, out: '', err: '' }), home, port, warm });
  const probe = make(0);
  await new Promise((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  calls.length = 0;
  const app = make(port);
  await new Promise((done) => app.listen(port, '127.0.0.1', done));
  t.after(() => { app.close(); app.closeAllConnections?.(); rmSync(home, { recursive: true, force: true }); });
  return { at: `http://127.0.0.1:${port}`, chat, calls, state, home };
}
const bootOf = (html) => { const m = /<script id="boot" type="application\/json">([\s\S]*?)<\/script>/.exec(html); return m ? JSON.parse(m[1]) : null; };
// The events a page is sent, as they arrive.
async function listen(url, onEvent, ms = 1500) {
  const ctl = new AbortController();
  const res = await fetch(url, { signal: ctl.signal });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const end = Date.now() + ms;
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    while (Date.now() < end) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
        const raw = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const name = /^event: (.*)$/m.exec(raw)?.[1];
        const data = /^data: (.*)$/m.exec(raw)?.[1];
        if (name && (await onEvent(name, JSON.parse(data), /^id: (.*)$/m.exec(raw)?.[1] ?? null)) === 'stop') { ctl.abort(); return; }
      }
    }
  } catch { /* stopped */ } finally { clearTimeout(timer); }
}

test('the page opens with the list and the end of the conversations its address shows, inside the page itself', async (t) => {
  const { at, calls } = await serving(t);
  const res = await fetch(`${at}/c/storefront?pane=tasks&task=studio/${TASK}`, { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(res.headers.get('content-encoding'), 'gzip');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const html = await res.text();
  const boot = bootOf(html);
  assert.deepEqual(boot.state.channels.map((c) => c.name), ['storefront', 'ops']);
  assert.equal(boot.threads.length, 2);
  const [chat, task] = boot.threads;
  // The chat's end, not all of it; the task whole, with which message is its brief.
  assert.equal(chat.session, SID);
  assert.equal(chat.items.length, WEB.window);
  assert.equal(chat.more, true);
  assert.equal(chat.items.at(-1).text, 'Answer 59 </script><b>not markup</b>');
  assert.equal(chat.working, false);
  assert.deepEqual([task.session, task.more, task.items.length, task.brief], [TASK, false, 2, task.items[0].id]);
  // What a message says can't end the script it is carried in.
  assert.equal(html.split('</script>').length, html.split('<script').length);
  assert.doesNotMatch(html.slice(html.indexOf('id="boot"'), html.lastIndexOf('</script>', html.indexOf('</head>'))), /<b>not markup/);
  // The files it loads are named by what they hold, kept for good, and the scripts app.js loads are known up front.
  const src = /<script type="module" src="(\/app\.js\?v=[\w-]+)"/.exec(html)[1];
  const imports = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(html)[1]).imports;
  const app = await fetch(`${at}${src}`, { headers: { 'accept-encoding': 'br' } });
  assert.equal(app.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(app.headers.get('content-encoding'), 'br');
  const code = await app.text();
  for (const m of code.matchAll(/^import .* from '\.\/([\w.-]+)';$/gm)) { assert.match(imports[`/${m[1]}`], new RegExp(`^/${m[1].replace('.', '\\.')}\\?v=`)); assert.ok(html.includes(`<link rel="modulepreload" href="${imports[`/${m[1]}`]}">`)); }
  assert.match(html, /href="\/app\.css\?v=[\w-]+"/);
  // Asked for by its plain name, a file is checked again each time, and not sent when it hasn't changed.
  const bare = await fetch(`${at}/app.js`);
  assert.equal(bare.headers.get('cache-control'), 'no-cache');
  assert.equal((await fetch(`${at}/app.js`, { headers: { 'if-none-match': bare.headers.get('etag') } })).status, 304);
  assert.equal((await fetch(`${at}/app.js?v=stale`)).headers.get('cache-control'), 'no-cache');
  // The list was read once for all of that; a page opened a moment later reads nothing again.
  assert.equal(calls.filter((c) => c.startsWith('list')).length, 1);
  const again = bootOf(await (await fetch(`${at}/`)).text());
  assert.equal(again.hash, boot.hash);
  assert.equal(again.threads[0].session, SID); // no address, and no Everything channel here: the first open channel's chat
  assert.equal(bootOf(await (await fetch(`${at}/pages`)).text()).threads.length, 0);
  assert.equal(bootOf(await (await fetch(`${at}/c/nowhere`)).text()).threads.length, 0);
  // A link to a message far back opens with the run from that message on.
  const whole = (await (await fetch(`${at}/api/thread?session=${SID}&from=${encodeURIComponent(chat.items[0].id)}`)).json());
  const old = (await (await fetch(`${at}/api/thread?session=${SID}&before=${encodeURIComponent(chat.items[0].id)}`)).json()).items[5];
  const linked = bootOf(await (await fetch(`${at}/c/storefront?m=${encodeURIComponent(old.id)}`)).text()).threads[0];
  assert.ok(linked.items.some((i) => i.id === old.id) && linked.items.length > whole.items.length);
});

test('a page is sent what it lacks: nothing when it holds everything, then only what a conversation gained', async (t) => {
  const { at, chat, calls } = await serving(t);
  const boot = bootOf(await (await fetch(`${at}/c/storefront`)).text());
  const mine = boot.threads[0];
  let page = mine;
  const seen = [];
  let wrote = false;
  await listen(`${at}/api/events?thread=${SID}~${mine.epoch}~${mine.v}&state=${boot.hash}`, (name, d) => {
    if (name === 'hello') return null; // what is running: every page is told
    seen.push([name, d.since ?? null, (d.items?.length ?? 0) + (d.added?.length ?? 0)]);
    if (name === 'thread') { page = gained(page, d); if (page.items.at(-1).text === 'It is drafted.') return 'stop'; }
    return null;
  }, 3000).catch(() => {});
  // Nothing was sent: the page held the list and the conversation already.
  assert.deepEqual(seen, []);
  // The conversation grows while a page watches: it hears of the new items alone, and of a turn under way.
  const more = listen(`${at}/api/events?thread=${SID}~${mine.epoch}~${mine.v}&state=${boot.hash}`, (name, d) => {
    seen.push([name, d.since ?? null, (d.items?.length ?? 0) + (d.added?.length ?? 0)]);
    if (!wrote) return null;
    if (name === 'thread') { page = gained(page, d); if (page.items.at(-1).text === 'It is drafted.') return 'stop'; }
    return null;
  }, 4000);
  await new Promise((done) => setTimeout(done, 150));
  wrote = true;
  appendFileSync(chat, `${[user('Draft the note.'), use('n1', 'Bash', { command: 'draft' })].join('\n')}\n`);
  await new Promise((done) => setTimeout(done, 600));
  appendFileSync(chat, `${[result('n1', 'drafted'), said('It is drafted.'), turnEnd()].join('\n')}\n`);
  await more;
  const threads = seen.filter((s) => s[0] === 'thread');
  assert.ok(threads.length >= 2 && threads.every((s) => s[1] != null && s[2] <= 3), JSON.stringify(seen));
  assert.deepEqual(page.items.slice(-3).map((i) => i.t), ['me', 'steps', 'ai']);
  assert.equal(page.working, false);
  assert.equal(page.items.length, WEB.window + 3);
  // A page that holds nothing of a conversation, or something from another reading of it, is given a fresh run.
  const first = [];
  await listen(`${at}/api/events?thread=${SID}~stale~7`, (name, d) => { if (name === 'hello') return null; first.push([name, d.fresh ?? null, d.items?.length ?? null, d.more ?? null]); return first.length === 2 ? 'stop' : null; }, 2000);
  assert.deepEqual(first.sort(), [['state', null, null, null], ['thread', true, WEB.window, true]]);
  assert.ok(calls.filter((c) => c.startsWith('list')).length >= 2); // a page opening has the list read again
});

test('a warm server has the list and the open chats ready before any page asks', async (t) => {
  const { at, calls } = await serving(t, { warm: true });
  await new Promise((done) => setTimeout(done, 200));
  assert.equal(calls.filter((c) => c.startsWith('list')).length, 1);
  const boot = bootOf(await (await fetch(`${at}/c/storefront`)).text());
  assert.equal(boot.threads[0].items.length, WEB.window);
});
