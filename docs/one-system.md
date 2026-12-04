# One system: herdr-channels is the core, the hub is an adapter

Status: being built, 2026-12-04. Replaces the plan of 2026-11-30 (a wide per-method adapter), which predates
the web app and the session host.

## Why

There are two implementations of channels: this repo, and a second copy in the hub that runs the home server.
Every feature and fix is built twice. The goal is one: behaviour lives only here, and the home server gets it by
an ordinary update.

## What exists twice

Nearly all of it. The hub has its own `channels` command (store, chat prompt, start, send, refresh, routines
tick, gate side effects, notices), its own watching of tasks, its own session-host glue and units, its own wiring
of the web app and updates, its own delivery and feed for tasks on other machines, and vendored copies of
routines, schedule, gate, the Codex harness and the web shell runner.

What only the hub has, and keeps: reaching other machines (registry, transport, its client there), the tools for
the owner's chat app that manage sessions, reports to that app about sessions in no channel, PR and CI facts,
incidents, telemetry.

## The rule

- This repo never imports, names or installs anything of the hub. With no adapter set, nothing changes: a
  standalone install reaches this machine only.
- The hub holds no channel behaviour. It supplies an adapter and a transport.

## The interface

The core runs on both ends. The adapter only carries a call to another machine:

```js
// CHANNELS_ADAPTER=/abs/path.mjs, default export createBackend({ machine, dir })
{
  id, features,
  machines(),                              // → [{ name, connected }]
  call(machine, op, args, { timeout }),    // → the JSON that op answers
}
```

On the far machine the transport runs this repo's `channels worker <op>` (JSON on stdin and stdout) from a
checkout it keeps at the version the caller names. The worker has a store of its own there that mirrors just the
tasks that machine runs, and it runs the core's ordinary start, read, send, approve, rename, dismiss, state,
transcript, file and shell code against it. So a change to any of those, near or far, is made once, here.

The home server keeps one store. Where a task on another machine stands is cached beside it, so `list` and the web
app never wait on the network.

## Steps

Each ships alone and is checked live on a throwaway channel.

1. Done: the backend seam (v2.7) and store compatibility (v2.8.1).
2. Install on Linux with no terminal app: systemd units for the tick, session host and web app, `--adapter`,
   updating itself from releases.
3. Other machines in the core: `channels worker`, the narrower adapter, remote start, read, send, approve,
   rename, dismiss, states and files, the chat prompt's machine paragraph.
4. Hub: the adapter and the transport. Proven on a scratch store on the home server, with a throwaway channel and
   a task on another machine.
5. Home server: the real store moves to the core. Way back: the hub's wrapper and units are restored; both read
   the same store.
6. Hub: delete the second copy and the vendored files. A check there fails if channel logic comes back, and both
   repos' CLAUDE.md say where it lives.
7. Proof: a small change released here shows up on the home server with no change to the hub.

## Decisions

- The home server follows releases by itself, as a standalone install does. Machines it reaches follow the version
  it runs.
- Dropped with the move: the hub's `send --peer` and `--note`, and its two-step move of a task to another
  machine's host (it protected the Herdr panel, which is going).
