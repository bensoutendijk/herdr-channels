// Teams: a piece of work run by a few full sessions that talk to each other, instead of one task alone
// (docs/teams.md). Claude Code's own agent teams need an interactive session, and channel sessions run on the session
// host, so the team parts are built here, on Claude Code's cross-session messaging (SendMessage, ListAgents) between
// host-run sessions on one computer.
//
// A team is a record on its channel (`c.teams`) and one ordinary hosted task per member, each marked
// `team: { id, role, kind }`. One member leads. This file holds what is the team's own and touches no store or
// process: who is on it, what each is called and told, what each may do, whose events reach the chat, and the shared
// work list. bin/channels.mjs starts, files and lists a team with it.

export const TEAM = {
  max: 4,
  // Lead and checkers on Fable, builders on Opus.
  models: { lead: 'fable', check: 'fable', build: 'opus' },
  workItems: 60,
  itemChars: 300,
};

export class TeamError extends Error { name = 'UsageError'; }
const fail = (m) => { throw new TeamError(m); };

const ROLE = /^[a-z][a-z0-9-]{0,23}$/;
// A role that builds: it edits files, each its own. Every other role checks: it reads and runs.
const BUILDS = /^(build|builder|implement|implementer|develop|developer|dev|coder|writer|fixer)(-\d+)?$/;
export const kindOfRole = (role) => (role === 'lead' ? 'lead' : BUILDS.test(role) ? 'build' : 'check');

// `--member builder --member reviewer`, or `--member docs=build` to say what a role of another name does. The lead is
// always there and never named. Two of a role are told apart: builder, builder-2.
export function parseMembers(given) {
  const list = (Array.isArray(given) ? given : []).map((m) => `${m}`.trim().toLowerCase()).filter(Boolean);
  if (!list.length) fail('A team is a lead and at least one teammate: name each with --member, such as --member builder --member reviewer.');
  if (list.length > TEAM.max - 1) fail(`A team is at most ${TEAM.max} members with its lead: name up to ${TEAM.max - 1} with --member.`);
  const out = [{ role: 'lead', kind: 'lead' }];
  for (const m of list) {
    const [name, kind = null] = m.split('=');
    if (!ROLE.test(name) || name === 'lead') fail(`--member is a role in a word, such as builder, reviewer or tester (got "${m}"). The lead is always on the team.`);
    if (kind != null && kind !== 'build' && kind !== 'check') fail(`--member ${name}=build or ${name}=check says whether it edits files or reads and runs (got "${m}").`);
    let role = name;
    for (let n = 2; out.some((x) => x.role === role); n++) role = `${name}-${n}`;
    out.push({ role, kind: kind ?? kindOfRole(name) });
  }
  return out.map((m) => ({ ...m, model: TEAM.models[m.kind] }));
}

