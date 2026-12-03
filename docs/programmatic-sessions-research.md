# The web app without the terminal: research

Could `channels web` run its chats and tasks through Claude Code's programmatic interface, in place of typing
into terminals and reading transcripts? Tried for real on 2026-12-03 with Claude Code 2.1.335 and
`@anthropic-ai/claude-agent-sdk` 0.3.335 on macOS (plus one session on a Linux server over ssh), signed in to a
claude.ai Max subscription. The prototype was a throwaway kept outside this repo. Nothing in the product changed.

**Recommendation: a hybrid.** Let the web app run its own sessions through a small session host, and hand a
session over to a terminal and back when Herdr is wanted: the page then gets real events and requests instead of
typing and guessing, but a terminal can't watch a session the host holds.

- **Biggest gain:** what the session is doing and asking arrives as structured events and requests: streaming
  text, running or idle, background work, questions, approvals, auto-mode blocks.
- **Biggest loss:** the session lives inside the program that started it. No terminal can watch it at the same
  time, and a server that restarts can't pick a running one back up.

## Which interface

The **Claude Agent SDK** (`query()` with streaming input). Underneath it is
`claude -p --input-format stream-json --output-format stream-json` plus a control protocol over the same pipe,
which the `/` menu already speaks by hand (`bin/slash.mjs`). The SDK is the documented way to use it. It ships
its own 400 MB copy of Claude Code, but takes the installed one (`pathToClaudeCodeExecutable`), which is what
was tested. This repo has no npm dependencies today, so adopting it is the first.

Three things a session needs here are **not** in the documented surface: Remote Control
(`enableRemoteControl`), channel events (`enableChannel`) and the Artifact tool (`CLAUDE_CODE_ARTIFACT=1`).
All three work, and any release can change them.

## A long-lived conversation

| Tried | Result |
| --- | --- |
| Streaming text and tool steps | Works: partial text deltas, then each tool call and its result |
| A message sent mid-turn (steer) | Works: taken into the running turn, which ended as the new message asked |
| Interrupt | Works: `interrupt()`; the tool is rejected and the turn ends |
| Resume later | Works: same session id, same transcript; ready in about 0.25 s |
| Switch model | Works: `setModel()`, mid-session |
| Compact | Works: send `/compact`; a `compact_boundary` event with the token counts |
| State | `session_state_changed` (with `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1`), `task_started`, `task_notification`, `background_tasks_changed` |
| Context and usage | `getContextUsage()`, and an experimental usage call |

## Approvals and questions

Everything arrives at one callback (`canUseTool`), with no hook and no screen:

- **Permission prompts**, with why and suggested "don't ask again" rules. Declining with words works: the words
  reached the session and it did what they said.
- **The question tool**: the questions and options; answers go back with the call, typed words and multi-select
  included.
- **Plan mode**: `ExitPlanMode` arrives as a request. `setPermissionMode()` switches mode live.
- **Auto mode**: works. Ordinary commands ran without asking; a block (forced with a rule of our own) arrived as
  a `permission_denied` event with the reason, not as a request.

