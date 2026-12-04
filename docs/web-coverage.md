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

"Chat" and "task" are ones the [session host](programmatic-sessions-research.md) runs, with no terminal, which is what
the channels' own store on a computer does. One still in a terminal (a store on another machine, a Codex session, or one
not moved yet) lacks what the host adds. "Design limit" marks what typing into a terminal and reading its transcript
can't do properly; see [the programmatic sessions research](programmatic-sessions-research.md).

149 rows. In a chat: 59 work, 35 partly, 43 missing, 0 silent, 12 n/a. In a task: 59 work, 35 partly, 43 missing, 0 silent, 12 n/a.

| What | Chat | Task | In the web app |
| --- | --- | --- | --- |
| **Open gaps, most painful first** | | | |
| Dialogs at a session's start: folder trust, .mcp.json or CLAUDE.md import approval | partly | partly | A session the host runs shows no dialogs: a task starts only in a folder you have already trusted in Claude Code (else it says so), and a folder's .mcp.json servers connect without their own approval (CLAUDE.md import approval not tried). A session still in a terminal: answer them once there; the page may say nothing (not tried). |
| Dialogs only the terminal draws: MCP server asking for input, MCP sign-in, settings screens | partly | partly | A session the host runs has no terminal screens to get stuck on; an MCP server asking for input gets Allow or Decline and its link, not its form (not tried). A session still in a terminal: the page says it is waiting there and it can’t be answered from the page. |
| @ completion of files, folders and agents | missing | missing | No list pops up while typing @. |
| Stop one background command, helper or workflow | missing | missing | The strip shows them running; only Stop for the whole turn. |
| Context left, and how close to a usage limit | partly | partly | Only by asking (/context, /usage view); nothing on screen warns you. |
| Thinking | missing | missing | Never shown, not even collapsed. |
| Retrying an API request, a stalled reply | partly | partly | A line says it is retrying (not tried). |
| "Yes, and don't ask again" on a permission prompt | missing | missing | Allow once or Deny only, on purpose today: an answer from the page never makes a standing rule. |
| A queued message | partly | partly | It reads it mid-turn. It can’t be taken back. |
| Seeing all changes (/diff) | partly | partly | Each edit's before and after opens from its step; no one view of the whole diff. |
| Syntax highlighting in code | missing | missing | Plain monospace. |
| Mode indicator (auto, plan, accept edits) | missing | missing | Nothing says which mode the session is in. Switching is not needed: sessions run in auto mode. |
| **Writing and sending** | | | |
| Send a message | works | works | Enter sends. |
| A message sent while it is working | works | works | It reads it mid-turn, as yours. |
| Multi-line message | works | works | Shift+Enter. \+Enter and Ctrl+J are terminal habits and not needed. |
| ! shell command: its output as it is printed | works | works | Seen line by line from the first byte, for as long as it runs: stdout and stderr, a question without a new line, a progress bar redrawn in place, colour codes dropped. The session gets the command, what it printed and a failing exit code when it ends. Tried: a line then 30 s of waiting, in a chat and a task. A task on another computer needs a store with `task-shell-live`; without it the page says the output shows when the command ends. |
| ! command: stop it | works | works | Stop on its card interrupts it, and kills it if it carries on. The session is told it was stopped. Tried in a chat. |
| ! command: long output | works | works | The card follows the end and stays put once scrolled; the last 2,000 lines are kept on screen, and the session gets the start and the end (30,000 characters). Tried in a chat with 4,000 lines. |
| ! command that asks for input (yes/no, a password, an arrow-key list) | works | works | A line under the output takes the answer; a hidden one is neither shown nor given to the session; a list that reads single keys gets ↑ ↓ Space ⏎ buttons. Tried: all three in a chat, a yes/no in a task. Where no pseudo-terminal can be had (no python3) the card says it can't be given input. |
| ! command that takes over the screen (vim, top) | missing | missing | The card says the page can't draw it, and to stop it and use a terminal. Tried with vim in a chat. |
| ! commands sharing a shell: cd, variables, your shell's aliases | missing | missing | Each runs on its own in the session's folder, without your shell's profile. A bare cd says it doesn't carry over. |
| @ file mention | works | works | The file is attached. |
| # to save a memory | n/a | n/a | Gone from Claude Code itself: sent as a plain message there too. |
| ? for the shortcut list | partly | partly | ⌘/ lists the page's keys; a typed ? is sent as a message, as a pasted one is in the terminal. |
| Paste or drop an image | works | works | Attached and shown as a picture. |
| Attach any file | works | works | Pick, paste or drop. |
| Paste a very long text | works | works | Becomes an attached file. |
| Dictation | works | works | The microphone button, or hold Space. The arrow beside it picks the microphone (Chrome; Safari only listens to the system’s default, and says so; Edge not tried), and one that gives no sound is named. |
| Recall sent messages (↑ ↓) | works | works | Walks back and forward through what you sent here. |
| Search past prompts (Ctrl+R) | missing | missing | No history search. |
| Stop the turn (Esc) | works | works | Esc or the Stop button. |
| Clear the box (Esc Esc), undo typing, line editing keys | works | works | The browser's own editing keys. |
| Draft kept while you look elsewhere (Ctrl+S stash) | partly | partly | No stash; a message being written is not set aside for another. |
| Edit the message in an outside editor (Ctrl+G) | n/a | n/a | A page has its own text box. |
| Prompt suggestions (grey next prompt) | missing | missing | Not offered. |
| Spell check | works | works | The browser's. |
| Emoji shortcodes (:tada:) | missing | missing | Sent as typed; the system's emoji picker works. |
| Vim editing mode | n/a | n/a | A browser text box; /vim is answered as terminal only. |
| Send a queued message now (Ctrl+Enter) | missing | missing | It goes when the turn reaches it. |
| Move a command to the background (Ctrl+B) | missing | missing | No button; ask in words. |
| The ultracode keyword | partly | partly | Works as words; not highlighted. |
| /server:prompt commands from MCP servers | partly | partly | Run in a chat if listed; not tried with a server that has prompts. |
| **What you see while it works** | | | |
| Replies in markdown: lists, tables, code, links | works | works | Copy button on replies and code. |
| A reply appearing as it is written | works | works | The reply grows as it is written. |
| Reading back through a long conversation | works | works | Opens at its end; older messages load as you scroll up. |
| Tool calls, folded | works | works | One line, opens to commands, output and edits. |
| Pictures a tool made or read (screenshots, charts) | works | works | Thumbnails under the work, which open large. A subagent's pictures are not shown. |
| Notification when it needs you or finishes | partly | partly | A browser notification while the page is open but not in front (permission asked at your first message). Nothing once the page is closed; no phone push. |
| Working indicator | partly | partly | Says what is running; no elapsed time or token count for the turn. |
| To-do list | works | works | Drawn as it changes. |
| Subagents | works | works | In the strip, with what each is doing; opens to its work. |
| Background commands | works | works | In the strip until they end. |
| Workflows | partly | partly | Progress shown; no pause, stop or save (/workflows). |
| Agent teams and messages between sessions | partly | partly | Not tried; teammates have no view of their own. |
| Scheduled wake-ups and /loop | partly | partly | Their turns show; nothing lists what is scheduled. |
| Pull request links and branch | works | works | Shown for the conversation. |
| Artifacts | works | works | Opened in the app. |
| Interrupted marker | works | works | "You stopped this". |
| Session recap after time away | works | works | Claude Code's recap line shows in the conversation (tried from a test record). |
| Compaction | works | works | A marker where the conversation was summarized. |
| Output style and hook messages | partly | partly | Style applies; messages a hook prints are not drawn (not tried). |
| Custom status line | missing | missing | The terminal's own; not drawn. |
| Notices in the footer (update ready, MCP failed, context low) | missing | missing | None are shown; the app updates itself. |
| Terminal title, progress bar and bell | partly | partly | The tab title counts what needs you. |
| Search the transcript (Ctrl+O view) | partly | partly | The browser's find, over what is loaded; no verbose view. |
| Copy text and open links | works | works | The browser's. |
| Task list view (Ctrl+T) | works | works | The tasks panel (⌘.). |
| "You should know" notes and survey cards | missing | missing | Not drawn. |
| **Prompts and dialogs it asks you** | | | |
| Permission prompt | works | works | Allow once or Deny above the message box; typed words say what to do instead. |
| A subagent's permission prompt | works | works | Comes up the same way (tried in a chat). |
| A question (AskUserQuestion) | works | works | Options, one or several choices, several questions, your own words. |
| Plan approval | works | works | The plan whole, Start or Keep planning, kept marked in the conversation. No choice of mode to start in: auto stays. |
| Auto mode blocking something | partly | partly | The session says so in its reply; no "Recently blocked" list or retry. |
| Sandbox network and workflow launch prompts | partly | partly | Not tried; they would show as a plain permission prompt if the hook gets them. |
| Model change, usage credits, stale-resume and autocompact questions | partly | partly | Same as the first row: said, not answerable. Not tried. |
| **Errors and session trouble** | | | |
| API error ending a turn (overloaded, rate or usage limit, sign-in expired) | works | works | An error block with what to do and your message put back. Overloaded tried against a mock API; the others share the record. |
| Waiting for a usage limit to reset | missing | missing | The error says when; no wait-and-continue. |
| Signing in again | missing | missing | /login is a terminal step; the page says so. |
| Context full, attachment too large, model unavailable, safety refusal | partly | partly | Shown if written as an error or a reply; not tried. |
| Session ended or crashed | works | works | A chat or task comes back by itself, also after a restart of the computer, and finishes the turn it was in. |
| **Slash commands: work** | | | |
| `/ menu` | works | works | The session's own commands and skills, with filtering. |
| `skills (/code-review, /deep-research, /loop …)` | works | works | Run in both. |
| Built-in commands in a task (/context, /compact, /model …) | works | works | They run as typed. A task on another machine still can’t. |
| `/compact` | works | works | Marker in the conversation. |
| `/context` | works | works | Table in the conversation. |
| `/recap` | works | works | Recap in the conversation. |
| `/model <name>` | works | works | Also a picker by the message box. |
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
| `/usage` | works | works | A view of its own, from the menu or typed. |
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
| `/model, /effort, /config, /goal typed bare` | missing | missing | They open a screen: /model has a picker here; the others say what to type after them. |
| `/help` | missing | missing | Typed, it says it only works in a terminal. |
| `/status` | works | works | A view: version, model, folder, permission mode, account, session. |
| `/cost, /stats` | missing | missing | Says to use the /usage view. |
| `/permissions, /allowed-tools` | works | works | A view of the rules by the settings file they are in; add and remove them. A running session follows a new rule (tried in a chat). On this computer’s own store only. |
| `/memory` | works | works | Reads and edits the CLAUDE.md files and what is remembered for the folder. On this computer’s own store only. |
| `/hooks` | partly | partly | Lists the settings files’ hooks, read only. A plugin’s own hooks aren’t listed. |
| `/skills` | missing | missing | Typed, it says it only works in a terminal. |
| `/plugin` | partly | partly | Installed plugins, on or off, for sessions that start afterwards. No installing or marketplaces. |
| `/diff` | missing | missing | Typed, it says it only works in a terminal. |
| `/export` | missing | missing | Typed, it says it only works in a terminal. |
| `/copy` | missing | missing | Copy buttons do it. |
| `/rename` | missing | missing | Tasks have Rename in their menu. |
| `/add-dir` | partly | partly | Adds the folder to the settings, in the permissions view. Whether a running session takes it at once was not tried. |
| `/plan` | missing | missing | Ask for a plan in words. |
| `/tasks, /bashes` | missing | missing | The strip and the tasks panel cover part of it. |
| `/workflows` | missing | missing | Typed, it says it only works in a terminal. |
| `/btw` | missing | missing | No side question. |
| `/agents` | missing | missing | Claude Code says it was removed. |
| `/subtask` | missing | missing | Typed, it says it only works in a terminal. |
| `/theme, /color` | missing | missing | The page is dark only. |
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
| Shift+Tab to change permission mode | n/a | n/a | Sessions run in auto mode, or the mode your settings name. |
| Esc Esc to rewind | n/a | n/a | Rewinding a channel conversation is refused, as above. |
| Ctrl+C, Ctrl+D, Ctrl+Z, Ctrl+L | n/a | n/a | Quit, suspend and redraw a terminal. |
| Option+P, Option+T, Option+O | partly | partly | The model picker; thinking and fast mode by command only. |
| Mouse, scrolling, jump to bottom | works | works | The browser's, and a button. |
