// What goes with a message box, kept across a reload (web/kept.js): the pure parts.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DAYS, MAX_KEPT, backoff, createKept, entryOf, keepable, lostLine, noAnswer, ntBack, ntOf, parseEntry, pruned, revive } from '../web/kept.js';

const day = 86_400_000;

test('a file that arrived is kept by its id, and comes back with its address made from it', () => {
  const k = keepable({ key: 'k1', id: 'abcdef012345-note.txt', name: 'note.txt', kind: 'file', sub: '17 B', url: 'blob:dead', blob: {} });
  assert.deepEqual(k, { key: 'k1', id: 'abcdef012345-note.txt', name: 'note.txt', kind: 'file', sub: '17 B' });
  const a = revive(JSON.parse(JSON.stringify(k)));
  assert.equal(a.url, null); // the object URL died with the page: fileUrl() makes one from the id
  assert.equal(a.id, k.id);
  assert.equal(a.busy, undefined);
});

test('a file on its way is kept to be sent again, and comes back sending', () => {
  const k = keepable({ key: 'k2', name: 'Pasted image', up: 'image.png', kind: 'image', sub: '3 KB', busy: true, blob: {} });
  assert.deepEqual(k, { key: 'k2', name: 'Pasted image', kind: 'image', sub: '3 KB', pending: true, up: 'image.png' });
  const a = revive(k);
  assert.equal(a.busy, true);
  assert.equal(a.up, 'image.png');
  assert.equal(a.blob, null); // its bytes come from IndexedDB
});

test('a refused file stays red; anything else is not kept', () => {
  assert.equal(keepable({ key: 'k3', name: 'big.bin', error: 'That file is too big: 25 MB at most.' }).error, 'That file is too big: 25 MB at most.');
  assert.equal(revive({ key: 'k3', name: 'big.bin', error: 'x' }).error, 'x');
  assert.equal(keepable({ key: 'k4', name: 'x' }), null);
  assert.equal(keepable(null), null);
  assert.equal(revive({ key: 'k5', name: 'x' }), null);
  assert.equal(revive({ name: 'x', id: 'y' }), null);
});

test('a box entry holds its files and reply, and is nothing when it has neither', () => {
  assert.equal(entryOf([], null, 5), null);
  assert.equal(entryOf(undefined, undefined, 5), null);
  const e = entryOf([{ key: 'a', id: 'abcdef012345-a.txt', name: 'a.txt', kind: 'file', sub: '1 B' }], { who: 'Claude', text: 'Hello' }, 5);
  assert.deepEqual(parseEntry(JSON.stringify(e)), e);
  assert.deepEqual(entryOf([], { who: 'You', text: 'x' }, 7), { at: 7, atts: [], reply: { who: 'You', text: 'x' } });
  assert.equal(parseEntry('not json'), null);
  assert.equal(parseEntry('{"at":1}'), null);
});

test('kept boxes go when old, when their channel or task is gone, and past the bound', () => {
  const now = 100 * day;
  const entries = [
    ['c:a', { at: now - day, atts: [] }],
    ['c:gone', { at: now - day, atts: [] }],
    ['c:old', { at: now - (DAYS + 1) * day, atts: [] }],
    ['c:broken', null],
  ];
  const out = pruned(entries, { now, alive: (key) => key !== 'c:gone' });
  assert.deepEqual(out.sort(), ['c:broken', 'c:gone', 'c:old']);
  const many = Array.from({ length: MAX_KEPT + 3 }, (_, i) => [`c:${i}`, { at: now - i, atts: [] }]);
  assert.deepEqual(pruned(many, { now }).sort(), [`c:${MAX_KEPT}`, `c:${MAX_KEPT + 1}`, `c:${MAX_KEPT + 2}`].sort()); // the oldest
});

test('what couldn’t come back is said in one plain line', () => {
  assert.equal(lostLine([], 'gone'), null);
  assert.equal(lostLine(['note.txt'], 'gone'), 'note.txt is no longer on the server. Attach it again.');
  assert.equal(lostLine(['a.txt', 'b.png'], 'gone'), 'a.txt and b.png are no longer on the server. Attach them again.');
  assert.equal(lostLine(['note.txt'], 'lost'), 'note.txt was still on its way and could not be kept. Attach it again.');
  assert.equal(lostLine(['a', 'b', 'c'], 'lost'), 'a, b and c were still on their way and could not be kept. Attach them again.');
});

test('a file with no answer is tried again, sooner first', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(backoff), [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
  assert.equal(noAnswer({ status: 502 }, {}), true);
  assert.equal(noAnswer({ status: 500 }, { error: 'Broken.' }), false);
  assert.equal(noAnswer({ status: 413 }, { error: 'That file is too big: 25 MB at most.' }), false);
});

