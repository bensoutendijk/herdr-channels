// The controls by the message box: the permission mode, the model and its effort, how full the context is, and how
// close the account is to its limits. What they say and draw, without the page: web/app.js holds the state and acts.
import { ic } from './icons.js';
import { esc } from './text.js';

export const MODES = [['default', 'Manual', 'Asks before edits and commands'], ['acceptEdits', 'Accept edits', 'Edits files without asking'], ['plan', 'Plan', 'Looks and plans, changes nothing'], ['auto', 'Auto', 'Safe actions run without asking']];
const OTHER_MODES = { bypassPermissions: 'Bypass permissions', dontAsk: 'Don’t ask' };
export const modeName = (mode) => MODES.find((m) => m[0] === mode)?.[1] ?? OTHER_MODES[mode] ?? 'Permissions';

export const EFFORTS = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
export const effortName = (e) => EFFORTS[e] ?? (e ? `${e}` : '');
const bare = (name) => `${name ?? ''}`.replace(/ \(recommended\)$/, '');

// The row of the model list the session is on: the one picked here, else the one the conversation names, else the one
// its Claude Code said as its turn began (a typed /model changes it after that).
export function currentModel(models, { picked = null, id = null, name = null } = {}) {
  return (picked && models.find((m) => m.value === picked))
    || (name && models.find((m) => bare(m.name) === bare(name)))
    || (id && models.find((m) => m.id === id || m.value === id))
    || null;
}
// What the model button reads: a pick made here shows at once, before any reply has been made on it.
export function modelLabel(models, { picked = null, name = null, effort = null } = {}) {
  const pick = picked ? models.find((m) => m.value === picked) : null;
  const model = bare(pick?.name ?? name ?? picked ?? '');
  return [model, effortName(effort)].filter(Boolean).join(' · ');
}
export const effortsOf = (model) => model?.efforts ?? Object.keys(EFFORTS);

// Typed words that open a control here instead of a terminal screen: { menu } or { plan, rest }, else null.
export function controlOf(words) {
  const m = /^\/(model|effort|mode|plan)(?:\s+([\s\S]*))?$/.exec(`${words ?? ''}`.trim());
  if (!m) return null;
  const rest = (m[2] ?? '').trim();
  if (m[1] === 'plan') return { plan: true, rest };
  return rest ? null : { menu: m[1] === 'mode' ? 'mode' : 'model' };
}

const row = ({ act, box, value, on, name, about, off }) => `<button type="button" class="mi" role="option" aria-selected="${on}" data-act="${act}" data-box="${box}" data-value="${esc(value)}" ${off ? 'disabled' : ''}><span class="ck">${on ? ic('check', 16) : ''}</span><span class="mn">${esc(name)}</span><span class="d">${esc(about ?? '')}</span></button>`;
const pop = (label, inner, side = '') => `<div class="pop models${side}" role="listbox" aria-label="${esc(label)}">${inner}</div>`;
const foot = (error, words) => `<div class="sepr"></div><div class="kbd"><span${error ? ' class="warn-tx"' : ''}>${esc(error ?? words)}</span></div>`;

export function modeMenu({ box, what, mode, busy, error }) {
  return pop(`Permission mode of this ${what}`, `<div class="pop-h">Permission mode</div>${MODES.map(([value, name, about]) => row({ act: 'mode-pick', box, value, on: value === mode, name, about, off: busy })).join('')}${foot(error, busy ? 'Switching…' : `This ${what} only`)}`, ' left');
}

// The models, and under them the effort levels of the one in use. `canEffort`: effort can be set from here.
export function modelMenu({ box, what, models, current, effort, canEffort, busy, held, error }) {
  const off = busy || held;
  const list = models.map((m) => row({ act: 'model-pick', box, value: m.value, on: m === current, name: bare(m.name), about: m.about, off })).join('') || '<div class="pop-note">Asking Claude Code which models it has…</div>';
  const levels = effortsOf(current);
  const efforts = !canEffort ? '' : `<div class="sepr"></div><div class="pop-h">Effort</div>${levels.length ? `<div class="efforts" role="group" aria-label="Effort">${levels.map((e) => `<button type="button" class="eff${e === effort ? ' on' : ''}" aria-pressed="${e === effort}" data-act="effort-pick" data-box="${box}" data-value="${esc(e)}" ${off ? 'disabled' : ''}>${esc(effortName(e))}</button>`).join('')}</div>` : '<div class="pop-note">This model has no effort setting.</div>'}`;
  return pop(`Model for this ${what}`, `<div class="pop-h">Model</div>${list}${efforts}${foot(error, busy ? 'Switching…' : held ? 'Wait for this turn to end, then switch.' : `This ${what} only. New chats and tasks keep their own.`)}`);
}

