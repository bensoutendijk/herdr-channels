# What the web app does of Claude Code's terminal

The web app (`channels web`) should cover nearly everything the Claude Code terminal can do. This is the list it is
checked against. **A change to the web app, or a Claude Code release that adds or changes a terminal feature, checks
its work against this list and updates it** (CLAUDE.md).

Last checked 2026-12-03 against Claude Code 2.1.335, in a sandbox with a throwaway chat and task, the chat run by the session host. "Not tried" marks
what couldn't be set up there; things that are the page's own (paste, copy, dictation, keys) were not repeated in both.

- **works**: does what the terminal does, in a page's way.
- **partly**: does some of it; the line says what is missing.
- **missing**: not there. Typed, it is answered with a line; otherwise there is just nothing to click.
- **silent**: something happens, or should, and the page does or says nothing about it. The worst kind.
- **n/a**: has no meaning in a web page, or is left out on purpose; the line says why.

"Task" is a task as `channels start` makes one, which has no terminal the app can type into. A task running in a
Herdr terminal takes the same commands as a chat. With the channels' own store on the computer, "chat" is a chat the
[session host](programmatic-sessions-research.md) runs, with no terminal; a chat still in a terminal (a store on another
machine, or a Codex chat) lacks what the host adds. "Design limit" marks what typing into a terminal and reading its
transcript can't do properly; see [the programmatic sessions research](programmatic-sessions-research.md).

144 rows. In a chat: 53 work, 31 partly, 47 missing, 1 silent, 12 n/a. In a task: 34 work, 32 partly, 65 missing, 1 silent, 12 n/a.

