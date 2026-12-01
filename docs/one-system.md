# One system: herdr-channels is the core, the hub is an adapter

Status: proposal, 2026-11-30. Nothing here is built yet; the user decides first.

## Why

Today there are two implementations of channels. herdr-channels' `channels` command runs the work laptop, and
`hub channels` runs the home server's hub, which the personal Mac's Herdr reads through `install.mjs --on <hub>`. the hub copies
five herdr-channels files byte for byte (`bin/vendor/vendored.json`) and keeps its own version of everything else. So
every change needs an "hub too" port, and the two drift apart:

- the hub lacks the v2.6.0 shorter chat prompt and the Concise/Proactive output styles.
- the hub lacks `refresh-all`, `update`, `move-task`, `task-terminal` and `routine-runs`, so the panel on the personal Mac
  hides those menus.
- Sends and task restarts are separate code on each side (`harness/claude.mjs` here, `mcp/sessions.mjs` +
  `mcp/respawn.mjs` there), and they broke in slightly different ways.
- The vendored copies are behind: routines v1.7.0 (352 lines changed since), gate v1.11.0, Codex harness v1.12.0.

The dependency points the wrong way: the hub holds the second full copy of the product. The fix is to turn it around.
herdr-channels owns every channel behaviour. the hub supplies only what is really the home server's: reaching other
machines, and the hub's extras.

## 1. What is duplicated today

