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
  Code, with instructions of its own. It keeps its history when it restarts.
- **Tasks that are real sessions.** A task is a full Claude Code or Codex session working in a repo,
  with its own brief. Many run at once. Open any of them in the tasks panel and write to it.
- **News without noise.** A finished task reaches the chat as a one-line notice, the way a subagent's
  result does. A notice gate, with a small judge, keeps out what moves nothing: a rephrasing, a small
  fix, a report you already read.
- **Answer tasks from the chat.** A task's question, permission prompt or Codex approval reaches the
  chat in one line, and the chat puts it to you one question at a time, with its own pick. Your reply
  goes back to the task word for word, as yours, and the task carries on, so you needn't open it. Nothing
  else a chat tells a task counts as your word: see [Messages into a task](#messages-into-a-task). The tasks panel
  marks it *Needs input* too, and its channel is marked in the list, if you'd rather answer it
  in its own view.
- **Routines.** Prompts a chat gets on a schedule ("every weekday at 9, ask me for my plan"). Set
  them up in a dialog or by asking the chat, run one now, and see why a run didn't happen.
- **In the cloud.** Cloud tasks run at claude.ai/code while the computer sleeps. They are off until you turn
  them on.
- **Nothing is lost, and it keeps itself current.** No terminal runs anything: a session host keeps each chat
  and task, brings it back after a crash or a restart of the computer, and installs new releases between turns.
- **One computer, or more.** Everything runs on your computer by default: the store is a folder on disk and
  tasks run under your own `claude` and `codex`. A home server can keep the chats running while the laptop
  sleeps, and a backend can add tasks on other computers.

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

A store, a command, and background services that run the sessions and watch them for you.

| Piece | What it does |
|---|---|
| The `channels` command | Keeps the store (a JSON file on disk) and does every action: start, send, read, approve, routines. The chats run it too |
| The web app | The channel list, chats, tasks and dialogs, in your browser |
| The session host | Runs chats and Claude Code tasks through the Claude Agent SDK, and keeps them across crashes and restarts |
| Its helper (`channels attend`) | Reads the tasks' records every few seconds, turns finishes and questions into events, runs the notice gate and hands the chats their notices and routine runs |
| The notice gate and judge | Rules, then a short `claude -p` call, decide whether a finish is worth a turn of the chat |
| Harnesses | Claude Code and Codex behind one interface ([docs/harnesses.md](docs/harnesses.md)) |
| The timer | A launchd agent (a systemd user timer on Linux) that runs `channels tick` every minute: routines, and the update check |

## Contents

| Path | Purpose |
|---|---|
| `bin/channels.mjs` | The `channels` command (a Node script) |
| `bin/schedule.mjs` | Routine schedules: parsing, and when a routine is due |
| `bin/routines.mjs` | The routine engine and its words: adding and changing routines, which runs are due, the message a run gives the chat. It touches no file |
| `bin/harness/` | The coding agents a task runs on, one module each behind the same interface ([docs/harnesses.md](docs/harnesses.md)): `claude.mjs` is Claude Code's sessions, records and messages; `codex.mjs` is [Codex tasks](#codex-tasks) |
| `bin/codex-rpc.mjs` | [Codex tasks](#codex-tasks): every call to Codex's app-server (its background service), standalone |
| `bin/cloud.mjs` | [Cloud tasks](#cloud-tasks): every call to Claude Code's private sessions API, standalone |
| `bin/release.mjs` | [Versions and updates](#updating): the installed version, the check against GitHub Releases, `channels update` |
| `bin/teams.mjs` | [Teams](#teams): who is on one, what each member is told and may do, whose events reach the chat, the shared work list |
| `bin/host/`, `bin/hosted.mjs` | [The session host](#the-session-host), and what it is told to run |
| `bin/web.mjs`, `web/` | [The web app](#the-web-app): the server behind `channels web`, and the page it serves (plain JavaScript and CSS, no build step) |
| `bin/claude-config.mjs` | The web app’s views of what only a terminal drew: permission rules, instruction files, hooks and plugins, read from Claude Code’s own files |
| `bin/slash.mjs` | The web app's `/` menu: asking Claude Code what a session can run |
| `bin/threads.mjs`, `bin/catalog.mjs` | [How the web app gets its data](#how-the-web-app-gets-its-data): conversations held open and read by what their transcripts gain, and the record of what every session published |
| `bin/far.mjs` | Reading tasks on a store's other computers |
| `install.mjs` | Installer for the command and its background services |
| `test/` | Tests for the command and the installer |
| `docs/` | Design notes, and screenshots of the web app taken in a sandbox with demo channels |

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

The same installer sets up the same thing on a Linux server: the chats and Claude Code tasks run on
[the session host](#the-session-host), you use them in [the web app](#the-web-app), and new releases
[install themselves](#updating). Steps 2 to 4 above are the same (with Node.js from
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
at another loopback address; see [The web app on a server](#the-web-app-on-a-server)).

### Installer options

The installer:

- writes the `channels` command to `~/.local/bin`,
- adds the routines timer: a launchd user agent, `~/Library/LaunchAgents/dev.herdr-channels.tick.plist`
  (on Linux, [systemd user units](#on-a-linux-server)), that runs `channels tick` every minute (see
  [Routines](#routines)),
- adds [the session host](#the-session-host) and the service that keeps [the web app](#the-web-app)
  running, and prints the app's address.

[Cloud tasks](#cloud-tasks) stay off unless `--cloud` turns them on. [Codex tasks](#codex-tasks) are on when the
installer finds `codex`, unless `--no-codex` turns them off; Claude Code stays the default either way. A `channels`
command that wasn't installed by this repository is never overwritten. Running the installer again updates a
previous installation in place.

Earlier versions were also a layout of the Herdr desktop app. An install takes out the mod and layout such a
version added (only ones marked as this repository's), and still accepts the options it was given, so that an
update works.

| Option | Default | Description |
|---|---|---|
| `--projects <dir>` | `~/projects` | Folder where chats and tasks start |
| `--store <dir>` | `~/.local/state/herdr-channels` | Where channels are stored |
| `--by <name>` | `user` | Name recorded when a task is resolved from the app |
| `--bin <dir>` | `~/.local/bin` | Where the `channels` command is written |
| `--label <label>` | `dev.herdr-channels.tick` | The name of the routines timer (a launchd label, or the systemd units' name); the other services are named after it |
| `--adapter <path.mjs>` | none | A [backend](#tasks-on-other-computers) for the command: its `CHANNELS_ADAPTER`, an absolute path |
| `--machine <name>` | the host name | This computer's name in the store: the command's `CHANNELS_MACHINE` |
| `--web-origin <url>` | none | The address a forward of your own serves the web app at |
| `--web-listen <127.x.y.z>` | `127.0.0.1` | Another loopback address for the web app to listen on; goes with `--web-origin` |
| `--remote-control` / `--no-remote-control` | off | [Remote Control](#remote-control) for tasks run as background sessions |
| `--cloud` | off | Let channels run tasks as Claude Code cloud sessions; reads Claude Code's stored login and calls its private API (see [Cloud tasks](#cloud-tasks)) |
| `--no-cloud` | | Turn cloud tasks off again |
| `--codex` | on when `codex` is found | Let tasks run on OpenAI's Codex CLI as well as Claude Code (see [Codex tasks](#codex-tasks)) |
| `--no-codex` | | Turn Codex tasks off again |
| `--no-timer` | | Install without the routines timer and the session host |
| `--no-host` | | Install without [the session host](#the-session-host): chats can't run |
| `--no-web` | | Install without the service that keeps [the web app](#the-web-app) running |
| `--web-port <n>` | 4780 | The port that service serves it on |
| `--dry-run` | | Show what would be installed without writing anything |
| `--uninstall` | | Remove what the installer added (see [Uninstalling](#uninstalling)) |

`--adapter`, `--machine`, `--web-origin` and `--web-listen` are kept: an install or update that doesn't
name one leaves it as it was, and an empty value (`--machine ''`) clears it.

### Updating

herdr-channels is released on GitHub: every merge to `main` that adds a feature or a fix is tagged
`vX.Y.Z` and published as a [GitHub Release](https://github.com/bensoutendijk/herdr-channels/releases)
with its notes ([CHANGELOG.md](CHANGELOG.md) keeps them all). The installer records the version of
the clone it installs from, and the web app shows it at the foot of the channel list.

The routines timer looks for a new release every minute, so one is noticed a minute or two after it
is published. It asks for the releases' feed, `github.com/bensoutendijk/herdr-channels/releases.atom`,
unauthenticated and with nothing in it about the Mac or its user. Each ask carries the last answer's
ETag, so while nothing is new GitHub answers "not modified" with no body. (The REST API would count
every ask, even an unchanged one, against the 60 an hour GitHub allows an IP without an account.)

Updates happen on their own. A new release is installed as soon as [the web app](#the-web-app) sees it, and the
app moves to it by itself.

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

Either way, that is the whole update. The session host takes the new code up once no turn is running, and each chat
and task takes its next message on it, in the same conversation. A newer Claude Code is picked up the same way.
Nothing needs restarting by hand.

## Usage

Channels is used in [the web app](#the-web-app): the channel list, each channel's chat, its tasks and their dialogs.

- **Everything.** At the top of the list: one chat across all channels. It sees every channel (`channels list`,
  `channels read` on any task) and starts work of its own, which reports back to it.
- **Channels.** Make one with **New channel**. Its menu has its settings (name, icon, instructions, notifications),
  its routines and **Archive channel**. Archiving closes the channel's chat, once its turn ends if one is under way,
  and leaves its tasks running.
- **Chat.** Ask the chat to start work and it creates a task with `channels start`, writing a brief that the task can
  follow on its own. The chat acts rather than offering, and answers with Claude Code's built-in Concise output
  style; its tasks run with the built-in Proactive style. Both are set for those sessions only.
- **Tasks.** The tasks panel groups them as *Needs you*, *Working*, *Ready for review* and *Resolved*. A resolved
  task comes back when it starts another turn. Rename one or move it to another channel from its **···** menu.
- **Spaces of your own.** A Claude Code session you started yourself isn't a channel task; `channels file <channel>
  <session>` files it into a channel.

### Task events

Beside the session host runs a small helper (`channels attend`). Every few seconds it reads Claude Code's records of
each channel's tasks (`~/.claude/jobs`, `~/.claude/sessions` and the host's own). A task finishing, or stopping to
ask a question or show a permission prompt, is an *event*.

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
starts by messaging the task (with Claude Code's own `SendMessage`, which the listener reads from the task's
transcript, or with `channels send`). The store keeps each ask
on the task, and the first turn end after it answers it. A turn with no ask before its end is one you
started. Say the task gives a long report and you type "rephrase that more concisely" in its view:
the chat hears about the report and never about the rephrasing. Codex and cloud tasks work the same way.
A task filed into a channel (`channels file`) or started elsewhere has no ask until the
chat sends it something. The app says which task is open with `channels viewing` (every minute while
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

**Your rules** are optional. The channel settings' notification rules (or `channels notify <channel> --set -`)
holds plain-words rules, one per line, and you can also just tell the chat ("stop telling me about small
edits"): it updates them.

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
[task notice] Task "Draft the launch notes" (studio/f131909d-…) finished: Drafted NOTES.md with the launch…
```

The host hands the notice to the chat as soon as it is idle, as a message that opens with `[task notice]`, so it
never cuts into an answer. Then the chat
takes a short turn: it says what matters in a line or two, ties it to what you were talking about
when it bears on it, and otherwise just acknowledges it. The task's full report stays in
`channels read <session>`. A finish gets no dot; the task shows as ready for review in
the tasks panel.

**A task that ended a turn the chat asked for asking for something** (a question, or a hand-off such as "Task A is
done. Please start B and C") reaches the chat as a one-line notice too, once
per blocked turn:

```
[task notice] Task "Draft the launch notes" (studio/f131909d-…) needs you: Should the notes go in NOTES.md or the README?
```

What it asks is the task's question, or, when Claude Code recorded none, the end of its last message,
cut to the notice's length. The chat acts on the request only when it is what you already set up for
the channel (say, "when A is done, start B and C"); otherwise it puts it to you in a line or two. The
task also gets its dot in the panel and shows under *Needs input*, where you open it and answer it in
its view.

**A task that shows a question or a permission prompt** (Claude Code's AskUserQuestion, or a request
to run something) in a turn the chat asked for is a notice too, saying what it asks:

```
[task notice] Task "Landing page" (studio/b982f886-…) needs you: asks: What color should the logo box be? (Indigo · Teal · Coral)
[task notice] Task "Landing page" (studio/b982f886-…) needs you: wants permission for Bash: curl -s file://…/index.html | head -3
```

The chat puts it to you, one question at a time, and your answer goes back to the task, which carries
on with the same turn: `channels answer <task> -` answers a question with your words, and
`channels approve <task> allow|deny [--note <your words>]` says yes or no to a permission prompt. Those two are
the only ways a chat speaks for you, and each is its own command: a message the chat writes itself never answers
a question or a prompt. `channels read <task>` shows the whole question with its
options, or what the prompt would run. A prompt in a turn you started in the task's view, or while you
have the task open, stays in the panel: you were there, unless the chat registered for it (below).

The session host holds each question and permission prompt of what it runs, and passes the answer back; whichever
answers first, you in the task's view or the chat, wins, and an answer from the chat allows that one call only, never
a standing rule. A task run as a background session (see [Messages into a task](#messages-into-a-task)) does the same
through a `PermissionRequest` hook (`channels prompt-hook`).

A cloud task can't be told apart this way: claude.ai's list says only that it waits on you
(`requires_action`), for a question or a permission prompt alike, so both are a notice.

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
A registered event arrives as the same one-line `[task notice]` notice as any other, never as a typed
message, and the chat takes a turn on it; it runs `channels read <session>` when it needs the task's
whole message. A registration is used up when it fires; `--wake-on none` cancels one. `--why` ends the
notice as `(you asked to hear: …)` (for example, the words the user used to ask to be told). The chat registers when it
judges it should hear about a task, for example when it waits on a task's answer to report back, or
when you ask it to tell you about one.

An event identical to the last one recorded for its task is dropped at every level: no notice, no
dot, no wake, and a registration keeps waiting. That covers a task that did more work but
ended with the same final message, the same question asked again, and a task stopped while it
waited on a question (as `send` does). The store records what each task was last seen as, so
events that happen while the chat is closed are delivered when it next opens, and none arrives twice.

`channels pending <channel>` shows what waits for the chat's next message without taking
it, and `channels seen <session>` clears a task's dot.

### Messages into a task

Whose words a message is goes with it, and only yours count as yours:

| From | How it gets there | What the task takes it for |
| --- | --- | --- |
| You, in the task's own view | The web app hands it to the session host | Your words: `#design panel — …` |
| You, answering in the chat what the task asked | The chat passes it on with `channels answer` (a question, or the go-ahead it asked for) or `channels approve` (a permission prompt) | Your words: `#design answer (your user's own words, passed on by the chat) — …` |
| The chat itself, the task up on the same computer | Claude Code's own messaging between sessions: the chat's `SendMessage`, to the task's name | Another session's message. Claude Code marks it so, and it can't answer a prompt or stand for your consent |
| The chat itself, the task ended or on another computer | `channels send`, which brings the task back or reaches the other computer | The same: `#design chat (another session, not your user) — …` |
| Another task or any other Claude Code session here | Claude Code's own messaging | Another session's message |

A task's first brief is its instruction. After it, a chat is a teammate to its tasks: it plans and rephrases, so what
it writes is weighed as a colleague's request, inside what the task may already do. Where a task needs your say it
asks, and the question reaches you through the chat or in the task's view. This is Claude Code's own rule for
[messages between sessions](https://code.claude.com/docs/en/cross-session-messaging), and channels follows it
([docs/native-messaging-spike.md](docs/native-messaging-spike.md) has what was tried, and what was built).

Claude Code's messaging is the main way between sessions on one computer. Every chat and task starts set to take such
a message (`crossSessionInbound: accept`, unless a task's own `--settings` says otherwise), since a session with no
terminal can't approve a held one. `channels send` from a chat to a task that is up on the same computer says to use
`SendMessage` instead (`--direct` sends anyway). The web app shows such a message in the receiving session as the
sender's, never as yours:

<img src="docs/web-task-other-session.png" width="720" alt="The #storefront chat with the pickup-banner task open beside it. In the chat, the person says to add a line with the opening hours and gives Orange as the answer to the task's colour question; the chat says the task has the answer and that it sent the request. In the task, Orange shows as the person's own message, and below it the chat's request sits in a dashed box under the line #storefront, another session, not your words.">

What channels' own delivery still carries, because Claude Code's messaging can't: a message to a task whose process
has ended (the host brings it back first) or that runs on another computer; your own words and answers; a task's
"needs you" and "finished" notices to the chat, with their rules; and routines.

A task [the session host](#the-session-host) runs takes what `channels send` and the web app hand it as soon as it is
sent, mid-turn too.

A computer where the host can't run (a Windows computer a [backend](#tasks-on-other-computers) reaches, or an install
with `--no-host`) runs each Claude Code task as a background session (`claude --bg`) instead. It takes messages
through a Claude Code channel, the task's own feed: the `channel-messages` plugin (this repo's `plugins/`, which
install.mjs installs, off for your own sessions). Background sessions only load a channel the computer's managed
settings approve. A message to such a task is queued in its inbox first (`feed/<session>/` in the store) and handed
over once the task is up with its channel on: `send` answers `Sent to …`, or `Queued for …` with the reason, and then
`channels deliver <session>` (or the minute's tick) delivers it, in the order sent.

Claude Code can also message between sessions by itself. [docs/native-messaging-spike.md](docs/native-messaging-spike.md)
is what was tried of that with host-run sessions, and why channels keeps its own delivery.

To approve the plugin, as an admin of the computer, add to Claude Code's `managed-settings.json` (on a computer an
organization manages, the organization's admin adds it to their own managed settings):

```json
{ "channelsEnabled": true,
  "allowedChannelPlugins": [{ "plugin": "channel-messages", "marketplace": "herdr-channels" }] }
```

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
- **No terminal.** Channel chats and Claude Code tasks are run by the
  [session host](#the-session-host): their replies appear as they are written, a message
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
  decline it and say what to do instead.

  <img src="docs/web-chat-question.png" width="720" alt="The #storefront chat in the web app with a form above the message box: How long should an order be held for pickup?, the options 3 days (Frees shelf space sooner.) and 7 days (Fewer missed pickups.), a Send button, and the message box saying Or answer in your own words.">
- **Pictures and notifications.** Pictures a session makes or reads (a screenshot, a chart, an image
  file) show as thumbnails under its work. While the page is open but not in front of you, something
  that newly needs you, a task with new replies or a finished chat turn is a notification from your
  browser, which asks your leave at your first message.

  <img src="docs/web-pictures.png" width="720" alt="The #design chat in the web app: a message asking it to look at an image, the folded line Read a file with a thumbnail of the image under it, and a question above the message box, which parts of the screen should be tidied, with Sidebar and Task panel ticked in their boxes, Header not, the words Pick one or more, and a Send button.">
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
  the session host runs. What you type there shows at once, as your own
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
  and the app says so in a line. A task the session host doesn't run takes its skills, and none of
  Claude Code's own commands.

  `/status`, `/permissions`, `/memory`, `/hooks`, `/plugin` and `/add-dir`, which only a terminal
  drew, open one view of the chat's or task's Claude Code with a tab for each: add and remove
  permission rules and the folders it may also work in, edit the `CLAUDE.md` files and what it
  remembers, see the hooks, and switch plugins on and off. They write Claude Code's own files, on
  the computer the app runs on.

  <img src="docs/web-permissions.png" width="720" alt="The web app with a dialog open over the #cafe chat, titled Claude Code in this chat, with tabs Status, Permissions, Memory, Hooks and Plugins, Permissions picked. Three boxes of rules: This folder, only you, with Bash(npm test:*) allow, Bash(git push:*) ask and a folder; This folder, shared, with Read(.env) deny; Everywhere, with WebSearch allow. Each has a cross to remove it. Under them a field for a rule or folder, a list to say how to add it, and an Add button.">

  <img src="docs/web-slash.png" width="720" alt="The #storefront chat in the web app with /co typed in the message box. Above the box a list of commands, each with what it is for: /code-review, lit, then /compact, /config, /context, /usage, and others whose names hold co, one of them marked synced. Its foot says arrows to move, Enter or tab to pick, esc to close. The message box has a / button, lit, and the model, Sonnet 5.5, with a small arrow.">
- **Talking.** Dictation here is Claude Code's own (the service and sign-in of its `/voice`): the
  browser only records, and a Claude Code on the computer that serves the page writes the words down.
  Claude Code doesn't yet answer that for an app like this one (2.1.337 keeps it for its own apps), so
  for now there is no microphone button, and ⌘/ says why under Talk. Each new Claude Code version is
  asked by itself; the day one answers, the microphone button, hold Space to talk (let go to finish,
  Escape throws it away) and the arrow that picks a microphone are back without an update of
  Channels. The browser's own speech recognition is not used.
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
runs the `channels` command for every change, sends messages through [the session host](#the-session-host), and reads
each session's transcript for the conversation. The page updates as things change, without a reload.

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

Not in it: which harness a channel's tasks run on (`channels harness <channel> --tasks codex`).

### The session host

The installer adds a second background service beside the routines timer, `<label>.host`, which runs
channel chats and Claude Code tasks through Claude Code's programmatic interface (the Agent SDK, installed with
`npm ci` in this clone, using your own `claude` and its sign-in). It is a separate process from `channels web`, so
closing or updating the web app doesn't stop a turn.

- **Tasks.** A task starts only in a folder you have trusted in Claude Code (run `claude` there once). Its questions
  and permission prompts are answered in the web app or by the chat. A resolved task's process ends; a message to it
  brings it back.
- **Moving.** A chat or open task that an earlier version ran in a terminal or as a background job moves to the host
  by itself, as soon as it is free: same conversation, same history, its old process ended.
- **One owner.** A session the host runs is opened nowhere else. Don't open it with `claude attach` or
  `claude --resume` while the host has it: that is a second writer of the same conversation.
- **Nothing is lost.** A message is written down before it is handed over. If the host is killed or the
  computer restarts, each chat and task is brought back, checks what was already done and finishes its turn. An
  update waits until no turn is running.
- **A session that won't start** is tried a few times, then left: the task or chat says why, your
  message is kept for the next one you send, and a task's channel chat is told once. Resolving a task
  ends its retries. A task that moved into a worktree is resumed from the checkout it started in.
- **A newer Claude Code.** After Claude Code updates, each chat and task takes its next message on the new
  version, in the same conversation.
- **Not there.** These sessions don't show at claude.ai/code or in the Claude apps.
- **Permission mode.** The `permissions.defaultMode` your Claude Code settings name, otherwise auto.

```
channels host                      # whether it runs, and each chat and task it holds
```

`node install.mjs --no-host` installs without it. Its log is `host/host.log` in the store.

### The web app on a server

When the channels live on a server, the web app runs there too, beside the store, and your computers open it in a
browser. Nothing is installed on them. An ordinary [install](#on-a-linux-server) does this. A server whose own
`channels`-style command keeps the store can serve the app over it instead, with `--command`:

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
| `--command <words>` | The store's command. Every change the page makes is this command |
| `--store <dir>` | The folder that command keeps its channels in. Attachments (`uploads`), page copies (`artifacts`) and the copies of other machines' conversations (`far`) go there |
| `--prompts <dir>` | The folder held prompts are kept in (a folder named `prompts`, as `bin/prompts.mjs` writes it), when the server keeps them |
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

What the page offers follows what the command says it can do (`<command> capabilities --json`): **Move to** needs
`move-task`, **Restore** needs `restore`. The chats, and the tasks that run on the server itself, read from the
server's own files, exactly as on one computer.

A command that lists `session-host` runs [the session host](#the-session-host) (`bin/host/main.mjs --dir <the --store folder>`)
for the chats and tasks it marks `runs_on: "host"` in `list --json`. The page writes to those, stops them, switches their model
and answers their prompts through the host.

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

What [the session host](#the-session-host) runs (channel chats and Claude Code tasks) doesn't show at claude.ai/code or
in the Claude apps. Your own Remote Control setup for other sessions is untouched.

Remote Control applies only to tasks run as background sessions (`claude --bg`: see
[Messages into a task](#messages-into-a-task)). It is off unless `--remote-control` turns it on at install
(`CHANNELS_REMOTE_CONTROL=1` in the command). While such a task is connected, its transcript goes through the
claude.ai account Claude Code is signed in to, and is kept under that account's data policy; on a Team or Enterprise
plan the organization has to allow Remote Control. `channels link <session>` prints a task's claude.ai link.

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
`channels` command (`CHANNELS_CLOUD=1`). A chat or task already running picks the change up
with the session host's next restart. With cloud tasks off, nothing calls the API or reads the login; cloud tasks filed earlier stay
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

**Tracking.** While a channel has an open cloud task, the helper asks for the account's session list every
20 seconds: one call covers every session and every channel, and uses no model. A session that is running shows
as Working, one waiting on you (`requires_action`) as Needs input, one whose turn ended as Ready for review. The
row says it is a cloud task. Each change is an event, as for a local task: a finish of a turn the chat asked for is a
one-line notice in the chat (one you started on claude.ai or the phone tells the chat nothing, as a turn typed in
a local task's view); so is a question (`Cloud task "…" needs you: …`), marked in the panel (answer it on claude.ai), or a wake when the chat registered for it. A finish's text is claude.ai's one-line summary of the turn; the whole session is on claude.ai. After a 401
(Claude Code hasn't refreshed the login yet) it waits a minute; any other failure shows state unknown until a
call works again.

| | Local task | Cloud task |
|---|---|---|
| Open | Its conversation beside the chat | On claude.ai (`channels link cloud/<id> --open`) |
| Its question | Answer it in the chat, or in its view | Answer it on claude.ai |
| Send | `channels send`, or type in its view | `channels send`. Behind an open question the text waits until the question is answered on claude.ai, and both say so |
| Rename | In Claude Code too | Here only: Claude Code has no supported way to rename a cloud session from outside |
| Resolve / dismiss | Hides the task | Hides the task. The session keeps running and stays on claude.ai: archive it there. There is no command for that |

`channels read cloud/<id>` shows its state, summary, cost and link; `channels link cloud/<id> --open` opens it.

## Teams

A piece of work can run as a small team instead of one task: a lead and up to three teammates, each a full Claude
Code session of its own, that message each other directly, share a work list, and work in one copy of the code on one
branch. The point is a better result. A builder whose work a reviewer reads as it is written, or two investigators
with rival theories of a bug, catch what one session alone would ship. The design is in
[docs/teams.md](docs/teams.md).

![A team open in the web app's task panel. The header names the job, "Cart total with left-pad", with "Ready for review", "Team of 3" and the computer, studio. Under it three tabs, Lead on Fable, Builder on Opus and Reviewer on Fable, each with a green tick; Builder is open. Its conversation shows a message in a dashed box captioned "Lead, a teammate · not your words", then the builder's own words. Above the box that says "Message the builder" the work list reads "2 of 2 done", each item struck through with whose it was.](docs/web-team.png)

The channel's chat decides when work becomes a team and who is on it, and says so in one line. Tell it "use a team"
or "no team" and that settles it. It starts one with:

```
channels team start storefront --repo shop --name "Cart badge across tabs" --member builder --member reviewer -
```

with the brief on stdin, as for a task.

| | |
|---|---|
| Members | The lead, always, and one to three teammates named with `--member`. A role that builds (`builder`) edits the files the lead gives it. Any other role (`reviewer`, `tester`) reads and runs and can't edit. `--member docs=build` makes a role of another name a builder |
| Models | The lead and the checkers run on Fable, builders on Opus |
| Talking | Teammates message the lead and each other with Claude Code's own messaging between sessions. Only the lead reports to the chat, once, when it decides the job is done |
| Questions | A teammate asks the lead. The lead asks you only for a real decision, and that reaches the chat as one "needs you", like a task's |
| Permission prompts | Every one reaches you, naming the teammate. No teammate can answer another's, and no teammate's word counts as your consent |
| The code | One worktree and branch for the team, `<projects>/.teams/<project>-<name>` on `team/<name>`. A project that isn't a git repository is shared as it is |
| The work list | The lead writes it, teammates claim items and mark them done, and an item that comes after others waits for them (`channels work`). You see it when you open the team |
| Where | A team lives on one computer, which runs the session host. `--machine <name>` starts the whole team on another of yours |

In the web app a team is one row in the channel's task list, named for the job. Opening it shows the lead's
conversation, with the members as tabs above it and the work list above the message box. Each member is a full
conversation you can open and message, and what members say to each other shows in place, marked with who sent it.
Resolving the team resolves every member; its folder and branch stay, since the work in them is the result.

`channels team show <team>` prints the members, where each stands and the work list. `channels team wake <team>`
brings back teammates whose session was let go (after an update, say): a session takes messages from another only
while it runs.

Not yet: a team across computers, a team inside a team, a team that outlives its job, Codex members.

## Codex tasks

A task can run on OpenAI's [Codex CLI](https://github.com/openai/codex) instead of Claude Code. Claude Code stays the
default: a Codex task is started, followed, answered and reported on from the same chat and panel as any other. A
channel's chat itself runs on Claude Code only.

**Requirements.** `codex` installed and signed in (`codex login`). The installer turns Codex tasks on when it finds
`codex` (`--no-codex` turns them off; `node install.mjs --codex` turns them on later). Off, nothing calls Codex.

**Starting one.**

- Ask the chat: "have Codex do it". It starts the task with `--harness codex` and says which harness it used.
- `channels start <channel> --harness codex [--repo <project>] [--name <name>] <brief | ->`.
- A channel's default: `channels harness <channel> --tasks codex`. Its tasks then start on Codex unless one asks for
  Claude Code (`--harness claude`, or "use Claude Code for this").

**Where it runs.** In Codex's own background service: the app-server daemon that Codex's own terminal app starts and
uses. So a Codex task is an ordinary Codex session: `codex resume` lists it, and when Codex's remote control is on
(`codex remote-control start`, paired with the Codex app), it shows in the Codex app on your phone like any session
you started, **with its name and brief**. When the service can't be reached, `start` says so and starts nothing.

**What it gets.** Its brief; the repo's `AGENTS.md`, or its `CLAUDE.md` when it has no `AGENTS.md`; and one rule:
when it can't go on without you, end with the question as its own last line. Codex has no "I'm asking" signal in
its default mode, so that last line is how channels tells a question from a finish. It runs with Codex's default
permissions: the `workspace-write` sandbox, asking before it leaves it (the network, files outside the repo).
`--permission-mode` picks another: `plan` (read-only), `auto` (Codex's automatic reviewer answers approvals) or
`bypassPermissions` (no sandbox, no approvals).

**Following it.** Everything in [Task events](#task-events) holds: a finish, or a question, reaches the chat as a
one-line notice.

**Approvals.** When a Codex task asks to run a command (or change files) outside its sandbox, it shows under *Needs
input* in the panel. Tell the chat what to answer: `channels approve <session> allow|deny` answers it in Codex's
service and the task goes on.

**Messages.** `channels send` to a Codex task whose turn is over starts its next turn, also
long after, when Codex has unloaded it. To one still working, the message is **queued** to run after its turn,
rather than refused as for Claude Code, and channels doesn't report the task finished while a queued message waits.
Renaming a Codex task renames it in Codex too.

**What Codex tasks don't have.** Remote Control's claude.ai link, cloud tasks, and copies (Codex never starts one).
channels adds no hooks to a Codex task, and never answers Codex's folder-trust question: trust the project once by
running `codex` there.

## Routines

A routine is a prompt that a channel's chat receives on its own, on a schedule: "every weekday at 9,
ask me for my plan". It belongs to one channel and has a name, a prompt, a schedule, a catch-up
window and an on/off switch. The store keeps each routine with a record of its last run.

**Setting one up.** Open **Routines** from the channel's menu. The dialog lists the channel's
routines with their next and last runs. With none yet, it offers three starters (a morning plan, a
weekly review, an end-of-day check) that open the editor filled in. You can add, edit or delete a routine, switch it on or off,
and **Run now** queues its prompt for the chat at once without changing the schedule (on a routine
that is off, the button says **Run once**). Its row says **Queued for the chat…** until the chat has
it, then **Running** until the chat reports how it went, then **Done** with the time and its note. Switching a routine off drops a scheduled run of it that was
still waiting for the chat; a run you asked for with Run now stays. Each row says where the routine
stands, in the same words as `channels routine list`: **Waiting 14 min: …** with the reason
when a run can't reach the chat yet, **Skipped 09:00: this Mac was asleep until 11:40
(catch-up 1 hour)** for a run that came too late, **Off since Mon · switched off by you**. You can also ask the chat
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
| undelivered | it couldn't reach the chat within the grace time (the error says why); it is still handed over when the chat can take it |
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

In the editor, the name fills itself from the prompt's first words until you type one. A problem
shows under the field it is about, and Create stays dimmed with the reason (Needs a name, Needs a
prompt, Fix the schedule) until the form is good. The line at the bottom says the schedule in words,
its next runs, what the catch-up window means for the next one ("If the Mac sleeps through 09:00, it
runs on wake until 10:00, else it's skipped") and the time zone.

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

**When a routine fires**, its prompt is handed to the channel's chat by the session host's helper, as a
message that starts with `[routine <name> · scheduled 09:00 · run <id>]`. The run id is the routine
and the time it was due for (`rt_…@2026-11-23T08:00:00.000Z`, or `@manual-<time>` for Run now), so a
run is queued once however often its time is looked at. The message is made when it is typed in, so
it says how late it really is, and whether this is the routine's first run or its last one was
missed. It wakes the chat: it doesn't wait for your next message. The message ends with what the
chat's reply should be: one plain line with the outcome first (when there is nothing for you, that line is the whole reply), any limits the prompt
sets on days or times checked against the actual weekday and time, which the message states, and a
question only when the chat can't go on without one.

**If the chat isn't running**, the session host starts it: the same chat session, so its history is kept.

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
prompt for the chat, which the helper hands over. What the tick does is logged in `tick.log`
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
channels start <channel> [--repo <project>] [--name <name>] [--model <model>] [--permission-mode <mode>] [--env KEY=VALUE]... [--settings <file | json>] [--claude-arg <arg>]... [--no-remote-control] [--wake-on <on>] <brief | ->
channels start <channel> --cloud --repo <project> [--name <name>] [--wake-on <on>] <brief | ->
channels team start <channel> [--machine <name>] [--repo <project>] [--name <the job>] --member <role> [--member <role>]... <brief | ->
channels team show [<team>] [--json]
channels team wake [<team>]
channels team help
channels work [add "<item>" [--for <role>] [--after <n,n>] | claim <n> | done <n> | give <n> <role> | drop <n>] [--team <team>]
channels start <channel> --harness codex [--repo <project>] [--name <name>] [--model <model>] [--permission-mode <mode>] [--env KEY=VALUE]... [--wake-on <on>] <brief | ->
channels harness <channel> [--tasks claude|codex]
channels approve <session> allow|deny [--note <text>]
channels answer <session> [--wake-on <on>] <text | ->
channels file <channel> <session> [--harness claude|codex] [--name <name>] [--folder <path>]
channels read <session> [--limit <n>] [--json]
channels send <session> [--wake-on <on>] [--direct] <text | ->
channels watch <session> --wake-on finish|question|any|none [--why <text>]
channels seen <session>
channels viewing <session> | --none
channels notify <channel> [--set <text> | --set -] [--json]
channels why <session>
channels link <session> [--open] [--json]
channels rename-task <session> <new-name>
channels move-task <session> <channel>
channels dismiss <session> [--by <who>]
channels pending <channel> [--hook]
channels routine list [<channel>] [--json]
channels routine add <channel> <name> --schedule <schedule> [--catchup <window>] [--grace <time>] [--fail-after <n>] [--off] [--dry-run] <prompt | ->
channels routine edit <channel> <name> [--schedule <schedule>] [--catchup <window>] [--grace <time>] [--fail-after <n>] [--prompt <text | ->] [--rename <new-name>] [--on | --off] [--note <why>] [--dry-run]
channels routine rm <channel> <name>
channels routine run|on|off <channel> <name> [--by <who>] [--note <why>]
channels routine runs <channel> [<name>] [--limit <n>] [--json]
channels routine report <channel> <run-id> ok|failed [--note <text | ->]
channels routine preview <schedule> [--json]
channels routine help
channels update [--check] [--bg] [--json]
channels web [--port <n>] [--open]
channels web --stop
channels host [status]
channels tick
```

A catch-up window is a number of minutes or a length such as `15m`, `2h` or `1d`; a grace time is
minutes or `15m`, `2h` (up to 12 hours), and `0` means a run is done once it is delivered.
`channels start … --run <run-id>` ties the new task to a routine run (see [Routines](#routines)).

A task's session can be given more than a model and a permission mode, and keeps it whenever it starts again:

- `--env KEY=VALUE` (repeat it for more) sets an environment variable in the session, through its `--settings`
  `env`. Variables set on `channels start` itself don't reach it: a background session starts in Claude Code's
  own service.
- `--settings <file | json>` adds a Claude Code settings file, or JSON, to the session's settings. channels' own
  keys win (the output style, the permission prompt hook, the channel feed); `env`, `hooks` and `enabledPlugins` are
  merged key by key.
- `--claude-arg <arg>` passes any other `claude` flag, one word each time: `--claude-arg --effort --claude-arg high`,
  or `--claude-arg=--effort=high`. Flags channels sets itself (`--model`, `--permission-mode`, `--settings`,
  `--resume`, `--mcp-config` and the like) are refused, naming what to use instead.

`channels read` shows what a task was started with. A Codex task takes `--env` only: it is set for the commands
Codex runs for the task (`shell_environment_policy.set`).
`channels routine preview` shows a schedule in words with its next three runs, or what is wrong
with it. `channels routine help` prints the routine commands, schedules and options (the chat's
prompt points there instead of repeating them).

`channels update` installs the latest herdr-channels release (see [Updating](#updating)); `--check`
only asks GitHub for it, and `--bg` runs the update in a process of its own. `channels list --json` reports the installed version and the latest release under
`updates.release`.

`channels send` gives a task the chat's own message, marked as the chat's; `channels answer` passes on your answer to
what it asked, as yours (see [Messages into a task](#messages-into-a-task)). Only `answer` and `approve` answer a
question or a permission prompt a task shows (see [Task events](#task-events)); a `send` waits behind it. A channel's chat is not sent to
this way.

`channels rename-task` renames a task, in the store and in its session.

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
| `CHANNELS_CLAUDE` | `claude` | The Claude Code executable |
| `CHANNELS_STOP_WAIT_MS` | `30000` | How long `send` waits for a stopped task's processes to exit |
| `CHANNELS_SEND_WAIT_MS` | `20000` | How long `send` itself keeps trying before it answers `Queued for …` and leaves the message to `channels deliver` |
| `CHANNELS_BG_WORK_MS` | `120000` | How long background work gets to finish before a background session without the channel is moved to take a waiting message |
| `CHANNELS_FEED_CONFIRM_MS` | `12000` | How long a message pushed into a task that just started may take to show in its transcript before it is pushed once more |
| `CHANNELS_REMOTE_CONTROL` | off | `1` turns on [Remote Control](#remote-control) for tasks run as background sessions; `install.mjs --remote-control` sets it |
| `CHANNELS_OPEN` | `open` | What `channels link --open` opens a link with |
| `CHANNELS_CLOUD` | off | `1` turns on [cloud tasks](#cloud-tasks); `install.mjs --cloud` sets it |
| `CHANNELS_CODEX` | off | `1` turns on [Codex tasks](#codex-tasks); the installer sets it when it finds `codex` |
| `CHANNELS_CODEX_BIN` | `codex` | The Codex executable |
| `CODEX_HOME` | `~/.codex` | Codex's own folder: its daemon's socket and session files |
| `CHANNELS_CODEX_SOCKET` | the daemon's | Another Codex app-server socket to use (tests) |
| `CHANNELS_JUDGE` | on | `off` stops the [notice gate](#task-events)'s judge: finishes it would judge are skipped |
| `CHANNELS_JUDGE_MODEL` | `sonnet` | The model the judge runs on |
| `CHANNELS_UPDATE_CHECK` | on | `off` stops the routines timer from looking up new releases on GitHub |

The installed `~/.local/bin/channels` sets `CHANNELS_DIR` and `CHANNELS_PROJECTS` to the values
given to the installer, `CHANNELS_REMOTE_CONTROL=1` when it was installed with `--remote-control`, and `CHANNELS_CLOUD=1` when it
was installed with `--cloud`, and `CHANNELS_CODEX` (`1` or `0`) for Codex tasks.

## Development

```sh
node --test test/*.test.mjs
```

The tests use a temporary home folder with stand-ins for `claude`, so they don't need it.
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

To try the app end to end without touching your own setup, give everything a sandbox: a `HOME` (so it gets its own
Claude Code records, store and `~/.local/bin`) and a launchd label of its own. Keep the path short: the session
host's socket lives under it and macOS caps socket paths at 104 characters.

```sh
export HOME=/tmp/hcsb CHANNELS_MACHINE=studio
export CHANNELS_DIR=$HOME/.local/state/herdr-channels
mkdir -p $HOME/Library $HOME/projects
ln -s /Users/<you>/Library/Keychains $HOME/Library/Keychains   # so `claude` stays signed in
node install.mjs --machine studio --projects $HOME/projects --label dev.herdr-channels.test.$RANDOM.tick --web-port 4790
$HOME/.local/bin/channels create demo
open http://localhost:4790
```

Mark the sandbox projects folder as trusted in `$HOME/.claude.json` (`hasTrustDialogAccepted`), or run `claude` there
once. When you are done, run `node install.mjs --uninstall --label <that label>` with the same environment to unload
the services and remove their files, then delete the folder.

## Uninstalling

```sh
node ~/projects/herdr-channels/install.mjs --uninstall
```

This unloads the background services and deletes their plists (on Linux, their units), and removes the `channels`
command and anything an earlier version added to the Herdr app. Only files the installer marked as its own are
removed. Pass `--label` and `--bin` if you installed with them.

The channel store (`~/.local/state/herdr-channels`) and Claude Code's sessions stay in place. Delete them separately
if you no longer need them.

## License

MIT; see `LICENSE`. The web app's Lucide icons are covered by their own license; see
`THIRD_PARTY_NOTICES.md`.
