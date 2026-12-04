# One system: herdr-channels is the core, the hub is an adapter

> Written before the Herdr mod and the terminal parts were removed; channels is used in the web app now.

Status: done, 2026-12-04. Replaces the plan of 2026-11-30 (a wide per-method adapter), which predates
the web app and the session host.

## Why

There were two implementations of channels: this repo, and a second copy in the hub that runs the home server.
Every feature and fix was built twice. Now behaviour lives only here, and the home server gets it by an ordinary
update. The hub's copy is deleted.

## What the hub has

Reaching other machines (registry, transport, its client there), the tools for the owner's chat app that manage
sessions, reports to that app about sessions in no channel, PR and CI facts, incidents, telemetry. About channels it
only asks this command: `channels list --all --json` for which sessions are a channel's, `channels send` for a
message to a task, and the session host's API for a session it runs.

## The rule

- This repo never imports, names or installs anything of the hub. With no adapter set, nothing changes: a
  standalone install reaches this machine only.
- The hub holds no channel behaviour. It supplies an adapter and a transport.

## The interface

The core runs on both ends. The adapter only carries a call to another machine:

```js
// CHANNELS_ADAPTER=/abs/path.mjs, default export createBackend({ machine, dir, version })
{
  id, features,
  machines(),                              // → [{ name, connected }]
  call(machine, op, args, { timeout }),    // → the JSON that op answers
}
```

On the far machine the transport runs this repo’s `channels worker serve` (JSON lines on stdin and stdout) from a
checkout it keeps at the version the caller names. The worker has a store of its own there that mirrors just the
tasks that machine runs, and it runs the core's ordinary start, read, send, approve, rename, dismiss, state,
transcript, file and shell code against it. So a change to any of those, near or far, is made once, here.

The home server keeps one store. Where a task on another machine stands is cached beside it, so `list` and the web
app never wait on the network.

## How the home server runs it

It is an ordinary Linux install of this repo (`node install.mjs … --adapter <the hub's adapter>`), updating itself
from releases. Machines it reaches follow the version it runs. A check in the hub fails if channel logic is added
there again.

## Decisions

- The home server follows releases by itself, as a standalone install does. Machines it reaches follow the version
  it runs.
- Dropped with the move: the hub's `send --peer` and `--note`, and its two-step move of a task to another
  machine's host (it protected the Herdr panel, which is going).