Sizes in lines. "here" is herdr-channels v2.7.0; "hub" is `574614d` (#254), the same on the home server and in the personal Mac's checkout.

| Piece | herdr-channels | the hub | Ahead |
| --- | --- | --- | --- |
| The command: store, list, create/archive/move/rename/icon/describe, file, dismiss, seen, viewing | `bin/channels.mjs` (3634) | `bin/channels.mjs` (2704), separate code | Same lineage. The store format is the same (`channels.json` + `<name>.md`; channel and task fields match). Here is ahead on features |
| Chat prompt | `chatPrompt` (≈800 words, v2.6.0) | `chatPrompt` (its own, older and longer) | here |
| Output styles (chat Concise, tasks Proactive) | `CHAT_STYLE`, `harness/claude.mjs` `TASK_STYLE` | none | here |
| Chat launch and chat settings (tui, hooks, Remote Control) | `chatSettings`, `channels chat --bg` | `CHAT_SETTINGS`, `chat --bg` | here, apart from RC defaults (the hub's `rc-defaults.mjs`) |
| Notice gate rules | `bin/gate.mjs` | vendored v1.11.0 (small drift) | here |
| Gate's side effects (judge run, gate.jsonl, `why`, `notify`) | `bin/channels.mjs` | `bin/channels.mjs` | equal, two copies |
| Event source: who sees a task finish | `channels listen` beside each chat, polling local job records, `hc send` to wake | the wake inside the hub MCP server (`mcp/wake.mjs`), a 30 s look at every machine through its client | different designs; the hub covers many machines |
| Notices into the chat (MCP channel server) | `channels notices` | `hub channels notices` | equal, two copies |
| Feed: a message into a task as one channel event | `bin/feed.mjs` | `mcp/feed.mjs` (95 lines of diff) | about even; the hub went feed-only first (#253) |
| Send (`--by`, `--peer`, `--note`, resume copy rules) | `send` + `harness/claude.mjs` | `send` + `mcp/sessions.mjs` `sendMessage` | here (v2.x resume-copy fixes) |
| Task launch | `harness/claude.mjs` (`claude --bg` in a hidden hc terminal) | `mcp/sessions.mjs` `createSession` through the machine's `hub client` | different by need: the hub starts on other machines |
| Refresh chats/tasks, restart behind in the same conversation | `refresh`, `refresh-tasks`, `refresh-all` | `refresh`, `refresh-tasks` (#254), `mcp/respawn.mjs` | here (`refresh-all` exists only here) |
| Answering task prompts from the chat (PermissionRequest hook) | `bin/prompts.mjs` | `mcp/prompts.mjs` + `prompt-hook.mjs` (diverged copies) | about even; the hub also serves Duet |
| Routines engine | `bin/routines.mjs`, `bin/schedule.mjs` | vendored v1.7.0 / v1.5.0 | here (run ledger, health) |
| Routine tick | launchd agent | systemd timer (the hub's) | same job, OS-specific |
| Codex tasks and Codex chat | `harness/codex.mjs`, `codex-rpc.mjs` | vendored v1.12.0 + `bin/codex.mjs` glue | here |
| Cloud tasks, `link` | `bin/cloud.mjs` | none | here only |
| `update`, release toast | `channels update`, `mods/channels/updates.js` | none (the hub updates clients over the air instead) | here only |
| `capabilities` FEATURES | 20 | 15 | here |
| Other machines (`--machine`, `<machine>/<id>` reached for real) | none | `mcp/machines.mjs`, `bin/client.mjs`, the hub | the hub only |
| Reporting non-channel sessions to Duet, wake reports | none | `mcp/wake.mjs` | the hub only (not channels) |
| Cost, PR and CI facts for a task | cloud cost only | client transcripts + `gh` (`mcp/prs.mjs`, `mcp/ci.mjs`) | the hub only |
| Remote Control defaults | `install.mjs --remote-control` (on/off) | `bin/rc-defaults.mjs` | the hub more complete |

The panel side (`mods/channels`) already exists once: the Herdr mod is herdr-channels' and reads either store through
`mods/channels/backend.js` and `capabilities --json`. That contract is what keeps the personal Mac working today. It is also
why every feature the hub lacks just disappears from the panel.

## 2. The split

### The rule

- herdr-channels never imports, names or installs anything from the hub. `test/install.test.mjs` already refuses
  the hub's name anywhere in the repo, and `test/backends.test.mjs` checks that no adapter loads without the setting.
- The hub depends on herdr-channels as a pinned release (a git tag checkout on the home server, the way `channels update` installs
  one), not as copied files. `bin/vendor/` goes away.
- The work laptop installs herdr-channels alone, with no adapter set, so nothing of the hub is on disk or reachable.
  The hub is never dialled because the core never dials anything. Only an adapter does, and none is loaded.

### The interface the core defines: `Backend`

The core loads one optional module named by `CHANNELS_ADAPTER` (an absolute path to an `.mjs`, written into the wrapper
by `install.mjs --adapter <path>`). With none, it uses the built-in local backend, which is today's behaviour. The
module default-exports `createBackend({ machine, dir }) → Backend`. Everything is async and returns plain data.
The core owns every word the user or a chat reads, and the adapter returns facts only.

```js
Backend = {
  id,                        // 'local' | 'hub' …
  features: [],              // extra capability words this backend adds (e.g. 'machines', 'task-cost', 'task-prs')

  // Machines: where a task can run. Local backend: [this machine].
  machines(),                // → [{ name, connected, harnesses: ['claude','codex'] }]

  // One task on one machine. The core calls these only for tasks whose machine isn't this one; local tasks go
  // through the core's harnesses directly, so the core's own code paths stay the default and the tested ones.
  start(machine, spec),      // spec: { harness, folder|repo, name, model, permissionMode, brief, settings, flags }
                             //   → { session_id, job }   settings/flags are the core's (styles, prompt hook, feed)
  look(tasks),               // → Map(session_id → { state, asking, turnStartedAt, procStart, title, waiting })
                             //   the same snapshot shape harness.look gives, so the gate and events don't care
  read({ machine, id, limit }),        // → { summary, messages, more }, the shape a harness's read gives  [built]
  deliver({ machine, id, text, by }),  // one message into the task → { delivered_as }                       [built]
  respawn(task, flags),      // restart behind in the same conversation, with the core's flags (refresh-tasks)
  rename(task, name),

  // [built] marks what step 1 shipped (bin/backends/index.mjs checks it). The rest arrive with the adapter, step 3.
  answer(task, promptId, answer),   // a permission prompt / question answered from the chat

  // Facts the core shows beside a task when present; never required.
  facts(tasks),              // → Map(session_id → { cost_usd, prs: [{url,state,ci}], remote_url })
}
```

The core keeps everything that decides something: the store, list/capabilities, the chat prompt and styles, chat
launch and settings, the listener and its events, the gate and judge, notices, ride-along, watch/wake, sends' rules
(`--by`, `--peer`, `--note`, resume copies), refresh (chats and tasks, `refresh-all`), routines and their tick, Codex,
cloud tasks and `update`. A backend only moves bytes to and from a machine.

`local` is `bin/backends/local.mjs`, with `machines()` = this one and the rest unused. The core can still call it for
uniformity in tests, and a fake backend in `test/` proves the remote paths without the hub.

### What stays in the hub

- `channels-adapter.mjs`: the `Backend` above over the hub (`mcp/machines.mjs` registry, each machine's `hub
  client` for start/look/read/deliver/respawn/rename/answer; `mcp/prs.mjs`, `mcp/ci.mjs` and client transcripts for
  `facts`).
- The hub itself: MCP server, sign-in, machine registry, client transport, client self-update, Duet reporting of
  non-channel sessions, the weekly look-back, Remote Control defaults, incidents, telemetry and the rest of the hub.
- `hub channels …` becomes a three-line wrapper that execs the installed `channels` with `CHANNELS_DIR` =
  `<hub state>/channels` and `CHANNELS_ADAPTER` = its adapter. The name stays so nothing calling it breaks
  (the user's panel config on the personal Mac, the chats' prompts, Duet tools).
- The wake keeps watching non-channel sessions for Duet. For channel sessions it stops reporting (as today) and stops
  telling chats, because the core's listener does that, asking the adapter's `look`.

### How the home server's chats (every channel there) run

On the home server: herdr-channels installed headless (`install.mjs --no-mod --adapter <hub>/channels-adapter.mjs
--store <hub state>/channels --tick systemd`). Each chat is the core's `channels chat <ch> --bg` in the home server's
herdr-core, with the core's prompt, styles, listener and notices server. A task on the home server itself runs through the core's
own Claude/Codex harness. A task on the Mac (`--machine mac`) goes through the adapter to the Mac's `hub client`.
The personal Mac's Herdr keeps `--on <hub> --command "hub channels"` and sees the full FEATURES list, so the menus it hides
today appear.

The work laptop: `node install.mjs` as now. No adapter, its own store, its own chats.

## 3. Migration, in steps that each ship alone

Each step is one PR (two where the hub changes too), released, and checked live before the next. The live chats on
the home server are never refreshed for a test: a throwaway channel is used (`--channel <throwaway>`).

1. **Core: the Backend seam, local only (herdr-channels, `refactor:`). Done.** `bin/backends/` holds the loader
   (`CHANNELS_ADAPTER`) and the local backend. `read` and `send` on another machine's task go through the backend,
   `capabilities` adds its features, and `test/backends.test.mjs` proves the seam with a fake adapter. Without an
   adapter nothing changes: the work laptop and the `--on <hub>` panel behave exactly as before. A command on a bare
   id or this machine's tasks never loads an adapter, so a broken one can't stop local work.
2. **Core: store compatibility (herdr-channels). Done.** Checked on a sandbox copy of the home server's real store
   (22 channels, 105 tasks on three machines): `list --json` matches `hub channels list --json` field for field,
   apart from what is live (states, a job's current title), the description paths, and the routine health fields
   that only the core has (`fail_after`, `grace_min`). Writes keep every key, including the hub's `judge`, `notices`
   and `v: 2`. The core only adds an empty `runs` to each channel. The one gap found was fixed: commands that only
   touch the record (dismiss, seen, viewing, why, move-task) now take a task filed under another machine, and
   `watch` refuses one, since the listener can't see it yet. `test/hub-store.test.mjs` pins all of this. Found for
   later steps: the hub's live states say `waiting_on_ben` where the core says `waiting_on_user`, so the adapter's
   `look` maps them (step 3). The timer's hint names launchd, and the tick moves to systemd on the home server
   (step 5).
3. **Hub: the adapter, behind a flag (hub).** `channels-adapter.mjs` implements Backend over the hub and
   clients, tested against the core's fake-backend contract tests. Nothing uses it yet.
4. **home server: one throwaway channel on the core (core and hub).** Install herdr-channels headless on the home server. `hub channels`
   sends one named throwaway channel to the core plus adapter and keeps the rest on the old code. Check start, send,
   notices, gate, refresh-tasks and a routine, including a task on the Mac.
5. **home server: every channel on the core.** Flip the wrapper for all channels at a quiet time. Chats restart once, behind,
   after their turn (the existing refresh rule), with the new prompt and styles. The panel on the personal Mac gains
   `refresh-all`, `update`, `move-task`, `task-terminal` and `routine-runs`. Move the routine tick from the hub's
   systemd unit to the core's.
6. **Hub: delete the second copy.** Remove `bin/channels.mjs`'s channel logic, `bin/vendor/`, the chat parts of
   `mcp/wake.mjs`, and the channel copies of `mcp/feed.mjs` and `mcp/prompts.mjs` (Duet keeps the prompt answering it
   needs, now importing the core's `prompts.mjs` from the installed release). From here a channel fix is made once,
   in herdr-channels.
7. **Updates for the home server.** The hub's over-the-air client update also moves the pinned herdr-channels release forward,
   or the home server just runs `channels update` on the core's own release check. Pick one when step 5 lands.

Rollback at every step from 4 on: the wrapper points back at the old code, which stays in the hub until step 6. Both
stores are the same file, so going back loses nothing.

## Open questions

- Is a module path (`CHANNELS_ADAPTER`) the right seam, rather than a subprocess protocol? A module is simpler and
  faster. A protocol would let the adapter be any language. Proposed: the module.
- Step 7: should the home server follow herdr-channels releases on its own like the laptop does, or move only when the hub bumps
  the pin? Proposed: on its own, as the laptop does, since the hub then has no channel code to fall out of step with.
