// The strip above the message box: what runs beside the turn (helpers, commands left running, workflows), what of
// it has finished, with its output, and the session's to-do list. Plain functions with no DOM, so the tests run them
// in Node.
import { ic, st } from './icons.js';
import { tokenWords } from './stream.js';
import { ago, esc, modelName, running, took } from './text.js';

export const WORK = { keepMs: 12 * 3600 * 1000, finished: 20, todosOpen: 8, startMs: 10_000 };
export const KINDS = { agent: 'Helper', command: 'Command', workflow: 'Workflow' };

// The conversation's jobs as they stand: one seen to have ended (`live`) is ended, whether or not the conversation
// says so yet. `finished` is what ended lately and hasn't been cleared away, the latest first.
export function jobsOf(th, live = {}, { cleared = 0, now = Date.now() } = {}) {
  const going = [];
  const finished = [];
  for (const j of th?.jobs ?? []) {
    const seen = live[j.id]?.state;
    const state = j.state === 'running' && seen && seen !== 'running' ? seen : j.state;
    const when = Date.parse(j.ended ?? j.at ?? '');
    if (state === 'running') {
      // One whose end was never written (its session died under it) isn't shown as running for ever.
      if (th.working || !(now - Date.parse(j.at) > WORK.keepMs)) going.push(j);
    } else if (when > now - WORK.keepMs && when > cleared) finished.push({ ...j, state });
  }
  finished.sort((a, b) => Date.parse(b.ended ?? b.at) - Date.parse(a.ended ?? a.at));
  return { running: going, finished: finished.slice(0, WORK.finished) };
}

// "2 helpers working, 1 command running".
export function headline(jobs) {
  const n = (k) => jobs.filter((j) => j.kind === k).length;
  const say = (c, one, many, doing) => (c ? `${c} ${c === 1 ? one : many} ${doing}` : '');
  return [say(n('agent'), 'helper', 'helpers', 'working'), say(n('command'), 'command', 'commands', 'running'), say(n('workflow'), 'workflow', 'workflows', 'running')].filter(Boolean).join(', ');
}

// What one of them is on, in its line: "Starting" only in a helper's first seconds (`WORK.startMs`); never for one
// that has taken steps, that can't be read, or that has said nothing for longer than that.
export function jobLine(j, f, unseen, now = Date.now()) {
  if (f?.doing) return j.kind === 'agent' && f.steps > 1 ? `${f.doing} · ${f.steps} steps` : f.doing;
  if (unseen) return `${unseen} isn’t sending what it does`;
  if (j.kind === 'workflow') return j.summary ?? '';
  if (!f) return '';
  if (j.kind === 'command') return 'Nothing printed yet';
  if (f.steps) return `Thinking · ${f.steps} step${f.steps === 1 ? '' : 's'}`;
  return now - Date.parse(j.at ?? '') < WORK.startMs ? 'Starting' : 'No word from it yet';
}

