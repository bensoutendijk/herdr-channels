# The web app without the terminal: research and plan

Could `channels web` run every chat and task through Claude Code's programmatic interface, with no terminal and
no Herdr layout anywhere? Tried for real on 2026-12-03 with Claude Code 2.1.335 and
`@anthropic-ai/claude-agent-sdk` 0.3.335, on macOS and on a Linux home server, signed in to a claude.ai
subscription. The prototype was a throwaway kept outside this repo. Nothing in the product changed.

The decision this follows: the Herdr app UI is to be retired completely. An earlier version of this page
recommended a hybrid that handed sessions to a terminal and back; that part is dropped.

## The answer

**The full move holds**, for Claude Code. A session host, a service of its own, runs every chat and task, passes
their messages itself, and brings every session back after it is killed.

- **Gained:** what a session does and asks arrives as events and requests. No hidden terminals, no typing into
  screens, no channel approval, no startup click.
- **Lost:** sessions in the Claude apps (Remote Control), Code Mode, the terminal-only screens, and any terminal
  to watch or take over a session.
- **Size:** about 5,000 lines of product code before tests, in 8–10 pull requests, plus changes in the hub (the
  home server's software that reaches sessions for a chat app). A rough guess.
- **Not yet shown:** a Codex chat with no terminal, a real reboot, and the host on an organization account.

## Why there are hidden terminals today

Read in the code. A work laptop whose organization has not approved the channel plugin is one reason, not the only
one.

| Reason | Where | With a host |
| --- | --- | --- |
| A task there needs the feed as a **development** channel. `claude --bg` loads only approved channels (`--bg`, `--resume` and `/background` restart in a worker that drops the development flag), so the task runs as a plain `claude` in a hidden terminal | `bin/harness/claude-terminal.mjs`, `start` in `bin/harness/claude.mjs` | Gone: no channel at all |
| **Every chat, on every machine,** runs in a hidden herdr-core terminal. That is how text reaches it and how its own development-channel warning is answered | `channels chat --bg`, the listener in `bin/channels.mjs` | Gone |
| The web app sends, stops and interrupts by typing; a refresh reads the prompt for a draft | `bin/web.mjs`, `bin/channels.mjs` | Gone: calls and events |
| A **Code Mode** task runs only in the foreground | `codeMode` in `bin/harness/claude.mjs` | **Lost** (below) |
| A **Codex chat**, and a Codex task when Codex's service can't be reached | `bin/harness/codex.mjs` | Needs the chat driven through Codex's app server, as its tasks are. **Not tried** |

So the work laptop's hidden windows are not needed under a host: nothing there depends on a channel.

## Messages, passed by the host

Tried: a prototype host ran a chat and a task. A session sends with a command that talks to the host over a local
socket, as `channels send` is used today. A message to the task mid-turn was followed, and when the task finished
the host told the chat, which reported it as unchecked.

**How it looks to the model.** The host can label a message's origin (`human`, `channel`, `peer`,
`task-notification`, or none). In all five cases the model saw the same thing, and the transcript kept only the
`human` label:

- idle: an ordinary user message;
- mid-turn: "The user sent a new message while you were working: …".

So the host has to say who a message is from **in its first words** (`#shop chat — …` for the person's relayed
words, `[from <task>] …` for a task, `[from channels, not the user] …` for the host). Two consequences:

- The person's words are followed mid-turn. Today a channel event mid-turn is framed "This is NOT from your user",
  and a session can decline it.
- Anything that is **not** the person's words must wait until the receiving session is idle. Otherwise a task's
  report arrives under "The user sent a new message". The prototype did not build the wait.

## Nothing lost: persistence

### Design

1. **The host is its own service**, apart from the web server: a LaunchAgent on macOS, a systemd user unit with
   lingering on Linux, restarted whenever it exits. The web server is only its client, so a web release restarts
   nothing that runs.
2. **A journal**, written before anything is acknowledged: each session's id, folder and options; whether it is
   running, waiting or idle; messages not yet in its transcript; background work still running.
3. **Updates wait.** Asked to stop, the host takes no new turn and exits when every session is idle with no
   background work. (The prototype waited for turns only.)
4. **On start**, for every session in the journal:
   - kill a `claude` left from the old host, with its child processes, before opening the session again (the
     prototype killed only `claude`, and its shell commands lived on);
   - resume the same session id;
   - if a turn was running or waiting, send: "This session was restarted while a turn was running. Nobody has sent
     anything new. Check what was already done before repeating any step, then finish the work.";
   - if background work was running, name it and say it is gone with no result;
   - send again every journalled message the transcript does not have;
   - drop a pending approval: the resumed turn asks again;
   - give up after a few tries and say so on the page.
