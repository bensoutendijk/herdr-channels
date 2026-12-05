// The New task dialog: the brief in a message box of its own (files, pictures, talking, "/" and "@" as in any other),
// and under it where and how the task runs. What it says and draws, without the page: web/app.js holds the state and
// acts.
import { EFFORTS, MODES, effortName, effortsOf, modeName } from './controls.js';
import { ic } from './icons.js';
import { keys, withKeys } from './keys.js';
import { esc } from './text.js';

const bare = (name) => `${name ?? ''}`.replace(/ \(recommended\)$/, '');
const kept = (channel) => `newtask:${channel}`;

// What was picked for the last task of a channel, offered again for its next.
export function lastPicks(store, channel) {
  try { const p = JSON.parse(store.getItem(kept(channel)) ?? 'null'); return p && typeof p === 'object' ? p : {}; } catch { return {}; }
}
export function keepPicks(store, channel, { machine, folder, model, mode, effort }) {
  try { store.setItem(kept(channel), JSON.stringify({ machine, folder, model, mode, effort })); } catch { /* storage is off */ }
}

export const away = (nt) => Boolean(nt.machine) && nt.machine !== nt.opts?.machine;

// The picks that still make sense with what is offered now: one that went away goes back to the default.
export function settled(nt) {
  const o = nt.opts;
  if (!o || o.basic) return nt;
  const out = { ...nt };
  if (out.machine && out.machine !== o.machine && !o.machines?.some((m) => m.name === out.machine)) out.machine = '';
  if (!away(out) && out.folder && !o.folders?.includes(out.folder)) out.folder = '';
  if (out.model && o.models?.length && !o.models.some((m) => m.value === out.model)) out.model = '';
  const efforts = effortsOf(o.models?.find((m) => m.value === out.model));
  if (out.effort && !efforts.includes(out.effort)) out.effort = '';
  return out;
}

// What is asked of the server, from the picks. Only what was picked: the rest is the command's own default.
export function startData(nt, { channel, brief, files }) {
  const o = nt.opts ?? {};
  const claude = (o.harness ?? 'claude') === 'claude';
  return {
    channel, brief, files,
    ...(away(nt) ? { machine: nt.machine } : {}),
    ...(nt.folder ? { repo: nt.folder } : {}),
    ...(claude && nt.model ? { model: nt.model } : {}),
    ...(claude && nt.mode ? { mode: nt.mode } : {}),
    ...(claude && nt.effort && o.effort && !away(nt) ? { effort: nt.effort } : {}),
  };
}

// The ref of the task `start --json` said it made, or null.
export function startedRef(said) {
  try {
    const t = JSON.parse(`${said}`.trim().split('\n').pop());
    const id = t.session_id ?? (t.job ? `job:${t.job}` : null);
    return t.machine && id ? { ref: `${t.machine}/${id}`, name: t.name ?? 'Task', channel: t.channel } : null;
  } catch { return null; }
}

const pick = (name, label, value, options) => `<label class="ntpick"><span>${esc(label)}</span><select data-nt="${name}" aria-label="${esc(label)}">${options.map(([v, words, off]) => `<option value="${esc(v)}"${v === value ? ' selected' : ''}${off ? ' disabled' : ''}>${esc(words)}</option>`).join('')}</select></label>`;