// The strip's head while the session's computer can't be reached: "Can’t reach mac2 · as last seen 2m ago, 1 helper
// and 1 command were running".
export function awayLine(jobs, { machine, heard = null }, now = Date.now()) {
  const n = (k) => jobs.filter((j) => j.kind === k).length;
  const say = (c, one, many) => (c ? `${c} ${c === 1 ? one : many}` : '');
  const what = [say(n('agent'), 'helper', 'helpers'), say(n('command'), 'command', 'commands'), say(n('workflow'), 'workflow', 'workflows')].filter(Boolean);
  const list = what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what.at(-1)}` : what[0] ?? '';
  return `Can’t reach ${machine} · as last seen${heard ? ` ${ago(heard, now)}` : ''}, ${list} ${jobs.length === 1 ? 'was' : 'were'} running`;
}

const lasted = (j) => took(Date.parse(j.ended ?? '') - Date.parse(j.at ?? ''));
const steps = (n) => (n ? `${n} step${n === 1 ? '' : 's'}` : '');

// One job, opened. `f` is what the server said of it; `md` draws a helper's report.
function openHtml(j, f, { unseen, md }) {
  const done = j.state !== 'running';
  const read = f.command !== undefined || f.items || f.phases || f.gone;
  const line = (words, cls = '') => `<div class="ln${cls}"><span>${esc(words)}</span></div>`;
  const none = unseen ? `${unseen} didn’t send its work.` : done && !read ? 'Reading…' : null;
  if (j.kind === 'agent') {
    const did = (f.items ?? []).flatMap((i) => (i.t === 'steps' ? i.steps.map((s) => `${s.verb} ${s.what}`.trim()) : i.t === 'ai' && !(done && i.text === f.said) ? [i.text.length > 220 ? `${i.text.slice(0, 219)}…` : i.text] : [])).filter((l) => l !== 'Used SubagentHandback');
    const brief = f.brief ? `<div class="brf">${esc(f.brief)}</div>` : '';
    const body = did.length ? did.map((l, n) => line(l, !done && n === did.length - 1 ? ' now' : '')).join('') : line(none ?? (done ? 'No steps are recorded.' : 'Nothing yet.'));
    const report = done && f.said ? `<div class="rep">${md(f.said)}</div>` : '';
    const foot = [modelName(f.model ?? j.model), steps(f.steps), tokenWords(f.tokens)].filter(Boolean).join(' · ');
    return `<div class="work-open"${done ? '' : ' data-tail'}>${brief}${body}${report}${foot ? `<div class="ft">${esc(foot)}</div>` : ''}</div>`;
  }
  if (j.kind === 'command') {
    const out = f.out ? esc(f.out) : esc(none ?? (done ? 'It printed nothing, or what it printed isn’t kept any more.' : 'Nothing printed yet.'));
    return `<div class="work-open"${f.out ? ' data-tail' : ''}><div class="cpw"><button type="button" class="code-cp" data-act="pre-copy">Copy</button><pre><b style="color:var(--tx)">$ ${esc(f.command ?? j.command ?? '')}</b>\n\n${out}</pre></div></div>`;
  }
  const phases = (f.phases ?? []).map((p) => `<div class="ph">${esc(p.title || 'Helpers')} <span class="c">${p.agents.filter((a) => a.state === 'done').length} of ${p.agents.length} done</span></div>${p.agents.map((a) => `<div class="ag">${a.state === 'done' ? st.r : st.w}<span>${esc(a.label)}</span><span class="d">${esc(a.state === 'done' ? steps(a.steps) : a.doing || 'Starting')}</span></div>`).join('')}`).join('');
  return `<div class="work-open">${phases || line(none ?? (done ? j.summary || 'Nothing more is recorded.' : 'Starting.'))}</div>`;
}

// `open` is what the person opened or shut, by `<session>:<key>`; `stoppable(job)` whether it can be stopped here.
// `away` ({ machine, heard }) is set while the session's computer can't be reached: what runs is drawn as it was last
// seen there, still, with no clocks counting.
export function workHtml({ sid, th, live = {}, open = {}, unseen = null, away = null, cleared = 0, stoppable = () => false, md = (s) => `<p>${esc(s)}</p>`, now = Date.now() }) {
  if (!sid || !th) return '';
  const todos = th.todos ?? [];
  const left = todos.filter((t) => t.state !== 'completed');
  const { running: going, finished } = jobsOf(th, live, { cleared, now });
  if (!left.length && !going.length && !finished.length) return '';
  const key = (id) => `${sid}:${id}`;
  const isOpen = (id, otherwise = false) => open[key(id)] ?? otherwise;
  const toggle = (id, shown, cls, inner) => `<button type="button" class="work-row${cls}" data-act="work-toggle" data-key="${esc(key(id))}" aria-expanded="${shown}">${inner}${ic(shown ? 'down' : 'right', 13)}</button>`;
  const out = [];
  if (left.length) {
    const at = todos.find((t) => t.state === 'in_progress');
    const shown = isOpen('todos', todos.length <= WORK.todosOpen);
    out.push(toggle('todos', shown, '', `${ic('list', 15)}<span class="n">To do</span><span class="d">${todos.length - left.length} of ${todos.length} done${at && !shown ? ` · ${esc(at.active || at.text)}` : ''}</span>`));
    if (shown) out.push(`<div class="work-open todos">${todos.map((t) => `<div class="todo ${t.state === 'completed' ? 'done' : t.state === 'in_progress' ? 'now' : ''}"><span class="bx">${t.state === 'completed' ? ic('check', 9) : ''}</span><span>${esc(t.state === 'in_progress' ? t.active || t.text : t.text)}</span></div>`).join('')}</div>`);
  }
  const job = (j) => {
    const f = live[j.id] ?? {};
    const done = j.state !== 'running';
    const shown = isOpen(j.id);
    const model = j.kind === 'agent' ? modelName(f.model ?? j.model) : '';
    const doing = done ? [model, j.state === 'failed' ? 'Failed' : j.state === 'stopped' ? 'Stopped' : ''].filter(Boolean).join(' · ') : [model, away && !live[j.id]?.doing ? '' : jobLine(j, live[j.id], unseen, now)].filter(Boolean).join(' · ');
    const mark = !done ? (away ? st.a : st.w) : j.state === 'failed' ? st.f : j.state === 'stopped' ? st.d : st.r;
    const time = done ? `<span class="e">${esc(lasted(j))}</span>` : j.at && !away ? `<span class="e" data-since="${esc(j.at)}">${running(j.at, now)}</span>` : '';
    const row = toggle(j.id, shown, ' job', `${mark}<span class="who"><span class="top"><span class="n">${esc(j.name)}</span><span class="k">${KINDS[j.kind] ?? 'Job'}</span></span>${doing ? `<span class="d">${esc(doing)}</span>` : ''}</span>${time}`);
    out.push(!done && stoppable(j) ? `<div class="work-line">${row}<button type="button" class="ib work-stop" data-act="job-stop" data-sid="${esc(sid)}" data-job="${esc(j.id)}" aria-label="Stop ${esc(j.name)}" title="Stop this"><span class="sq"></span></button></div>` : row);
    if (shown) out.push(openHtml(j, f, { unseen, md }));
    // A helper's own background commands, under it.
    if (!done) for (const s of f.subs ?? []) {
      const sub = `<div class="work-row job sub">${away ? st.a : st.w}<span class="who"><span class="top"><span class="n" title="${esc(s.command ?? s.name)}">${esc(s.name)}</span><span class="k">${KINDS.command}</span></span>${s.doing ? `<span class="d">${esc(s.doing)}</span>` : ''}</span>${s.at && !away ? `<span class="e" data-since="${esc(s.at)}">${running(s.at, now)}</span>` : ''}</div>`;
      out.push(`<div class="work-line sub">${sub}${stoppable(j) ? `<button type="button" class="ib work-stop" data-act="job-stop" data-sid="${esc(sid)}" data-job="${esc(s.id)}" aria-label="Stop ${esc(s.name)}" title="Stop this"><span class="sq"></span></button>` : ''}</div>`);
    }
  };
  if (going.length) {
    out.push(`<div class="work-cap">${away ? esc(awayLine(going, away, now)) : headline(going)}</div>`);
    going.forEach(job);
  }
  if (finished.length) {
    const shown = isOpen('finished');
    out.push(`<div class="work-line">${toggle('finished', shown, ' fin', `<span class="n">${finished.length} finished</span><span class="d"></span>`)}<button type="button" class="lk work-clear" data-act="work-clear" data-sid="${esc(sid)}" aria-label="Clear finished work from this list">Clear</button></div>`);
    if (shown) finished.forEach(job);
  }
  return `<div class="work" role="group" aria-label="Running beside this conversation">${out.join('')}</div>`;
}
