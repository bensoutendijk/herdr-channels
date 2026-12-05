#!/usr/bin/env node
// The session host as a service: `node bin/host/main.mjs --dir <store> [--sidekick <command>]`. A LaunchAgent (on Linux, a
// systemd user service) keeps it running (install.mjs) and starts it again whenever it ends, so it is apart from the web server and from updates:
// those restart nothing that runs here.
//
// - Updates wait: when the host's own code on disk changes, it ends once every session is idle with nothing under way,
//   and is started again on the new code.
// - Asked to stop (SIGTERM), it takes no new turn and ends when every session is idle. A second signal ends it now;
//   the next start brings back what was cut off.
// - The sidekick is a command run beside it and kept running (`channels attend`: what a channel's chat needs besides
//   its session). It changes with most releases and holds nothing, so it restarts freely.
import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloneVersion } from '../release.mjs';
import { createHost } from './host.mjs';
import { hostClient } from './client.mjs';
import { loadSdk } from './runner.mjs';
import { serveHost } from './server.mjs';
import { logFile, socketPath, writeJournal, readJournal } from './store.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CODE = resolve(HERE, '..', '..');
const RESTART = 75;
const MARK = '__channels_env__';

// What the host's own code is, as one id: its files and the packages it runs. Not the rest of channels.
export function hostCode(repo = CODE) {
  const h = createHash('sha256');
  const add = (f) => { try { h.update(readFileSync(f)); } catch { /* being replaced */ } };
  try { for (const n of readdirSync(join(repo, 'bin', 'host')).sort()) add(join(repo, 'bin', 'host', n)); } catch { /* being replaced */ }
  add(join(repo, 'package-lock.json'));
  return h.digest('hex').slice(0, 12);
}

// The environment the person's shell gives: a service starts with almost none, and a session needs their PATH and
// settings as a terminal would have them. Answers the process's own when the shell won't say.
export function shellEnv(base = process.env) {
  return new Promise((done) => {
    const shell = base.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
    execFile(shell, ['-ilc', `printf '${MARK}\\0'; env -0`], { env: base, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }, (err, out) => {
      const text = `${out ?? ''}`;
      const at = text.indexOf(`${MARK}\0`);
      if (at < 0) return done({ ...base });
      const env = { ...base };
      for (const pair of text.slice(at + MARK.length + 1).split('\0')) {
        const i = pair.indexOf('=');
        if (i > 0) env[pair.slice(0, i)] = pair.slice(i + 1);
      }
      return done(env);
    });
  });
}

export const sidekickWait = (failures) => Math.min(5000 * 2 ** Math.max(0, failures - 3), 600_000);

function parse(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) out[argv[i].replace(/^--/, '')] = argv[i + 1];
  return out;
}

export async function main(argv = process.argv.slice(2)) {
  const args = parse(argv);
  if (!args.dir) { console.error('usage: node bin/host/main.mjs --dir <store> [--sidekick <script>]'); return 2; }
  const dir = resolve(args.dir);
  const home = homedir();
  writeJournal(dir, readJournal(dir)); // the folder, and proof it can be written
  try { if (statSync(logFile(dir)).size > 5 * 1024 * 1024) renameSync(logFile(dir), `${logFile(dir)}.1`); } catch { /* none yet */ }
  const log = (m) => { try { appendFileSync(logFile(dir), `${new Date().toISOString()} [${process.pid}] ${m}\n`); } catch { /* no log */ } };

  // One host for a store.
  const socket = socketPath(dir);
  if (await hostClient(dir, { socket, timeout: 3000 }).running()) { console.error('The session host is running already.'); return 0; }

  let env = await shellEnv();
  let envAt = Date.now();
  // The shell is asked again now and then, so a tool installed since is found by the next session.
  const currentEnv = () => {
    if (Date.now() - envAt > 10 * 60_000) { envAt = Date.now(); shellEnv().then((e) => { env = e; }); }
    return env;
  };
  const code = hostCode();
  const host = createHost({ dir, home, env: currentEnv, query: loadSdk, log });
  const server = serveHost({ host, socket, about: { code, version: cloneVersion(CODE), node: process.version }, log });
  await server.listen();
  log(`listening at ${socket}`);
  await host.start();

  let sidekick = null;
  let sidekickAt = 0;
  let failures = 0;
  let over = false;
  const startSidekick = () => {
    if (over || !args.sidekick) return;
    sidekickAt = Date.now();
    // The installed `channels` command (a shell script), or a script for this node.
    const [cmd, first] = args.sidekick.endsWith('.mjs') ? [process.execPath, [args.sidekick]] : [args.sidekick, []];
    sidekick = spawn(cmd, [...first, 'attend'], { env: { ...currentEnv(), CHANNELS_DIR: dir }, stdio: ['ignore', 'ignore', 'pipe'] });
    sidekick.stderr.on('data', (d) => log(`attend: ${`${d}`.trim().slice(0, 500)}`));
    sidekick.on('error', (err) => log(`attend didn’t start: ${err.message}`));
    sidekick.on('exit', (status) => {
      sidekick = null;
      if (over) return;
      // It ends itself to start again on new code. Anything else is tried again after a moment, and one that keeps
      // ending at once less and less often: without it no notice or routine goes out, so it is never given up.
      const ran = Date.now() - sidekickAt;
      failures = ran > 60_000 || status === RESTART ? 0 : failures + 1;
      const wait = status === RESTART && ran > 5000 ? 200 : sidekickWait(failures);
      setTimeout(startSidekick, wait).unref();
    });
  };
  startSidekick();

  return new Promise((done) => {
    const finish = (why) => {
      if (over) return;
      over = true;
      log(`ending: ${why}`);
      try { sidekick?.kill('SIGTERM'); } catch { /* gone */ }
      host.stop();
      server.close();
      done(0);
    };
    let seen = null;
    const watch = setInterval(async () => {
      const now = hostCode();
      if (now === code) { seen = null; return; }
      // Two looks in a row: an update moves files one at a time. Then only once nothing is under way.
      if (seen !== now) { seen = now; return; }
      if (!host.quiet()) return;
      clearInterval(watch);
      await host.drain();
      finish('the host’s code changed');
    }, 5000);
    let asked = 0;
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
      process.on(signal, () => {
        asked += 1;
        clearInterval(watch);
        if (asked > 1 || signal === 'SIGINT') { finish(`${signal}`); return; }
        log('asked to stop: waiting for what is under way');
        host.drain().then(() => finish('everything is idle'));
      });
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // A session's own claude is this process's child: ending here ends them, which a service manager does anyway.
  main().then((code) => process.exit(code), (err) => { console.error(err?.stack ?? err); process.exit(1); });
}
