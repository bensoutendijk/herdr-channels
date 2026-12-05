// Marking up a picture that waits in a message box: draw on it with a pen, an arrow or a frame, undo, and the marked
// picture takes its place. Everything happens in the page, on a canvas of the picture's own size.
import { ic } from './icons.js';
import { withKeys } from './keys.js';
import { esc } from './text.js';

export const INKS = [['Red', '#ff3b30'], ['Yellow', '#ffcc00'], ['Green', '#34c759'], ['Blue', '#0a84ff'], ['Black', '#000000'], ['White', '#ffffff']];
const TOOLS = [['pen', 'Pen'], ['arrow', 'Arrow'], ['box', 'Box']];

// The two strokes of an arrow's head: each end of them, for an arrow from `a` to `b` with strokes `size` long.
export function arrowHead(a, b, size) {
  const at = Math.atan2(b.y - a.y, b.x - a.x);
  return [-1, 1].map((side) => ({ x: b.x - size * Math.cos(at + side * Math.PI / 6), y: b.y - size * Math.sin(at + side * Math.PI / 6) }));
}
// The marked picture is a PNG, under the old name.
export const markedName = (name) => `${`${name ?? ''}`.replace(/\.[^./]*$/, '') || 'picture'}.png`;

export function paint(g, mark, width) {
  const [a] = mark.points;
  const b = mark.points[mark.points.length - 1];
  g.strokeStyle = mark.ink;
  g.lineWidth = width;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.beginPath();
  if (mark.tool === 'box') g.rect(a.x, a.y, b.x - a.x, b.y - a.y);
  else if (mark.tool === 'arrow') {
    g.moveTo(a.x, a.y);
    g.lineTo(b.x, b.y);
    for (const end of arrowHead(a, b, width * 4)) { g.moveTo(b.x, b.y); g.lineTo(end.x, end.y); }
  } else {
    g.moveTo(a.x, a.y);
    for (const p of mark.points) g.lineTo(p.x, p.y);
  }
  g.stroke();
}

// Draws the editor into `host`. `done(blob)` gets the marked picture; `close()` is called either way.
export function openMarkup({ host, url, name, done, close }) {
  const marks = [];
  let tool = 'pen';
  let ink = INKS[0][1];
  let live = null;
  host.innerHTML = `<div class="lbx mk" role="dialog" aria-modal="true" aria-label="Mark up ${esc(name)}"><div class="lbx-hd"><span class="mk-name">${esc(name)}</span><span class="sp"></span>${TOOLS.map(([id, label]) => `<button type="button" class="mk-b${id === tool ? ' on' : ''}" data-tool="${id}" aria-pressed="${id === tool}">${label}</button>`).join('')}<span class="mk-inks">${INKS.map(([label, value]) => `<button type="button" class="mk-ink${value === ink ? ' on' : ''}" data-ink="${value}" aria-label="${label}" title="${label}" aria-pressed="${value === ink}" style="background:${value}"></button>`).join('')}</span><button type="button" class="mk-b" data-mk="undo" disabled title="${withKeys('Undo', 'mod+Z')}">Undo</button><button type="button" class="mk-b" data-mk="cancel">Cancel</button><button type="button" class="mk-b go" data-mk="done" disabled>Done</button><button type="button" class="ib" data-mk="cancel" aria-label="Close" title="${withKeys('Close', 'esc')}">${ic('x', 18)}</button></div><div class="lbx-bd"><canvas class="mk-c" aria-label="The picture: drag on it to draw"></canvas></div></div>`;
  const el = host.firstElementChild;
  const canvas = el.querySelector('canvas');
  const g = canvas.getContext('2d');
  const img = new Image();
  const width = () => Math.max(3, Math.round(Math.max(canvas.width, canvas.height) / 220));
  const draw = () => {
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const m of live ? [...marks, live] : marks) paint(g, m, width());
    el.querySelector('[data-mk="undo"]').disabled = !marks.length;
    el.querySelector('[data-mk="done"]').disabled = !marks.length;
  };
  img.onload = () => { canvas.width = img.naturalWidth; canvas.height = img.naturalHeight; draw(); };
  img.onerror = () => { el.querySelector('.lbx-bd').textContent = 'This picture can’t be opened here.'; };
  img.src = url;
  const at = (e) => { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) * canvas.width / r.width, y: (e.clientY - r.top) * canvas.height / r.height }; };
  canvas.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; canvas.setPointerCapture(e.pointerId); live = { tool, ink, points: [at(e)] }; });
  canvas.addEventListener('pointermove', (e) => { if (!live) return; if (live.tool === 'pen') live.points.push(at(e)); else live.points[1] = at(e); draw(); });
  const up = () => { if (!live) return; if (live.points.length > 1) marks.push(live); live = null; draw(); };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  const undo = () => { marks.pop(); draw(); };
  const end = () => { document.removeEventListener('keydown', keys, true); close(); };
  const keys = (e) => {
    if (!el.isConnected) { document.removeEventListener('keydown', keys, true); return; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); end(); } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.stopImmediatePropagation(); undo(); }
  };
  document.addEventListener('keydown', keys, true);
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    const b = e.target.closest('button');
    if (!b) return;
    const on = (attr, value) => { for (const x of el.querySelectorAll(`[${attr}]`)) { const is = x.getAttribute(attr) === value; x.classList.toggle('on', is); x.setAttribute('aria-pressed', is); } };
    if (b.dataset.tool) { tool = b.dataset.tool; on('data-tool', tool); }
    else if (b.dataset.ink) { ink = b.dataset.ink; on('data-ink', ink); }
    else if (b.dataset.mk === 'undo') undo();
    else if (b.dataset.mk === 'cancel') end();
    else if (b.dataset.mk === 'done') { b.disabled = true; canvas.toBlob((blob) => { done(blob); end(); }, 'image/png'); }
  });
  el.querySelector('[data-tool="pen"]').focus();
}