5. A turn the person stopped is idle in the journal, so it is not resumed.

**The host's own message is better than Claude Code's switch.** `CLAUDE_CODE_RESUME_INTERRUPTED_TURN` continues a
turn by itself, but hides the cut-off call from the model: in one run it repeated the first step of a command.
Adding `CLAUDE_CODE_RESUME_SHOWS_CUT_OFF_CALLS` showed the call, and that run stopped without finishing. With the
switch off, the model sees "[Tool call interrupted: … outcome is unknown …]" and then the host's message.

### What happened when it was killed

The command under test: write `step1`, wait 25 s, write `step2`.

| Killed mid-turn | Came back by itself |
| --- | --- |
| Host, `claude` and the command at once, on macOS (four runs with the design above) | Each finished; `step1` never twice. A message sent just before the kill was delivered |
| Only the host (its `claude` still running) | The new host killed the orphan, resumed, and the session waited for the still-running command |
| Host with an approval open | Asked again; answered; done |
| Asked to stop (an update) | Waited for the turn to end, then exited |
| **The real thing, systemd on the Linux server:** `kill -9`, one session mid-turn, one waiting on a background command | New host 4 s later. Both finished; the second saw its background job had died and ran it again |
| **The same under launchd on macOS** | The same. `claude` under launchd used the existing sign-in |

### What this does not promise

- The cut-off step's outcome is **unknown**, and "check first" is the model's behaviour, not a guarantee. A step
  that can't be checked (a message sent, a payment) could be repeated.
- Text being streamed when it died is gone.
- Wake-ups and schedules a session set for itself live in its process. Not tried, and not tracked by the prototype.
- Subagents and workflows running at the kill: not tried.
- A real reboot was not done (killing everything stands in for it). On macOS a LaunchAgent starts only once the
  user has logged in.

## Remote Control: what is given up

Without it, for these sessions:

- they do not appear in claude.ai/code or the Claude desktop and phone apps: no list there, no following, no
  messages, no approving;
- no push from the Claude app when one needs you or finishes. The web app notifies only while its page is open, so
  **with the page closed nothing reaches a phone**;
- the hub's way of messaging a running session (`claude -p --cloud <id>`) stops working.

It can be kept: `enableRemoteControl(true, name)`, undocumented, returned a link and connected, and a message sent
through claude.ai ran a turn. How it looks and approves **in the apps was not checked**. The plan assumes it is
given up, and that a chat app reaching sessions through the hub covers reading, messaging and answering.

## The hub's agents tools

Tried on the server, calling the hub's own code against a live host-run session:

| Tool | Host-run session today |
| --- | --- |
| list sessions | **Works.** `claude agents --json` lists it, with running, idle or waiting. Name it (`--name`) or the title is blank |
| read a session, its messages | **Works**: state, last message, thread |
| what it is waiting on | Shows only "input needed", as something it can't answer |
| send a message | **Fails**, running or idle: "This session has no link to the Claude app" |
| answer a prompt or question | **Nothing to answer**: the hub's permission hook returns early unless the session is a terminal one |
| start a session | From the code: still `claude --bg`, outside the host |
| stop, rename | From the code: need a background job, which these don't have |
| wake (tell the chat app a session needs you) | From the code: reads the same state, so should work. Not tried |

What has to change there: send, list pending prompts, answer, start, stop and rename all go through the host's
local API, which replaces the hook for these sessions. If the host closes idle sessions, the hub must list them
from the host too. The hub also has its own `channels` command, which has to move onto the host (the core-and-adapter
step in [one-system.md](one-system.md) makes that one change, not two).

## A work laptop on an organization account

Checked by hand there, 2026-12-03: `claude -p` with streaming JSON output, no API key set, answered and counted
against the work account. **Not tried there:** the Agent SDK itself (it runs the same `claude`, so no difference is
expected), a LaunchAgent, the host. Nothing in the design needs a channel, a plugin approval or an API key.

## Also lost with no terminal

- **Code Mode.** With `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`, on a machine that had already accepted it, a
  programmatic session had the same tools as without and did not use `REPL`.
- **Screens with no replacement:** `/permissions`, `/memory`, `/hooks`, `/plugin`, `/add-dir`, `/status`. Today the
  answer is "use the terminal"; then there is none the app knows of. By hand, a session can still be stopped in the
  host and opened with `claude --resume`.
