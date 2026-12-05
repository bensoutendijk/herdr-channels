// Teams in the page (bin/teams.mjs, docs/teams.md): a lead and its teammates are ordinary tasks, each marked
// `team: { id, role, kind }`, and the channel carries the team's record (`teams`). Here they become one row in the
// task list, a strip of members over an open member's conversation, and the shared work list above its message box.
// Nothing here touches the page: what is drawn comes back as HTML or plain values.
import { ic, st } from './icons.js';
import { esc } from './text.js';

// Every team the list knows, by id, with the channel it is in.
export function teamsOf(channels) {
  const out = new Map();
  for (const c of channels ?? []) for (const team of c.teams ?? []) out.set(team.id, { ...team, channel: c.name });
  return out;
}

// "builder-2" as a person reads it: "Builder 2".
export const roleLabel = (role) => { const s = `${role ?? ''}`.replace(/-/g, ' ').trim(); return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Member'; };
const the = (role) => `the ${`${role ?? 'member'}`.replace(/-/g, ' ')}`;
export const messageTo = (role) => `Message ${the(role)}`;

// A session's name as a member's view shows it: a teammate by its role, anyone else as it is named.
export function displayName(name, team) {
  const s = `${name ?? ''}`.replace(/\s*\[[0-9a-f]{4,}\]\s*$/i, '').trim();
  const m = team?.members?.find((x) => x.name === s);
  return m ? roleLabel(m.role) : s || 'another session';
}

// The tasks of a list with each team folded into one row: the lead's record under the team's name, standing where
// the team stands (needs you when any member does, else working when any is, else as the lead), and opening the
// member that needs you, else the lead. Members get no rows of their own. A member whose team's record is missing
// stays a plain task.
export function teamRows(tasks, teams, { needs = (t) => t.standing === 'needs', working = (t) => t.standing === 'working', refOf = (t) => t.id } = {}) {
  const groups = new Map();
  for (const t of tasks ?? []) {
    if (!t.team || !teams.has(t.team.id)) continue;
    if (!groups.has(t.team.id)) groups.set(t.team.id, []);
    groups.get(t.team.id).push(t);
  }
  const out = [];
  const done = new Set();
  for (const t of tasks ?? []) {
    const members = t.team ? groups.get(t.team.id) : null;
    if (!members) { out.push(t); continue; }
    if (done.has(t.team.id)) continue;
    done.add(t.team.id);
    const team = teams.get(t.team.id);
    const lead = members.find((x) => x.team.role === 'lead') ?? members[0];
    const live = lead.dismissed ? [] : members.filter((x) => !x.dismissed && !x.superseded_by);
    const asking = live.find(needs) ?? null;
    const busy = live.find(working) ?? null;
    out.push({
      ...lead,
      name: team.name,
      standing: asking ? 'needs' : busy ? 'working' : lead.standing,
      unread: lead.unread ?? live.find((x) => x.unread)?.unread ?? null,
      // What its second line says: the member that needs you, else the lead.
      said: asking && asking !== lead ? asking.said ?? lead.said : lead.said,
      doing: lead.doing ?? busy?.doing ?? null,
      teamRow: { team, members, open: refOf(asking ?? lead), lead: refOf(lead), asking: asking && asking !== lead ? asking.team.role : null },
    });
  }
  return out;
}

export const workDone = (team) => (team.work ?? []).filter((i) => i.state === 'done').length;

// The row's own line under its name: who is on the team, and how far the work list is.
export function teamMeta(team) {
  const n = team.members?.length ?? 0;
  const work = team.work ?? [];
  return `${ic('team', 12)}Team of ${n} · ${esc((team.members ?? []).map((m) => m.role.replace(/-/g, ' ')).join(', '))}${work.length ? ` · ${workDone(team)} of ${work.length} done` : ''}`;
}

// The members across the top of an open member's conversation: each a link to its own conversation.
// `rowOf(ref)` is the member's task as the list has it, `ring(t)` its state's mark, `href(ref)` where its tab goes,
// `model(id)` a model's name as people say it.
export function membersHtml(team, current, { rowOf, ring, href, model = (m) => m, words = () => '' }) {
  const tabs = (team.members ?? []).map((m) => {
    const t = m.task ? rowOf(m.task) : null;
    const on = m.role === current;
    const label = `${roleLabel(m.role)}${t ? `, ${words(t)}` : ', not started'}`;
    const inner = `${t ? ring(t) : st.d}<span>${esc(roleLabel(m.role))}</span>${m.model ? `<small>${esc(model(m.model))}</small>` : ''}`;
    // A member with no session to open is said so, not offered as a link that goes nowhere.
    return t
      ? `<a class="mb${on ? ' on' : ''}" role="tab" aria-selected="${on}" aria-label="${esc(label)}" href="${esc(href(m.task))}" data-nav>${inner}</a>`
      : `<span class="mb off" role="tab" aria-selected="false" aria-disabled="true" aria-label="${esc(label)}" title="This member has no session yet">${inner}</span>`;
  }).join('');
  return `<div class="mem" role="tablist" aria-label="Team members">${tabs}</div>`;
}

// The shared work list, above the message box of every member's view. `open` is whether it is unfolded.
export function workListHtml(team, { open = true, key = `${team.id}:todos` } = {}) {
  const work = team.work ?? [];
  if (!work.length) return `<div class="work"><div class="work-row" style="cursor:default">${ic('list', 15)}<span class="n">Work list</span><span class="d">The lead hasn’t written the work list yet.</span></div></div>`;
  const now = work.find((i) => i.state === 'doing');
  const head = `<button type="button" class="work-row" data-act="work-toggle" data-key="${esc(key)}" aria-expanded="${open}">${ic('list', 15)}<span class="n">Work list</span><span class="d">${workDone(team)} of ${work.length} done${now ? ` · ${esc(now.text)}` : ''}</span>${ic(open ? 'down' : 'right', 13)}</button>`;
  if (!open) return `<div class="work">${head}</div>`;
  const row = (i) => {
    const cls = i.state === 'done' ? 'done' : i.blocked ? 'blk' : i.state === 'doing' ? 'now' : '';
    const who = i.blocked ? `waits on ${i.waits.join(', ')}${i.owner ? ` · ${roleLabel(i.owner)}` : ''}` : i.owner ? roleLabel(i.owner) : 'open';
    return `<div class="todo wi ${cls}"><span class="bx">${i.state === 'done' ? ic('check', 9) : ''}</span><span class="tx"><span class="wn">${i.n}.</span> ${esc(i.text)}</span><span class="ow">${esc(who)}</span></div>`;
  };
  return `<div class="work">${head}<div class="work-open todos">${work.map(row).join('')}</div></div>`;
}

// A message between sessions, in place in the conversation (`it` is a thread item of kind 'peer').
// `body(text)` draws its words; `team` shortens a teammate's name to its role.
export function peerHtml(it, { team = null, body = (s) => `<p>${esc(s)}</p>`, attrs = '' } = {}) {
  if (it.idle) return `<div class="notice" ${attrs}>${ic('team', 13)}<span><b>${esc(displayName(it.from, team))}</b> is idle</span></div>`;
  const who = it.out ? `To <b>${esc(displayName(it.to, team))}</b>` : `<b>${esc(displayName(it.from, team))}</b>`;
  const failed = it.out && it.failed ? `<span class="cap warn-tx">Not delivered${typeof it.failed === 'string' ? `: ${esc(it.failed)}` : ''}</span>` : '';
  return `<div class="msg peer${it.out ? ' out' : ''}" ${attrs} data-kind="peer"><span class="who">${ic('team', 12)}<span>${who}</span></span><div class="bub">${body(it.text)}</div>${failed}</div>`;
}
