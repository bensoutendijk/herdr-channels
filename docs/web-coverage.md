# What the web app does of Claude Code's terminal

The web app (`channels web`) should cover nearly everything the Claude Code terminal can do. This is the list it is
checked against. **A change to the web app, or a Claude Code release that adds or changes a terminal feature, checks
its work against this list and updates it** (CLAUDE.md).

Last checked 2026-12-03 against Claude Code 2.1.335, in a sandbox with a throwaway chat and task, the chat and the task run by the session host. "Not tried" marks
what couldn't be set up there; things that are the page's own (paste, copy, dictation, keys) were not repeated in both.

- **works**: does what the terminal does, in a page's way.
- **partly**: does some of it; the line says what is missing.
- **missing**: not there. Typed, it is answered with a line; otherwise there is just nothing to click.
- **silent**: something happens, or should, and the page does or says nothing about it. The worst kind.
- **n/a**: has no meaning in a web page, or is left out on purpose; the line says why.

"Chat" and "task" are ones the [session host](programmatic-sessions-research.md) runs, with no terminal. A task the
host doesn't run (Codex, or a computer where the host can't run) lacks what the host adds. "Design limit" below is from
before the terminal parts were removed.

152 rows. In a chat: 83 work, 34 partly, 23 missing, 0 silent, 12 n/a. In a task: 82 work, 35 partly, 23 missing, 0 silent, 12 n/a.

