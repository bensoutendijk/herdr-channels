// What is behind (refreshRow, restartWanted) and the updates toast (updateToast), from the `updates` that
// `channels list --json` gives (see "updates" in bin/channels.mjs). Plain functions, so the tests can run them without herdr (main.js posts the toast).
//
// updates: { build: { id, label } | null, claude: installed version | null, asked: version a refresh waits on | null,
//   chats: [{ channel, behind: ["channels"?, "claude"?, "codex"?, "restart"?, "harness"?], state: its agent's status,
//   claude: version it runs, codex: the Codex version a Codex chat runs }], harnesses: { claude, codex } }
//   ("restart": a restart of every chat was asked for, Refresh all chats, and this one hasn't restarted yet; "harness":
//   the channel now runs its chat on another harness; "codex": a Codex chat runs an older Codex than is installed)
//
// Answers null when no chat is behind (no row), else { offer, title, detail }: `offer` puts the Refresh button on it,
// for something a click would do now; without it the row only says what is still to happen on its own.

const names = (xs) => {
  const n = xs.map((x) => `#${x.channel}`);
  return n.length <= 1 ? n.join("") : n.length <= 3 ? `${n.slice(0, -1).join(", ")} and ${n.at(-1)}` : `${n.length} chats`;
};
const restarts = (xs) => `${names(xs)} ${xs.length === 1 ? "restarts when its turn ends" : "restart when their turns end"}.`;
const tasksWord = (n) => (n === 1 ? "1 task" : `${n} tasks`);

