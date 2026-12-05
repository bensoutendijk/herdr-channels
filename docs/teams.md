# Teams

A piece of work can run as a small team of full sessions that talk to each other, instead of one task alone. This is
the design of the first version, written down so later work has a base.

## Why

Better results, in the sense of Claude Code's [agent teams](https://code.claude.com/docs/en/agent-teams): teammates
with different jobs or theories check and challenge each other, so what ships is right more often.

Claude Code's own agent teams can't run in a channel's sessions. They need an interactive session, and a channel's
chats and tasks run on the session host through the programmatic interface, where a named teammate becomes an ordinary
subagent. So the team parts are built here, on Claude Code's
[cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging) (`SendMessage`, `ListAgents`),
which works between host-run sessions on one computer with nothing to set
([native-messaging-spike.md](native-messaging-spike.md)).

## What a team is

| Part | How |
| --- | --- |
| Members | A lead and up to three teammates (four in all). Each is an ordinary hosted task: a full session with its own context, transcript and view. |
| Roles | The lead leads. A role that builds (`builder`) edits files. Any other role (`reviewer`, `tester`, …) checks: it reads and runs. `--member docs=build` makes a role of another name a builder. |
| Models | Lead and checkers on Fable, builders on Opus (`TEAM.models` in `bin/teams.mjs`). |
| Record | `teams: [{ id, name, slug, repo, folder, branch, members, work, next, created_at, resolved_at }]` on the channel in the store. Each member's task carries `team: { id, role, kind }`. |
| Names | A member's session is called `<slug> <role>` (`cart-badge builder`). Cross-session messages are addressed by that name, so it never changes: a member can't be renamed. No two open teams on a computer share a slug. |
| Code | One worktree and one branch for the team: `<projects>/.teams/<project>-<slug>` on `team/<slug>`, made at start from `origin/HEAD` (else `HEAD`). The lead gives each builder its own files; checkers can't edit (their settings deny Edit, Write and NotebookEdit). A project that isn't a git repository is shared as it is. |
| Computer | A team lives on one computer. `--machine` starts the whole team on another one; the channel's chat can be anywhere and reaches the lead through channels' ordinary delivery. |

The team's folder is not under the project's `.claude/worktrees`: the session host takes a folder there for a
session's own isolation worktree and resumes it from the checkout above, which would be the wrong place for a session
that started in it.

## Who decides, who reports

- **The channel's chat decides** when work becomes a team and which roles are on it, and says so in one line. "Use a
  team" and "no team" from the user settle it. The chat's prompt carries one short line; `channels team help` has
  the rest, read before the first team.
- **The chat starts the team** with one command, `channels team start`. Every member gets the brief; teammates are
  told to get ready and wait for the lead.
- **Teammates talk natively**, to the lead and to each other, with `SendMessage` addressed by session name. Nothing of
  channels sits between them.
- **Only the lead reports to the chat**, so a team costs the chat about what one task does. In the listener
  (`T.gateFor`):

  | Event | What the chat gets |
  | --- | --- |
  | A teammate's turn ends, with or without a question in its words | Nothing. It reports to its lead. |
  | A teammate stops at a permission prompt | One "needs you" that names the teammate (unless the user is looking at it). |
  | A teammate's session fails and is given up | The ordinary failure notice. |
  | The lead's turn ends with a line that starts "Waiting on" | Nothing. It waits for its team. |
  | The lead's turn ends otherwise | The channel's ordinary gate, as for any task the chat asked for. |
  | The lead asks with its question tool, or stops at a permission prompt | The ordinary "needs you". |

- **When the team is done is the lead's call.** There are no rules about it: the lead decides and reports, like any
  task.

## Questions and consent

- A teammate's question goes to the lead first. A teammate has no question tool (its settings deny
  `AskUserQuestion`), so the only way to ask is a message to the lead.
- The lead answers what the brief, the code or good sense settles. Only a real decision of the user's goes further:
  the lead asks it with its own question tool, and it reaches the chat as one "needs you", like a task's.
- Every permission prompt reaches the user. A teammate can never answer another's prompt, and no teammate's word
  counts as the user's consent: Claude Code refuses that by design for messages between sessions, each member is told
  so, and a prompt is answered only through the host by the user (the web app, or `channels approve` with their words).
- Every member's settings carry `crossSessionInbound: "accept"`. A host-run session has no dialog to release a held
  message, so without it a message between sessions in different permission modes would wait and expire.

## The shared work list

As in the docs: the lead writes it, teammates claim items and mark them done, and an item that comes after others
waits for them. It is kept on the team's record and changed with `channels work`, run by the members from their own
sessions (which carry `CHANNELS_TEAM` and `CHANNELS_MEMBER`):

```
channels work                                   show it
channels work add "<item>" [--for <role>] [--after <n,n>]    the lead
channels work claim <n>                         a member takes an open item that waits on nothing
channels work done <n>                          its owner, or the lead
channels work give <n> <role> | drop <n>        the lead
```

Every change is one write of the store under its lock, so two members claiming at once can't both get the item.
Anyone else can read it (`channels work --team <team>`, `channels team show <team>`), and the web app shows it.

## In the web app

Designed first in the mock ("Teams" section of the Channels Web App Mock).

- A team is one row in the channel's task list, named for the job, with its members and how much of the work list is
  done. It needs you when any member does.
- Opening it shows the lead's conversation. The members are tabs across the top of the panel (the panel is too narrow
  for a column beside the conversation); each opens that member's full conversation, which can be read and messaged
  like any task's.
- A message from a teammate appears in place in the conversation it reached, drawn as every message from another
  session is and named by the teammate's part in the team ("Reviewer, a teammate"). What a member sent shows as a
  "Messaged …" step in its own conversation.
- The work list sits above the message box in every member's view.
- Resolving the team resolves every member.

## When a member's session isn't running

A session gets messages from other sessions only while its process runs. The host lets a process go when the team is
resolved, and restarts without reopening idle sessions when channels updates. So:

- `channels team wake` brings back every teammate that isn't running, with one message of channels' own. The lead is
  told to run it when a teammate isn't listed or can't be reached.
- A resolved team that starts a new turn comes back whole, and its teammates are woken.

## Not in this version

Teams across computers, nested teams, standing teams that outlive a job, Codex members. Teammates are not told when
another goes idle beyond what `SendMessage`'s own `notify_when_idle` gives the lead. The team's folder and branch are
left in place when the team is resolved: the work in them is the result.

## Where the code is

| File | What |
| --- | --- |
| `bin/teams.mjs` | Everything that is the team's own and touches no store or process: roles, names, what each member is told and may do, whose events reach the chat, the work list. |
| `bin/channels.mjs` | `startTeam`, `wakeTeam`, `teamWork`, the `team` and `work` commands, the listener's use of `T.gateFor`, resolving and reviving a team whole, `teams` in `list --json`. |
| `bin/hosted.mjs` | `taskSpec`: a member's prompt, settings and environment. |
| `bin/remote.mjs` | The `team-start` worker op, and the work lists of teams on other computers in `states`. |
| `web/teams.js`, `web/app.js`, `bin/web.mjs` | The row, the team view, messages between members. |
