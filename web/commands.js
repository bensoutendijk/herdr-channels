// Slash commands the page answers itself, as the Claude app does: copying a reply, saving the conversation, listing
// skills and background work, renaming. What they read and draw, without the page: web/app.js holds the state and acts.
import { esc } from './text.js';
import { ic } from './icons.js';
import { withKeys } from './keys.js';

// The command → what the page does for it. None of these reaches the session.
const PAGE_COMMANDS = { btw: 'btw', copy: 'copy', export: 'export', help: 'help', skills: 'skills', rename: 'rename', tasks: 'tasks', bashes: 'tasks', cost: 'usage', stats: 'usage', theme: 'theme' };
// { what, name, args } for words that are one of them, else null. `own` says whether a name is a command or skill of
// the person's own, which is left to run as theirs.
export function pageCommand(text, own = () => false) {
  const m = /^\/([a-z]+)(?:[ \t]+([^\n]*))?$/.exec(`${text ?? ''}`.trim());
  if (!m || !Object.hasOwn(PAGE_COMMANDS, m[1]) || own(m[1])) return null;
  return { what: PAGE_COMMANDS[m[1]], name: m[1], args: (m[2] ?? '').trim() };
}

// How well a command of the / menu answers what is typed after the slash (lower first, -1 not at all): the one named
// just that, then names that start with it, aliases, names that hold it, and what it is for. So /plugin and Enter is
// /plugin, never /plugin-authoring above it.
export function commandRank(c, q) {
  const n = c.name.toLowerCase();
  const aliases = (c.aliases ?? []).map((a) => a.toLowerCase());
  if (n === q) return 0;
  if (aliases.includes(q)) return 1;
  if (n.startsWith(q)) return 2;
  if (aliases.some((a) => a.startsWith(q))) return 3;
  if (n.includes(q)) return 4;
  return q.length > 2 && `${c.about}`.toLowerCase().includes(q) ? 5 : -1;
}

// The reply /copy copies: the latest, or the nth latest. Null when there is no such reply.
export function replyAt(items = [], n = 1) {
  const replies = items.filter((i) => i.t === 'ai');
  return Number.isInteger(n) && n >= 1 ? replies.at(-n)?.text ?? null : null;
}

// A conversation as a Markdown file: what was said, with the work between as one line each.
export function transcriptMarkdown(items = [], title = 'Conversation') {
  const out = [`# ${title}`];
  let who = null;
  const head = (name) => { if (who !== name) out.push(`## ${name}`); who = name; };
  for (const it of items) {
    if (it.t === 'peer' || (it.t === 'relay' && it.via === 'chat')) { head(it.t === 'peer' ? `${it.name || 'Another session'} (another session)` : `The ${it.channel ? `#${it.channel} ` : ''}chat (another session)`); out.push(it.text); }
    else if (it.t === 'me' || it.t === 'relay') { head('You'); out.push(it.cmd ? `/${it.cmd.name} ${it.cmd.args ?? ''}`.trim() : it.text); for (const f of it.files ?? []) out.push(`_Attached: ${f.name}_`); }
    else if (it.t === 'ai') { head('Claude'); out.push(it.text); }
    else if (it.t === 'steps') out.push(`> ${it.line || `${it.steps.length} steps`}`);
    else if (it.t === 'shell') { head('You'); out.push(`\`\`\`\n! ${it.command}${it.out ? `\n${it.out}` : ''}\n\`\`\``); }
    else if (it.t === 'out') out.push(`\`\`\`\n${it.text}\n\`\`\``);
    else if (it.t === 'plan') { head('Claude'); out.push(`Plan:\n\n${it.text}`); }
    else if (it.t === 'asked') { head('Claude'); for (const q of it.questions) out.push(`Asked: ${q.question}`); }
    else if (it.t === 'error') out.push(`> It stopped on an error: ${it.text}`);
    else if (it.t === 'stopped') out.push('> You stopped this');
    else if (it.t === 'info') out.push(`> ${it.text}`);
  }
  return `${out.join('\n\n')}\n`;
}
export const exportName = (title) => `${`${title ?? ''}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'conversation'}.md`;

const dialog = (label, body) => `<div class="scrim" data-act="close-overlay"><div class="dlg" style="width:560px;max-height:80vh" role="dialog" aria-label="${esc(label)}"><div class="dlg-hd"><span style="flex:1">${esc(label)}</span><button type="button" class="ib sm" data-act="close-overlay" data-force aria-label="Close" title="${withKeys('Close', 'esc')}">${ic('x', 16)}</button></div><div class="dlg-bd cmds-bd">${body}</div></div></div>`;

// /help and /skills: what the session has, each one a click from the message box.
export function commandsDialog({ box, only, commands = [], loading = false, keys = [] }) {
  const row = (c) => `<button type="button" class="cmds-row" data-act="cmds-pick" data-box="${box}" data-name="${esc(c.name)}"><span class="mono">/${esc(c.name)}</span><span class="d">${esc(c.about)}</span>${c.from ? `<span class="tag">${esc(c.from)}</span>` : ''}</button>`;
  const group = (name, list) => (list.length ? `<div class="cmds-h">${name}</div>${list.map(row).join('')}` : '');
  const own = commands.filter((c) => c.own);
  const none = loading ? 'Asking Claude Code…' : only === 'skills' ? 'No skills or commands of your own here. Claude Code’s own are in the / menu.' : 'Claude Code didn’t list its commands here.';
  if (only === 'skills') return dialog('Skills', own.length ? group('Yours and your plugins’', own) : `<span class="help">${none}</span>`);
  const how = `<div class="cmds-h">In the message box</div>${keys.map(([what, key]) => `<div class="cmds-key"><span>${esc(what)}</span><kbd>${esc(key)}</kbd></div>`).join('')}`;
  return dialog('Help', `${how}${commands.length ? `${group('Skills', own)}${group('Commands', commands.filter((c) => !c.own))}` : `<span class="help">${none}</span>`}<a class="lk" href="https://code.claude.com/docs/en/overview" target="_blank" rel="noopener noreferrer">Claude Code’s documentation</a>`);
}

const KIND = { agent: 'Helper', command: 'Command', workflow: 'Workflow' };
const STATE = { running: 'Running', done: 'Finished', failed: 'Failed', stopped: 'Stopped' };
// /tasks and /bashes: the session's background work, running first, then what has ended, newest first.
export function jobsDialog({ sid, jobs = [], running = new Set(), stoppable = false, age = () => '' }) {
  const live = jobs.filter((j) => running.has(j.id));
  const done = jobs.filter((j) => !running.has(j.id)).reverse();
  const row = (j, on) => `<div class="cmds-job"><span class="tag">${KIND[j.kind] ?? 'Job'}</span><span class="n" title="${esc(j.command ?? j.name)}">${esc(j.name)}</span><span class="d">${on ? 'Running' : STATE[j.state === 'running' ? 'stopped' : j.state] ?? 'Ended'} · ${esc(age(j.at))}</span>${on && stoppable && !j.fg ? `<button type="button" class="lk" data-act="job-stop" data-sid="${esc(sid)}" data-job="${esc(j.id)}">Stop</button>` : ''}</div>`;
  const body = jobs.length ? `${live.length ? `<div class="cmds-h">Running</div>${live.map((j) => row(j, true)).join('')}` : ''}${done.length ? `<div class="cmds-h">Ended</div>${done.map((j) => row(j, false)).join('')}` : ''}` : '<span class="help">No background work yet.</span>';
  return dialog('Background work', `${body}<span class="help">The channel’s own tasks are in the tasks panel.</span>`);
}
