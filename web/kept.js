// What goes with a message being written is kept, so a reload, a closed tab, a crash or a server starting again
// loses none of it: the files attached in a box (and, for a file still on its way, the file itself), the message it
// replies to, the words in the quick add box, and the New task dialog with its picks. A box's words are its draft
// (`draft:<key>` in web/app.js); this keeps the rest.
//
// Kept in localStorage, one entry for each box (`kept:<box key>`, the box keys of web/app.js: `c:<channel id>`,
// `t:<task ref>`, `new`), and in IndexedDB for the bytes of a file that hasn't arrived at the server yet. A file that
// has arrived is kept by its id alone: the server keeps it (WEB.uploadDays) and serves it at /api/file/<id>.
// Every write is wrapped: with storage full or off the page works as before, and says once that it isn't keeping.

export const DAYS = 30; // as the server keeps uploads (WEB.uploadDays)
export const MAX_KEPT = 100; // boxes with something kept; the oldest go first
export const BLOB_MAX = 25 * 1024 * 1024; // as the server takes (WEB.uploadMax): bigger isn't worth keeping
export const NT_HOURS = 24; // a New task dialog left open opens again for so long
export const PREFIX = 'kept:';
export const NT_KEY = 'kept-nt';
export const OFF_LINE = 'This browser isn’t keeping drafts (its storage is full or off).';

// ---------- pure: what is kept, and what it comes back as ----------

// A chip as it is kept: a file that arrived by its id; one on its way by what it takes to send it again (its bytes
// are in IndexedDB under its key); one the server refused as it was, to stay red until taken off.
export function keepable(a) {
  if (!a || typeof a !== 'object' || !a.key || !a.name) return null;
  const base = { key: `${a.key}`, name: `${a.name}`, kind: a.kind === 'image' ? 'image' : 'file', sub: a.sub ?? '' };
  if (a.id) return { ...base, id: `${a.id}` };
  if (a.error) return { ...base, error: `${a.error}` };
  if (a.busy) return { ...base, pending: true, up: `${a.up ?? a.name}` };
  return null;
}
// What a kept chip is in the box again. The address of a picture is made from its id: one made from the file in the
// page (an object URL) died with that page.
export function revive(k) {
  if (!k?.key || !k.name) return null;
  const a = { key: k.key, name: k.name, kind: k.kind === 'image' ? 'image' : 'file', sub: k.sub ?? '', url: null };
  if (k.id) return { ...a, id: k.id };
  if (k.error) return { ...a, error: k.error };
  if (k.pending) return { ...a, busy: true, up: k.up ?? k.name, blob: null };
  return null;
}
// A box's entry, or null when there is nothing to keep for it.
export function entryOf(atts, reply, now) {
  const list = (atts ?? []).map(keepable).filter(Boolean);
  const r = reply && reply.who != null ? { who: `${reply.who}`, text: `${reply.text ?? ''}` } : null;
  return list.length || r ? { at: now, atts: list, reply: r } : null;
}
export function parseEntry(text) {
  try {
    const e = JSON.parse(text);
    if (!e || typeof e !== 'object' || !Array.isArray(e.atts)) return null;
    return { at: Number(e.at) || 0, atts: e.atts.filter((k) => k && typeof k === 'object'), reply: e.reply && typeof e.reply === 'object' ? e.reply : null };
  } catch { return null; }
}

// Which kept boxes go: those older than the server keeps files, those of a channel or task that is no more, and past
// the bound the oldest. `entries` is [[box key, entry]]; `alive(key, entry)` says whether its box still exists.
export function pruned(entries, { now, alive = () => true, days = DAYS, max = MAX_KEPT }) {
  const out = new Set();
  for (const [key, e] of entries) if (!e || now - e.at > days * 86_400_000 || !alive(key, e)) out.add(key);
  const left = entries.filter(([key]) => !out.has(key)).sort((a, b) => b[1].at - a[1].at);
  for (const [key] of left.slice(max)) out.add(key);
  return [...out];
}