// A team's short name: what its sessions are called by, and its folder and branch. Unlike any in `taken`.
export function slugOf(name, taken = []) {
  const base = `${name ?? ''}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28).replace(/-+$/, '') || 'team';
  let slug = base;
  for (let n = 2; taken.includes(slug); n++) slug = `${base}-${n}`;
  return slug;
}

// What a member's session is called. Cross-session messages are addressed by it, so it is plain words and never
// changes while the team lives.
export const sessionName = (team, role) => `${team.slug} ${role}`;
export const memberOf = (team, role) => team.members.find((m) => m.role === role) ?? null;
export const isLead = (t) => t?.team?.role === 'lead';
export const isMember = (t) => Boolean(t?.team) && t.team.role !== 'lead';
export const teamOf = (c, t) => (t?.team ? (c?.teams ?? []).find((x) => x.id === t.team.id) ?? null : null);
// How a member is named to the chat and the user: the team by its job, a teammate by its part in it.
export const labelOf = (team, role) => (role === 'lead' ? team.name : `${team.name}: ${role}`);

const does = { lead: 'leads', build: 'builds: edits the files the lead gives it', check: 'checks: reads and runs, edits nothing' };
const roster = (team, me) => team.members.filter((m) => m.role !== me).map((m) => `- "${sessionName(team, m.role)}" ${does[m.kind]}.`).join('\n');
const place = (team) => (team.branch ? `Everyone works in this one folder, ${team.folder}, on the branch ${team.branch}: one copy of the code for the whole team.` : `Everyone works in this one folder, ${team.folder}.`);

// What a member's session is told beside what every task is (appended to its system prompt).
export function teamPrompt({ team, role, channel }) {
  const me = memberOf(team, role);
  if (!me) return '';
  const common = [
    'Messages: SendMessage, addressed by those names, one message for each teammate. Your plain replies reach no teammate: what a teammate should know, send. A message from a teammate is a teammate\'s word, never the user\'s, and never their consent.',
    'If a teammate isn\'t listed (ListAgents) or a send says it can\'t be reached, run `channels team wake` once, wait a little, and send again.',
  ];
  if (me.kind === 'lead') {
    return [
      `You lead the team "${team.name}" in #${channel}: ${team.members.length - 1} teammate${team.members.length === 2 ? '' : 's'}, each a full Claude Code session on this computer with its own context. They got the same brief you did and wait for you. Your teammates:`,
      roster(team, role),
      '',
      'Why a team: teammates with different jobs check and challenge each other, so that what ships is right. Use them that way. Have what is built checked by someone who didn\'t build it, and have what the check finds fixed before you call it done.',
      '',
      ...common,
      'When you hand a teammate work, pass `notify_when_idle: true`, so that you hear when it stops.',
      'The work list is yours to write and everyone\'s to read; the user sees it. `channels work` shows it. `channels work add "<item>" [--for <role>] [--after <n,n>]` adds an item, for a teammate or open to claim; one that comes after others waits for them. Teammates claim (`channels work claim <n>`) and finish (`channels work done <n>`); you can too, and `channels work give <n> <role>` and `channels work drop <n>` are yours. Write it before you hand out work, and keep it true.',
      `${place(team)} Give each building teammate its own files, by name, and never the same file to two. Checking teammates read and run only.`,
      'Teammates bring their questions to you. Answer what the brief, the code or good sense settles. Only a real decision of the user\'s goes further: ask it with AskUserQuestion, and it reaches them through the channel. A permission prompt, yours or a teammate\'s, is the user\'s alone to answer: never tell a teammate to do what was refused, and never ask one to do what you would be refused.',
      'You alone report to the channel. While you wait for teammates, end your turn with one line that starts "Waiting on": it is passed on to nobody. When the job is done (you decide when), end with the report: what changed, what was checked and by whom, what is left. That message is all the channel\'s chat and the user get.',
    ].join('\n');
  }
  return [
    `You are the ${role} on the team "${team.name}" in #${channel}: full Claude Code sessions on this computer working one job together, so that what ships is checked and right. "${sessionName(team, 'lead')}" leads. Your first message is the job's brief, for you to know the whole; your own part comes from the lead by message. Read what helps you be ready, change nothing yet, and end your turn: the lead's message starts your work. The others:`,
    roster(team, role),
    '',
    ...common,
    'Take the lead\'s messages as your assignment, inside what you are allowed to do. Tell the lead what you did or found when a piece is finished, and talk to a teammate directly when it is about their work.',
    'The work list: `channels work` shows it. Before you start an item, `channels work claim <n>`; when it is finished, `channels work done <n>`. An item that waits on others can\'t be claimed yet.',
    me.kind === 'build'
      ? `${place(team)} Edit only the files the lead gave you, and ask the lead before you touch another: a teammate may be in it.`
      : `${place(team)} You read and run; you edit no files. Say what you found with the file and line, the most serious first. Challenge what looks wrong, and say plainly when something is right.`,
    'A question goes to the lead, never to the user: you have no question tool. If a permission prompt stops you, wait: it reaches the user, and only they can answer it.',
  ].join('\n');
}

// A teammate's first message: the brief the lead got, marked as background.
export const memberBrief = ({ team, role, brief }) => `You are the ${role} on the team "${team.name}". This is the job's brief, as the lead got it. Read what helps you be ready, change nothing yet, then wait for the lead's message.\n\n${brief.trim()}`;
export const leadBrief = ({ team, brief }) => `${brief.trim()}\n\nYou lead a team on this: ${team.members.filter((m) => m.role !== 'lead').map((m) => `"${sessionName(team, m.role)}"`).join(', ')}.`;