| What | Chat | Task | In the web app |
| --- | --- | --- | --- |
| **Open gaps, most painful first** | | | |
| Dialogs at a session's start: folder trust, .mcp.json or CLAUDE.md import approval | **silent** | **silent** | Not tried: the session may not have a process record yet, so the notice below may not appear. Answer them once in a terminal. A chat the host runs was not tried in a folder that asks. |
| Dialogs only the terminal draws: MCP server asking for input, MCP sign-in, settings screens | partly | partly | A chat has no terminal screens to get stuck on; an MCP server asking for input gets Allow or Decline and its link, not its form (not tried). A task: the page says it is waiting on its terminal and it can't be answered from the page. |
| A message sent while it is working | works | partly | A task gets it as a channel event marked "not from your user" mid-turn and may refuse to act on it. Design limit until sessions are run programmatically. |
| @ file mention | works | partly | A chat attaches the file; a task gets the path as words and reads it itself. |
| @ completion of files, folders and agents | missing | missing | No list pops up while typing @. |
| Stop one background command, helper or workflow | missing | missing | The strip shows them running; only Stop for the whole turn. |
| Context left, and how close to a usage limit | partly | partly | Only by asking (/context, /usage view); nothing on screen warns you. A task with no terminal has neither. |
| Thinking | missing | missing | Never shown, not even collapsed. |
| Retrying an API request, a stalled reply | partly | missing | A chat has a line saying it is retrying (not tried). A task shows "Working" only. Design limit. |
| Built-in commands in a task with no terminal (/context, /compact, /model …) | works | partly | Skills run; built-ins are answered with why not. Design limit. |
| "Yes, and don't ask again" on a permission prompt | missing | missing | Allow once or Deny only, on purpose today: an answer from the page never makes a standing rule. |
| A queued message | partly | partly | A chat reads it mid-turn; a task says "Waiting its turn". Neither can be taken back. |
| Seeing all changes (/diff) | partly | partly | Each edit's before and after opens from its step; no one view of the whole diff. |
| Syntax highlighting in code | missing | missing | Plain monospace. |
| Mode indicator (auto, plan, accept edits) | missing | missing | Nothing says which mode the session is in. Switching is not needed: sessions run in auto mode. |
| **Writing and sending** | | | |
| Send a message | works | works | Enter sends. |
| Multi-line message | works | works | Shift+Enter. \+Enter and Ctrl+J are terminal habits and not needed. |
| ! shell command | works | works | Runs in the session's folder; command and output are shown and given to the session. |
| # to save a memory | n/a | n/a | Gone from Claude Code itself: sent as a plain message there too. |
| ? for the shortcut list | partly | partly | ⌘/ lists the page's keys; a typed ? is sent as a message, as a pasted one is in the terminal. |
| Paste or drop an image | works | works | Attached and shown as a picture. |
| Attach any file | works | works | Pick, paste or drop. |
| Paste a very long text | works | works | Becomes an attached file. |
| Dictation | works | works | The microphone button. |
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
| A reply appearing as it is written | works | missing | A chat's reply grows as it is written. A task's appears whole. Design limit for tasks. |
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
| Session ended or crashed | works | works | A chat comes back by itself, also after a restart of the computer, and finishes the turn it was in. A task starts again at the next message. |
| **Slash commands: work** | | | |
| `/ menu` | works | works | The session's own commands and skills, with filtering. |
| `skills (/code-review, /deep-research, /loop …)` | works | works | Run in both. |
| `/compact` | works | missing | Marker in the conversation. (A task with no terminal: answered with why not.) |
| `/context` | works | missing | Table in the conversation. (A task with no terminal: answered with why not.) |
| `/recap` | works | missing | Recap in the conversation. (A task with no terminal: answered with why not.) |
| `/model <name>` | works | missing | Also a picker by the message box. (A task with no terminal: answered with why not.) |
| `/effort <level>` | works | missing | Says what it set. (A task with no terminal: answered with why not.) |
| `/fast on\|off` | works | missing | Says what it set (off tried). (A task with no terminal: answered with why not.) |
| `/config key=value` | works | missing | Says what it set. (A task with no terminal: answered with why not.) |
| `/autocompact <size>` | works | missing | Says what it set. (A task with no terminal: answered with why not.) |
| `/advisor <model\|off>` | works | missing | Says what it set. (A task with no terminal: answered with why not.) |
| `/output-style` | works | missing | Lists the styles. (A task with no terminal: answered with why not.) |
| `/list-agents` | works | missing | Lists the sessions. (A task with no terminal: answered with why not.) |
| `/reload-plugins` | works | missing | Reports what loaded. (A task with no terminal: answered with why not.) |
| `/reload-skills` | works | missing | Reports what loaded. (A task with no terminal: answered with why not.) |
| `/goal <words\|clear>` | works | missing | Sets or clears it. (A task with no terminal: answered with why not.) |
| `/usage` | works | missing | A view of its own, from the menu or typed. Not offered in a task with no terminal. |
| `/mcp` | partly | missing | A view, from the menu or typed: servers and their state; no sign-in or reconnect. Not offered in a task with no terminal. |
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
| `/status` | missing | missing | Typed, it says it only works in a terminal. |
| `/cost, /stats` | missing | missing | Says to use the /usage view. |
| `/permissions, /allowed-tools` | missing | missing | No view of rules. |
| `/memory` | missing | missing | No view of CLAUDE.md or memory. |
| `/hooks` | missing | missing | Typed, it says it only works in a terminal. |
| `/skills` | missing | missing | Typed, it says it only works in a terminal. |
| `/plugin` | missing | missing | Typed, it says it only works in a terminal. |
| `/diff` | missing | missing | Typed, it says it only works in a terminal. |
| `/export` | missing | missing | Typed, it says it only works in a terminal. |
| `/copy` | missing | missing | Copy buttons do it. |
| `/rename` | missing | missing | Tasks have Rename in their menu. |
| `/add-dir` | missing | missing | Typed, it says it only works in a terminal. |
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
| `/remote-control` | missing | missing | Tasks and terminal chats have it on; a chat the host runs doesn't show in the Claude apps. |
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
| Option+P, Option+T, Option+O | partly | partly | The model picker; thinking and fast mode by command only in a chat. |
| Mouse, scrolling, jump to bottom | works | works | The browser's, and a button. |