- **Signing in again** still takes a terminal, once, by hand.
- **Folder trust is not asked:** a programmatic session runs in any folder, and a project's `.mcp.json` server
  connected without the approval a terminal asks for.

## Plan

| # | Step | Lines, rough |
| --- | --- | --- |
| 1 | The session host: service, journal, recovery, messaging, requests, one owner per session, local API | 1,200 |
| 2 | Channel chats in the web app on the host (events to items; the transcript parser stays for history). First thing visible: stop and judge here | 600 |
| 3 | Tasks on the host: start, send, notices, worktrees, move, archive, and restart-when-idle in place of refresh | 800 |
| 4 | What only the Herdr layout does today, into the web app and host: routines, notification rules, harness controls, restore, update checks and restarts | 900 |
| 5 | Codex chats with no terminal (try it first) | 300 |
| 6 | The hub: use the host's API, move its channels onto the core | 800 |
| 7 | Other machines: a host on each, store verbs for send, answer and an event stream | 500 |
| 8 | **Done.** Remove the Herdr mod, herdr-core, the typing code and, for host sessions, the prompt hook | (deletes) |

About 5,000 lines before tests (tests about as much again). It adds the repo's first npm dependency.

**Changeover.** A session keeps its id and transcript going from a terminal or background job to the host. One
owner at a time: stop the old one first. A second program may open a session another holds (two writers), and
`claude --bg --resume` of a held one makes a copy, so the host must be the only thing that opens sessions. Move one
machine at a time, and retire Herdr after step 4.

**Before step 1:** decide whether the terms point below matters, and try the host as a LaunchAgent on the work
laptop.

## Reference: the interface

The **Claude Agent SDK** (`query()` with streaming input), which is
`claude -p --input-format stream-json --output-format stream-json` plus a control protocol over the same pipe. It
ships its own 400 MB copy of Claude Code but takes the installed one (`pathToClaudeCodeExecutable`), which is what
was tested. Not in its documented surface: Remote Control, `enableChannel`, and the Artifact tool
(`CLAUDE_CODE_ARTIFACT=1`). Any release can change them. The plan relies only on the last, a risk accepted.

| Tried | Result |
| --- | --- |
| Streaming text and tool steps | Works |
| A message sent mid-turn (steer), interrupt | Work |
| Resume later | Same id and transcript; ready in about 0.25 s |
| Switch model, `/compact` | Work |
| State, background work | `session_state_changed` (with `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1`), `task_started`, `task_notification` |
| Permission prompts, the question tool, plan mode | All arrive at one callback (`canUseTool`); answers and refusals with words work |
| Auto mode | Works; a block arrives as a `permission_denied` event |
| `CLAUDE.md`, auto memory, skills, commands, plugins, hooks | Work |
| MCP servers, connectors, sign-in | Connect with stored sign-ins; a server needing one gave back an authorisation URL (not completed) |
| Subagents, background commands, workflows, output styles | Work |
| Artifact tool | Missing without the switch; with it, listing worked (publishing not tried) |
| Slash commands | Skills, `/compact`, `/clear`, `/context`, `/cost`, `/usage`, `/model`, `/effort`, `/output-style`, `/rename` run; screen commands answer "isn't available" |
| A development channel | Events silently dropped: no screen to accept the warning on |

**Cost.** Ready in 0.15–0.25 s, first reply of a one-word turn about 1.1 s. An idle session takes 110–160 MB
(125–175 MB with MCP servers), much as a background job does. Tokens are the same.

**Loading is not a gain.** History still comes from the transcript: on a 66 MB one the product's parser took
120 ms, the SDK's `getSessionMessages()` 104 ms.

**Other machines.** A session runs where its files are. Spawning over ssh works but ties the session to the pipe;
the sound shape is a host on each machine.

## Reference: sign-in and policy

- No API key: a programmatic session uses the claude.ai login `claude` has. `--bare` is the mode that would need a
  key; don't use it.
- Same subscription limits as terminal use. A separate Agent SDK credit announced for 2026-06-15 was
  [paused](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-plan).
- **Terms, an open point.** The [legal page](https://code.claude.com/docs/en/legal-and-compliance) says developers
  building on the Agent SDK "should use API key authentication", and also that this does not prevent "an end user
  from signing in to the unmodified Claude Code binary with their own Claude subscription". This tool offers no
  login and handles no credential. That reads as inside the carve-out, but no page says so for a published tool.
- From the docs, for organization accounts: server-managed settings apply to SDK sessions too, and ones that
  would ask for approval in a terminal apply without asking. API keys don't work with Remote Control.