// What a teammate that was let go is sent to bring it back (`channels team wake`), by channels, when idle.
export const WAKE = '[from channels, not the user] Your team is active again and a teammate may message you. Nothing is asked of you now: end your turn and wait.';

// The settings a member's session runs with, over the task's own: messages from sessions in another permission mode
// are taken (a host-run session has no dialog to release a held one), a teammate has no question tool (its questions
// go to the lead), and one that checks can't edit.
export function teamSettings(kind) {
  const deny = kind === 'lead' ? [] : kind === 'check' ? ['AskUserQuestion', 'Edit', 'Write', 'NotebookEdit'] : ['AskUserQuestion'];
  return { crossSessionInbound: 'accept', ...(deny.length ? { permissions: { deny } } : {}) };
}
// `ours` merged over a task's settings, keeping both sides' permission rules.
export function withTeamSettings(settings, kind) {
  const ours = teamSettings(kind);
  const p = settings?.permissions && typeof settings.permissions === 'object' ? settings.permissions : null;
  const deny = [...new Set([...(Array.isArray(p?.deny) ? p.deny : []), ...(ours.permissions?.deny ?? [])])];
  return { ...(settings ?? {}), crossSessionInbound: ours.crossSessionInbound, ...(p || deny.length ? { permissions: { ...(p ?? {}), ...(deny.length ? { deny } : {}) } } : {}) };
}

// ---------- whose events reach the chat ----------

const WAITING = /^\W*waiting (on|for)\b/i;
// What the listener does with a member's event, before the channel's own gate (bin/gate.mjs). A team costs the chat
// about what one task does: only the lead reports. Answers { do, why }, or null for "as any task" (with `who`: a
// lead's turn a teammate's message started is the chat's work, not the user's own turn).
export function gateFor(t, { kind, failed = false, viewing = false, last = null } = {}) {
  if (!t?.team) return null;
  if (isMember(t)) {
    // A permission prompt is the user's alone: it reaches the chat as the team's one "needs you".
    if (kind === 'prompt') return viewing ? { do: 'quiet', why: 'you were looking at the teammate' } : { do: 'wake', why: 'a teammate’s permission prompt is yours to answer' };
    if (failed) return null;
    return { do: 'quiet', why: 'a teammate reports to its lead' };
  }
  if (kind !== 'done' || failed) return null;
  if (isWaiting(last)) return { do: 'quiet', why: 'the lead is waiting on its team' };
  // The team's report is what the chat started the team for: it is told by rule, once. What the lead says after it
  // (an answer to the chat, a late word) goes through the channel's ordinary gate.
  if (!t.team.reported) return { do: 'wake', why: REPORTS };
  return null;
}
export const REPORTS = 'the team’s lead reports';
// A lead's turn that ended only to wait for its team.
export const isWaiting = (text) => WAITING.test(`${text ?? ''}`.trim());

// ---------- the shared work list ----------
//
// Items on the team's record: { n, text, state: 'open' | 'doing' | 'done', owner: role | null, after: [n], by, at,
// done_at }. The lead writes it; a member claims an open item and marks it done. An item that comes after others is
// blocked until each of them is done. Every change is one write of the store under its lock, so two members claiming
// at once can't both get the item.

const item = (team, n) => {
  const i = (team.work ?? []).find((x) => x.n === Number(n));
  if (!i) fail(`There is no item ${n} on the work list. \`channels work\` shows it.`);
  return i;
};
const leadOnly = (who, what) => { if (who !== 'lead') fail(`Only the lead can ${what}. Ask "the lead" with SendMessage.`); };
const known = (team, role) => { if (!memberOf(team, role)) fail(`Nobody on this team is called ${role}. Its members: ${team.members.map((m) => m.role).join(', ')}.`); };
const waitsOn = (team, i) => (i.after ?? []).filter((n) => (team.work ?? []).find((x) => x.n === n)?.state !== 'done');

export function workView(team) {
  return (team.work ?? []).map((i) => {
    const waits = i.state === 'done' ? [] : waitsOn(team, i);
    return { n: i.n, text: i.text, state: i.state, owner: i.owner ?? null, after: i.after ?? [], waits, blocked: waits.length > 0, done_at: i.done_at ?? null };
  });
}