| What | Chat | Task | In the web app |
| --- | --- | --- | --- |
| **Open gaps, most painful first** | | | |
| Dialogs at a session's start: folder trust, .mcp.json or CLAUDE.md import approval | partly | partly | A session the host runs shows no dialogs: a task starts only in a folder you have already trusted in Claude Code (else it says so), and a folder's .mcp.json servers connect without their own approval (CLAUDE.md import approval not tried). A session still in a terminal: answer them once there; the page may say nothing (not tried). |
| Dialogs only the terminal draws: MCP server asking for input, MCP sign-in, settings screens | partly | partly | A session the host runs has no terminal screens to get stuck on; an MCP server asking for input gets its form, or its link (not tried with a real server). A session still in a terminal: the page says it is waiting there and it can’t be answered from the page. |
| @ completion of files, folders and agents | works | works | Typing @ lists the files and folders of the session’s folder, and its agents; ↑ ↓ and Enter or Tab pick. Nothing outside the folder is listed, in a task on another computer too (one on an older channels there says so). Tried in a chat. In a task, here and on another computer: by test, not in a browser. |
| Context left, and how close to a usage limit | works | works | A percentage and a usage ring by the message box, each opening to its breakdown, and a line above the box when either is nearly gone (not tried live). Also for a task on another computer (not tried live). The page asks for the figure itself when the session’s host hasn’t said it. |
| Thinking | works | works | Shown as it happens, folded on the line under the turn, and kept as a “Thought” step of the work, on a session the host runs (tried in a chat; a task not tried; a task on another computer: as it happens too, by test, not in a browser). |
| Retrying an API request, a stalled reply | partly | partly | A line says it is retrying (not tried). |
| "Yes, and don't ask again" on a permission prompt | works | works | "Always allow", for this session only, with the rule it adds. Also on a task on another computer. Not on a session in a terminal (not tried live). |
| A queued message | works | works | ⌘Enter (Ctrl+Enter) holds it for the end of the turn, in a bar above the box with Send now, Edit and Remove. On a session a session host runs, a task’s on another computer too. Tried in a chat. In a task, here and on another computer: by test, not in a browser. Holding one while a permission or a question is up leaves that one waiting. |
| Seeing all changes (/diff) | works | works | A Changes view: the folder’s diff and the conversation’s edits (not tried). Also for a task on another computer (not tried live). |
| Syntax highlighting in code | works | works | Colours in code blocks, step commands, the file view and diffs, by the file’s language; four spaces in is a code block too. Tried in a chat; not tried in a task. |
| Mode indicator (auto, plan, accept edits) | works | works | Shown by the message box and switchable there (not tried live). Also for a task on another computer (not tried live). |
| **Writing and sending** | | | |
| Send a message | works | works | Enter sends. |
| A message sent while it is working | works | works | It reads it mid-turn, as yours. Until it has, it is marked unread, with Send now (stops what runs) and Take back (tried in a chat). In a task, here and on another computer: by test, not in a browser. |
| Multi-line message | works | works | Shift+Enter. \+Enter and Ctrl+J are terminal habits and not needed. |
| ! shell command: its output as it is printed | works | works | Seen line by line from the first byte, for as long as it runs: stdout and stderr, a question without a new line, a progress bar redrawn in place, colour codes dropped. The session gets the command, what it printed and a failing exit code when it ends. Tried: a line then 30 s of waiting, in a chat and a task. A task on another computer shows it as a command too, and needs a store with `task-shell-live`; without it the page says the output shows when the command ends. |
| ! command: stop it | works | works | Stop on its card interrupts it, and kills it if it carries on. The session is told it was stopped. Tried in a chat. |
| ! command: long output | works | works | The card follows the end and stays put once scrolled; the last 2,000 lines are kept on screen, and the session gets the start and the end (30,000 characters). Tried in a chat with 4,000 lines. |
| ! command that asks for input (yes/no, a password, an arrow-key list) | works | works | A line under the output takes the answer; a hidden one is neither shown nor given to the session; a list that reads single keys gets ↑ ↓ Space ⏎ buttons. Tried: all three in a chat, a yes/no in a task. Where no pseudo-terminal can be had (no python3) the card says it can't be given input. |
| ! command that takes over the screen (vim, top) | missing | missing | The card says the page can't draw it, and to stop it and use a terminal. Tried with vim in a chat. |
| ! commands sharing a shell: cd, variables, your shell's aliases | missing | missing | Each runs on its own in the session's folder, without your shell's profile. A bare cd says it doesn't carry over. |
| @ file mention | works | works | The file is attached. |
| # to save a memory | n/a | n/a | Gone from Claude Code itself: sent as a plain message there too. |
| ? for the shortcut list | partly | partly | ⌘/ lists the page's keys; a typed ? is sent as a message, as a pasted one is in the terminal. |
| Paste or drop an image | works | works | Attached and shown as a picture. |
| Attach any file | works | works | Pick, paste or drop, up to 12 a message (more are said to be left out). A click on one waiting or sent looks at it: pictures large, a PDF in the browser’s viewer, markdown, tables and text in a preview with a download. |
| Paste a very long text | works | works | Becomes an attached file. |
| Dictation | missing | missing | Off, and the page says why (⌘/, under Talk): it is done by Claude Code’s own dictation (the `dictate` request of a headless Claude Code on the page’s server: the service and sign-in of /voice), which Claude Code 2.1.337 answers only for its VS Code extension. No microphone button, and Space types a space. Each new Claude Code version is asked by itself, and the button, hold Space and the microphone picker come back the day it answers. Tried in a browser against the real 2.1.337 (off) and, with a fake microphone, against a stand-in that answers as Claude Code describes (words appear as spoken, typed words kept, Esc throws away). Never tried against the real service. The browser’s own speech recognition is no longer used. |
| Recall sent messages (↑ ↓) | works | works | Walks back and forward through what you sent here. |
| Search past prompts (Ctrl+R) | missing | missing | No history search. |
| Stop the turn (Esc) | works | works | Esc or the Stop button. Also for a task on another computer (not tried live). |
| Clear the box (Esc Esc), undo typing, line editing keys | works | works | The browser's own editing keys. |
| Draft kept while you look elsewhere (Ctrl+S stash) | partly | partly | No stash; a message being written is not set aside for another. |
| Edit the message in an outside editor (Ctrl+G) | n/a | n/a | A page has its own text box. |
| Prompt suggestions (grey next prompt) | works | works | When Claude Code offers one after a turn, it is the box’s grey text; Tab or → writes it in. On a session a session host runs, a task’s on another computer too. Tried in a chat. In a task, here and on another computer: by test, not in a browser. |
| Spell check | works | works | The browser's. |
| Emoji shortcodes (:tada:) | missing | missing | Sent as typed; the system's emoji picker works. |
| Vim editing mode | n/a | n/a | A browser text box; /vim is answered as terminal only. |
| Send a queued message now (Ctrl+Enter) | works | works | Send now on it, or ⌘Enter with the box empty: the turn is stopped and it goes. On a session a session host runs, a task’s on another computer too. Tried in a chat. In a task, here and on another computer: by test, not in a browser. |
| Move a command to the background (Ctrl+B) | works | works | Run in background on a command or helper under way; the turn goes on. On a session a session host runs, a task’s on another computer too. Tried both in a chat. In a task, here and on another computer: by test, not in a browser. |
| The ultracode keyword | partly | partly | Works as words; not highlighted. |
| /server:prompt commands from MCP servers | partly | partly | Run in a chat if listed; not tried with a server that has prompts. |
| **What you see while it works** | | | |
| Replies in markdown: lists, tables, code, links | works | works | Also headings, quotes, rules, checklists, strikethrough, footnotes, pictures of the session’s own (one from the web is a link), file paths as links, syntax colours. Copy button on replies and code. |
| A reply appearing as it is written | works | works | The reply grows as it is written. Also for a task on another computer while a page shows it, once that computer is on a channels that can say (by test, not in a browser). |
| Reading back through a long conversation | works | works | Opens at its end; older messages load as you scroll up. |
| Tool calls, folded | works | works | One line, opens to commands, output and edits. |
| Pictures a tool made or read (screenshots, charts) | works | works | Thumbnails under the work, which open large. A subagent's pictures are not shown. |
| Notification when it needs you or finishes | partly | partly | A browser notification while the page is open but not in front (permission asked at your first message). With the page closed, Web Push once turned on in Channel settings (row 34); only the test message was tried with a real push service. |
| Working indicator | works | works | Each call under way and how long for, else Thinking, Writing, Working or Compacting with the turn’s time and tokens; “Needs your input” while it waits on you (the last not tried). Another computer’s task: the same while a page shows it (by test, not in a browser); Working and the calls only while that computer is on an older channels. |
| To-do list | works | works | Drawn as it changes. The host turns Claude Code’s to-do tools on, which it leaves off in a session with no terminal; takes effect once the session host restarts. Tried in a chat; not tried in a task. |
| Subagents | works | works | In the strip, each marked Helper, with what it is on, its steps and how long it has run; opens to its work. Also for a task on another computer. The model named is the one that wrote its replies. |
| Background commands | works | works | In the strip until they end. |
| Stop one background command, helper or workflow | works | works | A stop button on its line in the strip (tried on a command in a chat; helpers and workflows not tried). Also for a task on another computer; a host from before an update says so. |
| Claude’s own commands: output while one runs | works | works | Under the working line as it is printed, and in the strip for one left running. A task on another computer once its store has `task-output`. |
| Workflows | partly | partly | Progress shown; no pause, stop or save (/workflows). |
| A message from another session (`SendMessage`) | works | works | Shown where it arrived as that session's, by its name, in a dashed box marked "another session · not your words"; what a task's own chat sent it the other way (`channels send`) looks the same, and your answer the chat passed on shows as yours, "passed on by the chat". The sending side shows a "Messaged …" step. Every chat and task takes such messages, so none is held for an approval nobody could give. Tried in a chat and a task, both ways, idle and behind a permission prompt (which it does not answer). An idle notice (`notify_when_idle`) is not drawn. |
| Agent teams | partly | partly | Not tried; teammates have no view of their own. |
| Scheduled wake-ups and /loop | partly | partly | Their turns show; nothing lists what is scheduled. |
| Pull request links and branch | works | works | Shown for the conversation. |
| Artifacts | works | works | Opened in the app. |
| Files the session sends you (SendUserFile) | works | partly | Pictures and file cards where they were sent, each to open or download, and listed with the pages under a button at the top. Tried in a chat. In a task, here and on another computer: by test, not in a browser. About 3 MB compressed at most from another computer, and the page says so (not tried in a browser). A reply that names a sent file opens it. |
| Interrupted marker | works | works | "You stopped this". |
| Session recap after time away | works | works | Claude Code's recap line shows in the conversation (tried from a test record). |
| Compaction | works | works | A marker where the conversation was summarized. |
| Output style and hook messages | partly | partly | Style applies; messages a hook prints are not drawn (not tried). |
| Custom status line | missing | missing | The terminal's own; not drawn. |
| Notices in the footer (update ready, MCP failed, context low) | missing | missing | None are shown; the app updates itself. |
| Terminal title, progress bar and bell | partly | partly | The tab title counts what needs you. |
| Search the transcript (Ctrl+O view) | partly | partly | ⌘F over the whole conversation, folded work opened where it holds the words; no verbose view. Tried in a chat; not tried in a task. On a narrow window with the tasks panel over the chat, the browser’s own find is left to work. |
| Copy text and open links | works | works | The browser's. |
| Task list view (Ctrl+T) | works | works | The tasks panel (⌘.). |
| "You should know" notes and survey cards | missing | missing | Not drawn. |
| **Prompts and dialogs it asks you** | | | |
| Permission prompt | works | works | Allow once, Always allow or Deny with a note; the command or change whole; ⌘↵ allows. Typed words say what to do instead. Words typed or a note reach the session as Claude Code’s own prompt would say them; also words typed under a task’s prompt (not tried in a task). |
| A subagent's permission prompt | works | works | Comes up the same way (tried in a chat). |
| A question (AskUserQuestion) | works | works | Options with their previews and number keys, one or several choices, several questions with Back, your own words, Skip. Also for a task on another computer (not tried live). |
| Plan approval | works | works | The plan whole; start it as the session was, accepting edits, or asking before edits; or keep planning with a note. Also for a task on another computer (not tried live). The plan file the session writes for itself is not counted as an edit. |
| Auto mode blocking something | partly | partly | The session says so in its reply; no "Recently blocked" list or retry. |
| Sandbox network and workflow launch prompts | partly | partly | Not tried; they would show as a plain permission prompt if the hook gets them. |
| Model change, usage credits, stale-resume and autocompact questions | partly | partly | Same as the first row: said, not answerable. Not tried. |
| **Errors and session trouble** | | | |
| API error ending a turn (overloaded, rate or usage limit, sign-in expired) | works | works | An error block with what to do and your message put back. Overloaded tried against a mock API; the others share the record. |
| Waiting for a usage limit to reset | works | works | "Continue when the limit resets" on the error; the server sends "Continue where you left off." then, with no page open, unless you write first (tried in a chat with a made-up limit; not with a real one, nor in a task). |
| Signing in again | missing | missing | /login is a terminal step; the page says so. |
| Context full, attachment too large, model unavailable, safety refusal | partly | partly | Shown if written as an error or a reply; not tried. |
| Session ended or crashed | works | works | A chat or task comes back by itself, also after a restart of the computer, and finishes the turn it was in. |
| **Slash commands: work** | | | |
| `/ menu` | works | works | The session's own commands and skills, with filtering. Also for a task on another computer (not tried live). |
| `skills (/code-review, /deep-research, /loop …)` | works | works | Run in both. |
| Built-in commands in a task (/context, /compact, /model …) | works | works | They run as typed, in a task on another computer too (not tried live). |
| `/compact` | works | works | Marker in the conversation. |
| `/context` | works | works | Table in the conversation (tried in a chat). |
| `/recap` | works | works | Recap in the conversation. |
| `/model <name>` | works | works | Also a picker by the message box. Also for a task on another computer (not tried live). Tried in a chat; typed, the picker’s button follows at once. |
| `/effort <level>` | works | works | Says what it set. |
| `/fast on\|off` | works | works | Says what it set (off tried). |
| `/config key=value` | works | works | Says what it set. |
| `/autocompact <size>` | works | works | Says what it set. |
| `/advisor <model\|off>` | works | works | Says what it set. |
| `/output-style` | works | works | Lists the styles. |
| `/list-agents` | works | works | Lists the sessions. |
| `/reload-plugins` | works | works | Reports what loaded. |
| `/reload-skills` | works | works | Reports what loaded. |
| `/goal <words\|clear>` | works | works | Sets or clears it. |
| `/usage` | works | works | A view of its own: the plan’s limits, then this session’s cost, time, lines, cache hit and tokens by model, with Copy report. Tried in a chat. In a task, here and on another computer: by test, not in a browser. |
| `/mcp` | partly | partly | A view, from the menu or typed: servers and their state; no sign-in (reconnect and turn off not tried in a session the host runs). |
| **Slash commands: listed, not run in this check** | | | |
| `/init` | partly | partly | In the menu and typed into the chat; its output was not tried. |
| `/import` | partly | partly | In the menu and typed into the chat; its output was not tried. |
| `/insights` | partly | partly | In the menu and typed into the chat; its output was not tried. |
| `/security-review` | partly | partly | In the menu and typed into the chat; its output was not tried. |
| `/team-onboarding` | partly | partly | In the menu and typed into the chat; its output was not tried. |
| `/auto-mode-setup` | partly | partly | In the menu and typed into the chat; its output was not tried. |
| `/design-consent` | partly | partly | In the menu and typed into the chat; its output was not tried. Grants account access, so left alone. |
| `/design-revoke` | partly | partly | In the menu and typed into the chat; its output was not tried. Same. |
| **Slash commands: terminal only** | | | |
| `/model, /effort, /config, /goal typed bare` | partly | partly | /model and /effort (and /mode) open their menus by the box; /config and /goal say what to type after them. |
| `/help` | works | works | A view of what the message box takes and this session’s skills and commands, each a click from the box (tried in a chat). |
| `/status` | works | works | Session (version, model and effort, permissions, started, session ID with copy), environment (folder, MCP servers) and account, with Copy session info. A task on another computer is said to run there. Tried in a chat. In a task, here and on another computer: by test, not in a browser. |
| `/cost, /stats` | works | works | Open the /usage view, which has the session’s cost and token breakdown. Tried in a chat; not tried in a task. |
| `/permissions, /allowed-tools` | works | works | A view of the rules by the settings file they are in; add and remove them. A running session follows a new rule (tried in a chat). A task on another computer shows and changes the files there (not tried live); another store’s command can’t. |
| `/memory` | works | works | Reads and edits the CLAUDE.md files and what is remembered for the folder. On this computer’s own store only. |
| `/hooks` | partly | partly | Lists the settings files’ hooks, read only. A plugin’s own hooks aren’t listed. |
| `/skills` | partly | partly | Lists your own and your plugins’ skills, each a click from the box; no turning on or off (tried in a chat). |
| `/plugin` | partly | partly | Installed plugins, on or off, and installing one from the marketplaces already added (search, then Install; tried in a chat), for sessions that start afterwards. One that installs by running a command of its own is left to the terminal. No adding a marketplace, removing or configuring. |
| `/diff` | works | works | Opens the Changes view (not tried). |
| `/export` | works | works | Saves the whole conversation as a Markdown file (tried in a chat). |
| `/copy` | works | works | Copies the latest reply, /copy 2 the one before (tried in a chat). |
| `/rename` | works | works | Renames the channel or the task: with a name at once, bare in its dialog (the chat’s dialog tried; not in a task). |
| `/add-dir` | partly | partly | Adds the folder to the settings, in the permissions view. Whether a running session takes it at once was not tried. |
| `/plan` | works | works | In the menu. Switches to plan mode, then sends any words after it (bare tried in a chat). |
| `/tasks, /bashes` | partly | partly | A view of the conversation’s background work, running and ended, with Stop on the running ones; no output there (tried with a command running in a chat). |
| `/workflows` | missing | missing | Typed, it says it only works in a terminal. |
| `/btw` | works | works | A side chat (⌘; or /btw): answered beside the turn, without tools, and nothing is added to the conversation. On a session the host runs; an older host says to restart it. Tried in a chat. In a task, here and on another computer: by test, not in a browser. |
| `/agents` | missing | missing | Claude Code says it was removed. |
| `/subtask` | missing | missing | Typed, it says it only works in a terminal. |
| `/theme` | works | works | Opens System, Light and Dark; /theme light (or dark, system) sets it at once. Kept in this browser. Also at the foot of the sidebar, or behind its gear when the sidebar is narrow (tried in a chat). |
| `/color` | missing | missing | Typed, it says it only works in a terminal. |
| `/statusline` | missing | missing | Typed, it says it only works in a terminal. |
| `/sandbox` | missing | missing | Typed, it says it only works in a terminal. |
| `/release-notes` | missing | missing | Typed, it says it only works in a terminal. |
| `/feedback, /bug` | missing | missing | Typed, it says it only works in a terminal. |
| `/remote-control` | missing | missing | A chat or task the host runs doesn’t show in the Claude apps. |
| `/artifacts` | missing | missing | The Pages view lists them. |
| `/privacy-settings` | missing | missing | Typed, it says it only works in a terminal. |
| `/rate-limit-options` | missing | missing | Typed, it says it only works in a terminal. |
| `/doctor, /debug, /fork and the rest of the documented list` | missing | missing | Answered as terminal only, or run as a skill where one exists. |
| `Unknown command` | missing | missing | Answered, not sent. |
| **Slash commands: never sent, on purpose** | | | |
| `/clear, /reset, /new` | n/a | n/a | A channel is one long conversation; start a task for something separate. |
| `/resume, /continue, /branch, /rewind, /checkpoint, /undo, /teleport` | n/a | n/a | Would switch the conversation under the app. |
| `/exit, /quit, /stop, /restart, bare exit or quit` | n/a | n/a | Would end the session. |
| `/login, /logout` | n/a | n/a | Signing in is a terminal step. |
| `/background, /bg, /desktop, /app, /cd, /tui` | n/a | n/a | Would move the session. |
| `/vim, /terminal-setup, /keybindings, /ide, /chrome, /voice, /mobile, /powerup, /passes` | n/a | n/a | About the terminal, an editor or a device, not the conversation. |
| **Keys and terminal habits with no place in a page** | | | |
| Shift+Tab to change permission mode | n/a | n/a | The mode button by the message box does it. |
| Esc Esc to rewind | n/a | n/a | Rewinding a channel conversation is refused, as above. |
| Ctrl+C, Ctrl+D, Ctrl+Z, Ctrl+L | n/a | n/a | Quit, suspend and redraw a terminal. |
| Option+P, Option+T, Option+O | partly | partly | The model and effort menu; thinking and fast mode by command only. |
| Mouse, scrolling, jump to bottom | works | works | The browser's, and a button. |

