// What in the channels' list is news worth a push message (bin/web-push.mjs): a chat's reply finished, something
// asks for the person, a routine ran or couldn't, a task finished or failed. Each says the channel, the task or
// routine, and what happened: nothing of the conversation. A channel's own notification rules hold here as they do
// for its chat (bin/gate.mjs): in quiet hours, or with "only when blocked or failed", only questions and failures.
import { inQuiet, readNotify } from './gate.mjs';

export const CATEGORIES = ['replies', 'asks', 'routines', 'code'];

const BAD_RUN = new Set(['failed', 'failing', 'unreported', 'undelivered', 'missed', 'overdue']);
const GOOD_RUN = new Set(['ok', 'late']);

const refOf = (t) => t.id ?? `${t.machine}/${t.session_id}`;
const chatUrl = (c) => (c.everything ? '/everything' : `/c/${encodeURIComponent(c.name)}`);
const nameOf = (c) => (c.everything ? 'Everything' : `#${c.name}`);

// Where everything stands in a list: what the next one is compared with.
function standing(data, was) {
  const chats = new Map();
  const tasks = new Map();
  const routines = new Map();
  for (const c of data?.channels ?? []) {
    if (c.archived_at) continue;
    const sid = c.chat?.session_id;
    if (sid) {
      const h = data.hosted?.[sid];
      // A host that isn't answering says nothing: what was last known stands.
      const working = h && !h.down ? Boolean(h.working) : was?.chats.get(sid)?.working ?? false;
      chats.set(sid, { c, working, failed: Boolean(h && (h.failed || h.error)), ask: data.chat_prompts?.[sid]?.id ?? null });
    }
    for (const t of c.tasks ?? []) {
      if (t.dismissed || t.superseded_by) continue;
      const prompt = data.chat_prompts?.[t.session_id]?.id ?? null;
      const asking = Boolean(prompt) || t.standing === 'needs';
      // The last question's id is kept while the task still asks, so an answered one isn't told twice.
      tasks.set(refOf(t), { c, t, asking, prompt: prompt ?? (asking ? was?.tasks.get(refOf(t))?.prompt ?? null : null), said: t.said?.at ?? null });
    }
    for (const r of c.routines ?? []) {
      const s = r.status ?? {};
      routines.set(`${c.name}/${r.name}`, { c, r, state: s.state, mark: `${s.state}|${s.at ?? ''}|${s.streak ?? ''}` });
    }
  }
  return { chats, tasks, routines };
}

function news(was, is, now) {
  const out = [];
  const add = (c, category, { failed = false, ...e }) => {
    const rules = readNotify(c.notify ?? '');
    if (category !== 'asks' && !failed && (rules.blockedOnly || inQuiet(rules.quiet, now))) return;
    out.push({ category, ...e });
  };
  const ran = new Set(); // channels whose routine just ran: the chat's reply isn't told a second time
  for (const [key, x] of is.routines) {
    const before = was.routines.get(key);
    if (!before || before.state === 'off' || before.mark === x.mark) continue;
    const failed = BAD_RUN.has(x.state);
    if (!failed && !GOOD_RUN.has(x.state)) continue;
    ran.add(x.c.name);
    add(x.c, 'routines', { failed, title: `Routine ${x.r.name} ${failed ? 'didn’t go through' : 'ran'}`, body: nameOf(x.c), tag: `routine:${key}`, url: chatUrl(x.c) });
  }
  for (const [sid, x] of is.chats) {
    const before = was.chats.get(sid);
    const url = chatUrl(x.c);
    if (x.ask) {
      if (x.ask !== before?.ask) add(x.c, 'asks', { title: `${nameOf(x.c)} needs you`, body: 'The chat is waiting for your answer.', tag: `ask:${sid}`, url });
    } else if (before?.working && !x.working && (x.failed || !ran.has(x.c.name))) {
      add(x.c, 'replies', { failed: x.failed, title: `${nameOf(x.c)} ${x.failed ? 'stopped on an error' : 'replied'}`, body: x.failed ? 'The chat’s turn failed.' : 'The chat finished.', tag: `done:${sid}`, url });
    }
  }
  for (const [ref, x] of is.tasks) {
    const before = was.tasks.get(ref);
    const name = x.t.name || 'A task';
    const url = `${chatUrl(x.c)}?pane=tasks&task=${encodeURIComponent(ref)}`;
    if (x.asking) {
      if (!before?.asking || (x.prompt && before.prompt && x.prompt !== before.prompt)) add(x.c, 'asks', { title: `${name} needs you`, body: `${nameOf(x.c)} · it is waiting for your answer.`, tag: `ask:${ref}`, url });
      continue;
    }
    // Only a task seen before: one that appears already finished is old news.
    if (!before || !x.said || x.said === before.said || !['done', 'failed'].includes(x.t.said.kind)) continue;
    const failed = x.t.said.kind === 'failed';
    add(x.c, 'code', { failed, title: `${name} ${failed ? 'failed' : 'finished'}`, body: nameOf(x.c), tag: `task:${ref}`, url });
  }
  return out;
}

// Takes each list as it is read and answers what is new in it. The first one is only where things stand.
export function createWatch() {
  let was = null;
  return (data, now = new Date()) => {
    const is = standing(data, was);
    const out = was ? news(was, is, now) : [];
    was = is;
    return out;
  };
}