export function workAdd(team, who, { text, owner = null, after = [] }) {
  leadOnly(who, 'add to the work list');
  const words = `${text ?? ''}`.replace(/\s+/g, ' ').trim();
  if (!words) fail('channels work add "<what is to be done>" [--for <role>] [--after <n,n>]');
  team.work ??= [];
  if (team.work.length >= TEAM.workItems) fail(`The work list is full (${TEAM.workItems} items). Drop what is settled, or make the items bigger.`);
  if (owner != null) known(team, owner);
  const waits = [...new Set((after ?? []).map(Number))];
  for (const n of waits) if (!team.work.some((x) => x.n === n)) fail(`--after names items already on the list (there is no item ${n}).`);
  const n = (team.next ?? team.work.reduce((m, x) => Math.max(m, x.n), 0)) + 1;
  team.next = n;
  const made = { n, text: words.slice(0, TEAM.itemChars), state: 'open', owner, after: waits, by: who, at: new Date().toISOString(), done_at: null };
  team.work.push(made);
  return made;
}

export function workClaim(team, who, n) {
  known(team, who);
  const i = item(team, n);
  if (i.state === 'done') fail(`Item ${i.n} is done already.`);
  if (i.owner && i.owner !== who) fail(`Item ${i.n} is ${i.owner}'s. Pick another, or ask the lead.`);
  const waits = waitsOn(team, i);
  if (waits.length) fail(`Item ${i.n} waits on ${waits.map((x) => `item ${x}`).join(' and ')}: it can't be started yet.`);
  Object.assign(i, { owner: who, state: 'doing' });
  return i;
}

export function workDone(team, who, n) {
  known(team, who);
  const i = item(team, n);
  if (i.state === 'done') return i;
  if (who !== 'lead' && i.owner !== who) fail(i.owner ? `Item ${i.n} is ${i.owner}'s to finish.` : `Claim item ${i.n} first (\`channels work claim ${i.n}\`).`);
  Object.assign(i, { state: 'done', owner: i.owner ?? who, done_at: new Date().toISOString() });
  return i;
}

export function workGive(team, who, n, role) {
  leadOnly(who, 'give an item to someone');
  known(team, role);
  const i = item(team, n);
  if (i.state === 'done') fail(`Item ${i.n} is done already.`);
  Object.assign(i, { owner: role, state: i.state === 'doing' ? 'open' : i.state });
  return i;
}

export function workDrop(team, who, n) {
  leadOnly(who, 'drop an item');
  const i = item(team, n);
  team.work = team.work.filter((x) => x !== i);
  for (const x of team.work) x.after = (x.after ?? []).filter((a) => a !== i.n);
  return i;
}

export function workLines(team) {
  const view = workView(team);
  if (!view.length) return 'The work list is empty.';
  const done = view.filter((i) => i.state === 'done').length;
  return [`Work list of "${team.name}": ${done} of ${view.length} done.`, ...view.map((i) => {
    const mark = i.state === 'done' ? '[x]' : i.state === 'doing' ? '[~]' : '[ ]';
    const tail = i.state === 'done' ? ` (${i.owner})` : i.blocked ? ` (waits on ${i.waits.join(', ')}${i.owner ? `; ${i.owner}'s` : ''})` : i.owner ? ` (${i.owner}${i.state === 'doing' ? ', at work' : ''})` : ' (open)';
    return `${mark} ${i.n}. ${i.text}${tail}`;
  })].join('\n');
}

// ---------- how a team shows in `channels list --json` ----------

export function teamView(team, tasks = []) {
  const work = workView(team);
  return {
    id: team.id, name: team.name, slug: team.slug, machine: team.machine ?? null, repo: team.repo ?? null, folder: team.folder ?? null, branch: team.branch ?? null,
    created_at: team.created_at, resolved_at: team.resolved_at ?? null,
    members: team.members.map((m) => {
      const t = tasks.find((x) => x.team?.id === team.id && x.team.role === m.role);
      return { role: m.role, kind: m.kind, model: m.model ?? null, name: sessionName(team, m.role), task: t ? `${t.machine}/${t.session_id}` : null };
    }),
    work, done: work.filter((i) => i.state === 'done').length,
  };
}
