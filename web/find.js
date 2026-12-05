// ⌘F over the whole conversation: the older messages the page doesn't hold are loaded first, then every match is
// marked (the browser's highlight ranges, so nothing in the conversation is redrawn) and stepped through.
import { ic } from './icons.js';
import { withKeys } from './keys.js';

// Where `q` is in text that comes in pieces (a word half in colour is two pieces): each match as
// { from: [piece, offset], to: [piece, offset] }, whatever the case of its letters.
export function matchesIn(pieces, q) {
  const want = `${q ?? ''}`.toLowerCase();
  if (!want) return [];
  const starts = [];
  let all = '';
  for (const p of pieces) { starts.push(all.length); all += p.length === p.toLowerCase().length ? p.toLowerCase() : p; }
  const at = (n) => { let i = starts.length - 1; while (i > 0 && starts[i] > n) i -= 1; return i; };
  const out = [];
  for (let n = all.indexOf(want); n >= 0; n = all.indexOf(want, n + want.length)) {
    const a = at(n);
    const b = at(n + want.length - 1);
    out.push({ from: [a, n - starts[a]], to: [b, n + want.length - starts[b]] });
  }
  return out;
}

const SKIP = '.acts, .code-hd, .code-cp, .older';
function textNodes(el) {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
  const out = [];
  while (walk.nextNode()) out.push(walk.currentNode);
  return out;
}

// `target()` is the conversation to search ({ sid, feed, cols, host }), or null when none is shown; `loadAll(sid)`
// brings in everything older, and answers whether it could.
export function createFind({ target, loadAll, busy, reveal = null, done = () => {} }) {
  let F = null; // { sid, q, i, ranges, loading, partial }
  let bar = null;
  const marks = () => globalThis.CSS?.highlights;
  const unmark = () => { marks()?.delete('find'); marks()?.delete('find-at'); };

  function search() {
    const t = target(F.sid);
    F.ranges = [];
    if (!t || !F.q) return;
    for (const col of t.cols) {
      for (const piece of col.children) {
        const nodes = textNodes(piece);
        for (const m of matchesIn(nodes.map((n) => n.data), F.q)) {
          const r = document.createRange();
          r.setStart(nodes[m.from[0]], m.from[1]);
          r.setEnd(nodes[m.to[0]], m.to[1]);
          F.ranges.push(r);
        }
      }
    }
  }
  function show({ scroll = false } = {}) {
    const n = F.ranges.length;
    F.i = n ? Math.min(Math.max(F.i, 0), n - 1) : 0;
    const count = bar.querySelector('.find-n');
    count.textContent = F.loading ? 'Loading earlier messages…' : !F.q ? '' : `${n ? `${F.i + 1} of ${n}` : 'No matches'}${F.partial ? ' (earlier messages didn’t load)' : ''}`;
    const r = F.ranges[F.i];
    if (marks()) {
      unmark();
      if (r) { marks().set('find', new Highlight(...F.ranges)); const at = new Highlight(r); at.priority = 1; marks().set('find-at', at); }
    }
    if (!scroll || !r) return;
    if (!marks()) { const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
    const t = target(F.sid);
    r.startContainer.parentElement.scrollIntoView({ block: 'nearest' });
    // A match far down a long command output or diff: that box is scrolled to it too.
    const inner = r.startContainer.parentElement.closest('pre, .dif');
    if (inner && inner.scrollHeight > inner.clientHeight) inner.scrollTop += r.getBoundingClientRect().top - inner.getBoundingClientRect().top - inner.clientHeight / 2;
    const box = r.getBoundingClientRect();
    const feed = t.feed.getBoundingClientRect();
    if (box.top < feed.top + 60 || box.bottom > feed.bottom - 20) t.feed.scrollTop += box.top - feed.top - feed.height / 3;
  }
  // The newest match first: a conversation is read from its end.
  const again = () => { search(); F.i = F.ranges.length - 1; show({ scroll: true }); };
  const step = (by) => { const n = F.ranges.length; if (!n) return; F.i = (F.i + by + n) % n; show({ scroll: true }); };
  let opening = null;
  function close() {
    const was = F;
    clearTimeout(opening);
    unmark();
    bar?.remove();
    bar = null;
    F = null;
    if (was) done();
  }
  // What the page holds is searched at once, and again once the folded work holding the words is open.
  const typed = () => {
    again();
    clearTimeout(opening);
    if (!reveal) return;
    const mine = F;
    opening = setTimeout(async () => { await reveal(mine.sid, mine.q); if (F === mine) again(); }, 250);
  };
  async function open() {
    const t = target();
    if (!t) return false;
    if (F && F.sid !== t.sid) close();
    if (!F) {
      F = { sid: t.sid, q: '', i: 0, ranges: [], loading: true, partial: false };
      bar = document.createElement('div');
      bar.className = 'findbar';
      bar.setAttribute('role', 'search');
      bar.innerHTML = `<input type="text" placeholder="Find in the conversation" aria-label="Find in the conversation" autocomplete="off" spellcheck="false"><span class="find-n" role="status"></span><button type="button" class="ib sm" data-find="-1" aria-label="Earlier match" title="${withKeys('Earlier match', 'enter')}">${ic('up', 16)}</button><button type="button" class="ib sm" data-find="1" aria-label="Later match" title="${withKeys('Later match', 'shift+enter')}">${ic('down', 16)}</button><button type="button" class="ib sm" data-find="0" aria-label="Close" title="${withKeys('Close', 'esc')}">${ic('x', 16)}</button>`;
      bar.addEventListener('input', (e) => { F.q = e.target.value; if (!F.loading) typed(); });
      bar.addEventListener('click', (e) => { const b = e.target.closest('[data-find]'); if (!b) return; e.stopPropagation(); const by = Number(b.dataset.find); if (by) step(by); else close(); });
      t.host.append(bar);
      show();
      const mine = F;
      const ok = await loadAll(t.sid);
      if (F !== mine) return true;
      F.loading = false;
      F.partial = !ok;
      typed();
    }
    const input = bar.querySelector('input');
    input.focus();
    input.select();
    return true;
  }
  // The conversation was drawn again: the matches are found afresh, where the person is stays.
  function refresh() {
    if (!F || F.loading) return;
    const t = target(F.sid);
    if (!t) { close(); return; }
    if (!bar.isConnected) t.host.append(bar);
    search();
    show();
  }
  addEventListener('keydown', (e) => {
    // On a Mac Control+F moves along the text being typed: only ⌘F finds.
    const cmd = (/Mac|iPhone|iPad/.test(navigator.platform) ? e.metaKey : e.ctrlKey || e.metaKey) && !e.altKey;
    // With a dialog or a picture up, the browser's own find is the one that works.
    if (cmd && !e.shiftKey && e.key === 'f' && !busy()) { if (target()) { e.preventDefault(); e.stopImmediatePropagation(); open(); } return; }
    if (!F) return;
    if (cmd && e.key.toLowerCase() === 'g') { e.preventDefault(); step(e.shiftKey ? 1 : -1); return; }
    if (!bar.contains(e.target)) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); }
    else if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); e.stopImmediatePropagation(); step(e.shiftKey ? 1 : -1); }
  }, true);
  return { open, close, refresh };
}
