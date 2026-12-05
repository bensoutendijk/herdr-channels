// /status and /usage as the Claude app shows them: what the session runs with, and what it has used, each with the
// whole of it as text to copy. Plain functions with no DOM; web/app.js asks the server and holds the dialog.
import { ic } from './icons.js';
import { esc, modelName, took } from './text.js';

const num = (n) => (Number.isFinite(n) ? n : 0);
export const tokens = (n) => (num(n) >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : num(n) >= 1000 ? `${(n / 1000).toFixed(1)}K` : `${num(n)}`);
export const cost = (usd) => (num(usd) > 0 && usd < 0.01 ? '<$0.01' : `$${num(usd).toFixed(2)}`);

// "3 connected (a, b, c) · 1 connecting (d)".
export function serversLine(servers = []) {
  const names = (list) => { const n = list.map((s) => s.name.replace(/^claude\.ai /, '')); return n.length > 5 ? `${n.slice(0, 5).join(', ')}, +${n.length - 5} more` : n.join(', '); };
  const part = (state, words) => { const list = servers.filter((s) => s.state === state); return list.length ? `${list.length} ${words} (${names(list)})` : ''; };
  return [part('connected', 'connected'), part('pending', 'connecting'), part('sign-in', 'need sign-in'), part('failed', 'failed'), part('off', 'off')].filter(Boolean).join(' · ') || 'None';
}

// The sections of /status: [{ title, rows: [[label, value, copyable?]] }]. `mcp` is { loading } | { servers } | { error }.
export function statusSections(d, mcp = { loading: true }, where = 'this computer') {
  const a = d.account;
  const signed = !a ? 'Claude Code didn’t say' : !a.signedIn ? 'No: run claude on that computer and sign in' : [a.email ?? 'Yes', a.how].filter(Boolean).join(' · ');
  const rows = (list) => list.filter(([, v]) => v);
  return [
    { title: 'Conversation', rows: rows([
      ['Claude Code', d.version ?? 'not found'],
      ['Model', [d.model ?? 'not said yet', d.effort ? d.effort[0].toUpperCase() + d.effort.slice(1) : ''].filter(Boolean).join(' · ')],
      ['Permissions', d.mode],
      ['Started', d.started ? new Date(d.started).toLocaleString() : ''],
      ['Conversation ID', d.session_id, true],
    ]) },
    { title: 'Environment', rows: rows([
      ['Folder', d.cwd],
      ['MCP servers', mcp.loading ? 'Asking Claude Code…' : mcp.error ? mcp.error : serversLine(mcp.servers)],
      ['Runs', d.hosted ? `On ${where}, with no terminal` : d.session_id ? 'In a terminal' : 'Not started yet: your first message starts it'],
    ]) },
    { title: 'Account', rows: rows([['Signed in as', signed], ['Organization', a?.signedIn ? a.org : '']]) },
  ];
}
export const statusText = (sections) => sections.map((s) => `${s.title}\n${s.rows.map(([k, v]) => `${k}: ${v}`).join('\n')}`).join('\n\n');

export function statusHtml(sections) {
  const row = ([k, v, copy]) => `<span class="help">${esc(k)}</span><span class="inf-v${copy ? ' mono' : ''}">${esc(v)}${copy ? `<button type="button" class="ib sm" data-act="inf-copy" data-text="${esc(v)}" aria-label="Copy ${esc(k.toLowerCase().replace(/\bid$/, 'ID'))}" title="Copy">${ic('copy', 16)}</button>` : ''}</span>`;
  return `<div class="inf-bar"><button type="button" class="lk" data-act="inf-copy" data-text="${esc(statusText(sections))}">Copy status</button></div>${sections.map((s) => `<div class="inf-sec"><b>${s.title}</b><div class="cc-kv">${s.rows.map(row).join('')}</div></div>`).join('')}`;
}

// What the session has used, from the host's `usage` answer (the Agent SDK's session block), or null.
export function sessionUse(session) {
  if (!session) return null;
  const models = Object.entries(session.model_usage ?? {}).map(([id, u]) => ({
    name: modelName(u.canonicalModel ?? id) || id,
    input: num(u.inputTokens), output: num(u.outputTokens), read: num(u.cacheReadInputTokens), write: num(u.cacheCreationInputTokens), cost: num(u.costUSD),
  })).sort((a, b) => b.cost - a.cost || b.output - a.output);
  const sum = (k) => models.reduce((a, m) => a + m[k], 0);
  const total = sum('cost');
  const all = sum('input') + sum('read') + sum('write');
  return {
    cost: num(session.total_cost_usd), api: num(session.total_api_duration_ms), active: num(session.total_duration_ms),
    added: num(session.total_lines_added), removed: num(session.total_lines_removed),
    hit: all ? Math.round((sum('read') / all) * 100) : null,
    models: models.map((m) => ({ ...m, share: total ? Math.round((m.cost / total) * 100) : null })),
  };
}

const lasted = (ms) => (ms >= 1000 ? took(ms) : '0s');
const KINDS = [['Input', 'input'], ['Output', 'output'], ['Cache read', 'read'], ['Cache write', 'write']];

export function usageText({ limits = [], session = null }) {
  const use = sessionUse(session);
  const out = limits.map((l) => `${l.label}: ${l.percent}%${l.resets ? `, resets ${new Date(l.resets).toLocaleString()}` : ''}`);
  if (use) {
    out.push('', 'This conversation', `Cost: ${cost(use.cost)}`, `API time: ${lasted(use.api)}`, `Active: ${lasted(use.active)}`, `Lines: +${use.added} −${use.removed}`, ...(use.hit == null ? [] : [`Cache hit: ${use.hit}%`]));
    for (const m of use.models) out.push('', m.name, ...KINDS.map(([label, k]) => `${label}: ${m[k]}`), `Cost: ${cost(m.cost)}`);
  }
  return out.join('\n').trim();
}

// The session's own figures, under the plan's limits.
export function sessionHtml({ session = null, why = null, loading = false }) {
  if (loading) return '<div class="inf-sec"><b>This conversation</b><span class="help">Asking Claude Code…</span></div>';
  const use = sessionUse(session);
  if (!use) return `<div class="inf-sec"><b>This conversation</b><span class="help">${esc(why ?? 'Nothing used yet.')}</span></div>`;
  const cell = (k, v) => `<span><i>${k}</i> ${v}</span>`;
  const figures = [cell('Cost', cost(use.cost)), cell('API', lasted(use.api)), cell('Active', lasted(use.active)), cell('Lines', `<span class="pm"><span class="add">+${use.added}</span> <span class="del">−${use.removed}</span></span>`), ...use.models.filter((m) => m.share != null).slice(0, 3).map((m) => cell(esc(m.name), `${m.share}%`)), ...(use.hit == null ? [] : [cell('Cache hit', `${use.hit}%`)])];
  const table = use.models.length ? `<div class="inf-sec"><b>Breakdown</b><table class="inf-tbl"><thead><tr><th></th>${use.models.map((m) => `<th>${esc(m.name)}</th>`).join('')}</tr></thead><tbody>${KINDS.map(([label, k]) => `<tr><td>${label}</td>${use.models.map((m) => `<td title="${m[k]}">${tokens(m[k])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '';
  return `<div class="inf-sec"><b>This conversation</b><div class="inf-grid">${figures.join('')}</div></div>${table}`;
}
export const copyReport = (data) => `<div class="inf-bar"><button type="button" class="lk" data-act="inf-copy" data-text="${esc(usageText(data))}">Copy report</button></div>`;
