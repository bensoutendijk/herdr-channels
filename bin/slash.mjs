// Slash commands for the web app (bin/web.mjs): what a session can run, and running one where the page has no
// terminal to show.
//
// The list is Claude Code's own. A headless `claude -p` started in the session's folder answers the request an SDK
// host opens with (`initialize`) with every command and skill a session there has: the user's, the project's, the
// plugins', and the built-in ones that work without Claude Code's terminal screens, each with its description and
// argument hint; and the models it can switch to. The same process answers `mcp_status` (its MCP servers) and
// `get_usage` (the plan's limits). None of these takes a turn or costs anything.
//
// A command is run by typing it into the session's own terminal, as a person would. Most print a line, or start a
// turn. A few draw a screen of their own when they are given no argument (a picker, a settings page): the page has a
// view of its own for those that matter (WEB below), and the rest need their argument, or have no place here. A
// command this file doesn't know that draws a screen anyway is closed again, and the person is told (`typeSlash`).
import { spawn } from 'node:child_process';

const oneLine = (s, n = 200) => { const t = `${s ?? ''}`.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// "/name the rest" as { name, args }, or null for words that aren't a command: a path ("/tmp/x is full") isn't one.
export function slashOf(text) {
  const m = /^\/([A-Za-z0-9_][\w:.-]*)(?:[ \t]+([\s\S]*))?$/.exec(`${text ?? ''}`.trim());
  return m ? { name: m[1], args: (m[2] ?? '').trim() } : null;
}

// What the page does with one of Claude Code's own commands that isn't simply typed:
//   form   the page's own view opens for it when it is given no argument (with one, it is typed)
//   arg    typed bare it draws a picker in the terminal: here it needs its argument
//   no     nothing to do outside a terminal (what it changes is the terminal's own look, or it opens a browser there)
// A command not named here is typed as it is.
const TERMINAL = 'only does something in a terminal';
export const WEB = {
  model: { form: 'model' },
  mcp: { form: 'mcp' },
  usage: { form: 'usage' },
  btw: { form: 'btw' },
  diff: { form: 'diff' }, plan: { form: 'plan' }, status: { form: 'status' }, permissions: { form: 'permissions' }, 'allowed-tools': { form: 'permissions' }, memory: { form: 'memory' }, hooks: { form: 'hooks' }, plugin: { form: 'plugins' }, 'add-dir': { form: 'permissions' },
  copy: { form: 'copy' }, export: { form: 'export' }, help: { form: 'help' }, skills: { form: 'skills' }, rename: { form: 'rename' }, tasks: { form: 'tasks' }, bashes: { form: 'tasks' }, cost: { form: 'usage' }, stats: { form: 'usage' }, theme: { form: 'theme' },
  effort: { arg: true }, advisor: { arg: true }, autocompact: { arg: true }, config: { arg: true }, fast: { arg: true },
  focus: { no: TERMINAL }, color: { no: TERMINAL }, heapdump: { no: TERMINAL }, 'skill-doctor': { no: TERMINAL },
  'usage-credits': { no: 'opens a browser on the computer it runs on' }, 'extra-usage': { no: 'opens a browser on the computer it runs on' },
  ultrareview: { no: 'asks for its go-ahead in a terminal' },
  agents: { no: 'was removed from Claude Code' },
  'workflow-launch-exec': { no: TERMINAL },
};

const OWN_FIRST = new Set(['btw', 'copy', 'export', 'help', 'skills', 'rename', 'tasks', 'bashes', 'cost', 'stats', 'theme']);

// What would swap or end the session under the app is never typed into it, whatever Claude Code says it has: a
// channel's chat is one long conversation, and a task keeps its own. Each name (aliases too) with why.
const CLEAR = '/clear isn’t used in channels: this is one long conversation. Start a task for something separate.';
const SWAP = 'would switch to another conversation, and the app would lose this one. Open channels and tasks from the sidebar.';
const END = 'would end this conversation. Stop interrupts a turn; a task is closed with Resolve.';
const SIGN = 'is done in a terminal on the computer it runs on, never from here.';
const MOVE = 'would move this conversation out of the app.';
export const NEVER = {
  clear: CLEAR, reset: CLEAR, new: CLEAR,
  resume: `/resume ${SWAP}`, continue: `/continue ${SWAP}`, branch: `/branch ${SWAP}`, fork: `/fork ${SWAP}`, rewind: `/rewind ${SWAP}`, checkpoint: `/checkpoint ${SWAP}`, undo: `/undo ${SWAP}`, teleport: `/teleport ${SWAP}`, tp: `/tp ${SWAP}`,
  exit: `/exit ${END}`, quit: `/quit ${END}`, stop: `/stop ${END}`, restart: `/restart ${END}`,
  logout: `/logout ${SIGN}`, login: `/login ${SIGN}`,
  background: `/background ${MOVE}`, bg: `/bg ${MOVE}`, desktop: `/desktop ${MOVE}`, app: `/app ${MOVE}`, cd: `/cd ${MOVE}`, tui: `/tui ${MOVE}`,
};
// Claude Code also quits on these words typed bare.
const BYE = /^(exit|quit|:q!?|:wq!?)$/i;
// Why `text` must not reach a session as it stands, or null. Looked at whatever else the message carries (files, more
// lines), since Claude Code reads a leading "/name" as the command either way.
export function refusal(text) {
  const t = `${text ?? ''}`.trim();
  if (BYE.test(t)) return `“${t}” typed on its own quits Claude Code, so it wasn’t sent. Say it in a few more words if you meant it as a message.`;
  const name = /^\/([\w:-]+)(?=\s|$)/.exec(t)?.[1]?.toLowerCase();
  return name && Object.hasOwn(NEVER, name) ? NEVER[name] : null;
}

// The commands a session has, from the `initialize` answer, as the page lists them:
//   { name, aliases, about, hint, from, own, form?, arg? }
// `own` marks the person's own (their skills and commands: user, project, plugin, synced), listed first; `from` says
// which of those. Commands with no place here (WEB's `no`, and NEVER's) are left out.
export function commandList(answer) {
  const out = [];
  for (const c of answer?.commands ?? []) {
    if (!c || typeof c.name !== 'string' || !/^[A-Za-z0-9][\w:.-]*$/.test(c.name)) continue;
    // A command or skill of the person's own under one of the page's names stays theirs.
    const web = (!c.builtin && OWN_FIRST.has(c.name) ? null : WEB[c.name]) ?? {};
    if (web.no || Object.hasOwn(NEVER, c.name)) continue;
    const end = `${c.descriptionEnding ?? ''}`;
    let about = `${c.menuDescription ?? c.description ?? ''}`;
    if (end && about.endsWith(end)) about = about.slice(0, -end.length);
    const from = end.trim().replace(/^\(|\)$/g, '').replace(/^claude\.ai sync$/, 'synced');
    out.push({ name: c.name, aliases: (Array.isArray(c.aliases) ? c.aliases : []).filter((a) => typeof a === 'string'), about: oneLine(about, 180), hint: oneLine(c.argumentHint, 160), from, own: !c.builtin, ...(web.form ? { form: web.form } : {}), ...(web.arg ? { arg: true } : {}) });
  }
  // The terminal-only screens with a view here are offered too, though a headless Claude Code doesn't list them.
  for (const [name, form, about, hint] of out.length ? SCREENS : []) {
    if (!out.some((c) => c.name === name)) out.push({ name, aliases: [], about, hint, from: '', own: false, form });
  }
  return out;
}
const SCREENS = [
  ['btw', 'btw', 'Ask something aside, without disturbing the turn', '[question]'],
  ['plan', 'plan', 'Switch to plan mode: it looks and plans, and changes nothing', '[task]'],
  ['copy', 'copy', 'Copy Claude’s latest reply, or /copy 2 for the one before', '[N]'],
  ['export', 'export', 'Save the conversation as a Markdown file', ''],
  ['help', 'help', 'What the message box takes, and the commands here', ''],
  ['skills', 'skills', 'Your skills and your plugins’', ''],
  ['rename', 'rename', 'Rename this channel or task', '[name]'],
  ['tasks', 'tasks', 'Background commands, helpers and workflows', ''],
  ['diff', 'diff', 'See every change: in the folder, and the edits made here', ''],
  ['status', 'status', 'Claude Code’s version, the model, folder, permission mode and account', ''],
  ['permissions', 'permissions', 'See and change what it may do without asking', ''],
  ['memory', 'memory', 'Read and edit the instruction files it reads', ''],
  ['hooks', 'hooks', 'The hooks set here', ''],
  ['plugin', 'plugins', 'Installed plugins, on or off', ''],
  ['add-dir', 'permissions', 'Let it work in another folder too', '<folder>'],
  ['theme', 'theme', 'Light, dark, or as the system is, on this device', '[light|dark|system]'],
];

// The models a session can switch to, as the page's picker lists them (the ones Claude Code itself lists first).
export function modelList(answer) {
  return (answer?.models ?? []).filter((m) => m && typeof m.value === 'string' && !m.overflow).map((m) => ({
    value: m.value, name: `${m.displayName ?? m.value}`, about: oneLine(m.description, 80),
    ...(m.resolvedModel ? { id: m.resolvedModel } : {}),
    // The effort levels it takes: none for one that has no effort setting, absent when Claude Code doesn't say.
    ...(m.supportsEffort === false ? { efforts: [] } : Array.isArray(m.supportedEffortLevels) ? { efforts: m.supportedEffortLevels } : {}),
  }));
}

// The MCP servers of a session, as the page lists them: { name, state, tools, where } with state one of connected,
// pending, off, sign-in, failed. `where` is 'claude.ai' for a connector of the account.
export function serverList(answer) {
  const state = { connected: 'connected', pending: 'pending', disabled: 'off', 'needs-auth': 'sign-in', failed: 'failed' };
  return (answer?.mcpServers ?? []).filter((s) => s && typeof s.name === 'string').map((s) => ({ name: s.name, state: state[s.status] ?? 'failed', tools: Array.isArray(s.tools) ? s.tools.length : 0, where: s.scope === 'claudeai' || s.source === 'claudeai' ? 'claude.ai' : `${s.scope ?? ''}`, ...(s.error ? { error: oneLine(s.error, 200) } : {}) }));
}

// The plan's limits, as the page draws them: [{ label, percent, resets }].
export function usageList(answer) {
  const all = answer?.rate_limits;
  // The server's own rows where it sends them, else the named windows.
  const limits = Array.isArray(all?.limits) ? all.limits : [
    ['five_hour', all?.five_hour], ['weekly_all', all?.seven_day],
    ...['opus', 'sonnet'].map((m) => ['weekly_scoped', all?.[`seven_day_${m}`], m[0].toUpperCase() + m.slice(1)]),
    ...(all?.model_scoped ?? []).map((m) => ['weekly_scoped', m, m.display_name]),
  ].map(([kind, w, model]) => ({ kind, percent: w?.utilization, resets_at: w?.resets_at, ...(model ? { scope: { model: { display_name: model } } } : {}) }));
  const label = (l) => (l.kind === 'weekly_all' ? 'This week, all models' : l.kind === 'weekly_scoped' ? `This week, ${l.scope?.model?.display_name ?? 'one model'}` : /five|session/.test(`${l.kind}`) ? 'This 5-hour window' : oneLine(`${l.kind ?? ''}`.replace(/_/g, ' '), 40));
  return limits.filter((l) => l && Number.isFinite(l.percent)).map((l) => ({ label: label(l), percent: Math.max(0, Math.min(100, Math.round(l.percent))), resets: typeof l.resets_at === 'string' ? l.resets_at : null }));
}

// Asks a headless Claude Code, started in `cwd`, the requests in `wants` (initialize, mcp_status, get_usage), and
// answers { <request>: its answer }. MCP servers are only started when their status is asked for; the answer waits
// until each has connected or failed, or `settleMs` has passed.
export function askClaude(bin, cwd, wants, { env = process.env, ms = 25_000, settleMs = 12_000, spawner = spawn } = {}) {
  return new Promise((done, fail) => {
    const mcp = wants.includes('mcp_status');
    let kid;
    try {
      kid = spawner(bin, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', ...(mcp ? [] : ['--strict-mcp-config'])], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch (err) { fail(err); return; }
    const out = {};
    const t0 = Date.now();
    let buf = '';
    let over = false;
    const end = (err) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      try { kid.stdin.end(); } catch { /* gone */ }
      setTimeout(() => { try { kid.kill(); } catch { /* gone */ } }, 500).unref?.();
      if (err) fail(err); else done(out);
    };
    const timer = setTimeout(() => (Object.keys(out).length ? end() : end(new Error('Claude Code didn’t answer.'))), ms);
    const send = (subtype) => { try { kid.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: `${subtype}:${Date.now()}`, request: { subtype } })}\n`); } catch { /* gone */ } };
    kid.on('error', (err) => end(err));
    kid.on('exit', () => (wants.every((w) => out[w]) ? end() : end(new Error('Claude Code didn’t answer.'))));
    kid.stdin.on('error', () => {});
    kid.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let r;
        try { r = JSON.parse(line); } catch { continue; }
        if (r?.type !== 'control_response') continue;
        const want = `${r.response?.request_id ?? ''}`.split(':')[0];
        const answer = r.response?.response;
        if (!wants.includes(want) || r.response?.subtype !== 'success' || !answer) { if (wants.includes(want)) out[want] = out[want] ?? {}; continue; }
        if (want === 'mcp_status' && (answer.connectorsPending || (answer.mcpServers ?? []).some((s) => s.status === 'pending')) && Date.now() - t0 < settleMs) { setTimeout(() => send('mcp_status'), 500); out[want] = undefined; continue; }
        out[want] = answer;
      }
      if (wants.every((w) => out[w])) end();
    });
    for (const w of wants) send(w);
  });
}