const thousands = (n) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`);
const bar = (percent) => `<div class="bar"><i style="width:${Math.max(0, Math.min(100, percent))}%"></i></div>`;

export function contextMenu({ box, data }) {
  let inner = '<div class="pop-note">Asking Claude Code…</div>';
  if (data?.error) inner = `<div class="pop-note">${esc(data.error)}</div>`;
  else if (data) {
    inner = `<div class="lim pad"><div class="lim-h"><span>${data.percentage}% full</span><span>${thousands(data.total)} of ${thousands(data.max)} tokens</span></div>${bar(data.percentage)}</div>${data.rows.map((r) => `<div class="ctxrow${r.kind === 'used' ? '' : ' q'}"><span>${esc(r.name)}</span><span>${thousands(r.tokens)}</span></div>`).join('')}<div class="sepr"></div><button type="button" class="mi" data-act="ctl-compact" data-box="${box}"><span class="ck"></span><span class="mn">Compact now</span><span class="d">Summarize the conversation to free room</span></button>`;
  }
  return pop('Context', `<div class="pop-h">Context</div>${inner}`);
}

export const when = (resets) => (resets ? new Date(resets).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '');
export const limitsHtml = (limits) => limits.map((l) => `<div class="lim"><div class="lim-h"><span>${esc(l.label)}</span><span>${l.percent}% used</span></div>${bar(l.percent)}${l.resets ? `<span class="help">Resets ${esc(when(l.resets))}</span>` : ''}</div>`).join('');
export function usageMenu({ data }) {
  const inner = !data ? '<div class="pop-note">Asking Claude Code…</div>' : data.limits.length ? `<div class="lims">${limitsHtml(data.limits)}</div>` : `<div class="pop-note">${esc(data.error ?? 'Claude Code gave no limits for this account.')}</div>`;
  return pop('Usage limits', `<div class="pop-h">Usage limits</div>${inner}`);
}

// The page asks how full a session's context is when its host hasn't said (one that hasn't finished a turn since it
// started, or a host still on an older version): when it is first shown, then each time it comes to rest. Only a running one is asked, since
// asking starts one. `had` is what was asked of it last.
export function asksContext(info, had) {
  return Boolean(info?.live) && !info.context && (!had || (had.stale && info.state === 'idle'));
}

// The limit's name and the short word by its ring: "Weekly limit", "Weekly".
export function limitName(label) {
  const week = /^This week, (.+)$/.exec(label ?? '');
  if (week) return week[1] === 'all models' ? 'Weekly limit' : `Weekly ${week[1]} limit`;
  return /5-hour/.test(label ?? '') ? '5-hour limit' : `${label ?? 'Usage'}`;
}
export const limitWord = (label) => limitName(label).replace(/ limit$/, '');

// The limit the ring shows: the week's, unless another is closer to full.
export function headline(limits = []) {
  const week = limits.find((l) => l.label === 'This week, all models') ?? null;
  const top = limits.reduce((a, b) => (!a || b.percent > a.percent ? b : a), null);
  return top && week && top.percent < NEAR ? week : top;
}

export const ring = (percent) => `<svg class="ring${percent >= NEAR ? ' near' : ''}" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6"></circle><circle class="v" cx="8" cy="8" r="6" pathLength="100" stroke-dasharray="${Math.max(0, Math.min(100, percent))} 100" transform="rotate(-90 8 8)"></circle></svg>`;

export const NEAR = 80;
export const FULL = 85;
const WINDOW = { five_hour: 'session limit', seven_day: 'weekly limit', seven_day_opus: 'weekly Opus limit', seven_day_sonnet: 'weekly Sonnet limit', overage: 'extra usage' };

// What is said above the message box when something is close to running out: lines of words.
// `limit` is what the session itself last said of a limit; `context` how full it is.
export function warnings({ limits = [], limit = null, context = null, now = Date.now() } = {}) {
  const out = [];
  const resetsAt = limit?.resetsAt ? limit.resetsAt * (limit.resetsAt < 1e12 ? 1000 : 1) : null;
  const said = limit && !(resetsAt && resetsAt < now) ? limit : null;
  const near = headline(limits.filter((l) => l.percent >= NEAR && !(l.resets && Date.parse(l.resets) < now)));
  if (said?.status === 'rejected') out.push(`You’ve hit your ${WINDOW[said.type] ?? 'usage limit'}.${resetsAt ? ` It resets ${when(resetsAt)}.` : ''}`);
  else if (near) out.push(`${near.label}: ${near.percent}% of the limit used.${near.resets ? ` Resets ${when(near.resets)}.` : ''}`);
  else if (said) out.push(`You’re close to your ${WINDOW[said.type] ?? 'usage limit'}.${resetsAt ? ` It resets ${when(resetsAt)}.` : ''}`);
  if (context?.percentage >= FULL) out.push(`The context is ${context.percentage}% full. /compact summarizes the conversation to free room.`);
  return out;
}