## Behaviours measured against the Claude app

The list above asks whether a feature is there. This one asks how it behaves, against the Claude app's own screen for
Claude Code, which is a finished graphical front end for the same sessions: every behaviour it has is one this app
should match or better. Rows are ordered by how much they hurt daily use: what silently does nothing, or hides what
the person needs at that moment, comes first.

Measured 2026-12-04: the Claude app at claude.ai/code driving a Remote Control session (Claude Code 2.1.336) on a Mac,
beside the web app in a sandbox with a throwaway chat and task on the session host. Not looked at there: API errors
and limit walls, attaching files, artifacts, voice, the desktop app's own window. `!` commands showing their output as
they run is pull request 140, so it has no row.

**open**: not done. **partly**: some of it. **closed**: matches or betters it. 67 rows: 0 open, 3 partly, 64 closed.

| # | What | The Claude app | The web app | State |
| --- | --- | --- | --- | --- |
| 1 | A command Claude is running | Its output as it arrives ("View live output"). | Its output right under the working line as it arrives, without a click, in a chat and a task here. A task on another computer once its store has `task-output`. | closed |
| 2 | Long output of a command | Scrolls, with the end in view. | Keeps the start and more of the end, up to 40,000 characters, scrolled to the end while it runs. | closed |
| 3 | A step under way | "Running a command · 28s". | "Running … 28s". | closed |
| 4 | The turn under way | Elapsed time, tokens, "Thinking", "Needs your input". | The same, each turn timed from its own message, on a session this computer’s host runs (tried in a chat; "Needs your input" not tried). | closed |
| 5 | Stopping one background command, helper or workflow | A stop button on each. | A stop button on each, on a session this computer’s host runs (tried on a command in a chat; helpers and workflows not tried). | closed |
| 6 | How full the context is | A percentage, and what fills it. | A percentage by the message box after each turn, opening to what fills it, with Compact (not tried live). | closed |
| 7 | How close to a usage limit | A ring by the message box; the weekly share and when it resets. A warning near it. | A ring by the message box opening to each limit and when it resets; a line above the box from 80% or when the session says so (not tried live). | closed |
| 8 | An edit waiting for permission | The diff, highlighted, before you allow it. | The command whole, or the file with the lines taken out and put in, before you allow it, in a chat and a task here. No syntax colours. | closed |
| 9 | A change to a file | Line numbers, only the changed lines marked, a +N −N count. | Line numbers, only the changed lines marked (a rewritten file too), +N −N on the step. Not tried in a browser. | closed |
| 10 | What a turn changed | A line per file with +N −N under the reply, opening its diff. | A line per changed file with +N −N under the turn’s reply, opening its diff. A helper’s edits are not among them. Not tried in a browser. | closed |
| 11 | All changes (/diff) | A Changes view. | /diff, a file line under a reply, or Changes beside a task’s folder opens a Changes view: what git has in the folder, and the edits made in the conversation. A task on another computer: the same, from git there; the edits only while that computer is on an older channels. Not tried in a browser. | closed |
| 12 | The folded work line | Names the file ("read math.js") and counts lines changed. | Names the one file read, edited or written (else counts files) and shows lines changed. Not tried in a browser. | closed |
| 13 | A helper (subagent) | Its name, model and how long it took. | Its kind, model and time taken on its step; its model on its line while it runs. Not tried in a browser. | closed |
| 14 | Permission mode | Shown by the message box, and switchable (Auto, Manual, Accept edits, Plan). | The same four by the message box, on a session this computer’s host runs (not tried live). | closed |
| 15 | Effort | Shown beside the model, in the same menu. | Shown beside the model and set in the same menu, on a session this computer’s host runs (not tried live). | closed |
| 16 | A message sent while it works | Shown as queued, apart from steering now. | Enter steers, marked unread with Send now and Take back; ⌘Enter queues, in a bar with Send now, Edit and Remove. Tried in a chat. In a task, here and on another computer: by test, not in a browser. | closed |
| 17 | @ in the message box | A list of files, folders and agents to pick from. | The same list. Tried in a chat. In a task, here and on another computer: by test, not in a browser. | closed |
| 18 | A path in a reply (math.js:3) | A link that opens the file. | A link that opens the file at the line; a name several files share asks which. Not tried in a browser. | closed |
| 19 | Reading a file of the session | A file view and a file tree. | A Files button on a chat and a task: tree, find by name, the file with line numbers, never outside the session’s folder; a task on another computer lists and reads its folder there. Not tried in a browser. | closed |
| 20 | A checklist in a reply | Drawn as ticked boxes. | Drawn as boxes, ticked or not. Not tried in a browser. | closed |
| 21 | Code in replies, diffs and commands | Syntax colours. | Colours in code blocks, step commands, the file view and diffs. Tried in a chat. | closed |
| 22 | A wide table | Wraps to fit. | Wraps to fit; one too wide even so scrolls. Not tried in a browser. | closed |
| 23 | "Always allow" | Offered with the rule it would add, for this session. | "Always allow" beside Allow once, with the rule it adds, for this session only (until its Claude Code restarts). Only on a session this computer’s host runs. | closed |
| 24 | Saying why when you deny | "Add note" on the prompt. | "Add note" on a permission or plan prompt; Deny sends it. | closed |
| 25 | Answering a prompt from the keyboard | ⌘↵ allows or goes on; number keys pick. | ⌘↵ allows or goes on and 1 to 9 pick a question’s option, never while something is typed in a box. | closed |
| 26 | Skipping a question | A Skip button. | A Skip button on each question. | closed |
| 27 | Moving a running command to the background | One click, and the turn goes on. | Run in background on the command or helper under way. Tried in a chat. In a task, here and on another computer: by test, not in a browser. | closed |
| 28 | Finished background work | Counted and listed ("2 finished"), with its output. | "N finished" in the strip, each with how long it took, opening to its output, or a helper’s brief, steps, report and tokens; Clear puts them away. Kept 12 hours. Tried in a chat. | closed |
| 29 | Thinking | Shown as it happens, folded. | Shown as it happens, folded, and kept as a step of the work (tried in a chat). | closed |
| 30 | When a message was said | Each message shows its time. | Each message shows its time while the pointer is on it. Not tried in a browser. | closed |
| 31 | Copying a code block's command or a step's output | A copy button on each. | Code blocks, and a step’s command and output. Not tried in a browser. | closed |
| 32 | Asking aside without disturbing the turn (side chat) | A side chat (⌘;). | A side chat on ⌘; or /btw, answered mid-turn. Tried in a chat. In a task, here and on another computer: by test, not in a browser. | closed |
| 33 | Find in the conversation | ⌘F over the whole conversation. | ⌘F loads the older messages and finds in the whole conversation, opening folded work that holds the words. Tried in a chat. | closed |
| 34 | Notified when the page is closed | Phone and desktop push. | Web Push, turned on per browser in Channel settings: finished responses, questions and permissions, scheduled tasks and code updates (tasks), each with its toggle, sent while no page is in view, under the channel’s quiet and blocked-only rules. Needs localhost or https, and the server and browser running. A chat’s finish is told only for chats the session host runs. Tried in Chrome in a chat’s settings: subscribed, and a test message arrived through its real push service. Events were tested against a fake push service only; not tried: a task, a pressed notification, Safari, a phone. | partly |
| 35 | A suggested next prompt | Offered in grey. | Offered as the box’s grey text; Tab or → takes it. Tried in a chat. In a task, here and on another computer: by test, not in a browser. | closed |
| 37 | Files Claude sends you | Pictures and file cards in the conversation, each to preview or download. | The same, in a chat; a click previews (markdown drawn, CSV as a table, PDF in the browser). In a task, here and on another computer: by test, not in a browser. | closed |
| 38 | What a session has produced (Outputs) | A list of the artifacts and files sent. | A button at the top of a chat or task opens the same list. | closed |
| 39 | Looking at an attachment | A picture or text file opens before and after sending. | Pictures, text, markdown, tables and PDFs open, before and after sending. | closed |
| 40 | Reading and taking a file of the session | Markdown drawn, tables as tables. | The file view draws markdown and CSV (Source shows the text), downloads any file and opens a PDF, in a task on another computer too (about 3 MB compressed at most from there; over that, or on an older channels there, a line says why instead of a failed download). Not tried on a PDF in a browser. | closed |
| 41 | Marking up a picture before sending | Annotate image. | Pen, arrow, box, colours and undo on an attached picture before it is sent (tried in a chat). | closed |
| 35 | A suggested next prompt | Offered in grey. | Offered as the box’s grey text; Tab or → takes it. Tried in a chat; not tried in a task. | closed |
| 36 | Fork from a message | A button on each message. | Start a task from this, in a message’s menu: New task with the message quoted (tried in a chat; a start from it not tried). The conversation itself isn’t copied. | partly |
| 37 | Files Claude sends you | Pictures and file cards in the conversation, each to preview or download. | The same, in a chat; a click previews (markdown drawn, CSV as a table, PDF in the browser). A task not tried live. | closed |
| 38 | What a session has produced (Outputs) | A list of the artifacts and files sent. | A button at the top of a chat or task opens the same list. | closed |
| 39 | Looking at an attachment | A picture or text file opens before and after sending. | Pictures, text, markdown, tables and PDFs open, before and after sending. | closed |
| 40 | Reading and taking a file of the session | Markdown drawn, tables as tables. | The file view draws markdown and CSV (Source shows the text), downloads any file and opens a PDF. Not tried on a PDF in a browser. | closed |
| 41 | Marking up a picture before sending | Annotate image. | Pen, arrow, box, colours and undo on an attached picture before it is sent (tried in a chat). | closed |
| 42 | A turn that ended on an error | Retry. | "Try again" sends the message again (not for sign-in, billing or limit errors, or a message with files); "Put my message back" stays. | closed |
| 43 | The network gone and back, or the computer asleep | Says the connection was lost; tries again on request. | Says so, and opens its stream again by itself when the network is back or after a long sleep. Not tried on another device. | closed |
| 44 | A reload | The message being written is kept. | Drafts are kept, and the chat and a task open where they were being read (the task not tried). | closed |
| 45 | A conversation still loading | A loading state. | "Opening the conversation…" instead of the empty channel’s greeting. Not tried in a browser. | closed |
| 46 | Told while away that a turn failed, and how much waits | Push notifications for finished responses and questions. | The notification says "stopped on an error"; the installed app’s icon carries the count of what needs you. Not tried. With the page closed, a failed turn is pushed too (row 34); how much waits is only on the icon while a page is open. | partly |
| 47 | A reply as it is written | Words come in evenly, and the markdown never shows half-typed. | Paced onto the page word by word; an open bold, code or link and a table not yet begun are tidied (tried in a chat). | closed |
| 48 | The list of helpers and commands | "Running N" with each one’s name, time and stop; a helper’s own sub-jobs nested under it. | A count of what is working, each with its name, kind, what it is on, time and stop; a helper’s own background commands are under it, and a helper waiting on one stays working. Tried in a chat (stopping a nested command not tried). | closed |
| 49 | Compacting | "Compacting session" while it runs, then how many tokens it compacted from. | The same two lines (tried in a chat). | closed |
| 50 | After a reply, with work still running | A line saying what is still working, and no turn indicator. | The strip says it, and no "Working" line under the reply. | closed |
| 51 | Starting a task | A new-session box: the prompt with files, pictures, dictation and /, and under it where it runs, repository, model, effort and permission mode. | New task (⌘⇧O, the + over the task list, the empty channel, a channel’s menu, the switcher): the brief with files, pictures, / skills and @ (dictation only once Claude Code offers it to this app: see Dictation above), then folder, computer, model, effort and permissions; ⌘↵ starts and stays. A task on another computer takes no files, and says so; with another store’s command, the words only. Tried in a sandbox up to the folder-trust refusal; a start that goes through not tried live. | closed |
| 52 | The quick add box | The same box everywhere a session is started. | “Add a task…” has a button for the whole dialog (and a microphone once Claude Code offers dictation to this app); files pasted or dropped on it, or / typed first, open the dialog. | closed |
| 53 | Searching inside conversations | Search finds words in what was said, with the line it was found in. | ⌘K also looks through every chat and task for what was said and opens at that message. A task on another computer is looked in once it has been read here; the others are counted. | closed |
| 54 | Pinning and marking unread | Pin, and Mark as unread. | Both, on a channel or a task, from its menu; pinned ones come first. Kept by the web server, so every device sees them. | closed |
| 55 | Status of each session in the list | Working, waiting and unread in the sidebar. | A channel shows it is working, that it needs you, or that something is unread, also when its chat finishes while you are elsewhere. | closed |
| 56 | The session’s menu | Pin, unread, rename, copy link, copy session ID, archive, each with a letter. | The same on a channel’s and a task’s title (and by right-click), with Status; the letter picks while the menu is open. | closed |
| 57 | Moving about by key | New session, rename, archive, unread, copy link and the sidebar have keys. | ⌘⇧O new task, ⌥↑↓ channel, ⌥⇧↑↓ task, ↑↓ in the task list, ⌘⌥R A U L, ⌘B the channel list; ⌘/ lists them. Not tried in Safari or Firefox. | closed |
| 58 | Finding resolved and archived work | Search reaches archived sessions. | The switcher lists resolved tasks and archived channels once you type. | closed |
| 59 | An empty channel | The new-session screen lists what is waiting on you. | New task, and the tasks that need you or are working, each a click away. | closed |
| 60 | Pinning a message | Pin under the message makes a chapter you can jump to. | Pin on a message puts a heading over it and lists it under "N pinned"; kept in this browser only. Tried pinning in a chat; jumping not tried. | closed |
| 61 | Hearing a reply | Read aloud under the message. | Read aloud under a reply, in the browser’s own voice. Button seen; sound not tried. | closed |