test('the New task dialog is kept with its picks, and opens again only for a day', () => {
  assert.equal(ntOf(null, 1), null);
  const k = ntOf({ channel: 'demo', model: 'opus', mode: 'plan', opts: { big: true }, busy: false }, 1000);
  assert.deepEqual(k, { at: 1000, channel: 'demo', machine: '', folder: '', model: 'opus', mode: 'plan', effort: '' });
  assert.deepEqual(ntBack(JSON.stringify(k), 2000), { channel: 'demo', machine: '', folder: '', model: 'opus', mode: 'plan', effort: '' });
  assert.equal(ntBack(JSON.stringify(k), 1000 + 25 * 3_600_000), null);
  assert.equal(ntBack(null, 1), null);
  assert.equal(ntBack('{"at":1,"channel":"demo","model":{}}', 2).model, '');
});

// A storage as the page has it, that can be made to refuse.
function fakeStorage() {
  const m = new Map();
  return { m, refuse: false, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null, setItem(k, v) { if (this.refuse) throw new Error('QuotaExceededError'); m.set(k, `${v}`); }, removeItem: (k) => m.delete(k) };
}
async function withStorage(fn) {
  const was = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const s = fakeStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: s, configurable: true, writable: true });
  try { await fn(s); } finally { if (was) Object.defineProperty(globalThis, 'localStorage', was); else delete globalThis.localStorage; }
}
const page = () => {
  const S = { atts: new Map(), reply: new Map() };
  let draws = 0;
  const notes = [];
  const k = createKept({ S, render: () => { draws++; }, note: (box, t) => notes.push([box, t]), boxShowing: (key) => (key === 'c:1' ? 'say' : null), idb: null });
  return { S, notes, k, draws: () => draws };
};

test('a box’s files and reply are written through, and come back in a new page', async () => {
  await withStorage(async (s) => {
    const a = page();
    a.k.setAtts('c:1', [{ key: 'x', id: 'abcdef012345-n.txt', name: 'n.txt', kind: 'file', sub: '1 B', url: 'blob:x' }]);
    a.k.setReply('c:1', { who: 'Claude', text: 'Hi' });
    assert.ok(s.getItem('kept:c:1'));
    const b = page();
    b.k.load();
    assert.equal(b.S.atts.get('c:1')[0].id, 'abcdef012345-n.txt');
    assert.equal(b.S.atts.get('c:1')[0].url, null);
    assert.deepEqual(b.S.reply.get('c:1'), { who: 'Claude', text: 'Hi' });
    // Sent: the box's entry goes.
    b.k.setAtts('c:1', []);
    b.k.setReply('c:1', null);
    assert.equal(s.getItem('kept:c:1'), null);
  });
});

test('a file on its way whose bytes weren’t kept is said to be lost, by its box', async () => {
  await withStorage(async (s) => {
    s.setItem('kept:c:1', JSON.stringify({ at: Date.now(), atts: [{ key: 'p', name: 'big.bin', kind: 'file', sub: '20 MB', pending: true, up: 'big.bin' }], reply: null }));
    const a = page();
    a.k.load();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(a.S.atts.has('c:1'), false);
    assert.deepEqual(a.notes, [['say', 'big.bin was still on its way and could not be kept. Attach it again.']]);
    assert.equal(s.getItem('kept:c:1'), null);
  });
});

test('storage that refuses is said once, and nothing throws', async () => {
  await withStorage(async (s) => {
    const a = page();
    s.refuse = true;
    assert.equal(a.k.put('draft:1', 'words'), false);
    assert.equal(a.k.off, true);
    a.k.setReply('c:1', { who: 'You', text: 'x' }); // still in the page
    assert.equal(a.S.reply.get('c:1').who, 'You');
    const draws = a.draws();
    a.k.put('draft:1', 'more');
    assert.equal(a.draws(), draws); // not said again
    s.refuse = false;
    assert.equal(a.k.put('draft:1', 'again'), true);
    assert.equal(a.k.off, false);
  });
});

test('pruning drops kept boxes of channels that are no more, and quick add drafts with them', async () => {
  await withStorage(async (s) => {
    s.setItem('kept:c:1', JSON.stringify({ at: Date.now(), atts: [], reply: { who: 'a', text: 'b' } }));
    s.setItem('kept:c:2', JSON.stringify({ at: Date.now(), atts: [], reply: { who: 'a', text: 'b' } }));
    s.setItem('draft:add:2', 'words');
    s.setItem('draft:add:1', 'words');
    const a = page();
    a.k.load();
    a.k.prune((key) => key === 'c:1');
    assert.ok(s.getItem('kept:c:1'));
    assert.equal(s.getItem('kept:c:2'), null);
    assert.equal(s.getItem('draft:add:2'), null);
    assert.equal(s.getItem('draft:add:1'), 'words');
    assert.equal(a.S.reply.has('c:2'), false);
  });
});

test('a reload waits only for files whose bytes aren’t put away', () => {
  const a = page();
  a.S.atts.set('c:1', [{ key: 'a', id: 'abcdef012345-a' }, { key: 'b', error: 'Too big' }]);
  assert.equal(a.k.safe(), true);
  a.S.atts.set('c:2', [{ key: 'c', busy: true, kept: true }]);
  assert.equal(a.k.safe(), true);
  a.S.atts.set('c:3', [{ key: 'd', busy: true }]);
  assert.equal(a.k.safe(), false);
});
