// What a session waits on, as the form above a message box: a permission, a question, a plan, or an MCP server's
// form. Plain functions of the request's view and what is picked so far, with no DOM, so the tests run them in Node.
// What is typed in a box here is kept by the page under the box's `data-typed` key and put back after a redraw.
import { esc } from './text.js';
import { ic } from './icons.js';

export const SKIPPED = '(The user skipped this question.)';
export const askState = () => ({ step: 0, answers: [], skipped: [], note: false, sent: null });

// Whether typed words answer what is asked: a tool server's request is answered by its own buttons, and a `!` line
// is a command to run. And the answer they are.
export const answersAsk = (p, words) => Boolean(p && p.kind !== 'elicitation' && words && !/^!\s*\S/.test(words));
export const saidAnswer = (p, words) => (p.kind === 'question' ? { id: p.id, said: words } : { id: p.id, decision: 'deny', said: words });

// The answer one question has: what was typed for it (with the options picked, when it takes several), else the pick.
export function answerOf(p, state, typed, step) {
  const own = `${typed[`${p.id}:own:${step}`] ?? ''}`.trim();
  const picked = state?.answers[step];
  if (p.questions[step].multi) return [...(picked ?? []), ...(own ? [own] : [])].join(', ');
  return own || picked || '';
}
// Every question's answer, a skipped one saying so; null when all were skipped.
export function answersOf(p, state, typed) {
  if (p.questions.every((_, i) => state.skipped[i])) return null;
  return p.questions.map((_, i) => (state.skipped[i] ? SKIPPED : answerOf(p, state, typed, i)));
}
// What an MCP server's form holds, as it goes back.
export function formValues(p, typed) {
  const at = (f, extra = '') => typed[`${p.id}:f:${f.name}${extra}`];
  return Object.fromEntries((p.fields ?? []).map((f) => {
    if (f.type === 'multi') return [f.name, f.options.filter((o) => at(f, `:${o.value}`) ?? (Array.isArray(f.default) && f.default.includes(o.value))).map((o) => o.value)];
    if (f.type === 'boolean') return [f.name, Boolean(at(f) ?? f.default)];
    return [f.name, at(f) ?? (f.default == null ? '' : `${f.default}`)];
  }));
}

const typedBox = (key, attrs) => `id="ty-${esc(key)}" data-typed="${esc(key)}" ${attrs}`;
const head = (icon, words, right = '') => `<div class="dock-hd"><span style="color:var(--need-dot);display:inline-flex">${ic(icon, 16)}</span><span style="flex:1">${words}</span>${right ? `<span class="help" style="font-weight:400">${right}</span>` : ''}</div>`;
const button = (act, p, label, { go = false, extra = '', off = false, kbd = '' } = {}) => `<button class="btn${go ? ' pri' : ''}" data-act="${act}" data-id="${esc(p.id)}"${go ? ' data-go' : ''}${extra}${off ? ' disabled' : ''}>${label}${kbd ? `<kbd class="ask-kbd">${kbd}</kbd>` : ''}</button>`;
const noteBox = (p, state, hint) => (state.note ? `<textarea class="ask-in" rows="2" ${typedBox(`${p.id}:note`, `aria-label="Note" placeholder="${hint}"`)}></textarea>` : '');
const noteButton = (p, state) => (state.note ? '' : button('ask-note', p, 'Add note'));
const more = (p) => (p.more ? `${p.more} more waiting after this` : '');

