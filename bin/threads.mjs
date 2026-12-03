// Conversations held open, for the web app (bin/web.mjs; see "How the web app gets its data" in the README).
//
// A transcript is a file that only grows. So a conversation is read once, and from then on only what its file
// gained is read: each open conversation is a model in memory (its items, and what the transcript says of the
// session), fed line by line, and everything the server answers about a conversation comes from that one model.
// Nothing here reads a whole file to answer a request, and no read holds the server: a file is taken in pieces,
// with other work let in between them.
//
// A model counts its changes: `v` goes up each time the items or the facts beside them change, and each item
// remembers the `v` it was made at and last changed at. A page that holds the conversation as of some `v` is sent
// only what changed since (`since`), and asks for older items a page at a time (`view`). `epoch` names one reading
// of the file: when the file is written again from its start, the model starts over under a new one.
import { open as openFile, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

export const THREADS = { chunk: 1024 * 1024, lineMax: 8 * 1024 * 1024, tail: 400, gone: 1000, open: 32, window: 80, lead: 12 };
const NL = 0x0a;

// Feeds `onLine(text, from, to)` every whole line of `file` from byte `from`, a piece at a time. Answers the byte
// after the last whole line. A line longer than `lineMax` is passed over, unread.
export async function readLines(file, from, onLine, { chunk = THREADS.chunk, lineMax = THREADS.lineMax, upTo = Infinity } = {}) {
  const fh = await openFile(file, 'r');
  try {
    let at = from; // where the next read starts
    let lineAt = from; // where the line being gathered starts
    let carry = []; // its pieces so far
    let carried = 0;
    let skipping = false;
    const buf = Buffer.allocUnsafe(chunk);
    for (;;) {
      const want = Math.min(chunk, upTo - at);
      if (want <= 0) break;
      const { bytesRead } = await fh.read(buf, 0, want, at);
      if (!bytesRead) break;
      let start = 0;
      for (;;) {
        const nl = buf.indexOf(NL, start);
        if (nl < 0 || nl >= bytesRead) break;
        const end = at + nl + 1;
        if (!skipping) {
          const piece = buf.subarray(start, nl);
          const text = carried ? Buffer.concat([...carry, piece]).toString('utf8') : piece.toString('utf8');
          if (text) onLine(text, lineAt, end);
        }
        skipping = false;
        carry = [];
        carried = 0;
        lineAt = end;
        start = nl + 1;
      }
      if (start < bytesRead && !skipping) {
        carried += bytesRead - start;
        if (carried > lineMax) { skipping = true; carry = []; carried = 0; } else carry.push(Buffer.from(buf.subarray(start, bytesRead)));
      }
      at += bytesRead;
      if (bytesRead < want) break;
    }
    // A last line with no line end yet: taken when it is whole (a line still being written isn't, and waits).
    if (carried && !skipping) {
      const text = Buffer.concat(carry).toString('utf8');
      let whole = text.endsWith('}');
      if (whole) { try { JSON.parse(text); } catch { whole = false; } }
      if (whole) { onLine(text, lineAt, at); return at; }
    }
    return lineAt;
  } finally { await fh.close(); }
}

// An item's mark: it changes when anything of the item does.
const sigOf = (item) => { const s = JSON.stringify(item); let h = s.length | 0; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0; return h; };

// One conversation. `makeReader()` gives a reader of transcript lines (web.mjs's threadReader): { line(text),
// result() → { items, …facts } } where `items` is the reader's own growing list.
export class Thread {
  constructor(file, makeReader) {
    this.file = file;
    this.makeReader = makeReader;
    this.busy = null;
    this.used = 0;
    this.reset();
  }

  reset() {
    this.epoch = randomBytes(4).toString('hex');
    this.reader = this.makeReader();
    this.items = this.reader.result().items;
    this.v = 0;
    this.off = 0;
    this.ino = null;
    this.head = null; // the file's first bytes, to know it again
    this.size = -1;
    this.mtime = 0;
    this.read = false; // whether the file has been read to its end once
    this.meta = new Map(); // item → { born, rev, sig }
    this.order = []; // the items as they were at the last count
    this.gone = []; // { id, rev } of items taken out
    this.goneFrom = 0; // changes before this `v` are no longer told apart
    this.spans = new Map(); // a run of work → { from, to }: the bytes of the transcript it came from
    this.cur = null;
    this.factsSig = '';
    this.factsRev = 0;
  }

  // Brings the model up to date with its file. One pass at a time; answers whether anything changed.
  refresh() {
    this.busy ??= this.pass().finally(() => { this.busy = null; });
    return this.busy;
  }

  async pass() {
    let st;
    try { st = await stat(this.file); } catch { st = null; }
    if (!st) { if (this.size === -2) return false; this.reset(); this.size = -2; this.read = true; this.v = 1; return true; }
    if (st.size === this.size && st.mtimeMs === this.mtime && st.ino === this.ino) return false;
    const was = this.v;
    // The same file, grown: its first bytes are what they were. Anything else is read again from the start.
    const head = await this.headOf(Math.min(256, st.size));
    if (this.ino !== null && (st.ino !== this.ino || st.size < this.off || !this.head || head.length < this.head.length || !head.subarray(0, this.head.length).equals(this.head))) this.reset();
    this.ino = st.ino;
    this.head = head;
    const to = await readLines(this.file, this.off, (text, from, end) => this.take(text, from, end), { upTo: st.size });
    this.off = to;
    this.size = st.size;
    this.mtime = st.mtimeMs;
    this.read = true;
    this.count();
    return this.v !== was;
  }

  async headOf(n) {
    const fh = await openFile(this.file, 'r');
    try { const b = Buffer.alloc(n); const { bytesRead } = await fh.read(b, 0, n, 0); return b.subarray(0, bytesRead); } finally { await fh.close(); }
  }

  take(text, from, to) {
    this.reader.line(text);
    // Which bytes a run of work came from: from the line that began it to the line that began what follows it.
    const last = this.items[this.items.length - 1] ?? null;
    if (last === this.cur) return;
    if (this.cur?.t === 'steps') { const s = this.spans.get(this.cur); if (s) s.to = from; }
    this.cur = last;
    if (last?.t === 'steps' && !this.spans.has(last)) this.spans.set(last, { from, to: null });
  }

  // Counts what changed since the last count: items made, changed or taken out, and the facts beside them.
  count() {
    const items = this.items;
    const next = this.v + 1;
    let changed = false;
    // An item out of its place means the list itself was rearranged: then every item is looked at again.
    let moved = items.length < this.order.length;
    for (let i = 0; !moved && i < this.order.length; i++) if (items[i] !== this.order[i]) moved = true;
    const from = moved ? 0 : Math.max(0, Math.min(this.order.length, items.length) - THREADS.tail);
    if (moved) {
      const now = new Set(items);
      for (const it of this.order) if (!now.has(it)) { this.gone.push({ id: it.id, rev: next }); this.meta.delete(it); this.spans.delete(it); changed = true; }
      if (this.gone.length > THREADS.gone) { const cut = this.gone.splice(0, this.gone.length - THREADS.gone); this.goneFrom = cut[cut.length - 1].rev; }
    }
    for (let i = from; i < items.length; i++) {
      const it = items[i];
      const sig = sigOf(it);
      const m = this.meta.get(it);
      if (!m) { this.meta.set(it, { born: next, rev: next, sig }); changed = true; } else if (m.sig !== sig) { m.rev = next; m.sig = sig; changed = true; }
    }
    this.order = items.slice();
    const facts = JSON.stringify(this.facts());
    if (facts !== this.factsSig) { this.factsSig = facts; this.factsRev = next; changed = true; }
    if (changed) this.v = next;
    return changed;
  }

  // What the transcript says of the session, beside its items.
  facts() {
    const { items, arts, more, ...facts } = this.reader.result();
    return { ...facts, count: items.length };
  }

  get arts() { return this.reader.result().arts ?? []; }

  indexOf(id) { for (let i = this.items.length - 1; i >= 0; i--) if (this.items[i].id === id) return i; return -1; }

  // A run of the conversation: its last `limit` items; those before the item `before`; or, with `from`, from a
  // little before that item to the end. `first` is where the run starts, and `more` whether older items remain.
  view({ limit = THREADS.window, before = null, from = null } = {}) {
    const n = this.items.length;
    let a = Math.max(0, n - limit);
    let b = n;
    if (before != null) { const i = this.indexOf(before); b = i < 0 ? 0 : i; a = Math.max(0, b - limit); }
    else if (from != null) { const i = this.indexOf(from); if (i >= 0) a = Math.max(0, Math.min(a, i - THREADS.lead)); }
    return { epoch: this.epoch, v: this.v, items: this.items.slice(a, b), more: a > 0 };
  }

  // What changed since a page's `v`: { items: changed in place, added: new at the end, gone: ids, facts? }, or null
  // when that can't be told any more (the page then takes a fresh run).
  since(epoch, v) {
    if (epoch !== this.epoch || !(v >= this.goneFrom) || v > this.v) return null;
    const items = [];
    const added = [];
    // Changes are near the end; an older one is found by looking at them all, when the list was rearranged since.
    const deep = this.gone.some((g) => g.rev > v);
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      const m = this.meta.get(it);
      if (!m) continue;
      if (m.born > v) added.push(it); else if (m.rev > v) items.push(it); else if (!deep && this.items.length - i > THREADS.tail) break;
    }
    return { epoch: this.epoch, v: this.v, items: items.reverse(), added: added.reverse(), gone: this.gone.filter((g) => g.rev > v).map((g) => g.id), facts: this.factsRev > v };
  }

  // The bytes a run of work came from, when they are known: { from, to } (`to` is the file's end while it is the last).
  spanOf(id) {
    const i = this.indexOf(id);
    const s = i < 0 ? null : this.spans.get(this.items[i]);
    return s ? { from: s.from, to: s.to ?? this.off } : null;
  }
}

// The conversations held open: one model for each file, the least lately used let go beyond `open` of them.
export function createThreads({ makeReader, max = THREADS.open, now = Date.now }) {
  const all = new Map(); // file → Thread
  return {
    all,
    get(file) {
      let t = all.get(file);
      if (!t) {
        t = new Thread(file, makeReader);
        all.set(file, t);
        if (all.size > max) {
          const old = [...all.values()].filter((x) => x !== t && !x.busy && !x.held).sort((a, b) => a.used - b.used)[0];
          if (old) all.delete(old.file);
        }
      }
      t.used = now();
      return t;
    },
    has: (file) => all.has(file),
    drop: (file) => all.delete(file),
  };
}
