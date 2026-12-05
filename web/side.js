// The side chat (⌘; or /btw), as the Claude app has it: a question asked beside the session, answered from what the
// session has in context, with nothing added to its conversation. The panel is its own piece of the page, so drawing
// the conversation never wipes what is being typed here. What was asked, and what is typed, come back after a reload.
import { ic } from './icons.js';
import { esc } from './text.js';

export const SIDE = { keep: 12, chars: 60_000 };
export const SEES = 'Claude sees this session. Nothing here is added to it.';

// What goes with a question as what was asked before: the latest answered ones, as far as they fit.
export function historyOf(list) {
  const out = [];
  let size = 0;
  for (const e of [...list].reverse()) {
    if (e.a == null) continue;
    size += e.q.length + e.a.length;
    if (size > SIDE.chars || out.length >= SIDE.keep) break;
    out.unshift({ question: e.q, response: e.a });
  }
  return out;
}

export function listHtml(list, md) {
  return list.map((e) => `<div class="side-q">${esc(e.q)}</div>${e.a != null ? `<div class="side-a">${md(e.a)}</div>` : e.error ? `<div class="side-a err" role="alert">${esc(e.error)}</div>` : '<div class="side-a help" role="status">Asking…</div>'}`).join('');
}

// `target(box)` is the session a question would be about ({ sid, who, name }) or null; `current()` the sessions on
// screen; `ask(body)` posts it and answers { answer } or { error }.
export function createSide({ target, shown, ask, md, host }) {
  const all = new Map(); // session id → what was asked of it
  let at = null; // the session the open panel is about
  let box = null; // the message box it was opened from
  let el = null;

  const draw = () => {
    if (!el || !at) return;
    const body = el.querySelector('.side-bd');
    body.innerHTML = listHtml(all.get(at.sid) ?? [], md);
    body.scrollTop = body.scrollHeight;
  };
  const close = () => { el?.remove(); el = null; at = null; box = null; };
  async function send(question) {
    const q = `${question ?? ''}`.trim();
    if (!q || !at) return;
    const mine = at;
    const list = all.get(mine.sid) ?? [];
    all.set(mine.sid, list);
    const entry = { q, a: null, error: null };
    const history = historyOf(list);
    list.push(entry);
    draw();
    const r = await ask({ ...mine.who, question: q, history });
    if (typeof r?.answer === 'string') entry.a = r.answer; else entry.error = r?.error ?? 'No answer.';
    draw();
  }
  // Opens the panel for the session of `box`, asking `question` if there is one. Answers false when there is no
  // session to ask about.
  function open(from, question = '') {
    const t = target(from);
    if (!t) return false;
    if (!el) {
      el = document.createElement('aside');
      el.className = 'sidechat';
      el.setAttribute('aria-label', 'Side chat');
      el.innerHTML = `<div class="side-hd"><b>Side chat</b><span class="side-of"></span><button type="button" class="ib sm" data-side="close" aria-label="Close the side chat" title="Close (Esc)">${ic('x', 15)}</button></div><div class="side-bd" aria-live="polite"></div><div class="side-note">${SEES}</div><form class="side-form"><textarea rows="2" aria-label="Ask a quick question" placeholder="Ask a quick question…"></textarea><button class="send" aria-label="Ask" title="Ask">${ic('up', 16)}</button></form>`;
      const input = el.querySelector('textarea');
      el.addEventListener('click', (e) => { e.stopPropagation(); if (e.target.closest('[data-side="close"]')) close(); });
      el.addEventListener('submit', (e) => { e.preventDefault(); e.stopPropagation(); const words = input.value; input.value = ''; send(words); });
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target === input) { e.preventDefault(); e.stopPropagation(); el.querySelector('form').requestSubmit(); }
      });
      host().append(el);
    }
    at = t;
    box = from;
    el.querySelector('.side-of').textContent = t.name;
    draw();
    el.querySelector('textarea').focus();
    if (question) send(question);
    return true;
  }
  // What a reload needs to bring the panel back as it was: which box it was opened from, what is typed, and what was
  // asked of its session. A question still waiting for its answer is lost with the page, and says so.
  function snapshot() {
    if (!el || !at) return null;
    const asked = (all.get(at.sid) ?? []).map((e) => (e.a == null && !e.error ? { ...e, error: 'The page loaded again before this was answered. Ask it again.' } : e));
    return { box, sid: at.sid, typed: el.querySelector('textarea').value, asked: asked.slice(-SIDE.keep) };
  }
  function restore(s) {
    if (!s?.box || target(s.box)?.sid !== s.sid) return false;
    if (Array.isArray(s.asked) && !all.has(s.sid)) all.set(s.sid, s.asked.filter((e) => typeof e?.q === 'string'));
    if (!open(s.box)) return false;
    const input = el.querySelector('textarea');
    input.value = typeof s.typed === 'string' ? s.typed : '';
    input.setSelectionRange(input.value.length, input.value.length);
    return true;
  }
  return {
    open,
    close,
    snapshot,
    restore,
    get input() { return el?.querySelector('textarea') ?? null; },
    // Whether a question asked here still waits for its answer.
    get asking() { return [...all.values()].some((list) => list.some((e) => e.a == null && !e.error)); },
    get isOpen() { return Boolean(el); },
    // The page moved: a panel about a session no longer on screen goes.
    refresh() { if (at && !shown().includes(at.sid)) close(); },
  };
}