## Finish

- 13 font sizes (10 to 22, half sizes) and weights up to 900 → one scale in tokens: 11, 12, 13, 14, 15, 16, 20; weights 400, 500, 600.
- 11 corner radii → 4, 6, 8, 12, 16 and full, each for one kind of thing.
- Buttons and rows 19 to 38 high → 24, 28, 32 or 36.
- The page's font was "Inter" (never loaded) and plain body text fell back to Times → each computer's own UI font and monospace, set once on the page.
- Dark only → light and dark follow the system, through the same tokens, with System / Light / Dark at the foot of the sidebar (kept on this device, applied before the page draws).
- Colour literals across both stylesheets (overlays in my bubbles, diff tints, syntax colours, tooltip, lightbox) → tokens with a light set.
- Hover missing on many controls, no pressed state, disabled at four different fades → one hover, pressed, focus and disabled answer for each kind of control.
- Several fields and boxes dropped the focus ring without a replacement → one focus look for every field and the message box (accent border and soft ring); a 2px ring for everything else.
- Nothing eased → colours ease over 80 ms; menus, popovers and dialogs fade and rise in over 120 ms, once, not on every redraw; all of it off under reduced motion.
- Scrollbars thin in some panes and the system's in others → thin everywhere; selected text in the accent tint, readable on my own bubbles.
- Section labels in five styles, header insets differing pane to pane → one label style; titles start 20 in (16 in side panels), icon buttons end 10 from the edge.
- Words drifted between features (machine/host/device, session/transcript, "Copy message" vs "Copy") → one glossary at the top of `web/app.js`, applied to every label, menu, notice and server error.
- Errors from the server could reach the page raw (stacks, exit codes, paths, "session host") → the server turns any raw error into a plain sentence with what to do, keeping the raw words as a tooltip on the line.
- Shortcuts were written four ways ("Close (esc)", "⌘Shift O", "↵ or tab pick", "Ctrl " by hand) → one helper (`web/keys.js`): ⌘⇧O on a Mac, Ctrl+Shift+O elsewhere, the same in the keys sheet, tooltips and hints.
- Icon-only buttons lacked a title, or had a long one ("Attach files or images (or paste, or drop them)") → every one has a short title and aria-label with the same words ("Attach files", "Dictate (hold Space)", "Commands (/)", "New task (⌘⇧O)").
- Icons came at 9, 12, 13, 15, 17, 22 and 30 px, a "✕" stood in for close, and "/" was a bare stroke → 14, 16 or 18 only, a real close icon, a square-slash icon for commands.
- A page had the file icon in some places and the pages icon in others, and a task link in a reply had a chat bubble → pages icon for a page everywhere; a task shows its own state ring, as in the task list.
- The rings by the message box were a bare "12%" and "50%" → "Context 12%" and "Weekly 50%" with "Context: 12% used" and "Weekly limit: 50% used" as tooltips; the panel shows the numbers the same way; "Mode" before a mode is known reads "Permissions".
- Empty and search states said "No X found", "Nothing called", "Nothing here" → "No X yet" for empty lists, "Nothing matches …" for searches.
- Placeholders and statuses ended in "…" or "." ("Add a task…", "Nothing printed yet.") → no ellipsis except for something under way, no full stop on one-line statuses; straight apostrophes made curly.
- Dialogs: "What it's for" and "Instructions" named one field; "Delete"; "Archive channel"; routines titled "Routines in demo" → "Instructions" in both; "Delete routine"; "Archive #demo"; "Routines in #demo", and "Create routine" for a new one.
- A reply was a string of separate bubbles (a heading alone in a pill, a table and a code block each inside a bubble) → its prose is one bubble, and a table, code block or picture stands on its own between bubbles; the reply being written is cut the same way, so nothing moves when it finishes.
- Inline code had a border and its own darker box, so table cells and paths read as buttons → a soft tint, no edge, 0.9em; a file path reads as a link.
- A task started with its name in bold and its id was named twice ("Add subtract Add subtract") → one link.
- Reading text was 14.5px and headings 16.5/14.5/13.5 by level → replies 15/1.5, # to ### 16, #### 15, ##### 13 muted, more space above a heading than below.
- Copy on a code block, a step and the message bar answered with a word by the pointer → the button itself reads "Copied" (or shows a tick) for 1.5 s; a block with no language has no empty bar.
- Opened steps were a left-ruled list with boxes of different widths and no icons → each step an icon and a 13px line, its count or time at the right, every detail in one box style at one inset; folds share one chevron that turns.
- The Changes dialog used ▸ ▾ and the − count had a colour of its own → one turning chevron, and a file line with its +N −N in one style everywhere, coloured from the theme.
- Footnotes were drawn as a column of file-card text (a class shared with file cards) → a muted note line.
- Three stylesheets set the same parts of a conversation (bubbles, code blocks, tables, steps, diffs, notices) two or three times over, each overriding the last → each property set once, in `web/talk.css`, from the tokens; the shared states and motion come last and reach every new control.
- A checklist’s tick, a to-do’s tick and the gap between a diff’s hunks were text glyphs (✓, ⋯) → a drawn tick and the dots icon.
- Lengths of time were written three ways ("1m 05s", "1m 5s", "3 min") and a moment ago was "now" → one way: "5s", "1m 5s", "2h 3m", "just now".
- The light and dark switch sat only in the sidebar’s foot, which is hidden below 1180 px → also behind a gear in the narrow sidebar, and /theme at any width.
- /copy answered twice (by the pointer and by the message box) → once, by the box: "Reply copied"; a copied icon button keeps its icon size.
- In a narrow window the send button fell to the left of its own line, a task’s state wrapped under its title, and long command names pushed their tag off the / menu → send stays at the right, the state stays on one line, a long name is cut with …