// One plain line for the files of a box that couldn't come back.
export function lostLine(names, why) {
  if (!names.length) return null;
  const one = names.length === 1;
  const who = one ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  if (why === 'gone') return `${who} ${one ? 'is' : 'are'} no longer on the server. Attach ${one ? 'it' : 'them'} again.`;
  return one ? `${who} was still on its way and could not be kept. Attach it again.` : `${who} were still on their way and could not be kept. Attach them again.`;
}

// How long before a file that got no answer is tried again: sooner first, then every half minute.
export const backoff = (n) => Math.min(30_000, 1000 * 2 ** Math.min(n, 5));
// An answer that isn't the server's own (a proxy in front of a server starting again) is no answer: it is tried
// again. The server's own refusals say why.
export const noAnswer = (r, out) => r.status >= 500 && !out?.error;

// The New task dialog as it is kept: open, and what was picked in it.
export function ntOf(nt, now) {
  if (!nt?.channel) return null;
  const { channel, machine = '', folder = '', model = '', mode = '', effort = '' } = nt;
  return { at: now, channel, machine, folder, model, mode, effort };
}
export function ntBack(text, now, hours = NT_HOURS) {
  try {
    const k = JSON.parse(text);
    if (!k?.channel || now - (Number(k.at) || 0) > hours * 3_600_000) return null;
    const pick = (v) => (typeof v === 'string' ? v : '');
    return { channel: `${k.channel}`, machine: pick(k.machine), folder: pick(k.folder), model: pick(k.model), mode: pick(k.mode), effort: pick(k.effort) };
  } catch { return null; }
}

// ---------- the page's side ----------

const storage = () => { try { return globalThis.localStorage ?? null; } catch { return null; } };

