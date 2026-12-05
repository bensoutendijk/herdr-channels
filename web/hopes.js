// Changes shown before the server has made them. A click changes the page's copy of the store's list at once (a task
// resolved, a mark taken off, a mode picked); the list the server sends next is put under these changes until it shows
// them itself, so a list read before the change landed doesn't flicker it back. A change the server refused is taken
// out, and the server's list shows again as it is. Plain functions of the list, so the tests run them in Node.

// How long a change the server took waits for its list to show it before the server's word wins anyway, and how long
// one waits for any answer at all.
export const LATE = 8_000;
export const MAX = 60_000;

export function createHopes({ now = Date.now } = {}) {
  const list = [];
  const drop = (h) => { const i = list.indexOf(h); if (i >= 0) list.splice(i, 1); };
  return {
    // `put(data)` makes the change on a list; `done(data)` says a list from the server already has it.
    add({ put, done = () => false }) { const h = { put, done, at: now(), took: null }; list.push(h); return h; },
    // The server said yes: the change stays until its list shows it, or a while.
    took(h) { h.took = now(); },
    drop,
    // A list from the server, with every change still waited for made on it (in the order they were made).
    apply(data) {
      if (!data) return data;
      const t = now();
      for (const h of [...list]) if (safe(() => h.done(data)) || (h.took && t - h.took > LATE) || t - h.at > MAX) drop(h);
      for (const h of list) safe(() => h.put(data));
      return data;
    },
    get size() { return list.length; },
  };
}
const safe = (f) => { try { return f(); } catch { return false; } };

// The changes the page makes, as `put`s on a list (and `done`s).
const tasksOf = (data) => (data?.channels ?? []).flatMap((c) => c.tasks ?? []);
const taskIn = (data, ref) => tasksOf(data).find((t) => (t.id ?? `${t.machine}/${t.session_id}`) === ref) ?? null;
export const task = (data, ref) => taskIn(data, ref);

// A task resolved (`on`) or reopened.
export const resolving = (ref, on = true) => ({
  put: (d) => { const t = taskIn(d, ref); if (t) { t.dismissed = on; t.dismissed_at = on ? t.dismissed_at ?? new Date().toISOString() : null; } },
  done: (d) => Boolean(taskIn(d, ref)?.dismissed) === on || !taskIn(d, ref),
});
// A task renamed.
export const renaming = (ref, name) => ({
  put: (d) => { const t = taskIn(d, ref); if (t) t.name = name; },
  done: (d) => !taskIn(d, ref) || taskIn(d, ref).name === name,
});
// A task moved to another channel.
export const moving = (ref, to) => ({
  put: (d) => {
    const into = (d.channels ?? []).find((c) => c.name === to);
    const from = (d.channels ?? []).find((c) => (c.tasks ?? []).some((t) => (t.id ?? `${t.machine}/${t.session_id}`) === ref));
    if (!into || !from || from === into) return;
    const t = from.tasks.find((x) => (x.id ?? `${x.machine}/${x.session_id}`) === ref);
    from.tasks = from.tasks.filter((x) => x !== t);
    into.tasks = [...(into.tasks ?? []), t];
  },
  done: (d) => ((d.channels ?? []).find((c) => c.name === to)?.tasks ?? []).some((t) => (t.id ?? `${t.machine}/${t.session_id}`) === ref),
});
// A task's replies seen.
export const seeing = (ref) => ({
  put: (d) => { const t = taskIn(d, ref); if (t) t.unread = null; },
  done: (d) => !taskIn(d, ref)?.unread,
});
// A pin or an unread mark (web/finding.js markOf) changed.
export const marking = (key, change) => {
  const has = (d) => Object.entries(change).every(([k, v]) => Boolean(d?.marks?.[key]?.[k]) === Boolean(v));
  return {
    put: (d) => { d.marks = { ...(d.marks ?? {}), [key]: { ...(d.marks?.[key] ?? {}), ...change } }; },
    done: has,
  };
};
// A channel archived (`on`) or restored.
export const archiving = (name, on = true) => ({
  put: (d) => { const c = (d.channels ?? []).find((x) => x.name === name); if (c) c.archived_at = on ? c.archived_at ?? new Date().toISOString() : null; },
  done: (d) => Boolean((d.channels ?? []).find((x) => x.name === name)?.archived_at) === on,
});
// A channel's name or icon changed. The renamed channel keeps its id, so it is found by that.
export const channelSet = (id, change) => ({
  put: (d) => { const c = (d.channels ?? []).find((x) => x.id === id); if (c) Object.assign(c, change); },
  done: (d) => { const c = (d.channels ?? []).find((x) => x.id === id); return !c || Object.entries(change).every(([k, v]) => (c[k] ?? null) === (v ?? null)); },
});
// A channel being made: in the sidebar at once, marked as such, until the server's list has it.
export const creating = (name) => ({
  put: (d) => { if (!(d.channels ?? []).some((c) => c.name === name)) d.channels = [...(d.channels ?? []), { id: `new:${name}`, name, icon: null, archived_at: null, chat: null, tasks: [], routines: [], creating: true }]; },
  done: (d) => (d.channels ?? []).some((c) => c.name === name),
});
// A task being started: a row in its channel's list, until the server's list has the task it made (`ref`, once known).
export const starting = (channel, row) => ({
  put: (d) => {
    const c = (d.channels ?? []).find((x) => x.name === channel);
    if (!c || (row.ref && taskIn(d, row.ref))) return;
    c.tasks = [...(c.tasks ?? []), { id: row.ref ?? row.id, machine: row.machine || d.machine || '', session_id: null, name: row.name, added_at: row.at, dismissed: false, standing: 'working', state: null, starting: true, said: null }];
  },
  done: (d) => Boolean(row.ref && taskIn(d, row.ref)),
});
// A routine switched on or off.
export const switching = (channel, name, on) => {
  const of = (d) => (d.channels ?? []).find((c) => c.name === channel)?.routines?.find((r) => r.name === name) ?? null;
  return {
    put: (d) => { const r = of(d); if (r) r.enabled = on; },
    done: (d) => !of(d) || Boolean(of(d).enabled) === on,
  };
};