function permissionHtml(p, { who, state, mod }) {
  const lines = (text, cls, mark) => text.split('\n').map((l) => `<span class="${cls}">${mark} ${esc(l)}</span>`).join('\n');
  const changed = (c) => `<pre class="scode diff ask-code">${c.before ? `${lines(c.before, 'del', '-')}\n` : ''}${c.after ? lines(c.after, 'add', '+') : ''}</pre>`;
  const body = [
    p.description ? `<div>${esc(p.description)}</div>` : '',
    p.reason ? `<div class="help">${esc(p.reason)}</div>` : '',
    p.file ? `<div class="mono ask-file">${esc(p.tool)} ${esc(p.file)}</div>` : '',
    p.command ? `<pre class="scode ask-code">${esc(p.command)}</pre>` : '',
    ...(p.changes ?? []).map(changed),
    p.input ? `${p.file ? '' : `<div class="help">${esc(p.tool)}</div>`}<pre class="scode ask-code">${esc(p.input)}</pre>` : '',
  ].join('') || `<pre class="scode ask-code">${esc((p.lines ?? []).join('\n'))}</pre>`;
  const asker = p.agent ? `A helper of ${who.toLowerCase()}` : who;
  const rules = p.always?.length ? `<div class="help">Always allow adds, for this session only: ${p.always.map((r) => `<code class="c">${esc(r)}</code>`).join(' ')}</div>` : '';
  // A call Claude Code says one stray key must not approve has no button the keyboard goes on with.
  const allow = button('ask-allow', p, 'Allow once', p.careful ? {} : { go: true, kbd: `${mod}↵` });
  return `<div class="dock" role="group" aria-label="${who} asks to go ahead">${head('shield', p.title ? esc(p.title) : `${asker} asks to go ahead`, more(p))}${body}
${rules}${noteBox(p, state, 'Why not, or what to do instead')}
<div class="btns">${allow}${p.always?.length ? button('ask-always', p, 'Always allow') : ''}${button('ask-deny', p, 'Deny')}${noteButton(p, state)}<span class="help" style="flex:1;text-align:right">Or say what to do instead below.</span></div></div>`;
}

function planHtml(p, { who, state, md, mod }) {
  const modes = p.hosted ? `${button('ask-plan', p, 'Start, accept edits', { extra: ' data-mode="acceptEdits"' })}${button('ask-plan', p, 'Start, ask before edits', { extra: ' data-mode="default"' })}` : '';
  return `<div class="dock" role="group" aria-label="${who} asks to start on a plan">${head('file', `${who} has a plan. Start on it?`, more(p))}<div class="plan-bd dock-plan">${md(p.plan)}</div>${noteBox(p, state, 'What to change in the plan')}
<div class="btns">${button('ask-allow', p, 'Start on the plan', { go: true, kbd: `${mod}↵` })}${modes}${button('ask-deny', p, 'Keep planning')}${noteButton(p, state)}<span class="help" style="flex:1;text-align:right">Or say what to change below.</span></div></div>`;
}

function questionHtml(p, { state, typed, mod }) {
  const n = p.questions.length;
  const step = Math.min(state.step, n - 1);
  const q = p.questions[step];
  const chosen = state.answers[step] ?? (q.multi ? [] : null);
  const own = `${typed[`${p.id}:own:${step}`] ?? ''}`.trim();
  const on = (label) => (q.multi ? chosen.includes(label) : !own && chosen === label);
  const shown = q.options.find((o) => on(o.label) && o.preview) ?? q.options.find((o) => o.preview);
  const option = (o, i) => `<button class="qopt${on(o.label) ? ' on' : ''}" data-act="ask-pick" data-id="${esc(p.id)}" data-label="${esc(o.label)}"${i < 9 ? ` data-pick="${i + 1}"` : ''} aria-pressed="${on(o.label)}"><span class="mark${q.multi ? ' box' : ''}"></span><span style="flex:1">${esc(o.label)}${o.description ? `<span class="d">${esc(o.description)}</span>` : ''}</span>${i < 9 ? `<kbd class="ask-kbd">${i + 1}</kbd>` : ''}</button>`;
  return `<div class="dock" role="group" aria-label="Question ${step + 1} of ${n}"><div class="dock-hd">${q.header ? `<span class="ask-chip">${esc(q.header)}</span>` : ''}<span style="flex:1">${esc(q.question)}</span>${n > 1 ? `<span class="help" style="font-weight:400">${step + 1} of ${n}</span>` : ''}</div>
<div>${q.options.map(option).join('')}</div>
${shown ? `<div class="help">Preview of ${esc(shown.label)}</div><pre class="scode ask-code">${esc(shown.preview)}</pre>` : ''}
<input class="ask-in" data-enter autocomplete="off" ${typedBox(`${p.id}:own:${step}`, 'aria-label="Your own answer" placeholder="Something else: type your answer"')}>
<div class="btns" style="justify-content:flex-end"><span class="help" style="flex:1">${[q.multi ? 'Pick one or more.' : '', more(p)].filter(Boolean).join(' ')}</span>${step ? button('ask-back', p, 'Back') : ''}${button('ask-skip', p, 'Skip')}${button('ask-next', p, step + 1 < n ? 'Next' : 'Send', { go: true, kbd: `${mod}↵`, off: !answerOf(p, state, typed, step) })}</div></div>`;
}