export function optionsHtml(nt, channels) {
  const where = channels.length > 1 ? pick('channel', 'Channel', nt.channel, channels.map((c) => [c.name, c.everything ? 'Everything' : `#${c.name}`])) : '';
  const o = nt.opts;
  if (!o) return `${where}<span class="help" role="status">Asking what this computer offers…</span>`;
  if (o.basic) return `${where}<span class="help">${esc(o.error ?? 'This store takes the words alone: folder, model and mode are its own.')}</span>`;
  const out = [where];
  if (o.machines?.length) out.push(pick('machine', 'Computer', nt.machine, [['', o.machine], ...o.machines.map((m) => [m.name, m.connected ? m.name : `${m.name} (not connected)`, !m.connected])]));
  // Another computer's folders are named like this one's, when they are there at all: the command says if not.
  out.push(pick('folder', 'Folder', nt.folder, [['', 'Projects folder'], ...(o.folders ?? []).map((f) => [f, f])]));
  if ((o.harness ?? 'claude') !== 'claude') return `${out.join('')}<span class="help">Tasks in this channel run on ${esc(o.harness)}, which takes its own model and mode.</span>`;
  const models = o.models ?? [];
  if (models.length) out.push(pick('model', 'Model', nt.model, [['', 'Default model'], ...models.filter((m) => m.value !== 'default').map((m) => [m.value, bare(m.name)])]));
  else if (nt.loading) out.push('<span class="help" role="status">Asking Claude Code which models it has…</span>');
  const levels = effortsOf(models.find((m) => m.value === nt.model));
  if (o.effort && !away(nt) && levels.length) out.push(pick('effort', 'Effort', nt.effort, [['', 'Default effort'], ...levels.filter((e) => EFFORTS[e]).map((e) => [e, effortName(e)])]));
  out.push(pick('mode', 'Permissions', nt.mode, [['', `Default (${modeName(o.mode ?? 'auto')})`], ...MODES.map(([v, words]) => [v, words])]));
  return out.join('');
}

// The line under the choices: what went wrong, what was just started, or what the keys do.
export function noteHtml(nt) {
  if (nt.error) return `<span class="err" role="alert">${esc(nt.error)}</span>`;
  if (nt.busy) return '<span class="help" role="status">Starting…</span>';
  if (away(nt) && nt.files) return '<span class="err" role="alert">Files can’t go with a task on another computer yet.</span>';
  const started = nt.started ? `<span class="help" role="status">Started <button type="button" class="lk" data-act="nt-went" data-href="${esc(nt.started.href)}">${esc(nt.started.name)}</button>.${nt.started.note ? ` ${esc(nt.started.note)}` : ''}</span>` : '';
  return `${started}<span class="help">${keys('enter')} starts and opens it · ${keys('mod+enter')} starts and stays here · ${keys('shift+enter')} for a new line</span>`;
}

// The dialog, once: its parts are redrawn in place, so what is typed stays where it is.
export const shellHtml = () => `<div class="scrim" data-act="nt-close"><div class="dlg ntdlg" role="dialog" aria-modal="true" aria-label="New task"><div class="dlg-hd"><span style="flex:1" id="nt-title">New task</span><button type="button" class="ib sm" data-act="nt-close" data-force aria-label="Close" title="${withKeys('Close', 'esc')}">${ic('x', 16)}</button></div>
<div class="dlg-bd"><form class="cmp" data-form="nsay" data-box="nsay"><div id="nsay-pop"></div><div id="nsay-top"></div><div id="nsay-arg"></div><textarea id="nsay" rows="3" aria-label="What the task should do" placeholder="Describe the task: it’s all the task starts with"></textarea><div class="cmp-ft"><button type="button" class="ib" data-act="attach" data-box="nsay" aria-label="Attach files" title="Attach files">${ic('plus', 18)}</button><button type="button" class="ib" id="nsay-sl" data-act="slash" data-box="nsay" aria-label="Skills" title="Skills (/)">${ic('slash', 18)}</button><input type="file" id="nsay-file" data-box="nsay" multiple hidden><span class="vstat" id="nsay-v" hidden><span class="wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><span>Listening</span><span class="vhint"></span></span><span class="sp"></span><button type="button" class="ib" id="nsay-mic" data-act="mic" data-box="nsay" aria-label="Dictate" title="Dictate (hold Space)">${ic('mic', 18)}</button><button type="button" class="ib micpick" id="nsay-pick" data-act="mics" data-box="nsay" aria-label="Choose microphone" title="Choose microphone" aria-haspopup="menu">${ic('down', 14)}</button><button class="send" aria-label="Start task" title="${withKeys('Start task', 'enter')}">${ic('up', 16)}</button></div></form>
<div class="ntopts" id="nt-opts"></div><div class="ntnote" id="nt-note"></div></div></div></div>`;
