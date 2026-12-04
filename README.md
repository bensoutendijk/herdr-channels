# herdr-channels

A chat for each of your workstreams that plans the work, hands it to Claude Code and Codex sessions
running side by side, and tells you what came back. It runs on your Mac and you use it
[in your browser](#the-web-app).

![The web app on #storefront. Left, the channel list with storefront selected and an orange 1 beside it. Middle, the chat as message bubbles: your message on the right asking for a task named pickup window, a folded line Ran a command, a label for the task pickup window marked Needs you in orange, the chat saying the pickup window task asks how long an order is held, with the task's name as a link and the two options listed, and two reply buttons, 3 days and 7 days, above the message box.](docs/web-chat.png)

You talk to a channel's chat. It writes a brief for each piece of work and starts a task for it: a
whole Claude Code or Codex session of its own. You keep talking while the tasks run. When one
finishes, the chat hears about it in one line and tells you what matters. When one needs you, the
chat says so, the channel list and the tasks panel mark it, and you answer it in the task's own view.

## What it does

- **A chat per workstream.** Each channel (`#website`, `#api-server`) has a long-lived chat, on Claude
  Code or Codex, with instructions of its own. It keeps its history when it restarts.
- **Tasks that are real sessions.** A task is a full Claude Code or Codex session working in a repo,
  with its own brief. Many run at once. Open any of them live in the tasks panel and write to it.
- **News without noise.** A finished task reaches the chat as a one-line notice, the way a subagent's
  result does. A notice gate, with a small judge, keeps out what moves nothing: a rephrasing, a small
  fix, a report you already read.
- **Answer tasks from the chat.** A task's question, permission prompt or Codex approval reaches the
  chat in one line, and the chat puts it to you one question at a time, with its own pick. Your reply
  goes back to the task word for word and the task carries on, so you needn't open it. The tasks panel
  marks it *Needs input* too, and its channel is marked in the list, if you'd rather answer it
  in its own view.
- **Routines.** Prompts a chat gets on a schedule ("every weekday at 9, ask me for my plan"). Set
  them up in a dialog or by asking the chat, run one now, and see why a run didn't happen.
- **On your phone, or in the cloud.** With Remote Control, chats and tasks show at claude.ai/code
  and in the Claude app, where you can answer them. Cloud tasks run at claude.ai/code while the Mac
  sleeps. Both are off until you turn them on.
- **Keeps itself current.** New releases install themselves, and chats and tasks move to a newer
  Claude Code or Codex on their own, never cutting into a turn.
- **One Mac, or a hub.** Everything runs on your Mac by default: the store is a folder on disk and
  tasks run under your own `claude` and `codex`. A sidebar in the [Herdr](#herdr) app can also front
  a store on a home server that keeps the chats running while the laptop sleeps.

## Why tasks, not subagents

A Claude Code subagent is good for a quick side job inside one turn. A task is for work that takes a
while, that you want to watch or steer, or that should outlive the conversation that started it.

| | Subagent | Task |
|---|---|---|
| Lives | Inside the session that started it | On its own, as long as the work takes |
| You can talk to it | Only through the agent that started it | Yes: open it and write |
| Its own view | A line in the parent's transcript | A live session in the tasks panel |
| When the chat restarts | Gone | Keeps running |
| Harness | The parent's | Claude Code or Codex, per task, or the cloud |
| On a schedule | No | A routine can have the chat start one |

A task can still use subagents of its own.

## How it's built

It is more than a layout: a store, a command, and processes that watch the tasks for you.

| Piece | What it does |
|---|---|
| The `channels` command | Keeps the store (a JSON file on disk) and does every action: start, send, read, approve, routines. The chats run it too |
| A listener per chat | Reads the tasks' records every few seconds, turns finishes and questions into events, and runs the notice gate |
| The notice gate and judge | Rules, then a short `claude -p` call, decide whether a finish is worth a turn of the chat |
| The notice server | An MCP server that pushes each notice into a Claude Code chat |
| The web app | The channel list, chats, tasks and dialogs, in your browser |
| The session host | Runs chats and Claude Code tasks with no terminal |
| The Herdr mod | Optional: the same as a sidebar and panels in the Herdr app |
| Harnesses | Claude Code and Codex behind one interface ([docs/harnesses.md](docs/harnesses.md)) |
| The timer | A launchd agent (a systemd user timer on Linux) that runs `channels tick` every minute: routines, and the update check |

## Contents

| Path | Purpose |
|---|---|
| `mods/channels/` | The herdr mod: sidebar (channels, and Herdr's own spaces), header bar, tasks panel and dialogs; `backend.js` says where its store is ([on another machine](#a-store-on-another-machine)) |
| `layouts/channels.json` | The herdr layout that arranges the mod |
| `bin/channels.mjs` | The `channels` command (a Node script, no dependencies) |
| `bin/schedule.mjs` | Routine schedules: parsing, and when a routine is due |
| `bin/routines.mjs` | The routine engine and its words: adding and changing routines, which runs are due, the message a run types into the chat. It touches no file, so a store on another machine can run the same copy |
| `bin/harness/` | The coding agents a task runs on, one module each behind the same interface ([docs/harnesses.md](docs/harnesses.md)): `claude.mjs` is Claude Code's sessions, records and messages; `codex.mjs` is [Codex tasks](#codex-tasks) and [a Codex chat](#a-codex-chat) |
| `bin/codex-rpc.mjs` | [Codex tasks](#codex-tasks): every call to Codex's app-server (its background service), standalone |
| `bin/cloud.mjs` | [Cloud tasks](#cloud-tasks): every call to Claude Code's private sessions API, standalone |
| `bin/release.mjs` | [Versions and updates](#updating): the installed version, the check against GitHub Releases, `channels update` |
| `bin/host/`, `bin/hosted.mjs` | [The session host](#the-session-host), and what moves a chat to it |
| `bin/web.mjs`, `web/` | [The web app](#the-web-app): the server behind `channels web`, and the page it serves (plain JavaScript and CSS, no build step) |
| `bin/claude-config.mjs` | The web app’s views of what only a terminal drew: permission rules, instruction files, hooks and plugins, read from Claude Code’s own files |
| `bin/slash.mjs` | The web app's `/` menu: asking Claude Code what a session can run, and typing a command into its terminal |
| `bin/threads.mjs`, `bin/catalog.mjs` | [How the web app gets its data](#how-the-web-app-gets-its-data): conversations held open and read by what their transcripts gain, and the record of what every session published |
| `bin/far.mjs` | [The web app on a server](#the-web-app-on-a-server): reading tasks on a store's other machines through the store's own command |
| `install.mjs` | Installer for the command, its background services and, when asked for, the Herdr mod |
| `test/` | Tests for the command and the installer |
| `preview.png`, `docs/` | Screenshots of the layout, taken in a sandbox with demo channels |

## Tasks on other computers

By itself `channels` works with this computer only. A program that can reach other computers plugs in as a *backend*:
set `CHANNELS_ADAPTER` to the absolute path of an `.mjs` module whose default export is
`createBackend({ machine, dir, version })`, answering `{ id, features, machines(), call(machine, op, args, { timeout }) }`.
This repo ships no backend. On each other computer, its transport runs `channels worker serve` (one JSON line each
way) with a store of its own there, and `channels worker install` adds the session host that runs the tasks. Then
`channels start <channel> --machine <name>` starts a task there, and `read`, `send`, `approve`, `rename-task`,
`dismiss`, the list, notices and the web app work with it as with a task here. [docs/one-system.md](docs/one-system.md)
has the design.

## Requirements

- macOS, or Linux with systemd (see [On a Linux server](#on-a-linux-server))
- Node.js 20 or later, with npm (on macOS, `brew install node`)
- [Claude Code](https://claude.com/claude-code), signed in
- `git`, included with the Xcode Command Line Tools

[Herdr](#herdr) is not needed. Codex chats, and a store on another machine, still run in it.

## Installation

1. Install Node.js:

   ```sh
   brew install node
   ```

2. Clone the repository. The installed command runs from the clone, so keep it in place:

   ```sh
   mkdir -p ~/projects && cd ~/projects
   git clone https://github.com/bensoutendijk/herdr-channels
   ```

3. Trust the projects folder in Claude Code. Tasks only start in a trusted folder.
   Run `claude` there, accept the trust prompt, then type `/exit`:

   ```sh
   cd ~/projects && claude
   ```

4. Run the installer:

   ```sh
   node ~/projects/herdr-channels/install.mjs
   ```

5. Open the app, make a channel with **+** and say something to its chat:

   ```sh
   open http://localhost:4780
   ```

6. If you want the `channels` command in a terminal and `~/.local/bin` is not on your `PATH`, add it.
   The app and the chats find the command without this step.

   ```sh
   echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc && exec zsh
   ```

### On a Linux server

The same installer sets up the same thing on a Linux server, with no terminal app: the chats and Claude
Code tasks run on [the session host](#the-session-host), you use them in [the web app](#the-web-app),
and new releases [install themselves](#updating). Steps 2 to 4 above are the same (with Node.js from
your package manager or [nvm](https://github.com/nvm-sh/nvm); the installer remembers which one it ran
with). Then, so the services run while you are not logged in:

```sh
loginctl enable-linger
```

It writes systemd user units to `~/.config/systemd/user`, named after `--label`, enables and starts them:

| Unit | What it does |
|---|---|
| `dev.herdr-channels.tick.timer` and `.service` | `channels tick` every minute. What a tick starts and leaves running outlives it |
| `dev.herdr-channels.host.service` | The session host. A stop waits for the turns under way, and an install never restarts it while a session is at work |
| `dev.herdr-channels.web.service` | The web app at http://localhost:4780, and the release check |

`systemctl --user status 'dev.herdr-channels.*'` shows them, and each one's output goes to its log in
the store (`systemd.log`, `host/host.log`, `web.log`). `channels web --stop` stops the web app until
`systemctl --user start dev.herdr-channels.web.service` or the next install. The app only listens on
the server itself: reach it through a forward of your own and give its address at install, for example
`--web-origin https://server.example.ts.net:4780` (with `--web-listen 127.0.0.2` when the forward points
at another loopback address; see [The web app on a server](#the-web-app-on-a-server)). The Herdr mod is
installed on Linux only with `--herdr`.

## Herdr

herdr-channels started as a layout of the [Herdr desktop app](https://herdr.dev/download), and still
offers it: `node install.mjs --herdr` also copies the mod and layout into `~/.config/herdr-app` and
selects the layout (open Herdr.app once first; the separate `herdr` terminal app can't load mods).
Verify it with `herdr-app check ~/.config/herdr-app/mods/channels`, and press `ctrl-shift-l` to switch
between layouts. The mod needs `python3`. Without `--herdr`, an install on a Mac where the
[session host](#the-session-host) runs removes the mod an earlier install added there; the mod for
[a store on another machine](#a-store-on-another-machine) stays.

### Installer options

The installer:

- writes the `channels` command to `~/.local/bin`,
- adds the routines timer: a launchd user agent, `~/Library/LaunchAgents/dev.herdr-channels.tick.plist`
  (on Linux, [systemd user units](#on-a-linux-server)), that runs `channels tick` every minute (see
  [Routines](#routines)),
- adds [the session host](#the-session-host) and the service that keeps [the web app](#the-web-app)
  running, and
- with `--herdr`, or on a Mac where it can't add the session host, copies the [Herdr](#herdr) mod and
  layout and selects the layout.

On a first install in a terminal, the installer asks whether to turn on [Remote Control](#remote-control);
the answer is no unless you type `y`. An install with neither `--remote-control` nor `--no-remote-control`
keeps what the command had. [Cloud tasks](#cloud-tasks) are never asked about: they stay off unless
`--cloud` turns them on. [Codex tasks](#codex-tasks) are on when the installer finds `codex`, unless `--no-codex`
turns them off; Claude Code stays the default either way.

It never overwrites existing files. If a mod or layout named `channels` already exists and was not
installed by this repository, the copy is installed under the next free name (`channels-2`, and so
on). Running the installer again updates a previous installation in place.

| Option | Default | Description |
|---|---|---|
| `--projects <dir>` | `~/projects` | Folder where chats and tasks start |
| `--store <dir>` | `~/.local/state/herdr-channels` | Where channels are stored |
| `--by <name>` | `user` | Name recorded when a task is resolved from the panel |
| `--bin <dir>` | `~/.local/bin` | Where the `channels` command is written |
| `--chat-mod <dir>` | `~/.local/share/herdr-channels/chat-mod` | Where an earlier install copied the task cards mod; an update removes that copy |
| `--app-home <dir>` | `$HERDR_APP_HOME` or `~/.config/herdr-app` | herdr configuration folder |
| `--label <label>` | `dev.herdr-channels.tick` | The name of the routines timer (a launchd label, or the systemd units' name); the other services are named after it |
| `--adapter <path.mjs>` | none | A [backend](#tasks-on-other-computers) for the command: its `CHANNELS_ADAPTER`, an absolute path |
| `--machine <name>` | the host name | This computer's name in the store: the command's `CHANNELS_MACHINE` |
| `--web-origin <url>` | none | The address a forward of your own serves the web app at |
| `--web-listen <127.x.y.z>` | `127.0.0.1` | Another loopback address for the web app to listen on; goes with `--web-origin` |
| `--remote-control` | off | Show this Mac's channel chats and tasks at claude.ai/code and in the Claude app (see [Remote Control](#remote-control)) |
| `--no-remote-control` | | Turn Remote Control off again |
| `--cloud` | off | Let channels run tasks as Claude Code cloud sessions; reads Claude Code's stored login and calls its private API (see [Cloud tasks](#cloud-tasks)) |
| `--no-cloud` | | Turn cloud tasks off again |
| `--codex` | on when `codex` is found | Let tasks run on OpenAI's Codex CLI as well as Claude Code (see [Codex tasks](#codex-tasks)) |
| `--no-codex` | | Turn Codex tasks off again |
| `--herdr` | off | Also install the [Herdr](#herdr) mod and layout |
| `--no-timer` | | Install without the routines timer and the session host |
| `--no-host` | | Install without [the session host](#the-session-host) |
| `--no-web` | | Install without the service that keeps [the web app](#the-web-app) running |
| `--web-port <n>` | 4780 | The port that service serves it on |
| `--no-switch` | | Install without selecting the layout |
| `--dry-run` | | Show what would be installed without writing anything |
| `--name <name>` | `channels` (or the next free name) | The mod and layout's name, to install beside another channels mod |
| `--uninstall` | | Remove what the installer added (see [Uninstalling](#uninstalling)) |

`--adapter`, `--machine`, `--web-origin` and `--web-listen` are kept: an install or update that doesn't
name one leaves it as it was, and an empty value (`--machine ''`) clears it.

### A store on another machine

The mod can also front a channels store that lives on another machine Herdr reaches (one from
`hc machine ls`): a home server whose own `channels`-style command keeps the channels, runs each
channel's chat, and files tasks from several computers. Then only the mod and its layout are
installed on this Mac; the store, its chats and their schedule stay on the server.

```sh
node install.mjs --on server --command "hub channels" --local laptop \
  --projects /home/me/projects --by me --name channels-hc --no-switch
```

| Option | Meaning |
|---|---|
| `--on <machine>` | The Herdr machine the store's command runs on |
| `--command <command>` | That command, as words (`hub channels`); it runs with the server's `~/.local/bin` on `PATH` |
| `--local <name>` | What the store calls this computer: its tasks here are filed as `<name>/<session>`. Required, because the store's own `list --json` names the server, not this Mac |
| `--projects <dir>` | The folder on the server where a chat and a fresh session start |
| `--by <word>` | Who a task resolved from the panel is recorded as; use a word the store accepts |

With a store on another machine:

- Tasks open on the machine they run on: this Mac's in a local terminal, the server's and any other
  machine's through Herdr (`hc run --on`), when Herdr reaches that machine. Their standing comes from
  `claude agents` on the server and on this Mac; a task on a third machine takes the `standing` the
  store gives in `list --json` (`needs`, `working` or `ready`), if it gives one.
- The mod asks the command what it can do, once each time it loads: `<command> capabilities --json`
  prints `{ "features": [...] }`. A command that doesn't know that question is judged by its
  `list --json` (`features`, if it gives them). What the command lacks is hidden rather than offered
  and refused. A command that lists no features gets the basics only (channels, chats, tasks,
  resolve, rename, icon, instructions, archive). The features are `chat-bg` (the chat in a background
  terminal), `seen` (unread dots, and bold names in the sidebar), `refresh` (chats behind restarted on their own, from `updates` in `list --json`),
  `routines`, `rename-task`, `refresh-all` (Refresh all chats: `<command> refresh --all --json`,
  which prints `{ "summary": "..." }`), `refresh-tasks` (Refresh restarts the tasks behind too:
  `tasks` and `asked_tasks` in `updates`, `tasks` in `refresh --json`) and `move-task` (a task menu's Move to channel…:
  `<command> move-task <task> <channel>`, which keeps the task's record whole, resolved or not). A task's `asking` in `list --json` (`{ state, at }`: a
  `question`, `prompt` or `approval`, and when it was filed) lets the sidebar stop marking a question
  nobody answered in two days; without it, every waiting task is marked.
- With the `routines` feature, the server keeps the routines and its own timer fires them, so they run
  while this Mac sleeps. The Routines dialog says schedules are the server's local time. The server's
  command takes the same `routine …` commands and gives the same `routines` and `queued` in
  `list --json` as this repo's; `bin/schedule.mjs` has no imports, so it can carry a verbatim copy of
  it, and schedules and catch-up behave the same.
- Updates come from GitHub Releases here too. The install keeps a small folder of its own
  (`~/.local/state/herdr-channels/<name>`: the version installed, the options it was given, the last
  check). The mod asks this clone's `channels update --status` every minute, which asks GitHub at
  most once a minute. A new release is installed at once: this clone is
  fast-forwarded to the release tag and the mod installed again with the same options. The
  mod reloads, and the chats on the server keep running ("Nothing else to do"). An install
  from before this needs one run of the `install.mjs --on …` line to set it up.
- With the `chat-bg` feature, a channel's chat runs in a terminal of its own on the server
  (`<command> chat <name> --bg --json` starts it, or finds the one it runs in), shown as a tab in the
  server's `channels` space. A chat already running in a `#<channel id>` tab there is shown as it is
  until it ends.
- Without it, a channel's chat is a tab named `#<channel id>` in the server's `channels` space,
  running `<command> chat <name>` there. A tab already running it is reused. One whose program ended
  is replaced, so the chat starts again on its session, unless it ended within seconds of starting.
- The sidebar's foot shows the server and whether Herdr reaches it.

<img src="docs/remote-footer.png" width="280" alt="The foot of the channels sidebar with a store on another machine: a green dot, a server icon, server, connected">
<img src="docs/remote-menu.png" width="200" alt="A channel's ··· menu for a store that has no routines: Rename, Instructions, Change icon and Archive">
<img src="docs/routines-server.png" width="420" alt="The New routine form for a store on another machine: name morning-check, prompt Ask me for my plan for today, and what could get in the way, Weekdays at 09:00 with Manual among the presets, If server was off, still run it within 1 hour, and the lines Weekdays at 09:00. Next Tomorrow 09:00, then Tue 09:00; If server is off at 09:00, it runs when server is back until 10:00, else it's skipped. Times are server's (America/Chicago).">

The mod keeps its state under its own name (`channels-hc.data`, ...), so a copy installed this way
beside another channels mod never reads the other's. To go back, switch layouts (`⌘⇧L`, or
`herdr-app do layout.switch --name channels`); `node install.mjs --uninstall` removes only the
copies this repository installed.

### Updating

herdr-channels is released on GitHub: every merge to `main` that adds a feature or a fix is tagged
`vX.Y.Z` and published as a [GitHub Release](https://github.com/bensoutendijk/herdr-channels/releases)
with its notes ([CHANGELOG.md](CHANGELOG.md) keeps them all). The installer records the version of
the clone it installs from, and the sidebar's footer shows it.

The routines timer looks for a new release every minute, so one is noticed a minute or two after it
is published. It asks for the releases' feed, `github.com/bensoutendijk/herdr-channels/releases.atom`,
unauthenticated and with nothing in it about the Mac or its user. Each ask carries the last answer's
ETag, so while nothing is new GitHub answers "not modified" with no body. (The REST API would count
every ask, even an unchanged one, against the 60 an hour GitHub allows an IP without an account.)

Updates happen on their own. A new release is installed as soon as the mod sees it (or
[the web app](#the-web-app), while a page of it is open, which then moves to it by itself), and the chats
restart on it as soon as each one is free. What is going on is said in Herdr's own toasts, at the
bottom right of the window. None of them stays: each goes by itself within seconds, so none sits
over the chat, and a click on any of them closes it at once.

| The toast says | When | Goes after |
| --- | --- | --- |
| **Updating herdr-channels to X.Y.Z…** Nothing to do. You'll get a note when it's done. | the release is seen | 8 s |
| **herdr-channels updated to X.Y.Z.** Every chat runs it now. | every chat runs it | 10 s |
| **Update to X.Y.Z failed.** Why. Click to try again. | the update stopped; the only toast with something to click | 20 s |

A chat in the middle of a turn restarts when its turn ends, and "updated" waits until it has. A
chat that can't restart for ten minutes (a draft waits in its prompt) doesn't hold it up: the toast
then names that chat ("#research restarts on it when free"). The sidebar's footer shows the version
installed.

<img src="docs/toast-updating.png" width="380" alt="Herdr's toast at the bottom right of the window as an update starts: Updating herdr-channels to 2.10.2…, Nothing to do. You'll get a note when it's done.">
<img src="docs/toast-updated.png" width="380" alt="The toast once every chat runs the new version: herdr-channels updated to 2.10.2, Every chat runs it now.">

The same from a terminal:

```sh
channels update --check   # is there a newer release? (asks GitHub now)
channels update           # install it
```

`channels update` fast-forwards the clone to the release's tag and runs the installer again with the
options the last install was given (recorded in the store, as `install.json`). It says each step as
it takes it (looking up the release, fetching it, installing it) and is back in a few seconds, however
many chats and tasks are open: it says the version it installed, and the chats and tasks restart on
it by themselves afterwards, each as soon as it is free. There is nothing to wait for or run again.
It changes nothing,
and says why, when the clone has changes not committed or commits that aren't in the release. Set
`CHANNELS_UPDATE_CHECK=off` in the command's environment to stop the timer's lookups.

To update by hand instead, or from a clone without release tags:

```sh
cd ~/projects/herdr-channels && git pull && node install.mjs
```

Pass the same options as the first install (for example `--projects ~/code`). Installing again also
adds the routines timer to an installation that doesn't have it yet.

Either way, that is the whole update. Herdr reloads the mod when its files change. The installer stamps the new
build and starts the restart of every running chat on it, on the same session with its history: an
idle chat within seconds, and a chat in the middle of a turn by itself within seconds of that turn
ending. The installer doesn't wait for the restarts (they take a second or more each, one after
another), so it is done at once whatever is open. An update restarts the open tasks the same way,
each once its turn is over and nothing it shows waits on you. Nothing needs `/exit` by hand.

Claude Code updates itself. A chat keeps running the version it started with, so when a newer one is
installed, the mod restarts the chats on it by itself (`channels refresh`, as a refresh from the
terminal does): an idle chat at once, the rest as their turns end. Nothing is shown and nothing
needs a click; a chat comes back on the same conversation. Only a restart that fails says so, in the
toast. The keys `channels.update` and `channels.refresh` (keys.json) run the same by hand.

A restart never interrupts a turn or loses a draft. A chat is restarted only while Claude Code
reports it idle, herdr-core reports its terminal not working, and its prompt is empty; then its
`claude` is stopped and the chat starts again by itself in the same terminal. A chat with a draft
typed in its prompt waits until the draft is sent or cleared.

The same refresh covers the channels' tasks. An open task (not resolved) whose session still runs
is behind when it runs an older Claude Code than is installed, or was started with other launch
options than a task gets today (its output style, the hook that lets the chat answer its prompts,
the channel feed, Remote Control). Each one restarts on the same session, so its conversation goes
on where it was: a task in a hidden terminal starts again in a terminal of the same name, a
background session resumes under the same id and job. Where tasks run in hidden terminals (see
[Messages into a task](#messages-into-a-task)), a task that still runs as a background session (one
started before they did) is behind on where it runs, and moves into a hidden terminal of its own,
with the channel, in the same conversation. A task is never restarted in the middle of a turn, while
it shows a question or a permission prompt, or while background work it started still runs: it
waits, and restarts as soon as it is idle (each chat's listener and the routines timer look again
until none waits). A resolved task, or one whose session has stopped, isn't restarted now: it runs
what is installed when it next continues (a message to it restarts it first, and a stopped one
starts on today's options).

A refresh that meets another one still running (a long restart of many chats) doesn't wait for it
forever: it says "A restart is already under way" and leaves its ask behind, so whatever is behind
restarts after it all the same.

Refresh applies what is installed; it doesn't pull this repository or run `claude update`.

Some things a chat reads only when it starts, with nothing newer installed: an organization turning
on Claude Code channels, say, or other account settings. To restart every chat anyway, open the `···`
next to **Channels** at the top of the sidebar and pick **Refresh all chats and tasks** (or run
`channels refresh --all`). The same rules hold: idle chats and tasks restart now, one mid-turn when
its turn ends, a chat with a draft once its prompt is empty. The sidebar shows Refreshing… and then
what it did.

<img src="docs/refresh-all-menu.png" width="400" alt="The ··· next to Everything at the top of the sidebar, open on its one item: a circular arrow and Refresh all chats and tasks">

Herdr's command palette (⌘⇧P) lists only Herdr's own commands; a mod can't add to it. For a key
instead, bind the mod's `refresh-all` command in `~/.config/herdr-app/keys.json` (the mod's name is
`channels` unless you installed it with `--name`):

```json
{ "global": { "cmd-shift-r": "channels.refresh-all" } }
```

With a store on another machine, the menu item and the key work only when that machine's command
lists the `refresh-all` feature.

## Usage

These are the [Herdr](#herdr) sidebar and panels. The same channels, chats, tasks and routines are in
[the web app](#the-web-app).

![The channels layout in Herdr. Left, the channel list, where #website has a red dot on its icon because a task waits on you. Middle, the #website chat: a one-line notice that the contributing task finished, then the chat answering where each task stands: contributing and page-title done, hero-headline waiting on the user to pick a headline, pricing-page still running. Right, the tasks panel: hero-headline under Needs input, and pricing-page, page-title and contributing ready for review](preview.png)

- **Everything.** The top of the sidebar, above the channels: one chat across all of them, and one
  tasks panel for every channel's tasks. Its chat sees every channel (`channels list`, `channels read`
  on any task) and starts work of its own, which reports back to it. Its panel has three tabs:
  - **Today**: the tasks that need you now, grouped by channel. A task needs you when it asks
    something (a question, a permission prompt, an approval) or when its turn ended after you last
    opened it. Each row says the status and the task's own line: what it asks, or how its turn ended.
  - **All**: every other task, by when it last moved (Today, Yesterday, This week, Earlier), then the
    resolved ones, folded. A task from a channel says which.
  - **Scheduled**: every channel's routines, with the schedule in words and the next run.

  A click opens the task in the same panel, as in a channel. Everything can't be renamed, moved or
  archived. It needs a store whose command has the `everything` feature.

  <img src="docs/everything.png" width="640" alt="Everything selected at the top of the sidebar, its chat in the middle, and its tasks panel on Today: tasks from Everything, website, design and research, each grouped under its channel with Ready for review and the task's own line">

- **Channels.** Create a channel with **New channel** at the bottom of the sidebar. Use a channel's
  `···` menu to rename it, edit its instructions (the description its chat reads at startup), set
  up its routines, change its icon or archive it. Archiving closes the channel's chat, once its turn
  ends if one is under way, and leaves its tasks running. Drag channels to reorder them. A small clock next
  to a channel's name means it has a routine switched on: hover it for the next run, click it to
  open the channel's Routines.

  <img src="docs/channel-menu.png" width="400" alt="The docs channel's ··· menu open in the sidebar, with Rename, Instructions, Notifications, Routines, Tasks run on Claude Code, Chat runs on Codex, Change icon and Archive">

- **What waits for you.** A red dot on a channel's icon means one of its tasks needs you: a question,
  a permission prompt or a Codex approval (hover the icon for how many). A channel's name turns bold
  while something in it waits on you or hasn't been seen, such as a task that finished since you last
  opened it in the tasks panel. A question nobody answered in two days stops counting; the task still
  waits under *Needs input*. Archived channels aren't listed. With a store
  whose command has no `seen`, only what needs you is marked; one that doesn't say when a task asked
  (no `asking` in `list --json`) has every waiting task marked.

  <img src="docs/sidebar-waiting.png" width="280" alt="The channels sidebar with six channels: website (selected) and design-system have a red dot on their icons and bold names; api-server and docs have bold names, each with a finished task not seen yet; mobile-app and infra are plain, infra's only question being three days old">

- **Chat.** Selecting a channel opens its chat in the main area. Ask the chat to start work and it
  creates a task with `channels start`, writing a brief that the task can follow on its own.
  The chat acts rather than offering, and answers with Claude Code's built-in Concise output style;
  its tasks run with the built-in Proactive style. Both are set for those sessions only, in their
  `--settings`: your own sessions and settings files keep whatever style you chose.
  If the chat ends (`/exit`, a crash, or herdr-core losing it in an update or restart), it starts
  again in a few seconds on the same session, so its history is kept. A chat that stops within
  15 seconds of starting isn't started again on its own: the main area says why, and **Retry** (or
  selecting the channel) tries again.
- **Tasks panel.** The button at the top right toggles the panel. It groups the channel's tasks into
  *Needs input*, *Working* and *Ready for review*. A task whose turn is over while a background
  command it started still runs is idle, not working: it sits under Ready for review (or Needs input,
  if its turn ended on a question) with a terminal mark and how long ago its turn ended ("idle 4d").
  A task whose process died mid-turn (the Mac slept, the network dropped) shows as failed, with a
  warning mark, once nothing has run it for a minute and a half, even while Claude Code's own records
  still say it is working.

  <img src="docs/tasks-idle-failed.png" width="420" alt="The tasks panel of #website: Pricing page copy under Needs input with an unread dot and idle 4d; Lint the stylesheets under Working; under Ready for review, Image audit with a warning mark, Hero image alt text with a check, and Deploy watcher with a terminal mark and idle 4d">
  <img src="docs/task-header-idle.png" width="420" alt="Deploy watcher open in the tasks panel, its header saying Idle · background command running · turn ended 4d ago; its session below says 1 shell still running">

  A dot marks a task that asked something you haven't
  seen since you last opened it; a task that finished tells the chat instead ([task events](#task-events)). Click a task to open it live. Press the left arrow
  on an empty prompt to return to the list. Each channel's panel keeps its place: switch to another
  channel and back, and it shows the task you had open (or the list, if you went back to it), even
  after Herdr restarts. **+** starts a new session in the projects folder. The
  check mark resolves a task: it moves to the Resolved list, and the session is not stopped or deleted.
  A resolved task comes back to the active list when it starts another turn: you type in it, a
  message is sent to it, or it starts one itself.
  A task's `···` menu (or a right-click on it), the pencil in an open task's header, or a click on
  its name there renames it. The rename reaches Claude Code itself, so `claude agents` shows the same
  name, and the task's copies take it too. **Move to channel…** in the same menu moves the task to
  another channel, as it is: its name, whether the chat watches it, and resolved or not.

  <img src="docs/task-view.png" width="420" alt="A task opened live in the tasks panel: its header has the task's name, Needs input, and Rename, Resolve and Close buttons; below, the task's Claude Code session asks which homepage headline to use, with three options to choose from">

  <img src="docs/task-menu.png" width="420" alt="The tasks panel in #website with Build pricing page working and two tasks ready for review, Draft the launch notes and Pick a hero headline; a task's menu is open over the second, offering Rename, Move to channel… and Resolve">

  <img src="docs/task-move.png" width="420" alt="The same tasks panel after Move to channel…: a small list of the other channels, launch, design and ops, each with its icon, opened beside Pick a hero headline">

- **Spaces: plain Herdr.** Below the channels is Herdr's own **Spaces** list, the same one Herdr's
  own layout shows, for a shell, a plain Claude Code session or anything else Herdr runs. It works as
  it does in Herdr: click a space to show it, right-click it to rename or close it, drag to reorder,
  and **+** makes a new one. The `channels` space in it is where the chats live; clicking it goes
  back to the selected channel.

  While a space is shown, the window is plain Herdr: Herdr's own tab bar replaces the channel's bar,
  with its **+** menu (a terminal, Claude Code or another installed agent, or a new space) and its
  **Files** and **Changes** panels. The tasks panel folds away and comes back when you select a
  channel again. Herdr's keys work as usual, and picking a space with them (⌃1-9) shows it the same
  way.

  How Herdr's spaces work: a space is a place to work on one machine, holding tabs, and each tab holds
  terminals side by side. A new space starts where the space you were in is (else in that machine's
  home folder), and a space nobody named is called after the folder its first terminal is in now, so
  `cd` into a project and the space takes its name. Spaces keep running when you switch away, and
  Herdr's own layout (`layout.switch`) shows the same ones. A Claude Code session started in a space
  isn't a channel task; `channels file <channel> <session>` files it into a channel.

  <img src="docs/spaces.png" width="720" alt="The channels window showing a Herdr space: Herdr's spaces list under the channels with channels and acme-website, acme-website selected; Herdr's tab bar above the main area with a zsh tab, a Claude Code tab and the plus, Files and Changes buttons; the Claude Code tab shows a plain Claude Code session beside a shell with the repository's git log">

### Task events

The chat's tab runs `channels chat <channel>`. This starts the chat's Claude Code session and a small
listener alongside it. Every 3 seconds the listener reads Claude Code's records of the channel's
tasks (`~/.claude/jobs` and `~/.claude/sessions`). A task finishing, or stopping to ask a question
or show a permission prompt, is an *event*.

**Which events reach the chat: the notice gate.** Each notice costs the chat a turn, so a gate decides
first, on its own: it tells the chat what needs it, and keeps out the rest, including what you already
saw. Nothing is saved up for later. It goes in this order, and the first rule that matches wins:

| # | If | Then |
|---|---|---|
| 1 | The chat [registered](#registrations) for this event | It wakes the chat, whoever started the turn. |
| 2 | It's a question, permission prompt or Codex approval the task shows | It wakes the chat ("needs you") if the chat started that turn and you don't have the task open; otherwise the panel only. |
| 3 | You started the turn yourself, by typing in the task's view | The panel only: you were there. |
| 4 | You had the task open in the panel when it ended | The panel only: you saw it. |
| 5 | You sent the turn from the panel (**Send message…**) | The panel only. |
| 6 | The chat's turn failed | It wakes the chat. |
| 7 | The chat's turn ended asking something | It wakes the chat ("needs you"). |
| 8 | Your rules say otherwise (below) | The panel only, or it wakes the chat. |
| 9 | The chat's turn finished | A judge decides. |

Who started a turn: the chat asked for the task's first turn (`channels start`), and for each turn it
sends with `channels send`. The store keeps each ask
on the task, and the first turn end after it answers it. A turn with no ask before its end is one you
started. Say the task gives a long report and you type "rephrase that more concisely" in its view:
the chat hears about the report and never about the rephrasing. Codex and cloud tasks work the same way.
A task filed into a channel (`channels file`) or started empty from the panel has no ask until the
chat sends it something. The panel says which task is open with `channels viewing` (every minute while
it stays open).

**The judge.** An ordinary finish of a turn the chat asked for goes to a small `claude -p` call on
your own Claude sign-in (Sonnet by default; it takes a few seconds and costs about half a cent). It
gets the chat's ask, the task's report, the chat's last few messages and your rules for the channel,
and it answers *wake* (the goal is reached, a next step the chat planned can start, or a problem turned
up) or *skip* (polish, rephrasing, small follow-ups, "done, nothing notable", or what your rules say
to leave out). A skipped finish shows in the panel as ready for review, like any other; the chat never
hears of it, and `channels read <session>` has it if you ask the chat. The judge runs with no tools, no
MCP servers, no settings and no saved session, in an empty folder. Every text it reads goes in a marked
data block, and its answer is checked against a schema, so a task's report can't steer it into anything
but those two answers. When it can't answer, the finish is skipped. After three failures in a row it
rests for an hour, and so it does past 30 calls an hour in one channel. `CHANNELS_JUDGE=off` turns it
off (those finishes are skipped); `CHANNELS_JUDGE_MODEL` picks another model.

**Your rules** are optional. The channel menu's **Notifications** (or `channels notify <channel> --set -`)
holds plain-words rules, one per line, and you can also just tell the chat ("stop telling me about small
edits"): it updates them.

<img src="docs/notify-dialog.png" width="480" alt="The Notifications dialog for #website: a line saying when the chat hears about the channel's tasks, then the rules quiet 19:00-8:00; don't bother me with rephrasings or small copy edits; wake me when a PR is opened; and a hint listing the rules understood as is, above Cancel and Save">

| Rule | Read by | What it does |
|---|---|---|
| `all` | the gate | Every finish of a turn the chat asked for wakes it, with no judge. |
| `only when blocked or failed` | the gate | Only failures and questions wake the chat. |
| `quiet 18:00-8:00` | the gate | In those hours, only failures and questions wake the chat. |
| `don't bother me with rephrasings or small edits` | the judge | Such finishes are skipped. |
| `wake me when a PR is opened` | the judge | A finish that opens a PR wakes the chat. |

**Why a task's event did or didn't reach the chat:** `channels why <session>` shows the gate's last
decisions on it. Every decision is also a line in `gate.jsonl` beside the store.
`docs/notice-gate-design.md` has the design and the research behind it.

A notice is said once and only while it is news: one still waiting after a day, one of a dismissed task,
and one the chat already has are dropped, whatever program left them in the store.

**A task's finish that the gate lets through** reaches the chat as a one-line notice, the way a subagent's result reaches
the session that started it:

```
← tasks: Task "Draft the launch notes" (studio/f131909d-…) finished: Drafted NOTES.md with the launch…
⏺ The "Draft the launch notes" task is done: the checklist line is in acme-website/NOTES.md.
```

Claude Code holds the notice until the chat is idle, so it never cuts into an answer. Then the chat
takes a short turn: it says what matters in a line or two, ties it to what you were talking about
when it bears on it, and otherwise just acknowledges it. The task's full report stays in
`channels read <session>`. A finish gets no dot; the task shows as ready for review in
the tasks panel.

The notice travels through a Claude Code channel (an MCP server that pushes messages into a session): `channels chat`
starts the chat with `--mcp-config` for `channels notices <channel id>`, a small MCP server that
pushes each queued notice. Claude Code loads a channel server of your own only with
`--dangerously-load-development-channels`, and asks to confirm that at every start; the chat's
listener answers it. The listener then checks the chat's transcript for each notice it pushed. One
that hasn't arrived a minute later, once the chat is idle (an older Claude Code, or an account where
an administrator keeps channels off), is typed into the chat as a `[task notice]` line instead.

**A task that ended a turn the chat asked for asking for something** (a question, or a hand-off such as "Task A is
done. Please start B and C") reaches the chat as a one-line notice too, through the same channel, once
per blocked turn:

```
← tasks: Task "Draft the launch notes" (studio/f131909d-…) needs you: Should the notes go in NOTES.md or the README?
```

What it asks is the task's question, or, when Claude Code recorded none, the end of its last message,
cut to the notice's length. The chat acts on the request only when it is what you already set up for
the channel (say, "when A is done, start B and C"); otherwise it puts it to you in a line or two. The
task also gets its dot in the panel and shows under *Needs input*, where you open it and answer it in
its view, and the question doesn't ride along with your next message too: the notice already told the
chat.

**A task that shows a question or a permission prompt** (Claude Code's AskUserQuestion, or a request
to run something) in a turn the chat asked for is a notice too, saying what it asks:

```
← tasks: Task "Landing page" (studio/b982f886-…) needs you: asks: What color should the logo box be? (Indigo · Teal · Coral)
← tasks: Task "Landing page" (studio/b982f886-…) needs you: wants permission for Bash: curl -s file://…/index.html | head -3
```

<img src="docs/answer-in-chat.png" width="440" alt="The #website chat. It says the hero-section task wants a headline, lists two, Build what's next, faster and Everything you need, all in one place, and says it would go with the first. The reply: The first, but make it Build what's next. The chat says the task has the answer and is writing the hero; then a one-line tasks notice, and the chat says the task finished with the new headline in index.html.">

The chat puts it to you, one question at a time, and your answer goes back to the task, which carries
on with the same turn: `channels send <task> -` answers a question with your words (or declines a
permission prompt, with your words as what to do instead), and `channels approve <task> allow|deny`
says yes or no to a permission prompt. `channels read <task>` shows the whole question with its
options, or what the prompt would run. A prompt in a turn you started in the task's view, or while you
have the task open, stays in the panel: you were there, unless the chat registered for it (below).

How an answer gets into a running task: `channels start` launches a Claude Code task with a
`PermissionRequest` hook in its `--settings` (`channels prompt-hook`; Claude Code keeps the flag when
the task resumes, and your own settings files are not touched). Claude Code runs the hook when the
task is about to show either dialog. The dialog shows in the task's view as usual, and the hook holds
it in `<store>/prompts/` until `channels send` or `channels approve` writes an answer for that exact
prompt; whichever answers first, the view or the chat, wins. The hook never decides anything on its
own, and an answer from the chat allows that one call only, never a standing rule. A task filed with
`channels file`, or started before this version, has no hook: you answer its prompts in its view, and
`channels read` says so.

A cloud task can't be told apart this way: claude.ai's list says only that it waits on you
(`requires_action`), for a question or a permission prompt alike, so both are a notice.

An earlier version let a prompt ride along with your next message instead of telling the chat. The
chat keeps the `UserPromptSubmit` hook that did it (`channels pending <channel> --hook`), so what an
older version left waiting is still delivered once, and goes once its task has moved on.

<a id="registrations"></a>
A registration asks for the chat to be woken by a task's next matching event:

```
channels watch <session> --wake-on finish|question|any [--why <text>]
channels start <channel> --wake-on finish|question|any <brief | ->
channels send <session> --wake-on finish|question|any <text | ->
```

`question` matches a question or permission prompt, `finish` a task finishing, and `any` either.
A registration skips the gate: it also brings the finish (or question) of a turn you started in the
task's view, or one the judge would hold, and adds its `--why` to the notice.
A registered event arrives as the same one-line `← tasks:` notice as any other, never as a typed
message, and the chat takes a turn on it; it runs `channels read <session>` when it needs the task's
whole message. A registration is used up when it fires; `--wake-on none` cancels one. `--why` ends the
notice as `(you asked to hear: …)` (for example, the words the user used to ask to be told). The chat registers when it
judges it should hear about a task, for example when it waits on a task's answer to report back, or
when you ask it to tell you about one.

An event identical to the last one recorded for its task is dropped at every level: no notice, no
dot, no ride-along, no wake, and a registration keeps waiting. That covers a task that did more work but
ended with the same final message, the same question asked again, and a task stopped while it
waited on a question (as `send` does). The store records what each task was last seen as, so
events that happen while the chat is closed are delivered when it next opens, and none arrives twice.

Anything typed into the chat starts a turn, so a prompt that another tool types into it on a
schedule is a wake by nature, and the waiting events ride along with it too.

To see what the listener would do right now, run `channels listen <channel> --once` (it records what
it does). `channels pending <channel>` shows what waits for the chat's next message without taking
it, and `channels seen <session>` clears a task's dot.

### Messages into a task

A task the [session host](#the-session-host) runs takes each message as soon as it is sent, mid-turn
too, as the line `#design chat — …`. What follows is about a task that runs in a terminal or as a
background session: on a store on another machine, or not moved yet.

`channels send` (the chat, or the tasks panel) hands a Claude Code task its message as one line in
the task's view, `← channel: #design chat — …` with the user's words as they said them, the way
task notices reach the chat. It
arrives whether the task is idle or in the middle of a turn, and the task isn't stopped; a task that
has stopped is started again for it (with no prompt), and the line is its first input. A task gets
messages only this way, never as text typed into it, as its prompt on a resume, or in a copy.

A message always arrives. It is queued in the task's inbox first (`feed/<session>/` in the store) and
handed over once the task is up with its channel on. Usually that is at once, and `send` answers
`Sent to …`. When the task can't take it this moment, `send` answers `Queued for …` with the reason,
and the message is delivered by itself as soon as the task can take it, in the order sent: `send`
starts `channels deliver <session>` for that, which stays until the queue is empty, and the minute's
tick starts one for anything still waiting (after a restart, say). Nothing has to be sent again. What
makes a message wait:

- the task is mid-turn, or shows a prompt, as a background session without the channel (see below):
  it gets the message when that turn ends;
- such a session has background work running (a command, a subagent): the work gets two minutes to
  finish (`CHANNELS_BG_WORK_MS`), then the session moves all the same, and a second line tells the task
  that what it had running was stopped;
- a Claude Code process of the task is still ending, or its terminal didn't start: tried again every few
  seconds;
- its channel doesn't take the line: offered again, and after two misses the task, its turn over, is
  restarted on the same session.

A task in a terminal of its own whose terminal is gone while another process still runs its session
(the background job it once moved from, woken again from Claude Code's own list) is put right the same
way: that process is stopped once its turn is over, and the task starts again in its terminal. A
message pushed into a task that just started is looked for in its transcript, and pushed once more if
Claude Code dropped it while starting.

This uses a Claude Code channel, the task's own feed, and how a task
runs depends on whether the Mac's managed settings approve that channel:

- **Not approved** (the default, and what an organization-managed Mac gets): each Claude Code task
  runs in a Herdr terminal of its own that stays open but out of sight, with the feed as a
  development channel. Claude Code warns about a development channel each time one starts, and
  `channels` answers that for it, as it does for the chat's notices. Opening the task in the panel
  shows that same terminal. Quitting Herdr stops running tasks; a message to one, or opening it,
  starts it again on the same session.
- **Approved**: each task is a Claude Code background session (`claude --bg`), with the
  `channel-messages` plugin (this repo's `plugins/`, which install.mjs installs, off for your own
  sessions) as its channel. Background sessions keep running when Herdr quits, but they only load a
  channel the managed settings approve: a background session drops a development channel.

Which one a task gets is decided when it starts. A task that runs as a background session without
the channel where tasks now run in hidden terminals (one started before they did) moves into a hidden
terminal of its own, on the same session, the first time a message comes for it or a Refresh restarts
it: its own background process is stopped (and, should it outlive `claude stop`, ended), and the same
conversation goes on in the terminal, with its name, permission mode and model. It moves once its turn
is over; while it works or shows a prompt, a message for it waits in its inbox and is delivered when
the turn ends (see above). A task that can't get the channel at all (`CHANNELS_TASKS=bg` where the plugin isn't
approved) isn't sent anything either, and `send` says why. `CHANNELS_TASKS=bg` or `terminal` in the environment of `channels` picks one regardless. To
approve the plugin, as an admin of the Mac:

```sh
sudo mkdir -p "/Library/Application Support/ClaudeCode"
sudo tee "/Library/Application Support/ClaudeCode/managed-settings.json" >/dev/null <<'EOF'
{ "channelsEnabled": true,
  "allowedChannelPlugins": [{ "plugin": "channel-messages", "marketplace": "herdr-channels" }] }
EOF
```

If that file already exists, add the entry to its `allowedChannelPlugins` instead of replacing it.
Tasks started after this are background sessions; tasks already running keep the way they started.

On a Mac whose Claude Code settings an organization manages, that local file is ignored: Claude Code
reads one managed tier, the first it finds of server-managed settings, an MDM profile, then
`managed-settings.json`. The organization's admin turns it on in their own managed settings instead:
`"channelsEnabled": true`, and the entry `{"plugin": "channel-messages", "marketplace":
"herdr-channels"}` added to what `allowedChannelPlugins` already lists (that list replaces
Anthropic's default one, so keep the entries it has). If they set `strictKnownMarketplaces`, it must
also let in the local `herdr-channels` marketplace that install.mjs registers. Without that, tasks
run in their own hidden terminals, as above.

![A task opened in the tasks panel: its own Claude Code session, showing messages from the channel's chat and panel as plain "← channel: #reviews chat — …" lines, each answered in turn](docs/task-terminal.png)

## The web app

The web app is your channels in a browser: chats and tasks as a chat page, with no terminal on
screen. The installer keeps it running at `http://localhost:4780`; `channels web` starts it by hand.

```
channels web            # then open http://localhost:4780
channels web --open     # …and open it in your browser
channels web --port 5000
```

<img src="docs/web-chat.png" width="720" alt="The web app on #storefront. Left, the channel list with storefront selected and an orange 1 beside it. Middle, the chat as message bubbles: your message on the right asking for a task named pickup window, a folded line Ran a command, a label for the task pickup window marked Needs you in orange, the chat saying the pickup window task asks how long an order is held, with the task's name as a link and the two options listed, and two reply buttons, 3 days and 7 days, above the message box.">
<img src="docs/web-task.png" width="720" alt="The #storefront chat with the pickup window task open beside it. In the chat, the task's label marked Needs you, the chat passing the task's question on, and two reply buttons, 3 days and 7 days. In the task: its name and Needs you at the top with buttons for more, resolve and close, its question under that, labels for the folder shop and the branch main, its brief in a dashed box, a folded line Ran a command, then the question as a form with the options 3 days and 7 days, each with a line of detail, a Send button, and a box to answer in your own words that shows the model.">

- **The chat is a conversation.** What you and the chat said shows as bubbles. The chat's work in
  between (commands, files read, edits) folds into one line, such as "Ran 2 commands, edited a file",
  that opens to the steps. While a turn runs you see what it is doing, and **Stop** interrupts it.
- **No terminal.** With the channels' own store on this Mac, channel chats and Claude Code tasks are
  run by the [session host](#the-session-host): their replies appear as they are written, a message
  sent while one works is read mid-turn, and each comes back by itself after a crash or a restart of
  the Mac. When one can't answer, a line above its message box says why.

  <img src="docs/web-host-notice.png" width="720" alt="The #cafe chat in the web app: a message asking for a door sign, the answer We now open at 7 a.m. on Saturdays, and above the message box the line: The session host isn't running on this computer, so this chat can't answer. Installing channels again (node install.mjs) starts it.">
- **A task shows up where it happened.** When the chat starts a task, and each time a task reports,
  a label with the task's name and where it stands (Working, Needs you, New replies, Ready for
  review) sits in the chat at that point. The label follows the task: an old one shows today's state.
- **Links work.** A task's name in what the chat writes is a link that opens the task beside the chat,
  and `#name` of a channel opens that channel. Every view has its own address, so Back, reload and a
  copied link all land on the same thing:

  | Address | Shows |
  |---|---|
  | `/everything` | The Everything chat |
  | `/c/<channel>` | A channel's chat |
  | `/c/<channel>?pane=tasks` | …with its task list open |
  | `/c/<channel>?pane=tasks&task=<task id>` | …with one task open (a task that moved is found in its new channel) |
  | `/c/<channel>?m=<message>` | …scrolled to one message |

- **Answering a task.** When one task waits on a question with options, they appear as buttons under
  the chat's last message: a click sends that word to the chat, which passes it on. Or open the task
  and answer there: pick an option, allow or deny what it asks to do, or type.
- **Answering the chat itself.** When the chat asks you a question with its question tool, or asks
  leave to do something, that shows above the message box: the question as a form, one question at a
  time (pick, or type an answer), or **Allow once** / **Deny** for a permission, where typed words
  decline it and say what to do instead. A chat started before this version holds its prompts once it
  has restarted.

  <img src="docs/web-chat-question.png" width="720" alt="The #storefront chat in the web app with a form above the message box: How long should an order be held for pickup?, the options 3 days (Frees shelf space sooner.) and 7 days (Fewer missed pickups.), a Send button, and the message box saying Or answer in your own words.">
- **Pictures and notifications.** Pictures a session makes or reads (a screenshot, a chart, an image
  file) show as thumbnails under its work. While the page is open but not in front of you, something
  that newly needs you, a task with new replies or a finished chat turn is a notification from your
  browser, which asks your leave at your first message.

  <img src="docs/web-pictures.png" width="720" alt="The #design chat in the web app: a message asking it to look at an image, the folded line Read a file with a thumbnail of the image under it, and a question above the message box, which parts of the screen should be tidied, with Sidebar and Task panel ticked in their boxes, Header not, the words Pick one or more, and a Send button.">
- **When only the terminal can answer.** For a chat or a task still in a terminal. A dialog Claude Code draws only in a terminal (a sign-in, an
  MCP server's question, a settings screen) is said above the message box, with **Close it** for a
  chat; words sent while one is open are held back, not typed into it.

  <img src="docs/web-waiting.png" width="720" alt="A form above the web app's message box: The chat is waiting on something only its terminal shows. Claude Code says: dialog open. This page can't draw that. A button, Close it, and the words Closing is pressing Esc there.">
- **Plans.** When the chat or a task asks to start on a plan, the plan shows whole above the message
  box, with **Start on the plan** and **Keep planning**; typed words say what to change. It stays in
  the conversation, marked approved or not.

  <img src="docs/web-plan.png" width="720" alt="The #storefront chat in the web app with a form above the message box: The chat has a plan. Start on it?, then the plan, headed Cart total: multiply price by quantity, with three bullets, and the buttons Start on the plan and Keep planning, beside the words Or say what to change below.">
- **When a request fails.** An error that ends a turn (the API overloaded, a usage limit, a sign-in
  that ran out) shows as an error and not as an answer, with what to do about it and a button that
  puts your message back in the box. A task that won't start at all is tried a few times, then marked
  Stopped with the reason; your message waits for the next one you send.

  <img src="docs/web-task-gave-up.png" width="420" alt="The task Order form open in the web app, marked Stopped. Under its name and again above the message box: It didn't start, 4 times in a row: Claude Code process exited with code 1, error: unknown option '--experimental-sandbox'. Its messages are kept; send one to try again.">

  <img src="docs/web-error.png" width="720" alt="The #storefront chat. The plan is in the conversation, marked Approved, with the chat's answer under it. After a further message, a block with an orange border headed It stopped on an error says API Error: 529 Overloaded, a server-side issue, and has a button, Put my message back.">
- **A task, up close.** An open task is where the code work shows. Under its name: the project folder
  it works in, its branch, and a link for each pull request its conversation names. A folded line of
  work opens to every step in full: a command and what it printed, an edit as the lines taken out and
  put in. The message box shows the model the task runs on, and **Stop** while it works, for a task
  the session host runs or one in a terminal of its own. What you type there shows at once, as your own
  message, and a hosted task's reply grows as it is written.

  <img src="docs/web-task-working.png" width="420" alt="A task named Autumn menu copy open in the web app, its header saying Working, with labels for the folder shop and the branch main. Your message asks for a note under each dish on what to pour with it; below it the reply is being written, Roasted Squash Soup finished and Apple and Sage Pork Chop part way through a sentence, then a Working line. The message box shows the model Haiku and a Stop button.">

  <img src="docs/web-task-steps.png" width="720" alt="A task named Cart total counts quantity open in the web app, Ready for review. Under its name, three labels: the folder shop, the branch fix-cart-qty, and a link shop #12. Below, a line Ran 2 commands, edited a file is open: Edited src/cart.js with a red line taken out and green lines put in, then Ran Run test after adding comment with the command node test.js and its output ok, then the commit command. The message box at the bottom shows Opus 5.5.">
- **Files and pictures.** Paste a picture, drop files on the chat or a task, or pick them with the +
  button: they wait in the message box as chips and go with the message. A pasted text of more than
  80 lines becomes a file too. They are kept in the store's `uploads` folder for 30 days (25 MB a
  file at most), the chat or task reads them from there without asking, and a picture shows in the
  conversation as a thumbnail that opens large.
- **A menu on every message.** Right-click a message, or press and hold it: reply to it (or to the
  words you selected), copy it, copy it as Markdown, copy a link to it, copy a code block, or edit
  one of your own and send it again. The same three as buttons when the pointer is on a message.
  Channels and tasks have a menu of their own; Shift with a right-click gives the browser's. ↑ in
  an empty box brings back what you sent, one further back each time, and ↓ comes forward.

  <img src="docs/web-message-menu.png" width="720" alt="The #storefront chat. A message of the person's has a picture above it, a green thumbnail reading BLUE 42, and asks what two words are written in the image; the chat read the file and answered BLUE 42. A menu is open on that answer: Reply to this message, Copy message, Copy link to message. Below, a message that replies to it shows the quoted words BLUE 42 above Say only: got it.">
- **Skills and commands.** Type `/` at the start of a message (or press the / button) for the
  skills and commands that chat or task has: your own skills and commands, the project's, the
  plugins', and Claude Code's own, each with what it is for. The list is Claude Code's, asked for
  in the folder the session works in. Keep typing to narrow it, ↑ ↓ to move, Enter or Tab to pick,
  Escape to close. A picked command waits in the box for its arguments; Enter runs it in the
  session, and what it prints shows in the conversation. The model named in the message box is a
  button: it switches the model for that chat or task only. `/mcp` opens the session's connectors
  and MCP servers, to reconnect one or turn it on or off, and `/usage` the plan's limits. A
  command that only draws a screen in a terminal is left out of the list or asks for its argument
  (`/effort high`), and one typed anyway is answered with why it can't run here. A command or word
  that would swap or end the session under the app (`/clear`, `/resume`, `/rewind`, `/exit`,
  `/logout`, a bare `exit` and the like) is never sent: a channel's chat is one long conversation,
  and the app says so in a line. A task that has no terminal
  of its own takes its skills, and none of Claude Code's own commands.

  `/status`, `/permissions`, `/memory`, `/hooks`, `/plugin` and `/add-dir`, which only a terminal
  drew, open one view of the chat's or task's Claude Code with a tab for each: add and remove
  permission rules and the folders it may also work in, edit the `CLAUDE.md` files and what it
  remembers, see the hooks, and switch plugins on and off. They write Claude Code's own files, on
  the computer the app runs on.

  <img src="docs/web-permissions.png" width="720" alt="The web app with a dialog open over the #cafe chat, titled Claude Code in this chat, with tabs Status, Permissions, Memory, Hooks and Plugins, Permissions picked. Three boxes of rules: This folder, only you, with Bash(npm test:*) allow, Bash(git push:*) ask and a folder; This folder, shared, with Read(.env) deny; Everywhere, with WebSearch allow. Each has a cross to remove it. Under them a field for a rule or folder, a list to say how to add it, and an Add button.">

  <img src="docs/web-slash.png" width="720" alt="The #storefront chat in the web app with /co typed in the message box. Above the box a list of commands, each with what it is for: /code-review, lit, then /compact, /config, /context, /usage, and others whose names hold co, one of them marked synced. Its foot says arrows to move, Enter or tab to pick, esc to close. The message box has a / button, lit, and the model, Sonnet 5.5, with a small arrow.">
- **Talking.** Hold Space in an empty message box (or with the keyboard nowhere) and talk; let go
  to finish, Escape throws it away. The microphone button does the same by clicks. The words are
  made by the browser's own speech recognition (in Chrome that is the browser maker's service, so
  the sound leaves the computer), and nothing is sent until you press Enter.

  The arrow beside the microphone button picks which microphone is listened to, and the browser
  remembers it. A microphone that gives no sound at all (a closed laptop's own, say) is named as you
  talk and after. Chrome can be handed a microphone this way; Safari only listens to the system's
  default, and the menu says so.

  <img src="docs/web-voice.png" width="720" alt="The message box of the #storefront chat while listening: a chip for a pasted image waiting to be sent, the words does the banner still overlap the card button as they are heard, and under them moving bars, Listening, the name of the microphone, Fake Default Audio Input, and Let go of Space to finish, esc throws it away. The microphone button is lit, with a small arrow beside it.">

  <img src="docs/web-mic.png" width="720" alt="The message box of the #storefront chat while listening, spoken words in it, with Listening, the name of the microphone listened to, Fake Default Audio Input, and how to finish. A menu titled Microphone is open above the arrow beside the lit microphone button: System default (Fake Default Audio Input), ticked, then Fake Audio Input 1 and Fake Audio Input 2.">
- **Getting around.** ⌘K (Ctrl K) opens a box to go to any channel, task or page by typing part
  of its name; the ones that need you come first. ⌘. opens and closes the tasks, Escape in the message
  box stops what is running, and ⌘/ lists every key. When you have scrolled up, a button brings
  you back to the latest message and says when new ones have arrived. A block of code names its
  language and has a Copy button.

  <img src="docs/web-switcher.png" width="720" alt="The web app with a box open over the #storefront chat, the word run typed in it. Under it: the task Runbook for a stuck queue, marked Ready for review in #ops, and two pages, Runbook: the queue is stuck and Which server is running out of disk, each marked Page in #ops. Its foot says arrows to move, Enter to open, Esc to close.">
- **Shell commands.** A message that opens with `!` is a shell command, as in Claude Code: `!git status`
  runs at once, without asking, in the folder the chat or task works in. The box turns to a
  monospace line and says so while you type. What it prints appears under it as it is printed, for
  as long as it runs, with **Stop** beside it, so a login that shows a number to confirm shows it
  while it waits. A command that asks something is answered in the line under its output (a
  password stays hidden). When it ends, the chat or task is handed the command and what it printed,
  and answers. Each command runs on its own, so a `cd` doesn't carry over, and a full-screen program
  (an editor) can't be drawn.

  <img src="docs/web-shell-running.png" width="720" alt="The #storefront chat with a command running: under the bubble !./deploy.sh, a card headed Running with a Stop button shows Signing in, Confirm 42 on your phone, a download bar at 100% and the question Deploy to staging? (y/n), then a line saying Waiting for your answer and a box to type it with a Send button.">

  <img src="docs/web-shell.png" width="720" alt="The #storefront chat with two shell commands in it, each a monospace bubble that opens with an exclamation mark: one whose block under it is headed Shell, failed and says No such file or directory, and one whose block headed Shell lists a commit and a file, each followed by the chat's answer. The message box holds !git -C shop status --short in monospace, under the line Shell command: runs in this chat's folder, and the chat sees what it prints.">
- **What runs beside the turn.** Above the message box, in the chat and in a task, a strip shows
  what the session has going: its to-do list (how many are done and the one in hand; open it for
  the whole list), each helper it started (what it is doing now, how long it has run, and its steps
  when opened), each command left running (its latest line, and its output when opened) and each
  workflow (its phases and the helpers in each). They stay after the turn ends, under "Still
  working in the background", until each one finishes. One drops off as soon as it has ended,
  however that happened: it finished, the session stopped it, or the session was restarted or its
  process went away and took it along (nothing a session leaves running outlives its process).
  One that has run for more than a day counts in days ("2d 4h"). Afterwards a helper's step in the folded
  line opens onto what it did and what it reported.

  <img src="docs/web-background-work.png" width="720" alt="The #storefront chat after its turn has ended. Above the message box a strip headed Still working in the background has three rows, each with a turning ring and how long it has run: the helper Hoodie pages, opened to show its three steps so far; the helper Tee pages; and the command Check the product pages, whose latest line says checked page 7 of 12.">

  <img src="docs/web-todo.png" width="720" alt="The #storefront chat with the strip above the message box showing a To do row, 1 of 4 done, Checking the tee pages, opened to the list: Check the hoodie pages ticked and struck through, Checking the tee pages with a turning ring, then Run the page check and Report still to do.">
- **Pages: everything published, in one place.** **Pages** in the sidebar shows every page a chat or
  task has published, in every channel (archived ones too), newest first and each drawn small, with
  its channel, what made it and when. A dot marks one you haven't opened, or that was published
  again since you did, and the sidebar's Pages row carries the dot while there is one. Narrow it to
  one channel with the row at the top, or type to find a page by its name, its channel or the task
  that made it. Click a page (or move with the arrow keys and press Enter) and it opens beside the
  list; the arrows keep moving through the pages while it is open, and Escape closes it. The open
  page's header names the chat or task it came from: click that to go there, with the page beside
  the conversation. ⌘K finds a page by name from anywhere.

  <img src="docs/web-pages.png" width="720" alt="Pages in the web app, selected in the sidebar with a dot beside it. At the top a box to find a page and a row to pick a channel: All 14, #storefront 6, #ops 4, #research 4. Under Today, five pages each drawn small with its name, its channel, what made it and how long ago: Search speed, week by week and Pricing page: three layouts, both in bold with a dot; Where checkout loses people, updated once; Cart badge: before and after; Deploys this month. Under Yesterday, two more.">

  <img src="docs/web-pages-open.png" width="720" alt="Pages with one page open. On the left the pages as a narrow list, each a small picture with its name, channel and age, the first one outlined. On the right that page full size, Search speed, week by week, a chart and three figures. Its header names the task it came from, Search is slow on big catalogs in #storefront, as a link, with an arrow to claude.ai and a close button.">
- **Pages a chat or task publishes (Claude artifacts).** When a chat or a task publishes a page with
  Claude Code's Artifact tool, the page shows in the conversation as a card, already drawn, once for
  each artifact and where it was last published. Click the card, a link to it in a message, or its row
  under the pages button at the top of the channel (it appears once the channel has one; its last
  row, **All pages**, opens Pages on that channel), and the page
  opens beside the conversation: beside the chat for the chat's page, and in the chat's place for a
  task's, with the task still beside it. A page published while you are in the chat opens by itself
  when nothing else is open there, and an open page redraws when it is published again. Escape, or
  the ✕, closes it; the arrow opens it on claude.ai, where it is shared and commented on.

  <img src="docs/web-artifact.png" width="720" alt="The #storefront chat in the web app, with a page open beside it: Pricing page: three layouts, three plans at $9, $29 and $79 a month. Its header has the page's name, an arrow to open it on claude.ai and a close button. In the chat, under a line Wrote 2 files, a card shows the same page small, outlined because it is open, named Pricing page: three layouts.">

  <img src="docs/web-artifact-task.png" width="720" alt="A task named Cart badge shows the wrong count open in the web app, Ready for review. In the chat's place is the page it published, Cart badge: before and after, two paragraphs and a table headed Before and After. In the task, under its brief and a line Wrote 2 files, a card shows the page small, then a message saying it is published with a link to claude.ai.">

  <img src="docs/web-artifact-list.png" width="720" alt="The #storefront chat with the pages button at the top pressed and its list open, Pages in #storefront: six pages, each with the chat or task that made it and how long ago, from Search speed, week by week (the task Search is slow on big catalogs, 4m) to Shipping cost calculator (2d), and under a line, All pages. In the chat below, the card of Pricing page: three layouts shows the page small.">

  claude.ai doesn't let another site show its pages in a frame, so the app draws the page itself
  from the file the session published (it keeps a copy in the store's `artifacts` folder when it
  sees the publish). The copy runs in a frame that can do what claude.ai lets a page do (its own
  scripts, the same libraries and fonts) and can't reach the app, the store or the network. Three
  kinds can't be drawn that way and open on claude.ai instead, in a window beside the app: an
  artifact made from a type (a dashboard, a design canvas, a slide deck, a document), a page that
  uses claude.ai's own data or connectors, and a page whose file was gone before the app saw it.
  Pages of tasks on another machine are shown when the app runs [on a server](#the-web-app-on-a-server)
  whose command can fetch them.

  Publishing is Claude Code's Artifact tool, and an account may not have it: an organization can
  turn artifacts off for its members, Claude Code's `enableArtifact` setting can, and a session
  that runs through Bedrock, Vertex or Foundry has none. The app then says so where the pages would
  be, with the reason, instead of showing nothing: in the conversation when a publish is refused,
  and in Pages. Nothing in the app can turn them on; an admin of the organization can.

  <img src="docs/web-artifact-off.png" width="720" alt="The #storefront chat in the web app. First a page published earlier, Where checkout loses people, as a card. Then, under a message asking to publish a page too and a line Wrote a file, a card with a dashed outline says This page wasn't published: Your organization has turned artifacts off for this Claude account. An admin of the organization can turn them on in its Claude settings. Below it the chat says it couldn't publish the page. At the foot of the channel list: studio, this computer, and the version the app runs, Channels 2.23.1.">
- **When it can't reach the computer.** If `channels web` stops or the computer sleeps, a bar under
  the channel's name says so and the page keeps trying; it clears by itself when the server is back.
  A message sent meanwhile isn't lost: it stays in the box, with a line saying nothing was sent.

  <img src="docs/web-not-answering.png" width="720" alt="The #storefront chat with a bar under the channel's name: Channels on this computer isn't answering. Trying again. If it was stopped, start it with channels web. The sidebar's foot says studio, not answering. In the chat, a message with a bullet list and its answer pong, then a message, a folded line Ran a command, and a small line You stopped this. Above the message box a red line says Channels on this computer didn't answer. Nothing was sent, and the box still holds the words this must not be lost. A task is open beside the chat.">
- **The tasks panel.** Tasks grouped as Needs you, Working, Ready for review and Resolved (folded).
  **Add a task…** at the bottom starts one from a line of text. In an open task, the tick resolves it,
  and **···** has **Rename** and **Move to** another channel (the address follows the task).

  <img src="docs/web-task-menu.png" width="720" alt="A task named Cart total counts quantity open beside the #storefront chat in the web app, its ··· menu open with Rename, and under Move to, the ops channel.">
- **New channel** in the sidebar makes one. A channel's name at the top opens its menu: **Channel
  settings** (its icon, its name, its instructions, which the chat reads each time it starts, and
  [when tasks interrupt the chat](#task-events)),
  **Copy link** and **Archive channel**.

  <img src="docs/web-channel-settings.png" width="720" alt="The Channel settings dialog in the web app, over the #ops channel: an Icon box with a tools emoji, the Name infra, Instructions reading Servers and deploys. Ask before touching production., a line saying the chat reads this every time it starts, a box headed When tasks interrupt the chat reading Only when a task is blocked or fails, and Cancel and Save buttons.">
- **Routines**, in the same menu (Everything has it too): each [routine](#routines) with its switch,
  when it runs next and how it last went, **Run now**, its **History**, and **Edit** or **New
  routine** (weekdays, every day, weekly, every hour, a cron line, or only when you run it, with the
  next times shown as you choose). In the chat, a run is one line, `Routine morning-orders · run
  now`, that opens to what it asked.

  <img src="docs/web-routines.png" width="720" alt="The Routines dialog over the #cafe chat: morning-orders, weekdays at 08:00, never run; stock-check, Mondays at 09:00, done with its history open showing a run marked ok that replied ready; price-sync, every day at 02:00, switched off; release-notes, only when you run it. Each has a switch, Run now, History and Edit, and New routine is at the foot.">
- **Archived channels** fold under **Archived** at the foot of the channel list. Open one to read it,
  and **Restore** at the top brings it back, at the bottom of the list (`channels restore <name>`),
  with its chat's conversation as it was.

  <img src="docs/web-archived.png" width="720" alt="The web app with Archived open at the foot of the channel list and old-site under it, selected. At the top, old-site with an Archived label and a Restore button; the page says the channel is archived and to restore it to carry on.">

To keep it as an app of its own, use your browser's install button (in Chrome, the icon at the right
of the address bar, or ⋮ → Cast, save and share → Install page as app): Channels then opens in its own
window with its own Dock icon. The app has to be running.

**It is always running.** Where the installer adds [the session host](#the-session-host), it
also adds a background service, `<label>.web`, that keeps the app at http://localhost:4780 from login
on and starts it again if it dies; `channels web` there only says where it is (and `--open` opens it).
`channels web --stop` stops it until the next login or install (on Linux, until it is started with
`systemctl --user` or the next install). `--web-port <n>` at install moves it,
and `--no-web` leaves the service out: then start it yourself, as above. A `channels web` you had
started yourself makes way for the service, unless you gave it options of your own (`--host`,
another port), which is then left alone.

**It keeps itself up to date.** A new release installs by itself (the app looks for one every
minute: all the time as a background service, otherwise while a page is open; one that fails is
said at the foot of the sidebar, with **Try again**), and the app moves to it by itself: the
server starts again on the new version at the same address, and each open page loads itself again
a moment later. Nothing is run or restarted by hand. What you are typing stays: a page waits until
you have stopped typing for a few seconds and nothing is half done (a dialog, a file on its way, a
message not yet in the conversation), and the words in a message box are back after the load with
the cursor where it was. Chats and tasks are not touched by this: they restart on a new version by
their own rules, each when it is free ([Updating](#updating)).

The version the app is running is at the foot of the channel list (`Channels 2.23.0`; hover for
since when), and `http://localhost:4780/api/version` answers the same. While an update is on its
way in, the line says so.

`channels web` is two processes for this: the command you started, which only keeps the server
running, and the server, which ends when an update has put newer code under it and is started
again. ctrl+c stops both. A web app that was started by a version before 2.23.0 can't do this, so
the update that brings 2.23.0 or later stops it and starts it again once, with the options it had;
it then no longer belongs to the terminal it was started in (`channels web --stop` stops it, and
what it prints goes to `web.log` in the store). A page that was open across that one update needs
one reload by hand.

How it works: `channels web` is a small server that only this computer can reach (it listens on
`127.0.0.1`, and refuses a request made under another host name or from another site's page). It
runs the same `channels` commands the Herdr layout runs, and reads each session's transcript for the
conversation. A message to the chat is typed into the chat's terminal, which runs in the background
(`channels chat <channel> --bg`), so the chat is the same session whether you look at it here or in
Herdr. The page updates as things change, without a reload.

#### How the web app gets its data

A reload shows the channel list and the end of the conversation at once, however long the chat has run.
It does because of how the data is held, on both sides:

- **A conversation is read once, then only by what it gained.** A transcript is a file that only grows,
  and a long chat's is tens of megabytes. The server holds each open conversation as a model in memory
  (`bin/threads.mjs`): the items the page draws, and what the transcript says of the session. It is fed
  line by line, a piece of the file at a time so nothing else waits behind it, and after the first
  reading only the bytes the file gained are read. Everything the server answers about a conversation
  (its messages, the strip above the message box, a run of work opened in full, the folder a shell
  command runs in) comes from that one model; no request reads a transcript from its start. A run of
  work remembers which bytes it came from, so opening it reads just those lines again.
- **A page is sent what it lacks.** The model counts its changes, and each item remembers when it last
  changed. A page says what it holds (`<session>~<reading>~<count>` when it connects to
  `/api/events`) and is sent only the items that changed or were added since: a few hundred bytes for
  a step, not the conversation. It holds the last 80 items of a conversation and asks for older ones a
  run at a time as you scroll up (`/api/thread?session=…&before=<item>`), or for the run from one
  message on when a link names it (`&from=<item>`). When the server reads a transcript afresh (it was
  restarted, or a mirror was written again), the page is given a fresh run in the same way.
- **The first screen comes inside the page.** The HTML the server answers a reload with carries the
  list and the conversations its address shows, so the page draws before it has asked for anything,
  and the stream of events then brings whatever differs. A server started by `channels web` keeps the
  list read while no page is open (every 20 seconds; every 2 while one is) and reads the open channels'
  chats when it starts, so the first page after a restart doesn't wait for either. The list a page
  opens with is at most that old, and is read again the moment the page connects.
- **Its own files are fetched once.** Each script and stylesheet is named in the page by a mark of
  what it holds (`/app.js?v=<mark>`), kept by the browser for good, and sent compressed; a changed file
  has a new mark. The scripts `app.js` loads are named up front, so a first visit fetches them together.
- **What sessions published is found once and remembered.** The Pages list wants every publish from
  every chat and task: hundreds of megabytes of transcripts. They are read in the background, each
  from where its last reading ended, and what they published is written down beside the pages' copies
  (`<store>/artifacts/scans.json`, `bin/catalog.mjs`), so a restarted server reads only what grew. A
  request for the list never reads a transcript.
- **A task on another machine opens from its mirror.** Its conversation shows at once as it was last
  mirrored, the machine is asked for what is newer behind that, and the page is sent what arrived (a
  line says so when the machine is slow to answer).

The reading place and an unsent draft are the browser's: a chat being read further back reopens at
the message that was at the top of the screen, and what was typed is back in the box.

Not in it yet: routines, notification rules, and harness
controls. Use the Herdr layout or the command for those.

### The session host

The installer adds a second background service beside the routines timer, `<label>.host`, which runs
channel chats and Claude Code tasks through Claude Code's programmatic interface (the Agent SDK, installed with `npm ci` in
this clone, using your own `claude` and its sign-in). It is a separate process from `channels web`, so
closing or updating the web app doesn't stop a turn.

- **Tasks.** A new task is run by the host from the start, with no terminal and no background job. It
  starts only in a folder you have trusted in Claude Code (run `claude` there once). Its questions and
  permission prompts are answered in the web app or by the chat. A resolved task's process ends; a
  message to it brings it back.
- **Moving.** Chats and open tasks move to the host by themselves, each as soon as it is free: same
  conversation, same history, its terminal or background job ended. One that is mid-turn, asks something, has words
  typed in its prompt or has a background command running waits until it is done. A message sent to
  one that is still waiting goes to its terminal, and the page says why.
- **One owner.** A session the host runs is opened nowhere else: a chat's terminal in Herdr only says
  where it went, and a task has none to open: clicking one in Herdr's tasks panel says to open it in the
  web app. `channels host release <channel>` gives it back to a terminal.
- **Nothing is lost.** A message is written down before it is handed over. If the host is killed or the
  computer restarts, each chat and task is brought back, checks what was already done and finishes its turn. An
  update waits until no turn is running.
- **A session that won't start** is tried a few times, then left: the task or chat says why, your
  message is kept for the next one you send, and a task's channel chat is told once. Resolving a task
  ends its retries. A task that moved into a worktree is resumed from the checkout it started in.
- **A newer Claude Code.** After Claude Code updates, each chat and task takes its next message on the new
  version, in the same conversation.
- **Not there.** These sessions don't show at claude.ai/code or in the Claude apps. Codex chats and
  tasks, and everything of a store on another machine, run as before.
- **Permission mode.** The `permissions.defaultMode` your Claude Code settings name, otherwise auto.

```
channels host                      # whether it runs, and each chat and task it holds
channels host move <channel>       # move a chat to it now
channels host release <channel>    # give it back to a terminal (--force while it works), until you message it there again
```

`node install.mjs --no-host` installs without it. Its log is `host/host.log` in the store.

### The web app on a server

When the channels live on a server ([a store on another machine](#a-store-on-another-machine): a home
server whose own `channels`-style command keeps the channels, runs the chats and files tasks from
several computers), the web app runs there too, beside the store, and your computers open it in a
browser. Nothing is installed on them.

<p align="center">
  <img src="docs/web-server.png" width="720" alt="The web app opened from a server. At the foot of the channel list, a server icon, the server's name studio and the word connected. The #storefront chat is in the middle. Beside it a task named Search is slow on big catalogs is open, Ready for review, marked with a laptop icon and the name laptop: its folder shop and branch search-speed, its brief, a folded line Ran a command, edited a file, and its answer, with a box to message the task.">
</p>

```sh
# on the server, from a clone of this repository
node bin/channels.mjs web --command "hub channels" --store ~/.local/state/hub/channels \
  --prompts ~/.local/state/hub/prompts --listen 127.0.0.2 --origin https://server.example.ts.net:4780
```

| Option | Meaning |
|---|---|
| `--command <words>` | The store's command. Every change the page makes is this command, as with the Herdr layout's `--command` |
| `--store <dir>` | The folder that command keeps its channels in. Attachments (`uploads`), page copies (`artifacts`) and the copies of other machines' conversations (`far`) go there |
| `--prompts <dir>` | The folder the chats' held prompts are kept in (a folder named `prompts`, as `bin/prompts.mjs` writes it), when the server's chats hold them. Without it, a chat's own question or permission is answered in its terminal |
| `--origin <url>` | The address your computers open. The app answers requests under that name, and still refuses any other |
| `--listen <address>` | Another address of the server's own to listen on (`127.0.0.2`), when the forward points there. Never one another computer can reach |

The app still listens only on the server itself. What carries it to your computers is a forward of
your own that nobody else can use, and that serves it over HTTPS (the browser gives a page the
microphone, the clipboard and install-as-app only then). On a tailnet, on the server:

```sh
tailscale serve --bg --https=4780 http://127.0.0.2:4780
```

which serves it at `https://<the server's tailnet name>:4780` to the computers on your tailnet and
to nothing else. Don't use a forward that is open to the internet: the app has no sign-in of its
own, and a message that opens with `!` runs a shell command.

What the page offers follows what the command says it can do (`<command> capabilities --json`), as
the Herdr layout does: **Move to** needs `move-task`, **Restore** needs `restore`, **Stop** in a
task needs `task-terminal`. The chats, and the tasks that run on the server itself, read from the
server's own files, exactly as on one computer.

A command that lists `session-host` runs [the session host](#the-session-host) (`bin/host/main.mjs --dir <the --store folder>`)
for the chats and tasks it marks `runs_on: "host"` in `list --json`. The page writes to those, stops them, switches their model
and answers their prompts through the host; the command moves them there (`<command> host move`), never the page.

A task on another of the store's machines (its `machine` in `list --json` isn't the server's) is
read through the command, when it lists these features. Each is one command that prints one line
of JSON (`bin/far.mjs`):

| Feature | Command | Prints |
|---|---|---|
| `transcript` | `<command> transcript <task> --from <n>` | `{ from, to, size, gz }`: the task's transcript from byte `from` to `to`, gzipped, as base64, and the whole file's `size`. `from` is 0 when the file is shorter than `n` |
| `task-file` | `<command> task-file <task> <path>` | `{ size, gz }` for a file the task's conversation names (a page it published), or `{ "gone": true }` |
| `task-put` | `<command> task-put <task> <name>` | `{ path }`: the bytes on stdin, kept on the task's machine under `<name>` |
| `task-shell` | `<command> task-shell <task> -` | `{ out, err }`: the shell command on stdin, run in the task's folder on its machine |
| `task-output` | `<command> task-output <task> -` | `{ calls, jobs }`: what the task's running commands have printed so far (`bin/live.mjs` `outputsFor`, run on its machine) |
| `task-shell-live` | `<command> task-shell-live <task> -` | one call about a command running there, as JSON on stdin and out: start it, ask for what it printed since, type to it, stop it ([bin/shell.mjs](bin/shell.mjs)'s `createShellHost` is the keeper) |

With `transcript`, such a task opens beside the chat like any other: its conversation and steps, its
questions and approvals, the box to message it. The server keeps a copy of the transcript and asks
only for what is new, about every second and a half while the task is open. With `task-file`, the
pages it published are drawn and listed under **Pages**. With `task-put`, a file attached to a
message for it is put on its machine first (2 MB a file at most). With `task-shell`, a message
that opens with `!` runs in its folder there, and with `task-shell-live` its output shows as it
runs. When a task's machine is off or asleep, the task
shows as it was last read, with a line saying its machine isn't answering.

With `task-output`, what a command prints shows while it runs.

Not there for a task on another machine: a helper's steps as it works (the strip still lists it),
stopping one background command or helper, **Stop**,
and pages of a task whose machine was never reached since it published.

## Remote Control

Remote Control is off unless you turn it on, and it is set per Mac. When it is on, each channel's chat and every
task `channels` starts also shows at [claude.ai/code](https://claude.ai/code) and in the Claude app on your phone,
where you can follow it, answer its questions and send it messages. The sessions keep running on the Mac; Remote
Control only lets claude.ai reach them.

**What turning it on means.** While a session is connected, its transcript (your messages, Claude's replies and
its tool activity, so code and command output too) goes through the claude.ai account this Mac's Claude Code is
signed in to, and is kept under that account's data policy. Anyone who can see that account's session list sees
the sessions' names. On a Team or Enterprise plan the organization has to allow Remote Control (an Owner turns it
on in the admin settings, under Claude Code), and the sessions show in the organization's list, not a personal one.
Remote Control needs a claude.ai sign-in (Pro, Max, Team or Enterprise): with an API key, Bedrock, Vertex or a
gateway, sessions start with it off. Nothing breaks either way: a task still runs.

**Check a Mac before turning it on**, the work laptop above all:

```sh
claude auth status                        # which account and organization this Mac uses
claude --bg --remote-control -n "rc check" "Reply with only ok."
grep bridgeSessionId ~/.claude/jobs/<job>/state.json   # present: allowed; absent: run /remote-control in a claude to see why
claude stop <job>
```

`<job>` is the id `claude --bg` prints after `backgrounded ·`. Then turn it on, or off again:

```sh
node ~/projects/herdr-channels/install.mjs --remote-control      # on
node ~/projects/herdr-channels/install.mjs --no-remote-control   # off
```

Pass the options you installed with as well (for example `--projects ~/code`). The setting lives in the
installed `channels` command (`CHANNELS_REMOTE_CONTROL=1`). Your own Claude Code settings are never changed:
`channels` passes the flags itself, to its own sessions only.

**What `channels` does when it is on:**

| Session | How | Name on claude.ai |
|---|---|---|
| A task (`channels start`) | `claude --bg --remote-control <task name> …` | The task's name |
| A channel's chat | `remoteControlAtStartup: true` in the settings the chat is started with, and `--remote-control <name>` | `#<channel> · <machine>`, since the account's list doesn't say which machine a session runs on (`CHANNELS_MACHINE`, else the host name) |
| The panel's **+** (new session) | `claude --bg --remote-control` | From its first message |
| `channels send` | Nothing: the message goes through the task's channel. A task that moves into a hidden terminal for it keeps Remote Control as the Mac has it now | Unchanged |

A chat that is already running takes the change when it starts again: type `/exit` in it, and it starts again
on the same session within seconds. Tasks keep what they started with: turning it on doesn't reach tasks
already running, and turning it off doesn't disconnect them (stop them, or let them finish).

**Copies.** When Claude Code starts a copy of a session instead of continuing it (`channels send` to a session
in no channel, see below), the copy gets only the options of the command that made it, and `send` passes none. So
a copy isn't on claude.ai, unless Remote Control is on for all sessions in Claude Code's own settings (`/config`,
"Enable Remote Control for all sessions"). `send` says so.

**The claude.ai link.** Each session with Remote Control has a link of its own, the same across `send` and a
chat's restart. `channels` reads it from Claude Code's records (the job's `state.json`, the running process's
record in `~/.claude/sessions`, or the transcript). With a link, a task gets **Open on claude.ai** in its `···`
menu and a button in its header when it is open in the panel. Each
opens the link in your browser with macOS `open`. `channels link <session>` prints it, `--open` opens it, and
`channels read` shows it on its first lines.

<img src="docs/task-menu-claude-ai.png" width="420" alt="The tasks panel with a task's menu open over Draft the launch notes, offering Rename, Move to channel…, Open on claude.ai and Resolve">

<img src="docs/task-header-claude-ai.png" width="420" alt="An open task's header in the tasks panel, Write the release notes, Ready for review, with an Open on claude.ai button beside Rename, Resolve and Close; below it the task's Claude Code session says /rc active">

**Renaming.** `channels rename-task` (and Rename in the panel) renames the task in Claude Code's job record, which
is how `claude agents` renames a session. Claude Code passes that name on to claude.ai, so the title there
follows, and keeps it when the task is resumed.

**Ending sessions.** A session that ends cleanly (it is stopped, or `/exit`) leaves the claude.ai list within
seconds. One whose process dies without a clean stop (a crash, `kill -9`) stays listed as idle until it is
resumed and stopped, or archived on claude.ai. A Mac that sleeps shows its sessions as idle or offline until it
wakes; messages sent from the phone meanwhile wait.

## Cloud tasks

Cloud tasks are off unless you turn them on, and they are set per Mac. When they are on, a channel can run a task
as a Claude Code cloud session at [claude.ai/code](https://claude.ai/code) ("Claude Code on the web") instead of on
this Mac, and track it beside its local tasks: in the tasks panel and in the
events the chat hears about. The Mac can sleep while a cloud task works.

**Read this before turning them on, the work laptop above all.** Cloud tasks ride on Claude Code's **private API**,
and they **read Claude Code's stored claude.ai login**:

- Starting and messaging a cloud session use Claude Code's own CLI (`claude --cloud`, `claude -p --cloud`). But no
  supported command lists cloud sessions with their state, so `channels` calls the same undocumented endpoint
  Claude Code itself uses (`GET https://api.anthropic.com/v1/code/sessions`). It can change or go away without
  notice. When it fails, a cloud task shows **state unknown** and keeps **Open on claude.ai**; nothing else breaks.
- To call it, `channels` reads the claude.ai login Claude Code keeps: on macOS the login Keychain item
  `Claude Code-credentials`, on Linux `~/.claude/.credentials.json`. It reads it fresh for each call (Claude Code
  refreshes it), and never prints, logs or stores it. All of this lives in one file, `bin/cloud.mjs`.
- A company Claude organization may turn cloud sessions off (`Cloud sessions are disabled by your organization's
  policy`), and a managed Mac may forbid other programs from reading Claude Code's Keychain item, or prompt for it.
  Either is a reason to leave cloud tasks off there. Ask first.
- A cloud session works on a fresh clone of the repo's GitHub copy, under the claude.ai account's GitHub access
  (the Claude GitHub App, or the `gh` login saved with `/web-setup`), and shares that account's rate limits.

Claude Code's own settings and rollout flags are never touched. To turn cloud tasks on, or off again:

```sh
node ~/projects/herdr-channels/install.mjs --cloud      # on
node ~/projects/herdr-channels/install.mjs --no-cloud   # off
```

Pass the options you installed with as well (for example `--projects ~/code`). The setting lives in the installed
`channels` command (`CHANNELS_CLOUD=1`). A chat that is already running takes the change when it starts again:
type `/exit` in it. With cloud tasks off, nothing calls the API or reads the login; cloud tasks filed earlier stay
listed, as state unknown.

**Starting one.** Ask the chat for a cloud task, or run:

```sh
channels start <channel> --cloud --repo <project> [--name <name>] [--wake-on finish|question|any] "<brief>"
```

The repo must be committed and pushed: the session starts from GitHub, so `start` refuses a tree with changes,
a branch that isn't on the remote, or commits that aren't pushed ("push first"). It then runs `claude --cloud
"<brief>" -n <name>` under a pty in the repo, reads the session's id and link from what it prints, and files the
task as `cloud/<session id>`. `--model` doesn't apply: the cloud environment picks the model. `channels file
<channel> <session_… | cse_… | claude.ai/code link>` adopts a cloud session started elsewhere (the phone,
claude.ai, another Mac).

**Tracking.** While a channel has an open cloud task, its listener asks for the account's session list every
20 seconds: one call covers every session and every channel, and uses no model. A session that is running shows
as Working, one waiting on you (`requires_action`) as Needs input, one whose turn ended as Ready for review. The
row has a cloud glyph and the session's cost so far. Each change is an event, as for a local task: a finish of a turn the chat asked for is a
one-line notice in the chat (one you started on claude.ai or the phone tells the chat nothing, as a turn typed in
a local task's view); so is a question (`Cloud task "…" needs you: …`), with a dot in the panel (answer it on claude.ai: **Open on
claude.ai** in its `···` menu), or a wake when the chat registered for it. A finish's text is claude.ai's one-line summary of the turn; the whole session is on claude.ai. After a 401
(Claude Code hasn't refreshed the login yet) it waits a minute; any other failure shows state unknown until a
call works again.

<img src="docs/cloud-task-row.png" width="420" alt="The tasks panel of #website with one cloud task under Ready for review, Cloud probe: hello file, with a cloud glyph, an unread dot and its cost, $0.24">

| | Local task | Cloud task |
|---|---|---|
| Open (click the row) | Its live session in the panel | On claude.ai in the browser. In the panel with `claude --cloud <id>` only once Claude Code can attach a terminal for the account, which `channels` asks Claude Code now and then |
| Its question | Answer it in the chat, or in its view in the panel | Answer it on claude.ai |
| Send | `channels send`, or type in its view | `channels send`, or **Send message…** in its `···` menu. Behind an open question the text waits until the question is answered on claude.ai, and both say so |
| Rename | In Claude Code too | Here only: Claude Code has no supported way to rename a cloud session from outside, so claude.ai keeps its title (and a title changed on claude.ai shows here, until you rename it here) |
| Resolve / dismiss | Hides the task | Hides the task. The session keeps running and stays on claude.ai: archive it there (`···` → Archive). There is no command for that |

`channels read cloud/<id>` shows its state, summary, cost and link; `channels link cloud/<id> --open` opens it.

## Codex tasks

A task can run on OpenAI's [Codex CLI](https://github.com/openai/codex) instead of Claude Code, and so can a
channel's chat ([A Codex chat](#a-codex-chat)). Claude Code stays the default for both: a Codex task is started,
followed, answered and reported on from the same chat and panel as any other.

**Requirements.** `codex` installed and signed in (`codex login`). The installer turns Codex tasks on when it finds
`codex` (`--no-codex` turns them off; `node install.mjs --codex` turns them on later). Off, nothing calls Codex.

**Starting one.**

- Ask the chat: "have Codex do it". It starts the task with `--harness codex` and says which harness it used.
- `channels start <channel> --harness codex [--repo <project>] [--name <name>] <brief | ->`.
- A channel's default: the channel's ··· menu, **Tasks run on**, or `channels harness <channel> --tasks codex`. Its
  tasks then start on Codex unless one asks for Claude Code (`--harness claude`, or "use Claude Code for this").
- The tasks panel's **+** becomes a menu, **New Claude Code session** or **New Codex session**. A new Codex session
  is an empty thread opened in the panel, where you type its first message.

**Where it runs.** In Codex's own background service: the app-server daemon that Codex's own terminal app starts and
uses. So a Codex task is an ordinary Codex session: `codex resume` lists it, and when Codex's remote control is on
(`codex remote-control start`, paired with the Codex app), it shows in the Codex app on your phone like any session
you started, **with its name and brief**. When the service can't be reached, the task runs in a herdr-core terminal
of its own instead ("in a terminal" in its header); then it can't be renamed from outside and its prompts are
answered in that terminal.

**What it gets.** Its brief; the repo's `AGENTS.md`, or its `CLAUDE.md` when it has no `AGENTS.md`; and one rule:
when it can't go on without you, end with the question as its own last line. Codex has no "I'm asking" signal in
its default mode, so that last line is how channels tells a question from a finish. It runs with Codex's default
permissions: the `workspace-write` sandbox, asking before it leaves it (the network, files outside the repo).
`--permission-mode` picks another: `plan` (read-only), `auto` (Codex's automatic reviewer answers approvals) or
`bypassPermissions` (no sandbox, no approvals).

**Following it.** Everything in [Task events](#task-events) holds: a finish, or a question, reaches the chat as a
one-line notice; the unread dot and *Needs input* work as before. A Codex task's
row in the panel has a small mark when the channel has tasks on both harnesses, and its header names the harness
and its sandbox. Opening it runs `codex resume` in the panel: you watch and type into the live session, mid-turn too;
leaving it leaves the task running.

![The tasks panel of a channel with two tasks ready for review: a Claude Code task, and a Codex task with a small terminal mark by its age](docs/codex-panel.png)

**Approvals.** When a Codex task asks to run a command (or change files) outside its sandbox, it shows under *Needs
input* in the panel, and its own view there asks what Codex asks: what it would run and why. Answer it there. When
you tell the chat what to answer, `channels approve <session> allow|deny` answers it in Codex's service, the task
goes on, and its view clears the prompt by itself.

**Messages.** `channels send` to a Codex task whose turn is over starts its next turn, also
long after, when Codex has unloaded it. To one still working, the message is **queued** to run after its turn,
rather than refused as for Claude Code, and channels doesn't report the task finished while a queued message waits.
Renaming a Codex task renames it in Codex too.

**What Codex tasks don't have.** Remote Control's claude.ai link, cloud tasks, and copies (Codex never starts one).
Those menu items and buttons hide for a Codex task. channels adds no hooks to a Codex task, and never answers
Codex's folder-trust question: a new Codex session opens in the projects folder, which you trust once by running
`codex` there. Codex tasks through a store on another machine are later work ([docs/harnesses.md](docs/harnesses.md)).

### A Codex chat

A channel's chat can run on Codex too: the channel's ··· menu, **Chat runs on**, or
`channels harness <channel> --chat codex`. The chat restarts on Codex once it is idle with an empty prompt, as a new
Codex session named `#<channel>`; the Claude Code session is kept, and switching back resumes it. The chat pane then
shows Codex's own terminal app, and what you type there is an ordinary Codex session in your Codex history
(`codex resume` lists it).

<img src="docs/chat-runs-on.png" width="420" alt="The Chat runs on choice for the docs channel: Claude Code, and Codex with a check, above the line A new chat session on it, once the chat is idle. Switching back resumes the old one.">

![The docs channel's chat running on Codex: a message opening with [task notice] says the readme-getting-started task needs you and asks where the docs site's setup instructions are; the chat looks in the repo and asks the user, the user answers with npm install then npm run dev, and the chat sends that to the task with channels send; the tasks panel shows readme-getting-started ready for review](docs/codex-chat.png)

**How it runs.** The chat has a Codex server of its own (`codex app-server` on a socket in the channels store), with
the chat's prompt and channels' hook given as settings for that server only: your Codex config files are left alone.
Codex's terminal app attaches to it, and the channels listener is another client of it, so nothing is typed into
the chat:

- A task notice (whatever the [notice gate](#task-events) lets through: a turn the chat asked for that failed, one the
  judge finds moves something, a task that needs you) starts a turn as a message opening with `[task notice]`. While
  the chat is answering, it waits in Codex's own queue and runs right after, so it never interrupts a turn or lands in
  something you are typing. It shows as a message rather than Claude Code's faded one-line event, followed by the
  chat's short reply.
- Routine runs go in the same way, queued behind any turn in progress.
- Ride-along news (a task waiting on you in a turn the chat asked for) comes with your next message, through the
  same `UserPromptSubmit` hook a Claude Code chat has.

**The hook's trust, answered for you.** Codex asks you to review a hook that is new or changed before it runs it
("Hooks need review"). The first time a Codex chat starts, the listener answers that prompt itself with **Trust all
and continue**. That also trusts any other new or changed hook you have in Codex at that moment. Codex remembers the
trust (in your `~/.codex/config.toml`) for the hook's command, which is the same for every chat, so it asks once per
Mac. Until the hook is trusted (say you chose "Continue without trusting"), ride-along news goes into the chat as
context its next turn sees.

**Running `channels`.** The chat runs with Codex's default permissions (the `workspace-write` sandbox), and
`channels` works outside that folder, in the channels store and the sessions it starts, so each `channels` command
asks to leave the sandbox. Codex's automatic reviewer answers those requests for the chat (as `--permission-mode
auto` does for a task); anything it finds risky still asks you.

**Waiting tasks.** As in a Claude Code chat, a task that waits on you shows in the tasks panel (its row, its unread
dot, and the red dot on the channel's icon in the sidebar), where you open it and answer it in its own view. A
question, prompt or approval in a turn the chat asked for reaches the chat as a notice. Tell the chat what to answer,
and it uses `channels send` or `channels approve`.

**Refresh.** Refresh and Refresh all chats restart a Codex chat as they do a Claude Code one: only when its thread is
idle and its prompt is empty, on the same thread. The Refresh button also restarts a Codex chat that runs an older
Codex than the one installed now.

**What a Codex chat doesn't have.** Remote Control's claude.ai link for the chat, and the chat
in the Codex phone app: its server is the chat's own, not the shared Codex service that the phone pairs with.

## Routines

A routine is a prompt that a channel's chat receives on its own, on a schedule: "every weekday at 9,
ask me for my plan". It belongs to one channel and has a name, a prompt, a schedule, a catch-up
window and an on/off switch. The store keeps each routine with a record of its last run.

**Setting one up.** Open **Routines** from the channel's `···` menu, or click the small clock next
to a channel's name (hovering it shows the channel's next run). The dialog lists the channel's
routines with their next and last runs. With none yet, it offers three starters (a morning plan, a
weekly review, an end-of-day check) that open the editor filled in. You can add, edit or delete a routine, switch it on or off,
and **Run now** queues its prompt for the chat at once without changing the schedule (on a routine
that is off, the button says **Run once**). Its row says **Queued for the chat…** until the chat has
it, then **Running** until the chat reports how it went, then **Done** with the time and its note. Switching a routine off drops a scheduled run of it that was
still waiting for the chat; a run you asked for with Run now stays. Each row says where the routine
stands, in the same words as `channels routine list`: **Waiting 14 min: the chat's terminal didn't
take it** when a run can't reach the chat yet, **Skipped 09:00: this Mac was asleep until 11:40
(catch-up 1 hour)** for a run that came too late, **Off since Mon · switched off by you**. The
small clock in the sidebar turns red while a routine is failing or overdue (or its schedule doesn't
read) and amber after one bad run or while a run is stuck waiting; hovering it says which. You can also ask the chat
("every weekday at 9, ask me for my plan"): it sets the routine up with `channels routine add`.
A request no schedule fits ("every 90 minutes") gets the nearest one that does, and the chat says
what it chose. Something once ("remind me at 3 tomorrow") becomes a routine on that date that
removes itself when it runs. When it rounded a schedule or isn't sure what you meant, the chat
first proposes the routine with `--dry-run`, which runs every check and prints what it would set
up without saving. Either way it passes on the block the command prints:

```
Added a routine to #general:
  Routine:   morning-plan in #general
  When:      Weekdays at 09:00, this Mac's time
  Status:    on
  Next runs: Mon Nov 23, 09:00 and Tue Nov 24, 09:00
  Catch-up:  runs up to 1 hour late if this Mac was asleep or off at the time
  Prompt:    "Ask me for my plan for today."
  To change: ask in #general's chat, or open Routines in #general's menu (channels routine edit general morning-plan …)
```

Ask the chat why a routine didn't run and it reads `channels routine list --json` and
`channels routine runs --json`: whether the routine was off, and how each run went, and when.

**Run history and health.** Every run is recorded in the channel's run ledger (`runs` in
`channels.json`): when it was due, queued, delivered and over, how late it was, what started it (the
schedule or Run now, and who asked), its outcome, the chat's one-line note and the tasks it started.
A run's message ends by asking the chat to report back when it's done (or has started the tasks that
will do it): `channels routine report <channel> <run-id> ok --note "<one line>"`, or `failed --note
"<why>"`. A task the chat starts for a run with `channels start … --run <run-id>` is listed on it.
The outcome is one of:

| Outcome | Means |
|---|---|
| ok, failed | the chat reported it (a late report on a run that had counted as no report is taken, and marked late) |
| no report | the chat said nothing within the routine's grace time (30 minutes unless `--grace` says otherwise); with tasks tied to it, the run waits for them (up to 12 hours) and takes their outcome instead |
| undelivered | it couldn't reach the chat within the grace time (the error says why); it is still typed in when the chat can take it |
| missed | it came due while the Mac was asleep or off, outside its catch-up window |
| cancelled | it was waiting when the routine was switched off or deleted |

Each tick checks the open runs. When the gap since the last tick is over 5 minutes, the Mac slept,
and every open run's deadline moves on by the gap, so sleep never turns a run into "no report". The
newest 30 runs of each routine are kept, including a deleted routine's (shown as deleted).

From the ledger each routine gets a health, shown as a chip in the Routines dialog: **Failing** when
its last two finished runs (`--fail-after`) went badly (failed, no report, undelivered or missed), with
how many in a row and since when; **Overdue** when a time it was due passed over 3 minutes ago with
no run, so the timer didn't fire; **Running** while the chat has a run and hasn't reported. Otherwise
the row says how the last run went: **Done 09:00 · 2 min: Nothing needs you**. Click a routine to
open its **History**: each run's due time, outcome, how long it took, what the chat said (hover for
all of it), and the tasks it started (click one to open it). `channels routine runs` prints the same,
newest first, and `--json` gives the records. Switching a routine off can say why, `routine off
<channel> <name> --note "On holiday until Dec 2"` (the chat passes your reason on), and the dialog shows
the note until the routine is switched on again.

<img src="docs/routines-history.png" width="480" alt="The History of the morning-check routine in #website, marked Failing, 2 in a row since Mon 09:00. Its runs: Today 09:00, No report, the chat didn't report back within 30 min; Yesterday 09:00, Failed, 6 min, The staging deploy is red; Fri 09:00, 42 min late, Ok, 3 min, Staging is green; Thu 09:00, Missed, This Mac was asleep at the time; Nov 18, Ok, 4 min, One flaky test on main, with the task fix-flaky-checkout-test; Nov 17, Ok, 2 min">
<img src="docs/routines-health.png" width="420" alt="The Routines dialog for #website: morning-check with a red Failing chip, 2 in a row since Mon 09:00; inbox-sweep with a Running chip, since 21:16, 1 task; dep-updates, Done Fri 16:00, 9 min, Opened a PR; and release-notes, off since Mon, switched off by the chat, On holiday until Dec 2">

In the editor, the name fills itself from the prompt's first words until you type one. A problem
shows under the field it is about, and Create stays dimmed with the reason (Needs a name, Needs a
prompt, Fix the schedule) until the form is good. The line at the bottom says the schedule in words,
its next runs, what the catch-up window means for the next one ("If the Mac sleeps through 09:00, it
runs on wake until 10:00, else it's skipped") and the time zone.

<img src="docs/routines-editor.png" width="480" alt="Editing the nightly-digest routine: Cron is picked with the line 30 2 * * 0,3,5, the catch-up window is 1 hour, and the lines at the bottom say Wed, Fri, Sun at 02:30. Next Wed 02:30, then Fri 02:30; If the Mac sleeps through 02:30, it runs on wake until 03:30, else it's skipped. Times are this Mac's (Europe/Amsterdam); and a warning that 02:30 doesn't happen on Mar 28, 2027 (the clocks go forward), so that run is skipped">

<img src="docs/routines-status.png" width="420" alt="The Routines dialog for #general with a line at the top: The routines timer hasn't run since 21:24, so routines won't come due, and the command to start it again. Below it standup, Every day at 09:00, with its status in amber: Skipped 09:00: this Mac was asleep; morning-plan, Never run; and inbox-sweep, Off since 21:24 · switched off by you">
<img src="docs/routines-empty.png" width="420" alt="The Routines dialog for #general with no routines yet: a line on what a routine does and whose clock it keeps, three starters to click (morning-plan, Weekdays at 09:00; weekly-review, Fridays at 16:00; end-of-day, Weekdays at 17:30), each with its prompt, and below them: or ask the chat, every weekday at 9, ask me for my plan">

**Schedules** use the Mac's local time:

| Schedule | Runs |
|---|---|
| `weekdays 09:00` | Monday to Friday at 09:00 |
| `daily 18:30` | Every day at 18:30 |
| `hourly :15` | Every hour at a quarter past |
| `weekly fri 16:00` | Fridays at 16:00 |
| `cron 0 9 * * 1-5` | A standard 5-field cron line (minute, hour, day, month, weekday) |
| `manual` | Never on its own: only when you press Run now (or run `channels routine run`) |

Times may also be written `9`, `9:30` or `9am`. A cron line reads in words where it has a common
shape (`Mon, Wed, Fri at 09:00`, `Every 30 minutes`, `The 1st of each month at 09:00`), and as
`Cron 0 9 * 1 *` where it doesn't. When a schedule uses a time that doesn't exist on the night the
clocks go forward (02:30 in most of the US and Europe), the editor warns that that run is skipped.

**When a routine fires**, its prompt is typed into the channel's chat by the chat's listener
(`hc send`, which waits while you are typing), as a
message that starts with `[routine <name> · scheduled 09:00 · run <id>]`. The run id is the routine
and the time it was due for (`rt_…@2026-11-23T08:00:00.000Z`, or `@manual-<time>` for Run now), so a
run is queued once however often its time is looked at. The message is made when it is typed in, so
it says how late it really is, and whether this is the routine's first run or its last one was
missed. It wakes the chat: it doesn't wait for your next message. The message ends with what the
chat's reply should be: one plain line with the outcome first (when there is nothing for you, that line is the whole reply), any limits the prompt
sets on days or times checked against the actual weekday and time, which the message states, and a
question only when the chat can't go on without one.

**If the chat isn't running**, the routine starts it in the background: the same chat session, so
its history is kept, in a herdr-core terminal named `chat-<channel id>`. Selecting the channel in
the sidebar then shows that terminal instead of starting a second chat. The mod opens every chat
this way, through `channels chat <channel> --bg`. Running `channels chat <channel>` in another
terminal while the chat runs attaches to it.

**Missed runs.** If the Mac was asleep or off at a routine's time, the run fires once when the Mac
wakes, as long as it is still within the routine's catch-up window (`0`, **Skip it** in the
dialog, means never run late). Without one, a new routine gets a window that suits its schedule:
15 minutes when it runs several times a day, so a late run can't land almost on the next one; an
hour for a daily one; 4 hours for one a week or rarer. Its message then says so: `[routine <name> · scheduled 09:00, running 10:40 · run <id>]`.
Missed runs never stack: after a long sleep only the latest missed time counts. A run outside the
window is skipped and recorded as missed. Nor do runs pile up behind a busy chat: when a routine's
time comes while its last run still waits for the chat, that time is skipped and recorded as
skipped (`routine list` and the dialog show it).

**The timer** is the launchd user agent the installer adds (on Linux, a systemd user timer). It runs
`channels tick` every minute, and once when the Mac wakes. Each tick records every run that is due in the store before anything is
sent, under the store's lock, so two ticks at once can never fire a routine twice. It then queues the
prompt for the chat, and the chat's listener types it in. What the tick does is logged in `tick.log`
in the store, and each tick leaves its heartbeat in `tick.json` (when, on what version, what it did).
When that is more than 5 minutes old, the Routines dialog and `channels routine list` say the timer
hasn't run since then, with the command that starts it again. Check that the timer is loaded with
`launchctl print gui/$(id -u)/dev.herdr-channels.tick`, or on Linux with
`systemctl --user list-timers dev.herdr-channels.tick.timer`.

`--by` on `routine run`, `on` and `off` records who asked (`dialog`, `chat`, `cli`, or `you`): a
run's message says who asked for it, and a routine that is off says who switched it off.

```sh
channels routine add general morning-plan --schedule "weekdays 09:00" "Ask me for my plan for today."
channels routine add general standup --schedule "weekdays 09:30" --dry-run "Ask me for my plan."
channels routine list
channels routine run general morning-plan --by cli
```

## Command reference

```
channels [list [<channel>]] [--all] [--json]
channels create <name> [--icon <text>] [--description <text>]
channels archive <name>
channels restore <name>
channels move <channel> <position>
channels rename <channel> <new-name>
channels icon <channel> <text>
channels describe <name> [--set <text> | --set -]
channels chat <channel>
channels start <channel> [--repo <project>] [--name <name>] [--model <model>] [--permission-mode <mode>] [--env KEY=VALUE]... [--settings <file | json>] [--claude-arg <arg>]... [--no-remote-control] [--wake-on <on>] <brief | ->
channels start <channel> --cloud --repo <project> [--name <name>] [--wake-on <on>] <brief | ->
channels start <channel> --harness codex [--empty] [--repo <project>] [--name <name>] [--model <model>] [--permission-mode <mode>] [--env KEY=VALUE]... [--wake-on <on>] <brief | ->
channels harness <channel> [--tasks claude|codex] [--chat claude|codex]
channels approve <session> allow|deny
channels file <channel> <session> [--harness claude|codex] [--name <name>] [--folder <path>]
channels read <session> [--limit <n>] [--json]
channels send <session> [--wake-on <on>] <text | ->
channels watch <session> --wake-on finish|question|any|none [--why <text>]
channels seen <session>
channels viewing <session> | --none
channels notify <channel> [--set <text> | --set -] [--json]
channels why <session>
channels link <session> [--open] [--json]
channels rename-task <session> <new-name>
channels move-task <session> <channel>
channels dismiss <session> [--by <who>]
channels listen <channel> --once
channels pending <channel> [--hook]
channels notices <channel id>
channels chat <channel> --bg [--json]
channels routine list [<channel>] [--json]
channels routine add <channel> <name> --schedule <schedule> [--catchup <window>] [--grace <time>] [--fail-after <n>] [--off] [--dry-run] <prompt | ->
channels routine edit <channel> <name> [--schedule <schedule>] [--catchup <window>] [--grace <time>] [--fail-after <n>] [--prompt <text | ->] [--rename <new-name>] [--on | --off] [--note <why>] [--dry-run]
channels routine rm <channel> <name>
channels routine run|on|off <channel> <name> [--by <who>] [--note <why>]
channels routine runs <channel> [<name>] [--limit <n>] [--json]
channels routine report <channel> <run-id> ok|failed [--note <text | ->]
channels routine preview <schedule> [--json]
channels routine help
channels refresh [--auto] [--all] [--json]
channels update [--check] [--bg] [--json]
channels web [--port <n>] [--open]
channels web --stop
channels host [status]
channels host move <channel>
channels host release <channel> [--force]
channels tick
```

A catch-up window is a number of minutes or a length such as `15m`, `2h` or `1d`; a grace time is
minutes or `15m`, `2h` (up to 12 hours), and `0` means a run is done once it is delivered.
`channels start … --run <run-id>` ties the new task to a routine run (see [Routines](#routines)).

A task's session can be given more than a model and a permission mode, and keeps it whenever it starts again: when
it wakes for a message, moves into a hidden terminal, or restarts on a Refresh:

- `--env KEY=VALUE` (repeat it for more) sets an environment variable in the session, through its `--settings`
  `env`. Variables set on `channels start` itself don't reach it: a background session starts in Claude Code's
  own service.
- `--settings <file | json>` adds a Claude Code settings file, or JSON, to the session's settings. channels' own
  keys win (the output style, the permission prompt hook, the channel feed); `env`, `hooks` and `enabledPlugins` are
  merged key by key.
- `--claude-arg <arg>` passes any other `claude` flag, one word each time: `--claude-arg --effort --claude-arg high`,
  or `--claude-arg=--effort=high`. Flags channels sets itself (`--model`, `--permission-mode`, `--settings`,
  `--resume`, `--mcp-config` and the like) are refused, naming what to use instead.
- `--no-remote-control` starts the task without Remote Control, even when it is on for channels: it isn't on
  claude.ai, and messages, approvals and notices still reach it through its channel.

A task asked to run in Claude Code's [Code Mode](https://code.claude.com/docs/en/code-mode)
(`--env CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`) runs in it: Code Mode can't run with Remote Control or as a background
session, so such a task always runs in a hidden terminal of its own, without Remote Control, and keeps both on every
resume, Refresh and move. `channels start` and `channels read` say it isn't on claude.ai, and why.

`channels read` shows what a task was started with. A Codex task takes `--env` only: it is set for the commands
Codex runs for the task (`shell_environment_policy.set`). `channels chat
<channel> --bg` makes sure the chat runs in its herdr-core terminal and prints that terminal.
`channels routine preview` shows a schedule in words with its next three runs, or what is wrong
with it. `channels routine help` prints the routine commands, schedules and options (the chat's
prompt points there instead of repeating them).

`channels refresh` restarts the idle chats that run an older herdr-channels build or an older Claude
Code than is installed, on the same session, and says what it did; a chat in the middle of a turn is
restarted when the turn ends. With `--auto`, as the installer starts it (in a process of its own), only chats behind
the herdr-channels build are restarted. With `--all`, every running chat restarts the same way,
whether or not it is behind: a chat that started before the request is behind on `restart` until it
has. `channels list --json` reports what each running chat is behind on, under `updates`.

`channels update` installs the latest herdr-channels release (see [Updating](#updating)); `--check`
only asks GitHub for it, and `--bg` runs the update in a process of its own, as the sidebar's Update
button does. `channels list --json` reports the installed version and the latest release under
`updates.release`.

`channels send` gives a task in a channel its message through the task's channel only (see
[Messages into a task](#messages-into-a-task)); it never resumes a task with the message as its prompt,
types it into the task's view, or starts a copy. Sending to one that shows a question or a permission
prompt answers it (see [Task events](#task-events)).

A Claude Code session in no channel (`channels send <session id>`) has no channel, so it is reached the old
way, once its turn is over: its background process is stopped (one that outlives `claude stop`, a worker
whose daemon lost track of it, is ended; only background processes of that session, never one mid-turn or
your own Claude Code), and the same session resumes with the message, from the folder its transcript says
it last worked in. If something still holds it after 30 seconds (`CHANNELS_STOP_WAIT_MS`), the command
fails and starts nothing. If Claude Code starts a copy instead, `send` says so, and why. A session whose
turn is over while a background task it started still runs gets the message typed into its view, as you
would in the panel; if a draft is typed there, or herdr-core can't open the view, `send` fails and says
so.

`channels rename-task` renames a task the way Claude Code's own agents view (`claude agents`) does:
the background session's job record gets the new name, marked as given by the user, and Claude
Code's automatic naming never replaces it. `claude agents` lists the name the session's running
process holds, though, and a running session usually takes the new one from its job record within
a moment, without starting a turn, but not always. So the command then looks at the running
session's own record: it says `claude agents` shows the new name only when that agrees, and
otherwise that the session still shows the old one until its next turn, or until `/rename` inside
it. Claude Code has no other way to rename a running background session from outside (its
`rename_session` control request reaches only an SDK host or Remote Control). The task's copies are
renamed with it. A session that isn't a background job
(an interactive one filed with `channels file`) can only be renamed from inside, with `/rename`: for
those the panel shows the new name and `claude agents` keeps the old one, and the command says so.

`channels file` files a session into a channel under the name the store held for it, if it had one:
a copy's (which takes the name of the task it replaced) or one given with `rename-task` or `--name`.
`--name` gives it a new one. Either way the name is given to the session too, as `rename-task`
does, so the list and `claude agents` agree; a session that isn't a background job keeps it in the
store. A session that is a task in another channel isn't filed again: `channels move-task <session>
<channel>` moves it, record and all: its name and harness, whether it is resolved, its unread mark,
the chat's watch on it, the copies it replaced, a prompt waiting to ride along and any notice still on
its way to the chat. Nothing of the session's is touched and neither chat takes a turn. Filing a resolved task
again with `file` opens it again; `move-task` leaves it resolved.

### Environment variables

| Variable | Default | Description |
|---|---|---|
| `CHANNELS_DIR` | `~/.local/state/herdr-channels` | The channel store |
| `CHANNELS_PROJECTS` | `~/projects` | Folder where chats and tasks start |
| `CHANNELS_MACHINE` | host name | Machine name that tasks are recorded under |
| `CHANNELS_PERMISSION_MODE` | `auto` | Permission mode for a Claude Code task `start` makes; empty uses Claude Code's default (a Codex task uses Codex's own) |
| `CHANNELS_TASKS` | as the Mac allows | How Claude Code tasks run: `terminal` (a hidden Herdr terminal each, the feed as a development channel) or `bg` (background sessions, the approved plugin as channel); unset, `bg` where the plugin is approved, else `terminal` |
| `CHANNELS_CLAUDE` | `claude` | The Claude Code executable |
| `CHANNELS_HC` | `hc` | The herdr-core executable |
| `CHANNELS_STOP_WAIT_MS` | `30000` | How long `send` waits for a stopped task's processes to exit |
| `CHANNELS_SEND_WAIT_MS` | `20000` | How long `send` itself keeps trying before it answers `Queued for …` and leaves the message to `channels deliver` |
| `CHANNELS_BG_WORK_MS` | `120000` | How long background work gets to finish before a background session without the channel is moved to take a waiting message |
| `CHANNELS_FEED_CONFIRM_MS` | `12000` | How long a message pushed into a task that just started may take to show in its transcript before it is pushed once more |
| `CHANNELS_REMOTE_CONTROL` | off | `1` turns on [Remote Control](#remote-control) for the chats and tasks `channels` starts; `install.mjs --remote-control` sets it |
| `CHANNELS_OPEN` | `open` | What `channels link --open` opens a link with |
| `CHANNELS_CLOUD` | off | `1` turns on [cloud tasks](#cloud-tasks); `install.mjs --cloud` sets it |
| `CHANNELS_CODEX` | off | `1` turns on [Codex tasks](#codex-tasks); the installer sets it when it finds `codex` |
| `CHANNELS_CODEX_BIN` | `codex` | The Codex executable |
| `CODEX_HOME` | `~/.codex` | Codex's own folder: its daemon's socket and session files |
| `CHANNELS_CODEX_SOCKET` | the daemon's | Another Codex app-server socket to use (tests, the dev sandbox) |
| `CHANNELS_CODEX_MODE` | | `terminal` runs Codex tasks in terminals instead of the service |
| `CHANNELS_JUDGE` | on | `off` stops the [notice gate](#task-events)'s judge: finishes it would judge are skipped |
| `CHANNELS_JUDGE_MODEL` | `sonnet` | The model the judge runs on |
| `CHANNELS_UPDATE_CHECK` | on | `off` stops the routines timer from looking up new releases on GitHub |

The installed `~/.local/bin/channels` sets `CHANNELS_DIR` and `CHANNELS_PROJECTS` to the values
given to the installer, `CHANNELS_REMOTE_CONTROL=1` when it was installed with `--remote-control`, and `CHANNELS_CLOUD=1` when it
was installed with `--cloud`, and `CHANNELS_CODEX` (`1` or `0`) for Codex tasks.

The mod's settings are in `~/.config/herdr-app/mods/channels/config.js`, which the installer writes.
They are: the path to the command, extra `PATH` folders, the projects folder and the `--by` name.

## Development

```sh
node --test test/*.test.mjs
```

The tests use a temporary home folder with stand-ins for `claude` and `hc`, so they need neither.
They never load a launchd agent: the installer's tests pass `--no-timer`, and the timer is tested
with a stand-in for `launchctl`. CI runs them on Linux and macOS.

### Releases

PR titles are [Conventional Commits](https://www.conventionalcommits.org/) (`feat: …`, `fix: …`,
`docs: …`, `feat!: …`), checked by CI, because a PR is squash-merged under its title. On every push
to `main`, `.github/workflows/release.yml` runs [semantic-release](https://semantic-release.gitbook.io/)
(fetched with `npx`; the repository has no dependencies): `feat` cuts a minor release, `fix` and
`perf` a patch, a `!` a major, and the rest none. It tags the release, adds it to `CHANGELOG.md` and
publishes the GitHub Release.

### Trying a change in a sandbox

To try the app end to end without touching your own setup, give everything a sandbox: a `HOME`, so
the sandbox gets its own herdr-core, Claude Code records and `~/.local/bin`; a herdr app home
(`HERDR_APP_HOME`); and a launchd label of its own. Keep the sandbox path short, because
herdr-core's socket lives under it and macOS caps socket paths at 104 characters.

```sh
export HOME=/tmp/hcsb/home HERDR_APP_HOME=/tmp/hcsb/home/.config/herdr-app
mkdir -p $HOME/Library $HOME/projects
ln -s /Users/<you>/Library/Keychains $HOME/Library/Keychains   # so `claude` stays signed in
/path/to/Herdr.app/Contents/MacOS/Herdr &                       # a second, sandboxed window
node install.mjs --projects $HOME/projects --label dev.herdr-channels.test.$RANDOM
```

Mark the sandbox projects folder as trusted in `$HOME/.claude.json` (`hasTrustDialogAccepted`), or
run `claude` there once. When you are done, run `node install.mjs --uninstall --label <that label>`
with the same environment to unload the agent and remove its plist. Then quit the sandbox window,
run `hc server stop` and delete the folder.

`dev/sandbox` does all of that in one command, and adds Codex for harness work (see
[docs/harnesses.md](docs/harnesses.md)). It needs nothing beyond Node, Herdr, and `claude` and `codex` when
you use them:

```sh
dev/sandbox up --app --codex real     # or --codex mock (a scripted stand-in, no account), or none
dev/sandbox run channels create demo  # any command, in the sandbox's environment
dev/sandbox repo demo --agents "…"    # a throwaway git repo in the sandbox's projects folder
T=$(dev/sandbox task demo "Fix the bug in util.js" --name fix)   # a Codex task on the sandbox's daemon
dev/sandbox follow $T                 # its state, commands and messages until it's idle (--approve accept|decline)
dev/sandbox send $T "Also add a test" # a turn when idle, queued when it's working
dev/sandbox chat web --hook …         # a Codex chat: its own app-server and a TUI on it
dev/sandbox shot docs/x.png           # the sandbox window
dev/sandbox down                      # stop everything, delete the folder and any credential copy
```

The sandbox lives in `/private/tmp/hcdev` (set `HC_SANDBOX` to run another beside it), with its own
`HOME`, herdr app home, launchd label and `CODEX_HOME`. Your own Herdr, Claude Code and Codex are
never touched. `--codex real` copies `~/.codex/auth.json` into the sandbox, and `down` deletes the copy.
`--codex mock` runs `dev/codex-mock.mjs`, which plays scripted turns (`SLEEP 3`, `ASK`, `TOUCH f`).
`dev/codex-rpc.mjs` is a dependency-free client for Codex's app-server. `dev/sandbox click` and `type`
refuse to send input unless the sandbox's Herdr window is frontmost (`dev/sandbox front`). Run
`dev/sandbox` with no arguments for every command.

## Uninstalling

```sh
node ~/projects/herdr-channels/install.mjs --uninstall
```

This unloads the background services and deletes their plists (on Linux, their units), and removes the `channels` command and any
mod and layout this repository installed. Only files the installer marked as its own are removed;
a mod or layout called `channels` that came from elsewhere is left alone. The task cards mod an
earlier install copied is removed too, if an update hasn't already. Pass `--label`, `--bin`, `--chat-mod` or `--app-home` if you installed with them.

The channel store (`~/.local/state/herdr-channels`), the chats' terminals and any Claude Code
sessions stay in place. Delete them separately if you no longer need them.

## License

MIT; see `LICENSE`. The bundled Lucide icons and Unicode emoji data are covered by their own
licenses; see `THIRD_PARTY_NOTICES.md`.