function fieldHtml(p, f) {
  const key = `${p.id}:f:${f.name}`;
  const label = `<span>${esc(f.label)}${f.required ? ' *' : ''}</span>${f.help ? `<span class="help">${esc(f.help)}</span>` : ''}`;
  const ticked = (on) => (on ? 'type="checkbox" checked' : 'type="checkbox"');
  if (f.type === 'boolean') return `<label class="ask-check"><input ${typedBox(key, ticked(f.default === true))}>${label}</label>`;
  if (f.type === 'multi') return `<fieldset class="ask-field">${label}${f.options.map((o) => `<label class="ask-check"><input ${typedBox(`${key}:${o.value}`, ticked(Array.isArray(f.default) && f.default.includes(o.value)))}><span>${esc(o.label)}</span></label>`).join('')}</fieldset>`;
  if (f.type === 'select') return `<label class="ask-field">${label}<select class="ask-in" ${typedBox(key, '')}><option value="">Choose</option>${f.options.map((o) => `<option value="${esc(o.value)}"${`${f.default ?? ''}` === o.value ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>`;
  const type = f.type === 'number' ? 'number' : ({ email: 'email', uri: 'url', date: 'date' })[f.format] ?? 'text';
  return `<label class="ask-field">${label}<input class="ask-in" type="${type}" data-enter autocomplete="off" ${typedBox(key, f.default == null ? '' : `value="${esc(f.default)}"`)}></label>`;
}

function elicitationHtml(p, { mod }) {
  const form = !p.url && p.fields;
  const how = p.url ? `<div><a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">Open its page</a>, then say it is done.</div>`
    : form ? p.fields.map((f) => fieldHtml(p, f)).join('') : '<div class="help">It asks with a form this page can’t fill in, so it can only be declined.</div>';
  const go = { go: true, kbd: `${mod}↵` };
  const yes = p.url ? button('ask-allow', p, 'Done', go) : form ? button('ask-submit', p, 'Send', go) : '';
  return `<div class="dock" role="group" aria-label="A tool server asks for something">${head('shield', `${esc(p.tool)} asks for something`, more(p))}<div>${esc((p.lines ?? []).join('\n'))}</div>${how}<div class="btns">${yes}${button('ask-deny', p, 'Decline')}</div></div>`;
}

// What an answer says it did, in a few words, for the card it folds to the moment it is given.
export function answeredWords(p, a) {
  const quote = (w) => `“${`${w}`.trim().replace(/\s+/g, ' ').slice(0, 140)}”`;
  if (a.answers) return `You answered: ${a.answers.map((x) => (x === SKIPPED ? 'skipped' : x)).join(' · ')}`;
  if (p.kind === 'question' && a.said) return `You answered: ${quote(a.said)}`;
  if (a.decision === 'always') return 'Always allowed';
  if (a.decision === 'allow') return p.plan ? 'Starting on the plan' : p.kind === 'elicitation' ? 'Sent' : 'Allowed';
  const no = p.plan ? 'Keep planning' : p.kind === 'elicitation' ? 'Declined' : p.kind === 'question' ? 'Skipped' : 'Denied';
  return a.said ? `${no}: ${quote(a.said)}` : no;
}
// The card a request folds to once it is answered: what was answered, and "Sending…" until the session has it.
export const answeredHtml = (words, { sending = true } = {}) => `<div class="dock done" role="status"><div class="dock-hd"><span style="display:inline-flex;color:var(--mut)">${ic('check', 16)}</span><span style="flex:1">${esc(words)}</span>${sending ? '<span class="help" style="font-weight:400">Sending…</span>' : ''}</div></div>`;

// `who` names the session ("The chat", "This task"); `md` draws markdown; `mod` is the keyboard's command key.
export function askHtml(p, { who, state = askState(), typed = {}, md = esc, mod = '⌘' }) {
  const o = { who, state, typed, md, mod };
  if (state.sent) return answeredHtml(state.sent.words, { sending: !state.sent.took });
  if (p.kind === 'elicitation') return elicitationHtml(p, o);
  if (p.plan) return planHtml(p, o);
  if (p.kind === 'question' && p.questions?.length) return questionHtml(p, o);
  return permissionHtml(p, o);
}
