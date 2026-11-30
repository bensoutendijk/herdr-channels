// The restart offer (refreshRow) and the updates toast (updateToast): what they say, from the `updates` that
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

// The updates toast: the one message about updates and restarts, shown with Herdr's own notify() (bottom right of
// the window), never drawn by this mod. One at a time, each state saying plainly whether there is anything to click:
//
//   available   "herdr-channels X is out"   This Mac runs Y. Click to update.                 click: channels.update
//   updating    "Updating herdr-channels to X…"   Installing. Nothing to do.                  (no action)
//   failed      "Update to X failed"   <why>. Click to try again.                              click: channels.update
//   updated     "Updated to X"   what the install did (chats restart on their own)            (closes by itself)
//   updated, a restart needed   "Updated to X"   #a runs the version before. Click to restart it.   click: channels.refresh
//   restart     "Claude Code 2.1.5" (or "herdr-channels updated")   #a runs 2.1.4. Click to restart it.   click: channels.refresh
//   restarting  "Restarting chats and tasks…"   Each one restarts once its turn ends. Nothing to do.   (no action)
//   restarted   "Chats and tasks restarted"   what the restart did                            (closes by itself)
// (Against a store that doesn't restart tasks, without `updates.tasks`, they say "chats" alone.)
//
// Earlier lines win. A restart is only ever offered after an update has finished, and only as a click: the chats
// are the user's. The inputs: `release` (updates.release in `channels list --json`, see bin/release.mjs), `updates`
// (as for refreshRow), `clicked` (Update clicked, the list not caught up yet), `refreshing` (a restart running),
// `refreshed` ({ message, at, failed }: what the last one did), `remote` (this install is the mod only, for a store on
// another machine: an update reloads the mod and restarts no chat).
//
// Answers null (no toast) or { key, title, body, level, timeout, action }. `key` names the message: the mod posts a
// new toast only when it changes, so a toast the user closed stays closed, and the restart offer keeps one key from
// "Updated to X" to the plain offer after it.
export const DONE_MS = 60000; // how long "Updated to X" and "Chats restarted" count as news
export const STICKY = 24 * 3600_000; // a toast that waits for a click (Herdr ignores a null timeout)
export const SHORT = 10000; // a toast that only says what happened
const list = (xs) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const restartKey = (updates) => `restart:${[...(updates?.chats ?? []).filter((x) => x.behind?.length).map((x) => `${x.channel}=${x.behind.join("+")}`), ...(updates?.tasks ?? []).map((x) => `${x.ref}=${(x.behind ?? []).join("+")}`)].sort().join(",")}`;
const clickRestart = (updates) => {
  const n = (updates?.chats ?? []).filter((x) => x.behind?.length).length + (updates?.tasks ?? []).length;
  return `Click to restart ${n === 1 ? "it" : "them"}.`;
};
// "chats", or "chats and tasks" where the store restarts tasks too (it lists `updates.tasks`).
const what = (updates) => (Array.isArray(updates?.tasks) ? "chats and tasks" : "chats");
const What = (updates) => { const w = what(updates); return `${w[0].toUpperCase()}${w.slice(1)}`; };
export function updateToast({ release = null, updates = null, clicked = false, refreshing = false, refreshed = null, remote = false, now = Date.now() } = {}) {
  if (refreshing) return { key: "refreshing", title: `Restarting ${what(updates)}…`, body: "Each one restarts once its turn ends. Nothing to do.", level: "info", timeout: STICKY, action: null };
  if (refreshed && now - refreshed.at < DONE_MS) {
    return { key: `refreshed:${refreshed.at}`, title: refreshed.failed ? `Couldn't restart the ${what(updates)}` : `${What(updates)} restarted`, body: refreshed.message ?? "", level: refreshed.failed ? "error" : "success", timeout: SHORT, action: null };
  }
  const u = release?.update ?? null;
  const update = { name: "channels.update" };
  const restart = { name: "channels.refresh" };
  if (clicked || u?.state === "running") {
    const to = u?.to ?? release?.latest ?? null;
    return { key: "updating", title: `Updating herdr-channels${to ? ` to ${to}` : ""}…`, body: "Installing. Nothing to do.", level: "info", timeout: STICKY, action: null };
  }
  if (release?.available && u?.state === "failed" && (!u.to || u.to === release.latest)) {
    const why = `${u.message ?? "It stopped before it finished."}`.replace(/\.?\s*$/, ".");
    return { key: `failed:${u.at}`, title: `Update to ${release.latest} failed`, body: `${why} Click to try again.`, level: "error", timeout: STICKY, action: update };
  }
  const offer = refreshRow(updates);
  if (u?.state === "done" && !release.available && now - Date.parse(u.at) < DONE_MS) {
    const title = `Updated to ${u.to}`;
    if (offer?.offer) return { key: restartKey(updates), title, body: `${offer.detail}. ${clickRestart(updates)}`, level: "warning", timeout: STICKY, action: restart };
    const did = `${u.message ?? ""}`.replace(/^(Updated to|Installed) \S+( again)?\.\s*/, "");
    const body = remote ? "The mod reloaded. Chats keep running." : did || "Nothing to do.";
    return { key: `updated:${u.at}`, title, body, level: "success", timeout: SHORT, action: null };
  }
  if (offer?.offer) return { key: restartKey(updates), title: offer.title, body: `${offer.detail}. ${clickRestart(updates)}`, level: "warning", timeout: STICKY, action: restart };
  if (release?.available) {
    const runs = release.current ? `This Mac runs ${release.current}.` : "This Mac runs a version from before releases.";
    return { key: `available:${release.latest}`, title: `herdr-channels ${release.latest} is out`, body: `${runs} Click to update.`, level: "info", timeout: STICKY, action: update };
  }
  return null;
}

// The installed version for the sidebar's footer: "v1.2.0", "v1.2.0+3.gabc1234"; null when it isn't known.
export const versionLabel = (version) => (/^\d+\.\d+\.\d+/.test(`${version ?? ""}`) ? `v${version}` : null);