// The bytes of files on their way, in IndexedDB. Each call answers null (or false) when there is none to use.
function blobStore(idb = globalThis.indexedDB) {
  let db = null;
  const open = () => {
    if (!idb) return Promise.resolve(null);
    db ??= new Promise((resolve) => {
      try {
        const r = idb.open('channels-kept', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('blobs');
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => resolve(null);
        r.onblocked = () => resolve(null);
      } catch { resolve(null); }
    });
    return db;
  };
  const run = async (mode, fn) => {
    const d = await open();
    if (!d) return null;
    return new Promise((resolve) => {
      try {
        const tx = d.transaction('blobs', mode);
        const req = fn(tx.objectStore('blobs'));
        let out = null;
        if (req) req.onsuccess = () => { out = req.result; };
        tx.oncomplete = () => resolve(mode === 'readwrite' ? true : out ?? null);
        tx.onerror = () => resolve(null);
        tx.onabort = () => resolve(null);
      } catch { resolve(null); }
    });
  };
  return {
    put: (key, blob) => run('readwrite', (s) => s.put(blob, key)),
    get: (key) => run('readonly', (s) => s.get(key)),
    del: (key) => run('readwrite', (s) => s.delete(key)),
    keys: () => run('readonly', (s) => s.getAllKeys()),
  };
}

// S is the page's state (S.atts and S.reply are written only through this); render draws the page; boxShowing(key)
// names the open message box that shows that box key, or null; note(box, text) puts a line by a box.
export function createKept({ S, render, boxShowing, note, now = () => Date.now(), idb = globalThis.indexedDB }) {
  const blobs = blobStore(idb);
  const writing = new Set(); // blobs being put away, for a reload to wait on
  const later = new Map(); // box key → lines for when its box opens
  const opened = new Set(); // box keys whose files the server was asked about
  let waiters = [];
  let off = false; // a write failed: the boxes say so until one works again

  // Every write to storage goes through here.
  function put(k, v) {
    const s = storage();
    try {
      if (!s) throw new Error('no storage');
      if (v == null) s.removeItem(k); else s.setItem(k, v);
      if (off) { off = false; render(); }
      return true;
    } catch {
      if (!off) { off = true; render(); }
      return false;
    }
  }
  const get = (k) => { try { return storage()?.getItem(k) ?? null; } catch { return null; } };
  const keys = () => { try { const s = storage(); return s ? Array.from({ length: s.length }, (_, i) => s.key(i)).filter(Boolean) : []; } catch { return []; } };

  function write(key) {
    if (!key) return;
    const e = entryOf(S.atts.get(key), S.reply.get(key), now());
    put(PREFIX + key, e ? JSON.stringify(e) : null);
  }
  // A line for a box: by it when it shows, else when it opens.
  function tell(key, line) {
    if (!line) return;
    const box = boxShowing(key);
    if (box) note(box, line); else later.set(key, [...(later.get(key) ?? []), line]);
  }

  // ---------- files ----------
  const kick = () => { const w = waiters; waiters = []; for (const f of w) f(); };
  const wait = (ms) => new Promise((resolve) => { const t = setTimeout(done, ms); function done() { clearTimeout(t); waiters = waiters.filter((f) => f !== done); resolve(); } waiters.push(done); });
  const here = (key, a) => (S.atts.get(key) ?? []).includes(a);
  // A file goes to the server. With no answer (the server starting again, no network) it is tried again by itself,
  // sooner when the network or the server's stream comes back; a refusal (too big, empty) stays on the chip.
  async function send(key, a) {
    a.busy = true;
    delete a.error;
    for (let n = 0; here(key, a); n++) {
      try {
        const r = await fetch(`/api/upload?name=${encodeURIComponent(a.up || a.name || 'file')}`, { method: 'POST', headers: { 'content-type': a.blob.type || 'application/octet-stream' }, body: a.blob });
        const out = await r.json().catch(() => ({}));
        if (noAnswer(r, out)) throw new TypeError('no answer');
        if (r.ok && out.id) a.id = out.id; else a.error = out.error || 'That file didn’t go.';
        break;
      } catch (err) {
        if (!(err instanceof TypeError)) { a.error = err.message; break; }
        await wait(backoff(n));
      }
    }
    a.busy = false;
    blobs.del(a.key);
    if (!here(key, a)) return;
    write(key);
    render();
  }
  // Its bytes are put away until the server has them, so a reload meanwhile sends it again.
  function keepBlob(a) {
    if (!a.blob || a.blob.size > BLOB_MAX) return;
    const p = blobs.put(a.key, a.blob).then((ok) => { a.kept = Boolean(ok); writing.delete(p); });
    writing.add(p);
  }

  // Files picked, dropped or pasted, as chips: put in the box, kept, and sent.
  function add(key, list) {
    S.atts.set(key, [...(S.atts.get(key) ?? []), ...list]);
    for (const a of list) keepBlob(a);
    write(key);
    render();
    for (const a of list) send(key, a);
  }
  // The one way a box's files change (sent, taken off, put back when a message didn't go).
  function setAtts(key, list) {
    if (!key) return;
    const was = S.atts.get(key) ?? [];
    for (const a of was) if (!list.includes(a) && a.busy) blobs.del(a.key);
    if (list.length) S.atts.set(key, list); else S.atts.delete(key);
    write(key);
  }
  function setReply(key, r) {
    if (!key) return;
    if (r) S.reply.set(key, r); else S.reply.delete(key);
    write(key);
  }

  // A box's kept things, back in the page: a file on its way is sent again from its kept bytes, or said to be lost.
  function bring(key) {
    const e = parseEntry(get(PREFIX + key));
    if (!e) return;
    const list = e.atts.map(revive).filter(Boolean);
    if (list.length) S.atts.set(key, list);
    if (e.reply?.who != null) S.reply.set(key, { who: `${e.reply.who}`, text: `${e.reply.text ?? ''}` });
    const going = list.filter((a) => a.busy);
    if (!going.length) return;
    Promise.all(going.map(async (a) => ({ a, blob: await blobs.get(a.key) }))).then((found) => {
      const lost = found.filter((f) => !(f.blob instanceof Blob)).map((f) => f.a);
      for (const { a, blob } of found) {
        if (!(blob instanceof Blob)) continue;
        a.blob = blob;
        a.kept = true;
        if (a.kind === 'image') a.url = URL.createObjectURL(blob);
      }
      if (lost.length) { setAtts(key, (S.atts.get(key) ?? []).filter((a) => !lost.includes(a))); tell(key, lostLine(lost.map((a) => a.name), 'lost')); }
      render();
      for (const { a, blob } of found) if (blob instanceof Blob) send(key, a);
    });
  }
  // Whether the server still has a box's files: one it pruned (or a different server) is taken off, and said so.
  async function check(key) {
    const list = (S.atts.get(key) ?? []).filter((a) => a.id);
    const gone = [];
    await Promise.all(list.map(async (a) => {
      const stop = new AbortController();
      try {
        const r = await fetch(`/api/file/${encodeURIComponent(a.id)}`, { signal: stop.signal, cache: 'no-store' });
        stop.abort(); // the answer is enough: the file itself isn't needed
        if (r.status === 404) gone.push(a);
      } catch { /* no answer: it is asked again when the box opens next */ opened.delete(key); }
    }));
    if (!gone.length) return;
    setAtts(key, (S.atts.get(key) ?? []).filter((a) => !gone.includes(a)));
    tell(key, lostLine(gone.map((a) => a.name), 'gone'));
    render();
  }

  // When the page loads: every kept box back in the page.
  function load() {
    for (const k of keys()) if (k.startsWith(PREFIX)) bring(k.slice(PREFIX.length));
  }
  // A box shows (another channel, another task, the dialog): what another tab kept for it since is brought, what
  // couldn't come back is said by it, and whether its files are still on the server is asked once.
  function open(box, key) {
    if (!key) return;
    if (!S.atts.has(key) && !S.reply.has(key)) bring(key);
    const lines = later.get(key);
    if (lines) { later.delete(key); note(box, lines.join(' ')); }
    if (!opened.has(key)) { opened.add(key); check(key); }
  }
  // Once the channels and tasks are known: boxes of ones that are no more, and old ones, go; and bytes nothing keeps.
  let tidied = false;
  function prune(alive) {
    if (tidied) return;
    tidied = true;
    const entries = keys().filter((k) => k.startsWith(PREFIX)).map((k) => [k.slice(PREFIX.length), parseEntry(get(k))]);
    for (const key of pruned(entries, { now: now(), alive })) {
      put(PREFIX + key, null);
      S.atts.delete(key);
      S.reply.delete(key);
    }
    for (const k of keys()) if (k.startsWith('draft:add:') && !alive(`c:${k.slice('draft:add:'.length)}`, { at: 0 })) put(k, null);
    blobs.keys().then((held) => {
      const wanted = new Set([...S.atts.values()].flat().filter((a) => a.busy).map((a) => a.key));
      for (const k of held ?? []) if (!wanted.has(k)) blobs.del(k);
    });
  }

  // Whether a reload now would lose nothing of the boxes: every file has arrived, or its bytes are put away.
  const safe = () => [...S.atts.values()].flat().every((a) => a.id || a.error || (a.busy && a.kept));
  // Before the page loads itself again: the bytes being put away are.
  const flush = () => Promise.race([Promise.all([...writing]), new Promise((resolve) => { setTimeout(resolve, 3000); })]);

  // ---------- the New task dialog ----------
  const keepNt = (nt) => put(NT_KEY, nt ? JSON.stringify(ntOf(nt, now())) : null);
  const ntSaved = () => ntBack(get(NT_KEY), now());

  return {
    add, setAtts, setReply, load, open, prune, safe, flush, kick, put, get, keepNt, ntSaved,
    get off() { return off; },
  };
}
