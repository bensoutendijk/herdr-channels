// Where `channels` reaches machines other than this one: its backend (docs/one-system.md, "The interface the core
// defines"). The core owns every channel behaviour and every word a person or a chat reads. A backend only moves
// facts to and from another machine.
//
// Without CHANNELS_ADAPTER, the backend is the local one (./local.mjs): this machine, nothing else, as every install
// of this repo has always been. With it, CHANNELS_ADAPTER is the absolute path of an .mjs module whose default
// export is createBackend({ machine, dir }) → a backend. This repo ships no adapter and names none.
//
// A backend has:
//   id                          one word, for messages
//   features                    capability words it adds to `capabilities --json` (lowercase words with dashes)
//   machines()                  → [{ name, connected }]: every machine it reaches, this one included
//   call(machine, op, args, { timeout })  → the answer of `op` on that machine. Optional: without it no other
//                               machine can be worked with. The far end of it is this repo's `channels worker serve`
//                               (bin/remote.mjs), which the backend's transport runs there.
// It is created with { machine, dir, version }: this machine's name, the store, and this install's version, which a
// transport can bring the far end to.
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createBackend as localBackend } from './local.mjs';

export const REMOTE_METHODS = ['call'];
const FEATURE = /^[a-z][a-z0-9-]{0,39}$/;

export class BackendError extends Error {}

// The backend for this run. `env` is the process's environment, `machine` this machine's name.
export async function loadBackend({ env = process.env, machine, dir = null, version = null } = {}) {
  const path = `${env.CHANNELS_ADAPTER ?? ''}`.trim();
  if (!path) return checkBackend(localBackend({ machine, dir }), 'the local backend');
  if (!isAbsolute(path) || !path.endsWith('.mjs')) throw new BackendError(`CHANNELS_ADAPTER is the absolute path of an .mjs module (got "${path}").`);
  let mod;
  try {
    mod = await import(pathToFileURL(path).href);
  } catch (err) {
    throw new BackendError(`The adapter in CHANNELS_ADAPTER (${path}) didn't load: ${err?.message ?? err}`);
  }
  if (typeof mod.default !== 'function') throw new BackendError(`The adapter in CHANNELS_ADAPTER (${path}) has no default export createBackend({ machine, dir }).`);
  return checkBackend(await mod.default({ machine, dir, version }), `the adapter in CHANNELS_ADAPTER (${path})`);
}

// What a backend must be. Refused whole, with what is wrong, so a broken adapter says so on every command.
export function checkBackend(b, what = 'the backend') {
  const bad = (why) => { throw new BackendError(`${what} isn't a channels backend: ${why}.`); };
  if (!b || typeof b !== 'object') bad('createBackend gave no object');
  if (typeof b.id !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(b.id)) bad('its id is one lowercase word');
  if (!Array.isArray(b.features) || !b.features.every((f) => typeof f === 'string' && FEATURE.test(f))) bad('its features are lowercase words');
  if (typeof b.machines !== 'function') bad('it has no machines()');
  for (const m of REMOTE_METHODS) if (b[m] != null && typeof b[m] !== 'function') bad(`its ${m} isn't a function`);
  return b;
}

// The machines a backend reaches besides this one, by name (lowercase).
export async function otherMachines(backend, machine) {
  const list = await backend.machines();
  if (!Array.isArray(list)) throw new BackendError(`${backend.id}'s machines() gave no list.`);
  return new Set(list.map((m) => `${m?.name ?? ''}`.toLowerCase()).filter((n) => n && n !== machine));
}