// The tasks behind, where the store restarts tasks too (refresh-tasks): `updates.tasks`, [{ channel, ref, name,
// behind: ["claude"?, "settings"?, "restart"?], state, claude }]. The same Refresh restarts them, each once its turn
// is over; `asked_tasks` says a Refresh asked and some still wait.
export function refreshRow(updates) {
  const chats = updates?.chats ?? [];
  const tasks = updates?.tasks ?? [];
  // A chat behind its agent: Claude Code, or Codex for a Codex chat. Both are refreshed by the same click.
  const onClaude = chats.filter((x) => x.behind?.includes("claude") || x.behind?.includes("codex"));
  const onBuild = chats.filter((x) => x.behind?.includes("channels"));
  const onAll = chats.filter((x) => x.behind?.includes("restart") || x.behind?.includes("harness"));
  if (!onClaude.length && !onBuild.length && !onAll.length && !tasks.length) return null;
  // What happens without a click: chats behind the build restart on their own, chats behind Claude Code once a
  // refresh asked for it, and tasks once a refresh asked for them. One that is idle and still behind hasn't been
  // reached yet (no timer, a draft in its prompt): a click tries it now.
  const asked = (x) => (x.behind?.includes("codex") ? updates.asked_codex : updates.asked);
  const unasked = onClaude.filter((x) => !asked(x));
  const idle = chats.filter((x) => x.state === "idle" && (x.behind?.includes("channels") || (asked(x) && (x.behind?.includes("claude") || x.behind?.includes("codex")))));
  const tasksNow = updates?.asked_tasks ? tasks.filter((x) => x.state === "done" || x.state === "failed") : tasks;
  if (unasked.length || idle.length || tasksNow.length) {
    const claudeNew = unasked.length > 0 || idle.some((x) => x.behind.includes("claude") || x.behind.includes("codex")) || tasksNow.some((x) => x.behind?.includes("claude"));
    // The agent named: Codex when every chat behind one is a Codex chat (and no task is behind Claude Code), else
    // Claude Code.
    const codexOnly = onClaude.length > 0 && onClaude.every((x) => x.behind.includes("codex")) && !tasksNow.some((x) => x.behind?.includes("claude"));
    const agent = codexOnly ? `Codex ${updates.harnesses?.codex ?? ""}`.trim() : `Claude Code ${updates.claude}`;
    const buildNew = onBuild.length > 0 || tasksNow.some((x) => x.behind?.includes("settings"));
    // The build is herdr-channels', or the store's own command's when it is on another machine (its `name`).
    const product = updates.build?.name ?? "herdr-channels";
    const title = claudeNew && buildNew ? "Updates installed" : claudeNew ? agent : buildNew ? `${product} updated` : "Restart asked for";
    const olds = [...new Set(onClaude.map((x) => (x.behind.includes("codex") ? x.codex : x.claude)).filter(Boolean))];
    const parts = [];
    if (claudeNew && buildNew) parts.push(`${agent} and ${product} ${updates.build?.label ?? ""}`.trim());
    else if (claudeNew && onClaude.length) parts.push(`${onClaude.length === 1 ? `#${onClaude[0].channel} runs` : `${onClaude.length} chats run`} ${olds.length === 1 ? olds[0] : "an older one"}`);
    else if (onBuild.length) parts.push(`${onBuild.length === 1 ? `#${onBuild[0].channel} runs` : `${onBuild.length} chats run`} the version before`);
    if (tasks.length) parts.push(`${tasksWord(tasks.length)} ${tasks.length === 1 ? "runs" : "run"} an older version`);
    return { offer: true, title, detail: parts.join(", and ") };
  }
  const waiting = chats.filter((x) => x.behind?.length);
  const said = waiting.length ? [restarts(waiting)] : [];
  if (tasks.length) said.push(`${tasksWord(tasks.length)} ${tasks.length === 1 ? "restarts once its turn is over" : "restart once their turns are over"}.`);
  return { offer: false, title: onClaude.length || onBuild.length || tasks.length ? "Updating" : "Refreshing", detail: said.join(" ") };
}

// The updates toast: the one message about updates, shown with Herdr's own notify() (bottom right of the window),
// never drawn by this mod. Updates happen on their own: a new release is installed as soon as it is seen, and chats and
// tasks behind (on herdr-channels, Claude Code or Codex) restart by themselves once they are free (main.js starts
// both). So the toast only ever says what is going on, and asks for a click only when something went wrong. None of
// them stays: each says its piece and goes within seconds, so none sits over the chat, and a click on any closes it
// at once (Herdr's toast mod runs the action, if there is one, and dismisses it).
//
//   updating    "Updating herdr-channels to X…"   Nothing to do. You'll get a note when it's done.   (no action)
//               (said once, when the release is seen; the update then runs until every chat runs it, up to WAIT_MS)
//   updated     "herdr-channels updated to X"   Every chat runs it now.                    (closes by itself)
//   failed      "Update to X failed"   <why>. Click to try again.                           click: channels.update
//   restarting  "Restarting chats and tasks…"   Each one restarts once its turn ends.        (no action; Refresh all)
//   restarted   "Chats and tasks restarted"   what the restart did                          (closes by itself)
// (Against a store that doesn't restart tasks, without `updates.tasks`, they say "chats" alone.)
//
// A chat or task catching up with a Claude Code that updated itself gets no toast: nothing is asked of the user, and
// the chat comes back on the same conversation.
// The inputs: `release` (updates.release in `channels list --json`, see bin/release.mjs), `updates` (as for
// refreshRow), `clicked` (an update was started, the list not caught up yet), `refreshing` (a Refresh all running),
// `refreshed` ({ message, at, failed }: what the last one did), `remote` (this install is the mod only, for a store on
// another machine: an update reloads the mod and restarts no chat).
//
// Answers null (no toast) or { key, title, body, level, timeout, action }. `key` names the message: the mod posts a
// new toast only when it changes, so "Updating…" is said once while the chats catch up, and a toast the user closed
// stays closed.
export const DONE_MS = 60000; // how long "Chats restarted" counts as news
export const NEWS_MS = 15 * 60_000; // how long after an update its "updated" counts as news
export const WAIT_MS = 10 * 60_000; // how long "Updating…" waits for the chats to restart on the new version
export const STICKY = 24 * 3600_000; // a toast that would stay until answered (Herdr ignores a null timeout); none does now
export const SHORT = 10000; // a toast that only says what happened
export const BRIEF = 8000; // "Updating…", "Restarting…": a heads-up; that it is done comes as its own toast
export const DONE = 10000; // "updated"
export const FAILED = 20000; // a failure: long enough to read why; it is said again if the next try fails too
// "chats", or "chats and tasks" where the store restarts tasks too (it lists `updates.tasks`).
const what = (updates) => (Array.isArray(updates?.tasks) ? "chats and tasks" : "chats");
const What = (updates) => { const w = what(updates); return `${w[0].toUpperCase()}${w.slice(1)}`; };
const updating = (to) => ({ key: `updating:${to ?? ""}`, title: `Updating herdr-channels${to ? ` to ${to}` : ""}…`, body: "Nothing to do. You'll get a note when it's done.", level: "info", timeout: BRIEF, action: null });
export function updateToast({ release = null, updates = null, clicked = false, refreshing = false, refreshed = null, remote = false, now = Date.now() } = {}) {
  if (refreshing) return { key: "refreshing", title: `Restarting ${what(updates)}…`, body: "Each one restarts once its turn ends. Nothing to do.", level: "info", timeout: BRIEF, action: null };
  if (refreshed && now - refreshed.at < DONE_MS) {
    return { key: `refreshed:${refreshed.at}`, title: refreshed.failed ? `Couldn't restart the ${what(updates)}` : `${What(updates)} restarted`, body: refreshed.message ?? "", level: refreshed.failed ? "error" : "success", timeout: SHORT, action: null };
  }
  const u = release?.update ?? null;
  // Running: the release being installed is the latest known (the record names the one before until it has looked).
  if (clicked || u?.state === "running") return updating(release?.latest ?? u?.to ?? null);
  if (release?.available && u?.state === "failed" && (!u.to || u.to === release.latest)) {
    const why = `${u.message ?? "It stopped before it finished."}`.replace(/\.?\s*$/, ".");
    return { key: `failed:${u.at}`, title: `Update to ${release.latest} failed`, body: `${why} Click to try again.`, level: "error", timeout: FAILED, action: { name: "channels.update" } };
  }
  const at = Date.parse(u?.at ?? "");
  if (u?.state === "done" && !release.available && now - at < NEWS_MS) {
    // Installed. Done once the chats run it: those behind it restart as soon as each is free (a chat mid-turn after its
    // turn). A store on another machine runs its own chats, which this update doesn't touch.
    const behind = remote ? [] : (updates?.chats ?? []).filter((x) => x.behind?.includes("channels"));
    if (behind.length && now - at < WAIT_MS) return updating(u.to);
    const names = behind.map((x) => `#${x.channel}`);
    const body = behind.length
      ? `${names.length <= 2 ? names.join(" and ") : `${names.length} chats`} ${behind.length === 1 ? "restarts" : "restart"} on it when free.`
      : !remote && (updates?.chats ?? []).length ? "Every chat runs it now." : "Nothing else to do.";
    return { key: `updated:${u.at}`, title: `herdr-channels updated to ${u.to}`, body, level: "success", timeout: DONE, action: null };
  }
  // A new release: main.js installs it now, so the first thing said is that it is being installed.
  if (release?.available) return updating(release.latest);
  return null;
}

// Whether the chats and tasks behind want a restart that nobody has asked for yet: what clicking Refresh used to do.
// main.js asks for it on its own, once per `key` (what is behind), and says nothing about it. Answers { key } or null.
export function restartWanted(updates) {
  if (!refreshRow(updates)?.offer) return null;
  // What is behind, and on what: a later Claude Code, Codex or build is a new ask even for the same chats.
  const on = [updates?.claude ?? "", updates?.harnesses?.codex ?? "", updates?.build?.id ?? ""].join("/");
  const key = `${on}:${[...(updates?.chats ?? []).filter((x) => x.behind?.length).map((x) => `${x.channel}=${x.behind.join("+")}`), ...(updates?.tasks ?? []).map((x) => `${x.ref}=${(x.behind ?? []).join("+")}`)].sort().join(",")}`;
  return { key };
}

// The installed version for the sidebar's footer: "v1.2.0", "v1.2.0+3.gabc1234"; null when it isn't known.
export const versionLabel = (version) => (/^\d+\.\d+\.\d+/.test(`${version ?? ""}`) ? `v${version}` : null);