A request waits while the program holds it (tried for seconds, not hours). If the program dies while one is open, it fails ("Stream
closed") and the session reports it couldn't do the thing. In a terminal today the prompt stays up.

## What carries over from a normal session

| Thing | Result |
| --- | --- |
| `CLAUDE.md`, auto memory | Loaded; same memory folder |
| Skills, custom commands (user, project, synced) | Listed and run |
| Plugins | An enabled plugin loaded and its MCP server connected |
| Hooks (`SessionStart`, `PreToolUse`, `Stop`) | Ran |
| MCP servers | User, project and claude.ai connectors connected with the stored sign-ins. A project's `.mcp.json` server connected without the approval a terminal asks for |
| MCP sign-in | A server needing sign-in gave back an authorisation URL (`mcpAuthenticate`, not completed); turning a server off and on and reconnecting work |
| Subagents | Work, with their messages and progress as events |
| Background commands | Work. The session wakes itself when one ends; `stopTask()` stops one |
| Workflows | Work |
| Output styles | Work (`settings.outputStyle`, `/output-style`) |
| Artifact tool | **Missing by default.** `CLAUDE_CODE_ARTIFACT=1` brought it back (listing worked; publishing wasn't tried) |
| Workspace trust | Not asked: a programmatic session runs in any folder |
| Plugin mods that draw in the terminal | Not tested; there is no screen to draw on |

**Slash commands.** The list comes from the session itself. Sent as a message:

- **Run:** skills and custom commands, `/compact`, `/clear` (a new session id), `/context`, `/cost`, `/usage`,
  `/model <name>`, `/effort <level>`, `/output-style <name>`, `/rename <name>`.
- **"Isn't available in this environment":** `/status`, `/help`, `/resume`, `/permissions`, `/memory`, `/hooks`,
  `/plugin`, `/add-dir`. `/mcp` prints only a count.
- **Instead of a screen** the page would draw its own from calls: MCP status, toggle, reconnect and sign-in;
  models; agents; context; usage; past sessions and their messages; rewind and fork. There is no call for the
  `/memory`, `/hooks`, `/plugin` or `/permissions` screens.

So the programmatic route does not by itself give the page the terminal's screens. It gives data for some of
them, and the `/` menu added in 2.24.0 already gets MCP and usage the same way.

## Channel events

- **The development channel does not work.** With `--dangerously-load-development-channels` the server
  connected and pushed, and the events were silently dropped: there is no screen to accept the warning on.
  `--channels` alone registered nothing either (the docs describe channels with a one-shot `-p`; a long-lived
  streaming session is what was tried).
- **An approved plugin works**, but only after `enableChannel(<server>)`. A real event started a turn while the
  session was idle, and one pushed mid-turn was taken in, both as `<channel source="plugin:…">`, as today.
- Mid-turn, Claude Code frames a channel event as "This is NOT from your user", in terminal sessions too. In one
  run the session declined an instruction that arrived that way.
- **The host doesn't need channels.** It owns the session, so it can send the same line as an ordinary message,
  which mid-turn is the person's own words and was followed. For things that are not the person's words (task
  notices), a message marked `origin: {kind: 'channel'}` read to the model as relayed from outside.

For a session the host runs, then, nothing needs approving by an admin and nothing needs a startup click.
A terminal session that must reach a host-run one would go through the host (which can read the same inbox the
feed does; not built).

## Remote Control

Works, through the undocumented `enableRemoteControl(true, name)`: it returned a claude.ai/code link and
reported `connected`, and a message sent through claude.ai reached the session and ran a turn. That message was
sent with `claude -p … --cloud <id>`, which the receiving session treats as coming from another session; the CLI
says the Claude apps send as the user. **Not checked:** how the session looks in the apps, a message typed
there, and answering an approval from there. Check these by hand before relying on it.

## Moving between front ends

| From → to | Result |
| --- | --- |
| Background terminal job, stopped → programmatic | Same id, same transcript, remembers |
| Programmatic, closed → `claude --bg --resume` | Same id, same transcript, remembers |
| Programmatic while a background job holds the session | Refused, with a clear message |
| `claude --bg --resume` while a program holds it | Starts a **copy** under a new id |
| A second program while one holds it | **Allowed**, same id: two writers on one transcript |

So existing chats keep working during a changeover, one owner at a time. The host must be the only program that
opens a session, and must stop it before a terminal takes it. Opening a plain `claude --resume` in a visible
terminal wasn't tried.

## Cost, restarts and loading

- **Start:** ready in 0.15–0.25 s, first reply of a one-word turn about 1.1 s.
- **Memory, idle:** 110–160 MB per `claude` process, 125–175 MB with its MCP servers. A fresh background job
  measured the same way was 140 MB (155 with its children) plus a 46 MB terminal host. Much the same.
  Since resuming is quick, a host can close idle sessions.
- **Tokens:** the same as any session on the subscription.
- **Server killed mid-turn** (`SIGTERM` or `SIGKILL`): the `claude` process finished the turn, wrote the
  transcript and exited. Nothing can reattach to it, so a restarted server sees it only through the file, and
  must not open the session until it has exited. A background command kept the process alive until it ended.
- **The server's whole process group killed** (as a service manager does): the session and its commands die at
  once.
- **Loading is not a gain.** On a 66 MB transcript the product's own parser took 120 ms and the SDK's
  `getSessionMessages()` 104 ms: both read the file. History still comes from the transcript; only what happens
  from now on arrives as events.

The restart results decide the shape: sessions must live in a **separate, rarely restarted host process**, not
in `channels web`, which restarts itself on every release. Restarting the host still ends what it holds, so an
update has to wait for idle sessions, as chats do today.

## Tasks on other machines

A session runs where its files are. The SDK can spawn its `claude` over ssh (tried: ready in 1.7 s on a server
on the same network, tools ran there), but the session then hangs off the ssh pipe, and a sleeping laptop ends
it. The sound shape is a host on each machine that runs sessions, reached the way the store already reaches
machines: new verbs for send, answer and an event stream. Until then a far task stays as it is today. One
computer on its own, such as a work laptop, needs only the local host.

## Sign-in and policy

**Technically:** no API key. A programmatic session used the claude.ai login `claude` already has (it reported
no key source and the account's subscription). `--bare` is the one mode that would need a key; don't use it.

**Billing:** the same subscription limits as terminal use. A separate Agent SDK credit announced for 2026-06-15
was [paused](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-plan); a
monthly API credit added on 2026-10-07 applies only to runs with an API key.

**Terms: an open point.** Anthropic's
[legal page](https://code.claude.com/docs/en/legal-and-compliance) says developers building products or services,
"including those using the Agent SDK, should use API key authentication", and may not offer claude.ai login or
route requests through plan credentials on users' behalf; the same section says this does not prevent "an end user
from signing in to the unmodified Claude Code binary with their own Claude subscription". The
[SDK overview](https://code.claude.com/docs/en/agent-sdk/overview) says third parties may not offer claude.ai
login or rate limits "unless previously approved". This tool offers no login and handles no credential: each
person runs it with their own installed, unmodified `claude`. That reads as inside the carve-out, but no page
says so for a published open-source tool. Ask Anthropic before building on it if that matters, above all for an
organization account.

**Organization accounts** (from the docs; nothing here was run on one):

- Server-managed settings apply to SDK sessions too. Ones that would ask for approval in a terminal apply
  without asking.
- No documented setting turns the SDK or `claude -p` off.
- Channels need the organization to enable them and approve the plugin. The host doesn't need either, because it
  sends messages itself.
- Remote Control needs the organization to allow it, as today, and is not documented for SDK sessions.
- Artifacts can be turned off by the organization, as today.
- API keys don't work with Remote Control, so moving to a key to settle the terms point would lose it.

## Today's design against it

| | Today | Programmatic |
| --- | --- | --- |
| Send | Typed into a terminal, or a channel event | A call; steer and interrupt are real |
| State | Read from the transcript and process records | Told as events |
| Questions, approvals | A hook, tasks and chats | One callback, every session |
| Text as it is written | No | Yes |
| Watch in Herdr while using the page | Yes | **No** (hand over, or copy) |
| Survives the web server restarting | Yes | Only with a separate host |
| Survives its own host restarting | The background daemon adopts jobs | **No** |
| Needs an approved plugin or a startup click | For tasks, yes | No |
| Relies on undocumented behaviour | Transcript shapes, typing, the hook | Transcript shapes, three SDK extras |
| History loading | Parse the file | The same |

## Size of the work

A rough guess, for one computer, in lines of product code before tests (tests about as much again):

1. **The session host** (own process: start, resume, queue, events, requests, one owner per session, close when
   idle, wait out a restart): about 800.
2. **Channel chats in the web app on the host** (events to items; the transcript parser stays for history):
   about 500. This is the first thing a person would see, and the point to stop and judge it.
3. **Hand-over** with the Herdr layout and `claude --resume`: about 250.
4. **Tasks** started on the host: notices and sends delivered by it, Remote Control, worktrees: about 600.
5. **Other machines**: a host on each and new store verbs, partly outside this repo: not sized.

About 2,000–2,500 lines for steps 1–4, in four or five pull requests. The typing code (`bin/slash.mjs`) and the
prompt hook stay as long as terminal sessions do.

Before step 1, check by hand: Remote Control from the phone (above), whether the terms point matters to you,
and on an organization account the points under Sign-in and policy.
