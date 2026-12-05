// How a key or a shortcut is written on the page, in one format everywhere (the keys sheet, tooltips, hints): on a
// Mac the symbols run together ("⌘⇧O", "⌘↵"), elsewhere the names join with a plus ("Ctrl+Shift+O", "Ctrl+Enter").
// A key on its own is its name: "Enter", "Esc", "Tab", "Space". `mod` is ⌘ on a Mac and Ctrl elsewhere.
export const MAC = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '');
const MAC_KEYS = { mod: '⌘', shift: '⇧', alt: '⌥', ctrl: '⌃', enter: '↵', up: '↑', down: '↓', left: '←', right: '→' };
const KEYS = { mod: 'Ctrl', shift: 'Shift', alt: 'Alt', ctrl: 'Ctrl', enter: 'Enter', up: '↑', down: '↓', left: '←', right: '→' };
const ALONE = { enter: 'Enter', esc: 'Esc', tab: 'Tab', space: 'Space', up: '↑', down: '↓', left: '←', right: '→' };
export function keys(spec, mac = MAC) {
  const parts = `${spec}`.split('+').map((p) => p.trim()).filter(Boolean);
  const name = (p) => { const k = p.toLowerCase(); return (mac ? MAC_KEYS : KEYS)[k] ?? ALONE[k] ?? (p.length === 1 ? p.toUpperCase() : p); };
  if (parts.length === 1) return ALONE[parts[0].toLowerCase()] ?? name(parts[0]);
  return parts.map(name).join(mac ? '' : '+');
}
// A tooltip with its shortcut after it: "New task (⌘⇧O)".
export const withKeys = (words, spec) => (spec ? `${words} (${keys(spec)})` : words);
