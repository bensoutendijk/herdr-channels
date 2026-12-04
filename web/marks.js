// What the Claude app lets a person do with a message besides copying it: pin it as a chapter to come back to, and
// have it read aloud. Pins are kept in this browser; reading is the browser's own speech.

const KEY = 'pins';
export const PINS = { perSession: 50, sessions: 100, title: 60 };

// A chapter's name: the first line of the message with anything in it, without its markdown.
export function titleOf(text) {
  const line = `${text ?? ''}`.split('\n').map((l) => l.replace(/^\s*(#{1,6}|>|[-*+]|\d+[.)])\s+/, '').replace(/[*_`]/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim()).find((l) => l && !/^(```|~~~)/.test(l)) ?? 'Message';
  return line.length > PINS.title ? `${line.slice(0, PINS.title - 1)}…` : line;
}

export function createPins(store) {
  const read = () => { try { const v = JSON.parse(store.getItem(KEY) ?? '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
  let all = null;
  const load = () => (all ??= read());
  const save = () => { try { store.setItem(KEY, JSON.stringify(all)); } catch { /* kept for this page only */ } };
  const of = (sid) => load()[sid] ?? [];
  return {
    of,
    get: (sid, id) => of(sid).find((p) => p.id === id) ?? null,
    // Pins it, or takes the pin off. Answers whether it is pinned now.
    toggle(sid, { id, text, at = null }) {
      const list = of(sid);
      const on = !list.some((p) => p.id === id);
      const next = on ? [...list, { id, title: titleOf(text), at }].slice(-PINS.perSession).sort((a, b) => `${a.at ?? ''}`.localeCompare(`${b.at ?? ''}`)) : list.filter((p) => p.id !== id);
      delete load()[sid];
      if (next.length) all[sid] = next;
      for (const old of Object.keys(all).slice(0, -PINS.sessions)) delete all[old];
      save();
      return on;
    },
  };
}

// A reply's words as they are said: code blocks are named rather than spelled out.
export const speakable = (text) => `${text ?? ''}`.replace(/(```|~~~)[\s\S]*?(\1|$)/g, ' Code block. ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s*(#{1,6}|>)\s*/gm, '').replace(/[*_`|]/g, '').replace(/\n{2,}/g, '.\n').trim();

// One thing read at a time. `toggle(id, text)` answers 'reading', 'stopped', or why it can't.
export function createReader(win, changed = () => {}) {
  let now = null; // the message being read
  const stop = () => { now = null; win.speechSynthesis?.cancel(); changed(); };
  return {
    get now() { return now; },
    stop,
    toggle(id, text) {
      const synth = win.speechSynthesis;
      if (!synth || !win.SpeechSynthesisUtterance) return 'This browser can’t read aloud.';
      if (now === id) { stop(); return 'stopped'; }
      const words = speakable(text);
      if (!words) return 'There’s nothing in it to read.';
      synth.cancel();
      const u = new win.SpeechSynthesisUtterance(words);
      u.onend = u.onerror = () => { if (now === id) { now = null; changed(); } };
      now = id;
      synth.speak(u);
      changed();
      return 'reading';
    },
  };
}
