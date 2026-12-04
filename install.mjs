#!/usr/bin/env node
// Installs herdr-channels on this computer (macOS, or Linux with systemd), from this clone:
//   node install.mjs [--bin <dir>] [--store <dir>] [--projects <dir>] [--by <who>] [--label <label>] [--remote-control | --no-remote-control] [--cloud | --no-cloud] [--codex | --no-codex] [--adapter <path.mjs>] [--machine <name>] [--web-listen <127.x.y.z>] [--web-origin <url>] [--no-timer] [--no-host] [--no-web] [--web-port <n>] [--dry-run]
//   node install.mjs --uninstall [--bin <dir>] [--label <label>]
//
// Channels is used in the web app. Earlier versions also added a mod and a layout to the Herdr app (--app-home, else
// $HERDR_APP_HOME, else ~/.config/herdr-app): an install takes those out, and the options those installs were given
// (--app-home, --chat-mod, --herdr, --no-switch, and the form for a store on another machine, --on) are still
// accepted, so that an update, which installs again with the recorded options, works.
//
// 1. Writes `channels` into --bin (default ~/.local/bin): a small sh script that runs bin/channels.mjs in this
//    clone with the node running this install, with the store and projects folder it was given. Keep the clone
//    where it is; `git pull` updates the command.
// 2. Removes what an earlier install added to the Herdr app for this command (a mod folder marked with
//    .herdr-channels.json, and its layout), and the task cards mod it copied for the chats.
// 3. Adds the routines timer: a launchd user agent (~/Library/LaunchAgents/<label>.plist, label
//    dev.herdr-channels.tick unless --label says otherwise) that runs `channels tick` every minute and once when the
//    Mac wakes. --no-timer leaves it out.
//    On Linux, steps 3 and 4 write systemd user units instead (in ~/.config/systemd/user: <label>.service and .timer,
//    and <label, without .tick>.host.service and .web.service), enable and start them. Those units run while the
//    person is logged in, or always after `loginctl enable-linger`.
// 4. Adds the session host (bin/host/): a launchd agent of its own (<label, without .tick>.host) that runs the chats
//    and tasks, and the Agent SDK it needs (`npm ci` in this clone). --no-host (or --no-timer) leaves it out.
//    With it, a third agent keeps the web app running from login on (--no-web leaves that out; --web-port moves it).
// 4b. Settings of the person's own, each kept by an install that doesn't name it (an empty value clears it):
//    --adapter and --machine go into the command (CHANNELS_ADAPTER, CHANNELS_MACHINE); --web-listen and --web-origin
//    to the web app's service (`channels web --listen --origin`), and are noted in the command for the next install.
// 5. Remote Control (off unless asked for): with --remote-control the command gets CHANNELS_REMOTE_CONTROL=1, which
//    only tasks run as `claude --bg` sessions use. --no-remote-control turns it off again; an install with neither
//    keeps what the command had. Claude Code's own settings are never touched.
// 6. Cloud tasks (off unless asked for, and never asked about): with --cloud the command gets CHANNELS_CLOUD=1, and
//    `channels start --cloud` runs tasks as Claude Code cloud sessions at claude.ai/code. It rides on Claude Code's
//    private sessions API and reads Claude Code's stored claude.ai login (see the README, "Cloud tasks"). --no-cloud
//    turns it off again; an install with neither keeps what the command had. Claude Code's settings are never touched.
// 6b. Codex tasks (on when `codex` is found, unless --no-codex): the command gets CHANNELS_CODEX, and `channels start
//    --harness codex` (or a channel's default) runs a task on OpenAI's Codex CLI, in Codex's own background service
//    (see the README, "Codex tasks"). An install with neither flag keeps what the command had; a command from before
//    Codex tasks gets them when codex is found. Codex's settings are never touched.
// 7. Stamps the build (build.json in the store: an id over the code and the command's settings, and the version, from
//    the clone's release tag). The session host takes new code up by itself once its sessions are idle. It also
//    records the options it was given (install.json in the store), so `channels update` can install a newer release
//    the same way: bin/release.mjs.
// --uninstall takes out what an install put in: the services, the command and anything an earlier version added to the
// Herdr app. It never touches anything it didn't install, nor the channel store or any Claude Code session.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, closeSync, constants, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloneVersion, HERE_NAME, writeInstall } from './bin/release.mjs';
import { FEED, FEED_ID, feedApproved, feedInstalled, policyDir } from './bin/feed.mjs';

const REPO = dirname(fileURLToPath(import.meta.url));
const MARK = '# herdr-channels: written by install.mjs';
// Marks a Herdr mod folder (or the chats' cards mod) that an earlier version of this repo installed.
const MOD_MARK = '.herdr-channels.json';

const usage = 'usage: node install.mjs [--bin <dir>] [--store <dir>] [--projects <dir>] [--by <who>] [--label <label>] [--remote-control | --no-remote-control] [--cloud | --no-cloud] [--codex | --no-codex] [--adapter <path.mjs>] [--machine <name>] [--no-timer] [--no-host] [--no-web] [--web-port <n>] [--web-listen <127.x.y.z>] [--web-origin <url>] [--dry-run]\n       node install.mjs --uninstall [--bin <dir>] [--label <label>]';
export const LABEL = 'dev.herdr-channels.tick';

export function parse(argv, env = process.env, home = homedir()) {
  const o = { appHome: env.HERDR_APP_HOME || join(home, '.config', 'herdr-app'), bin: join(home, '.local', 'bin'), chatMod: join(home, '.local', 'share', 'herdr-channels', 'chat-mod'), store: join(home, '.local', 'state', 'herdr-channels'), projects: join(home, 'projects'), by: 'user', dryRun: false, timer: true, host: true, web: true, webPort: null, uninstall: false, label: LABEL, remote: null, cloud: null, codex: null, on: null, command: null, local: null, name: null, adapter: null, machine: null, webListen: null, webOrigin: null };
  const valued = { '--app-home': 'appHome', '--bin': 'bin', '--chat-mod': 'chatMod', '--store': 'store', '--projects': 'projects', '--by': 'by', '--label': 'label', '--on': 'on', '--command': 'command', '--local': 'local', '--name': 'name', '--adapter': 'adapter', '--machine': 'machine', '--web-listen': 'webListen', '--web-origin': 'webOrigin' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    // Herdr-era options with no value: accepted, and nothing to do.
    if (a === '--no-switch' || a === '--herdr') continue;
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--no-timer') o.timer = false;
    else if (a === '--no-host') o.host = false;
    else if (a === '--no-web') o.web = false;
    else if (a === '--web-port') {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1024 || n > 65535) throw new Error(`--web-port is a number from 1024 to 65535.\n${usage}`);
      o.webPort = n;
    }
    else if (a === '--uninstall') o.uninstall = true;
    else if (a === '--remote-control') o.remote = true;
    else if (a === '--no-remote-control') o.remote = false;
    else if (a === '--cloud') o.cloud = true;
    else if (a === '--no-cloud') o.cloud = false;
    else if (a === '--codex') o.codex = true;
    else if (a === '--no-codex') o.codex = false;
    else if (a === '-h' || a === '--help') { console.log(usage); process.exit(0); }
    else if (valued[a]) {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value.\n${usage}`);
      o[valued[a]] = argv[++i];
    } else throw new Error(`Unknown option ${a}.\n${usage}`);
  }
  const expand = (p) => resolve(p === '~' ? home : p.startsWith('~/') ? join(home, p.slice(2)) : p);
  // --on (an earlier install for a store on another machine) is only ever taken out again: nothing else of it is read.
  for (const k of ['appHome', 'bin', 'store', 'chatMod', ...(o.on ? [] : ['projects'])]) o[k] = expand(o[k]);
  if (o.on != null) return o;
  // An empty value clears what the command had.
  if (o.adapter) {
    if (!(isAbsolute(o.adapter) || o.adapter.startsWith('~/')) || !o.adapter.endsWith('.mjs') || o.adapter.includes('}')) throw new Error('--adapter is the absolute path of an .mjs module.');
    o.adapter = expand(o.adapter);
  }
  if (o.machine && !/^[a-z0-9][a-z0-9.-]{0,62}$/.test(o.machine)) throw new Error('--machine is this computer\'s name in the store: small letters, digits, dots and dashes.');
  if (o.webListen && !/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(o.webListen)) throw new Error('--web-listen is an address of this computer\'s own, like 127.0.0.2.');
  if (o.webOrigin) {
    let u = null;
    try { u = new URL(o.webOrigin); } catch { /* below */ }
    if (!u || !/^https?:$/.test(u.protocol) || u.pathname !== '/' || u.search || u.username) throw new Error(`--web-origin is the address the app is reached at, like https://server.example.ts.net:4780 (got "${o.webOrigin}").`);
    o.webOrigin = u.origin;
  }
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(o.by)) throw new Error('--by is one short lowercase word, such as your first name.');
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,127}$/.test(o.label)) throw new Error('--label is a launchd label: letters, digits, dots and dashes, e.g. dev.herdr-channels.tick.');
  return o;
}

const executable = (p) => { try { accessSync(p, constants.X_OK); return statSync(p).isFile(); } catch { return false; } };

// A program's path: on PATH, or where its installer usually puts it.
export function findProgram(name, { env = process.env, home = homedir() } = {}) {
  const dirs = [...`${env.PATH ?? ''}`.split(delimiter), join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', join(home, '.claude', 'local'), '/usr/bin'];
  for (const d of dirs) if (d && executable(join(d, name))) return join(d, name);
  return null;
}

// Whether the installed command has Remote Control on: null when there is no command from this install yet.
export function installedRemote(bin) {
  try {
    const text = readFileSync(join(bin, 'channels'), 'utf8');
    return text.includes(MARK) ? /CHANNELS_REMOTE_CONTROL:-1/.test(text) : null;
  } catch { return null; }
}

// Whether the installed command has cloud tasks on: null when there is no command from this install yet.
export function installedCloud(bin) {
  try {
    const text = readFileSync(join(bin, 'channels'), 'utf8');
    return text.includes(MARK) ? /CHANNELS_CLOUD:-1/.test(text) : null;
  } catch { return null; }
}

// Whether the installed command has Codex tasks on: null when there is no command from this install yet, or one from
// before Codex tasks (it says neither).
export function installedCodex(bin) {
  try {
    const text = readFileSync(join(bin, 'channels'), 'utf8');
    if (!text.includes(MARK)) return null;
    return /CHANNELS_CODEX:-1/.test(text) ? true : /CHANNELS_CODEX:-0/.test(text) ? false : null;
  } catch { return null; }
}

// The settings of the person's own the installed command has: --adapter and --machine as it exports them, and the web
// app's --web-listen and --web-origin as it notes them.
export function installedOwn(bin) {
  let text = '';
  try { text = readFileSync(join(bin, 'channels'), 'utf8'); } catch { /* none yet */ }
  if (!text.includes(MARK)) text = '';
  const exported = (name) => new RegExp(`^export ${name}="\\$\\{${name}:-(.*)\\}"$`, 'm').exec(text)?.[1].replace(/\\(["\\$`])/g, '$1') ?? null;
  const noted = (name) => new RegExp(`^# ${name}: (\\S+)$`, 'm').exec(text)?.[1] ?? null;
  return { adapter: exported('CHANNELS_ADAPTER'), machine: exported('CHANNELS_MACHINE'), webListen: noted('web-listen'), webOrigin: noted('web-origin') };
}

const sq = (s) => `'${`${s}`.replace(/'/g, `'\\''`)}'`;

export function wrapperText({ node, script, store, projects, path, remote = false, cloud = false, codex = false, adapter = null, machine = null, webListen = null, webOrigin = null }) {
  const keep = (name, value) => (value ? [`export ${name}="\${${name}:-${`${value}`.replace(/["\\$`]/g, '\\$&')}}"`] : []);
  return [
    '#!/bin/sh',
    MARK,
    `# Runs ${script}. Install again to change what it says.`,
    `export PATH=${sq(path)}:"$PATH"`,
    `export CHANNELS_DIR="\${CHANNELS_DIR:-${store.replace(/["\\$`]/g, '\\$&')}}"`,
    `export CHANNELS_PROJECTS="\${CHANNELS_PROJECTS:-${projects.replace(/["\\$`]/g, '\\$&')}}"`,
    'export CHANNELS_BIN="$0"',
    // Remote Control for the chats and tasks channels starts: install.mjs --remote-control, --no-remote-control.
    ...keep('CHANNELS_REMOTE_CONTROL', remote ? '1' : null),
    // Cloud tasks (channels start --cloud): install.mjs --cloud, --no-cloud.
    ...keep('CHANNELS_CLOUD', cloud ? '1' : null),
    // Codex tasks (channels start --harness codex): install.mjs --codex, --no-codex. Written either way, so an update
    // keeps an install's "off".
    ...keep('CHANNELS_CODEX', codex ? '1' : '0'),
    // This install's own: --adapter, --machine, and the web app's --web-listen and --web-origin (noted for the next).
    ...keep('CHANNELS_ADAPTER', adapter),
    ...keep('CHANNELS_MACHINE', machine),
    ...(webListen ? [`# web-listen: ${webListen}`] : []),
    ...(webOrigin ? [`# web-origin: ${webOrigin}`] : []),
    `exec ${sq(node)} ${sq(script)} "$@"`,
    '',
  ].join('\n');
}

// The mods (and layouts) an earlier install added to the Herdr app that `match` says are meant, removed. Herdr is left
// showing its own layout.
function dropMods(appHome, match) {
  const gone = [];
  let mods = [];
  try { mods = readdirSync(join(appHome, 'mods')); } catch { return gone; }
  for (const name of mods) {
    const dir = join(appHome, 'mods', name);
    let mine = null;
    let config = '';
    try { mine = JSON.parse(readFileSync(join(dir, MOD_MARK), 'utf8')); } catch { continue; }
    try { config = readFileSync(join(dir, 'config.js'), 'utf8'); } catch { /* none */ }
    if (!match({ name, config })) continue;
    const layout = mine.layout || name;
    rmSync(join(appHome, 'layouts', `${layout}.json`), { force: true });
    rmSync(dir, { recursive: true, force: true });
    gone.push(dir);
    try {
      const file = join(appHome, 'shared.json');
      const shared = JSON.parse(readFileSync(file, 'utf8'));
      if (shared.layout === layout) { delete shared.layout; writeAtomic(file, `${JSON.stringify(shared)}\n`); }
    } catch { /* no choice recorded */ }
  }
  return gone;
}

// This command's own mods; one for a store on another machine, or another command's, stays.
export const retireMods = (appHome, wrapper) => dropMods(appHome, ({ config }) => config.includes(`"command": ${JSON.stringify(wrapper)}`));

// The mod an earlier install for a store on another machine (--on) added, under its --name when it was given one.
export const retireRemoteMods = (appHome, on, name = null) => dropMods(appHome, (m) => (!name || m.name === name) && m.config.includes(`"on": ${JSON.stringify(on)}`));

// The task cards mod an earlier install copied for the chats: gone, when it is this install's.
function removeChatMod(dir) {
  if (existsSync(join(dir, MOD_MARK))) rmSync(dir, { recursive: true, force: true });
}

// The build: everything under bin/, and the command's settings (the wrapper).
export function buildId(repo, wrapper) {
  const h = createHash('sha256');
  const walk = (d) => {
    let names = [];
    try { names = readdirSync(d).sort(); } catch { return; }
    for (const n of names) {
      const f = join(d, n);
      if (n === 'types' || n === 'node_modules') continue;
      if (statSync(f).isDirectory()) walk(f);
      else h.update(`${f.slice(repo.length)}\n`).update(readFileSync(f)).update('\n');
    }
  };
  walk(join(repo, 'bin'));
  h.update(wrapper);
  return h.digest('hex').slice(0, 12);
}

// The clone's commit, for people to read ("3f2a1bc", "3f2a1bc+" with changes not committed); null outside git.
function commitLabel(repo) {
  const r = spawnSync('git', ['-C', repo, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', timeout: 10_000 });
  if (r.status !== 0) return null;
  const dirty = spawnSync('git', ['-C', repo, 'status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8', timeout: 10_000 });
  return `${r.stdout.trim()}${dirty.status === 0 && dirty.stdout.trim() ? '+' : ''}`;
}

function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

// ---------- the routines timer ----------

const xml = (t) => `${t}`.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// The launchd agent: `channels tick` every 60 seconds, and at load. launchd runs a timer missed while the Mac slept
// once when it wakes, which is when missed routines are caught up. HOME is set so the tick finds the same home
// (Claude Code's records) as the install did.
export function plistText({ label, wrapper, home, log }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Written by herdr-channels' install.mjs: runs the channels routines. \`node install.mjs --uninstall\` removes it. -->
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(wrapper)}</string><string>tick</string></array>
  <key>StartInterval</key><integer>60</integer>
  <key>RunAtLoad</key><true/>
  <key>EnvironmentVariables</key>
  <dict><key>HOME</key><string>${xml(home)}</string></dict>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;
}

export const plistPath = (home, label) => join(home, 'Library', 'LaunchAgents', `${label}.plist`);
const uid = () => (typeof process.getuid === 'function' ? process.getuid() : 0);
const launchctl = (args) => spawnSync('launchctl', args, { encoding: 'utf8', timeout: 20_000 });

// ---------- systemd user units (Linux) ----------

// XDG_RUNTIME_DIR is how systemctl finds the person's service manager: a shell that didn't log in may not have it.
const systemctl = (args) => spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8', timeout: 90_000, env: { ...process.env, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${uid()}` } });
export const serviceRunner = (platform = process.platform) => (platform === 'linux' ? systemctl : launchctl);
const SERVICES = ['darwin', 'linux'];
const said = (r) => `${r.stderr || r.stdout || r.error?.message || ''}`.trim();
const readOr = (file) => { try { return readFileSync(file, 'utf8'); } catch { return null; } };
export const unitPath = (home, unit) => join(home, '.config', 'systemd', 'user', unit);

// In a unit file "%" starts a specifier everywhere, and "$" a variable in ExecStart.
const unitValue = (t) => `${t}`.replace(/%/g, '%%');
const unitWord = (t) => `"${unitValue(t).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

function unitText({ about, comment, unit = [], exec, env, log, service, install = null }) {
  return [
    `# Written by herdr-channels' install.mjs: ${comment}. \`node install.mjs --uninstall\` removes it.`,
    '[Unit]',
    `Description=${unitValue(about)}`,
    ...unit,
    '',
    '[Service]',
    `ExecStart=${exec.map((w) => unitWord(w).replace(/\$/g, () => '$$')).join(' ')}`,
    ...Object.entries(env).map(([k, v]) => `Environment=${unitWord(`${k}=${v}`)}`),
    ...service,
    `StandardOutput=append:${unitValue(log)}`,
    `StandardError=append:${unitValue(log)}`,
    ...(install ? ['', '[Install]', `WantedBy=${install}`] : []),
    '',
  ].join('\n');
}

// Makes systemd read what changed, has the unit start with the person's session, and (re)starts it. With `wait` false
// systemd finishes a stop that takes as long as a turn does on its own. Answers the first call that failed.
function loadUnit(run, unit, { wait = true } = {}) {
  for (const args of [['daemon-reload'], ['enable', unit], ['restart', ...(wait ? [] : ['--no-block']), unit]]) {
    const r = run(args);
    if (r.status !== 0) return r;
  }
  return { status: 0 };
}

// The routines timer on Linux: a oneshot service that runs `channels tick`, and a timer that starts it at once, every
// minute, and once after a time the computer was off. KillMode=process: what a tick starts and leaves running (a send
// waiting its turn, a restart of the chats) outlives it.
export function tickUnits({ label, wrapper, home, path, shell, log }) {
  return {
    service: unitText({ about: 'herdr-channels: the routines that are due', comment: 'runs the channels routines', exec: [wrapper, 'tick'], env: { HOME: home, PATH: path, SHELL: shell }, log, service: ['Type=oneshot', 'KillMode=process'] }),
    timer: [
      "# Written by herdr-channels' install.mjs: runs the channels routines every minute. `node install.mjs --uninstall` removes it.",
      '[Unit]',
      'Description=herdr-channels: the routines timer',
      '',
      '[Timer]',
      'OnActiveSec=1',
      'OnCalendar=minutely',
      'AccuracySec=1',
      'Persistent=true',
      `Unit=${label}.service`,
      '',
      '[Install]',
      'WantedBy=timers.target',
      '',
    ].join('\n'),
  };
}

function installUnitTimer({ label, wrapper, store, home, path, shell, run }) {
  const service = unitPath(home, `${label}.service`);
  const timer = unitPath(home, `${label}.timer`);
  mkdirSync(dirname(timer), { recursive: true });
  mkdirSync(store, { recursive: true });
  const text = tickUnits({ label, wrapper, home, path, shell, log: join(store, 'systemd.log') });
  writeAtomic(service, text.service);
  writeAtomic(timer, text.timer);
  const r = loadUnit(run, `${label}.timer`);
  return { plist: timer, state: r.status === 0 ? `started as ${label}.timer, every minute` : `written, but systemctl --user couldn't load it: ${said(r)}` };
}

// Whether the person's services run with nobody logged in (null when it can't be told).
export function lingering(run = spawnSync) {
  let who;
  try { who = userInfo().username; } catch { return null; }
  const r = run('loginctl', ['show-user', who, '--property=Linger'], { encoding: 'utf8', timeout: 10_000 });
  const m = /^Linger=(yes|no)$/m.exec(`${r?.stdout ?? ''}`);
  return m ? m[1] === 'yes' : null;
}

// Writes the agent's plist and (re)loads it. Answers what happened, for the summary.
// `plist` in what these answer is the service's file: a launchd plist, or a systemd unit.
export function installTimer({ label, wrapper, store, home, path = '/usr/local/bin:/usr/bin:/bin', shell = '/bin/sh', platform = process.platform, run = serviceRunner(platform) }) {
  if (!SERVICES.includes(platform)) return { plist: null, state: 'not added: it needs launchd or systemd, so routines run only when `channels tick` is run' };
  if (platform === 'linux') return installUnitTimer({ label, wrapper, store, home, path, shell, run });
  const plist = plistPath(home, label);
  mkdirSync(dirname(plist), { recursive: true });
  mkdirSync(store, { recursive: true });
  writeAtomic(plist, plistText({ label, wrapper, home, log: join(store, 'launchd.log') }));
  run(['bootout', `gui/${uid()}/${label}`]);
  const r = run(['bootstrap', `gui/${uid()}`, plist]);
  return { plist, state: r.status === 0 ? `loaded as ${label}, every minute` : `written, but launchctl couldn't load it: ${`${r.stderr || r.stdout || ''}`.trim()}` };
}

// ---------- the web app, kept running ----------
//
// With the session host, the web app is the front end, so a launchd agent of its own keeps `channels web` running from
// login on. `channels web --stop` ends it cleanly and launchd leaves it ended; a crash starts it again.

export const webLabel = (label) => `${label.replace(/\.tick$/, '')}.web`;
export const WEB_PORT = 4780;

// The options the web app's service is started with.
const webOptions = ({ port, listen, origin }) => [...(port === WEB_PORT ? [] : ['--port', `${port}`]), ...(listen ? ['--listen', listen] : []), ...(origin ? ['--origin', origin] : [])];
// The command's own settings (--adapter, --machine) as one mark in the web service's file: a server that runs holds
// the ones it started with, so it is started again when they change.
export const stampOf = (adapter, machine) => (adapter || machine ? createHash('sha256').update(`${adapter ?? ''}\n${machine ?? ''}`).digest('hex').slice(0, 12) : null);

export function webPlistText({ label, wrapper, home, path, port, log, listen = null, origin = null, stamp = null }) {
  const words = [wrapper, 'web', ...webOptions({ port, listen, origin })].map((w) => `<string>${xml(w)}</string>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Written by herdr-channels' install.mjs: keeps the web app running. \`node install.mjs --uninstall\` removes it. -->${stamp ? `\n<!-- settings ${stamp} -->` : ''}
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array>${words}</array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>EnvironmentVariables</key>
  <dict><key>HOME</key><string>${xml(home)}</string><key>PATH</key><string>${xml(path)}</string><key>CHANNELS_WEB_SERVICE</key><string>1</string></dict>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;
}

export function webUnitText({ label, wrapper, home, path, shell, port, log, listen = null, origin = null, stamp = null }) {
  return unitText({
    about: 'herdr-channels: the web app',
    comment: `keeps the web app running${stamp ? ` (settings ${stamp})` : ''}`,
    unit: ['StartLimitIntervalSec=0'],
    exec: [wrapper, 'web', ...webOptions({ port, listen, origin })],
    env: { HOME: home, PATH: path, SHELL: shell, CHANNELS_WEB_SERVICE: '1', CHANNELS_WEB_UNIT: `${label}.service` },
    log,
    // KillMode=process: an update the app started restarts this very service, and has to outlive that.
    service: ['Restart=always', 'RestartSec=10', 'KillMode=process'],
    install: 'default.target',
  });
}

// Writes the web app's agent and loads it. One loaded as it should be is left alone (the app restarts its own server
// on new code). A `channels web` you started by hand makes way for it; one started with options of your own (another
// port or address) is yours, and nothing is added beside it.
export function installWeb({ label, script, wrapper, store, home, path, shell = '/bin/sh', port = WEB_PORT, listen = null, origin = null, stamp = null, platform = process.platform, run = serviceRunner(platform), servers = webServers, stop = (w) => spawnSync(w, ['web', '--stop'], { timeout: 20_000 }), kill = (pid) => process.kill(pid, 'SIGTERM'), wait = pause }) {
  if (!SERVICES.includes(platform)) return { plist: null, port, state: 'not added: it needs launchd or systemd. Start it with `channels web`' };
  const linux = platform === 'linux';
  const name = webLabel(label);
  const unit = `${name}.service`;
  const plist = linux ? unitPath(home, unit) : plistPath(home, name);
  const text = (linux ? webUnitText : webPlistText)({ label: name, wrapper, home, path, shell, port, listen, origin, stamp, log: join(store, 'web.log') });
  const was = readOr(plist);
  const target = `gui/${uid()}/${name}`;
  const loaded = run(linux ? ['is-active', unit] : ['print', target]).status === 0;
  const url = [`http://${listen && listen !== '127.0.0.1' ? listen : 'localhost'}:${port}`, ...(origin ? [origin] : [])].join(' and ');
  if (loaded && was === text) {
    // Stopped by hand since it was loaded: an install starts it again.
    run(linux ? ['enable', unit] : ['kickstart', target]);
    return { plist, port, state: `${url}, kept running as ${name}` };
  }
  let running = [];
  // The service's own processes are replaced with it.
  try { running = servers({ script }).filter((s) => s.store === store && s.pid !== process.pid && !s.args.includes('--stop') && !(loaded && s.service)); } catch { /* none seen */ }
  const ours = { '--port': `${port}`, '--listen': listen, '--origin': origin };
  const own = running.find((s) => s.args.some((a, i) => a.startsWith('--') && a !== '--open' && ours[a] !== s.args[i + 1]));
  if (own) return { plist: null, port, state: `not added: \`channels web ${own.args.join(' ')}\` is running with options of your own` };
  mkdirSync(dirname(plist), { recursive: true });
  mkdirSync(store, { recursive: true });
  writeAtomic(plist, text);
  if (loaded) { if (!linux) run(['bootout', target]); }
  else if (running.length) {
    stop(wrapper);
    // A server whose command was killed under it has nothing for --stop to reach.
    for (const s of running) { try { kill(s.pid); } catch { /* gone */ } }
    wait(1000);
  }
  let r;
  if (linux) r = loadUnit(run, unit);
  else {
    r = run(['bootstrap', `gui/${uid()}`, plist]);
    for (let i = 0; i < 20 && r.status !== 0 && loaded; i++) { wait(500); r = run(['bootstrap', `gui/${uid()}`, plist]); }
  }
  return { plist, port, state: r.status === 0 ? `${url}, kept running as ${name} from now on (it starts at login)` : `written, but ${linux ? 'systemctl --user' : 'launchctl'} couldn't load it: ${said(r)}` };
}

// ---------- the session host ----------
//
// bin/host/main.mjs, kept running by a launchd agent of its own: it runs the chats and tasks. It is apart
// from the timer and the web app, and an install or update never restarts it while a session is at work: its own code
// changing is something it sees, and acts on once everything is idle.

export const hostLabel = (label) => `${label.replace(/\.tick$/, '')}.host`;

export function hostPlistText({ label, node, main, store, wrapper, home, path, log }) {
  const words = [node, main, '--dir', store, ...(wrapper ? ['--sidekick', wrapper] : [])].map((w) => `<string>${xml(w)}</string>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Written by herdr-channels' install.mjs: the session host, which runs chats and tasks. \`node install.mjs --uninstall\` removes it. -->
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array>${words}</array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>ExitTimeOut</key><integer>60</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>EnvironmentVariables</key>
  <dict><key>HOME</key><string>${xml(home)}</string><key>PATH</key><string>${xml(path)}</string></dict>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;
}

// The one package the host needs (the Agent SDK), installed beside this code when it isn't there at the version
// package.json names. Without its own copy of Claude Code: the host runs the one installed here.
export function installSdk({ node, repo = REPO, path = process.env.PATH, run = spawnSync }) {
  const read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
  const SDK = '@anthropic-ai/claude-agent-sdk';
  const want = read(join(repo, 'package.json'))?.dependencies?.[SDK];
  const have = () => read(join(repo, 'node_modules', ...SDK.split('/'), 'package.json'))?.version;
  if (want && have() === want) return { ok: true };
  const beside = join(dirname(node), 'npm');
  const npm = existsSync(beside) ? beside : findProgram('npm', { env: { PATH: path } });
  if (!npm) return { ok: false, why: 'npm wasn\'t found' };
  const r = run(npm, ['ci', '--omit=optional', '--omit=dev', '--no-audit', '--no-fund'], { cwd: repo, encoding: 'utf8', timeout: 300_000, env: { ...process.env, PATH: `${dirname(node)}:${path ?? ''}` } });
  if (r.status !== 0 || have() !== want) return { ok: false, why: `npm ci failed: ${`${r.stderr || r.stdout || r.error?.message || ''}`.trim().split('\n').slice(-3).join(' ').slice(0, 300)}` };
  return { ok: true };
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// On Linux, KillMode=mixed and no stop timeout: a stop asks the host alone, which ends once its turns have.
export function hostUnitText({ node, main, store, wrapper, home, path, shell, log }) {
  return unitText({
    about: 'herdr-channels: the session host',
    comment: 'the session host, which runs chats and tasks',
    unit: ['StartLimitIntervalSec=0'],
    exec: [node, main, '--dir', store, ...(wrapper ? ['--sidekick', wrapper] : [])],
    env: { HOME: home, PATH: path, SHELL: shell },
    log,
    service: ['Restart=always', 'RestartSec=5', 'KillMode=mixed', 'TimeoutStopSec=infinity'],
    install: 'default.target',
  });
}

// Writes the host's agent and loads it. One that is loaded as it should be is left running; one whose agent has to
// change is replaced only while nothing in it is at work.
export function installHost({ label, name: given = null, node, store, wrapper, home, path, shell = '/bin/sh', platform = process.platform, run = serviceRunner(platform), sdk = installSdk, busy = hostBusy, wait = pause }) {
  if (!SERVICES.includes(platform)) return { plist: null, state: 'not added: it needs launchd or systemd, so chats can\'t run here' };
  const got = sdk({ node, path });
  if (!got.ok) return { plist: null, state: `not added (${got.why}), so chats can't run. Install again to try once more` };
  const linux = platform === 'linux';
  const name = given ?? hostLabel(label);
  const unit = `${name}.service`;
  const plist = linux ? unitPath(home, unit) : plistPath(home, name);
  mkdirSync(dirname(plist), { recursive: true });
  mkdirSync(join(store, 'host'), { recursive: true, mode: 0o700 });
  const text = (linux ? hostUnitText : hostPlistText)({ label: name, node, main: join(REPO, 'bin', 'host', 'main.mjs'), store, wrapper, home, path, shell, log: join(store, 'host', 'host.log') });
  const was = readOr(plist);
  const target = `gui/${uid()}/${name}`;
  const loaded = run(linux ? ['is-active', unit] : ['print', target]).status === 0;
  if (loaded && was === text) {
    if (linux) run(['enable', unit]);
    return { plist, state: `running as ${name}; it takes up new code once its sessions are idle` };
  }
  if (loaded && busy(wrapper)) return { plist, state: `left running as ${name}: a session is at work. Install again once it is idle to apply what changed` };
  writeAtomic(plist, text);
  let r;
  // Not waited for: a turn that began since the look above is finished first.
  if (linux) r = loadUnit(run, unit, { wait: false });
  else {
    if (loaded) run(['bootout', target]);
    r = run(['bootstrap', `gui/${uid()}`, plist]);
    // launchd takes a moment to let go of one just booted out.
    for (let i = 0; i < 20 && r.status !== 0 && loaded; i++) { wait(500); r = run(['bootstrap', `gui/${uid()}`, plist]); }
  }
  return { plist, state: r.status === 0 ? `running as ${name}` : `written, but ${linux ? 'systemctl --user' : 'launchctl'} couldn't load it: ${said(r)}` };
}

function hostBusy(wrapper) {
  const r = spawnSync(wrapper, ['host', 'status', '--json'], { encoding: 'utf8', timeout: 20_000 });
  try { return (JSON.parse(r.stdout).sessions ?? []).some((x) => x.state !== 'idle' || x.background?.length || (x.queue?.length && !x.failed)); } catch { return false; }
}

export function uninstall(o, { home = homedir(), platform = process.platform, run = serviceRunner(platform), log = console.log } = {}) {
  const gone = [];
  if (platform === 'linux') {
    // Only units whose files are there and are this install's. The timer first, so nothing more starts.
    const [web, host] = [`${webLabel(o.label)}.service`, `${hostLabel(o.label)}.service`];
    for (const unit of [`${o.label}.timer`, web, host, `${o.label}.service`]) {
      const file = unitPath(home, unit);
      if (!existsSync(file)) continue;
      if (!readFileSync(file, 'utf8').includes("herdr-channels' install.mjs")) { log(`${file} isn't from this install; it's left alone.`); continue; }
      // The tick's service has no [Install]: its timer is what starts it.
      if (unit !== `${o.label}.service`) run(['disable', unit]);
      // The host ends once its turns have: not waited for.
      run(['stop', ...(unit === host ? ['--no-block'] : []), unit]);
      rmSync(file, { force: true });
      gone.push(file);
    }
    if (gone.length) run(['daemon-reload']);
  }
  if (platform === 'darwin') {
    for (const label of [webLabel(o.label), hostLabel(o.label), o.label]) {
      run(['bootout', `gui/${uid()}/${label}`]);
      const plist = plistPath(home, label);
      if (!existsSync(plist)) continue;
      if (!readFileSync(plist, 'utf8').includes("herdr-channels' install.mjs")) log(`${plist} isn't from this install; it's left alone.`);
      else { rmSync(plist, { force: true }); gone.push(plist); }
    }
  }
  const wrapper = join(o.bin, 'channels');
  if (existsSync(wrapper)) {
    if (readFileSync(wrapper, 'utf8').includes(MARK)) { rmSync(wrapper, { force: true }); gone.push(wrapper); } else log(`${wrapper} isn't from this install; it's left alone.`);
  }
  if (existsSync(o.chatMod)) {
    if (existsSync(join(o.chatMod, MOD_MARK))) { rmSync(o.chatMod, { recursive: true, force: true }); gone.push(o.chatMod); } else log(`${o.chatMod} isn't from this install; it's left alone.`);
  }
  gone.push(...dropMods(o.appHome, () => true));
  return gone;
}

export function install(o, { home = homedir(), env = process.env, log = console.log, platform = process.platform, run = serviceRunner(platform), sdk = installSdk, linger = lingering } = {}) {
  // The node on PATH when it is this one (Homebrew's /opt/homebrew/bin/node outlives an upgrade; the folder it
  // points into doesn't), else this one.
  const onPath = findProgram('node', { env, home });
  const node = onPath && realpathSync(onPath) === realpathSync(process.execPath) ? onPath : process.execPath;
  const script = join(REPO, 'bin', 'channels.mjs');
  const found = Object.fromEntries(['claude', 'python3'].map((p) => [p, findProgram(p, { env, home })]));
  const SYSTEM = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  const pathDirs = [...new Set([o.bin, dirname(node), ...Object.values(found).filter(Boolean).map((p) => dirname(p)), join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'])].filter((d) => !SYSTEM.includes(d));
  const path = pathDirs.join(':');

  // An update of an install for a store on another machine: that was a Herdr mod only, so it is taken out.
  if (o.on) return { remoteStore: true, retired: o.dryRun ? [] : retireRemoteMods(o.appHome, o.on, o.name) };
  // 1. The command.
  const wrapper = join(o.bin, 'channels');
  if (existsSync(wrapper) && !readFileSync(wrapper, 'utf8').includes(MARK)) {
    throw new Error(`${wrapper} exists and isn't from this install; it's left alone. Pass --bin <another folder on PATH>.`);
  }
  const version = cloneVersion(REPO);
  // The person's own settings: what this install names, else what the command had ("" clears one).
  const had = installedOwn(o.bin);
  const own = Object.fromEntries(Object.keys(had).map((k) => [k, (o[k] ?? had[k]) || null]));
  if (own.webListen && !own.webOrigin) throw new Error('--web-listen goes with --web-origin: the address a forward of your own serves the app at.');
  if (o.adapter && !existsSync(o.adapter)) throw new Error(`--adapter: ${o.adapter} isn't there.`);

  const was = installedRemote(o.bin);
  const remote = o.remote ?? was ?? false;
  const cloudWas = installedCloud(o.bin);
  const cloud = o.cloud ?? cloudWas ?? false;
  const codexWas = installedCodex(o.bin);
  const codexAt = found.codex ?? findProgram('codex', { env, home });
  const codex = o.codex ?? codexWas ?? Boolean(codexAt);
  const settings = { version, found, remote, was: was ?? false, cloud, cloudWas: cloudWas ?? false, codex, codexWas: codexWas ?? false, codexAt };
  if (o.dryRun) return { wrapper, own, ...settings };

  mkdirSync(o.bin, { recursive: true });
  const wrapperBody = wrapperText({ node, script, store: o.store, projects: o.projects, path, remote, cloud, codex, ...own });
  writeAtomic(wrapper, wrapperBody);
  spawnSync('chmod', ['755', wrapper]);
  removeChatMod(o.chatMod);
  const retired = retireMods(o.appHome, wrapper);
  mkdirSync(o.projects, { recursive: true });
  // What the services run with: this PATH (the node installed with, ~/.local/bin) and the person's shell.
  const servicePath = `${path}:/usr/bin:/bin:/usr/sbin:/sbin`;
  let account = null;
  try { account = userInfo().shell; } catch { /* no entry */ }
  const shell = [env.SHELL, account].find((s) => s && !/\/(nologin|false)$/.test(s)) ?? '/bin/sh';
  const timer = o.timer ? installTimer({ label: o.label, wrapper, store: o.store, home, path: servicePath, shell, platform, run }) : { plist: null, state: 'not added (--no-timer)' };
  // The build.
  const id = buildId(REPO, wrapperBody);
  mkdirSync(o.store, { recursive: true });
  writeAtomic(join(o.store, 'build.json'), `${JSON.stringify({ id, label: commitLabel(REPO) ?? id, version, at: new Date().toISOString() })}\n`);
  writeInstall(o.store, { repo: REPO, args: installArgs({ ...o, ...own }), at: new Date().toISOString() });
  const feed = installFeed({ claude: env.CHANNELS_CLAUDE || found.claude, store: o.store, wrapper, home });
  const host = o.timer && o.host !== false ? installHost({ label: o.label, node, store: o.store, wrapper, home, path: servicePath, shell, platform, run, sdk }) : { plist: null, state: `not added (${o.timer ? '--no-host' : '--no-timer'}), so chats can't run` };
  const app = host.plist && o.web !== false ? installWeb({ label: o.label, script, wrapper, store: o.store, home, path: servicePath, shell, port: o.webPort ?? WEB_PORT, listen: own.webListen, origin: own.webOrigin, stamp: stampOf(own.adapter, own.machine), platform, run }) : null;
  const web = app?.plist ? [] : restartOldWeb({ script, wrapper, store: o.store });
  const noLinger = platform === 'linux' && Boolean(timer.plist || host.plist) && linger() === false;
  return { wrapper, own, noLinger, retired, timer, host, app, feed, web, build: id, ...settings };
}

// The channel feed (bin/feed.mjs): this repo's plugins/ copied into the store with the command's own path, known
// to Claude Code as the "herdr-channels" marketplace, and its channel-messages plugin installed but off for the
// user's own sessions (channel tasks turn it on for themselves). It runs only where Claude Code's managed settings
// approve it as a channel, which only an admin of this Mac changes.
export function installFeed({ claude, store, wrapper, home, run = spawnSync }) {
  if (!claude) return { state: 'not installed (claude not found)' };
  const market = join(store, 'plugins');
  rmSync(market, { recursive: true, force: true });
  cpSync(join(REPO, 'plugins'), market, { recursive: true });
  const manifest = join(market, FEED.plugin, '.claude-plugin', 'plugin.json');
  const p = JSON.parse(readFileSync(manifest, 'utf8'));
  p.mcpServers[FEED.server].command = wrapper;
  writeFileSync(manifest, `${JSON.stringify(p, null, 2)}\n`);
  const c = (args) => run(claude, args, { encoding: 'utf8', cwd: home, timeout: 60_000 });
  const listed = c(['plugin', 'marketplace', 'list']);
  if (listed.status !== 0) return { state: `not installed (claude plugin marketplace list: ${`${listed.stderr || listed.stdout || ''}`.trim().split('\n').pop()})` };
  if (new RegExp(`\\b${FEED.marketplace}\\b`).test(`${listed.stdout}`)) c(['plugin', 'marketplace', 'update', FEED.marketplace]);
  else c(['plugin', 'marketplace', 'add', market]);
  c(['plugin', feedInstalled(home) ? 'update' : 'install', FEED_ID]);
  c(['plugin', 'disable', FEED_ID]);
  if (!feedInstalled(home)) return { state: 'not installed (claude plugin install failed)' };
  return { state: feedApproved() ? 'on for new channel tasks' : `installed, but not approved on ${HERE_NAME} yet, so tasks start without it: an admin adds {"plugin":"${FEED.plugin}","marketplace":"${FEED.marketplace}"} to allowedChannelPlugins, with "channelsEnabled": true, in ${join(policyDir(), 'managed-settings.json')}` };
}

// The options an update installs with again: this install's. Remote Control and cloud tasks
// aren't in it: an install keeps what the command has.
export function installArgs(o) {
  return ['--bin', o.bin, '--store', o.store, '--projects', o.projects, '--by', o.by, '--label', o.label, ...(o.timer ? [] : ['--no-timer']), ...(o.host === false ? ['--no-host'] : []), ...(o.web === false ? ['--no-web'] : []), ...(o.webPort && o.webPort !== WEB_PORT ? ['--web-port', `${o.webPort}`] : []), ...(o.adapter ? ['--adapter', o.adapter] : []), ...(o.machine ? ['--machine', o.machine] : []), ...(o.webListen ? ['--web-listen', o.webListen] : []), ...(o.webOrigin ? ['--web-origin', o.webOrigin] : [])];
}

// The web app (`channels web`), when it was started by a version from before it could move to a new version by
// itself (before 2.23.0): that server would run its old code until someone stopped it, whatever is installed. It is
// stopped and started again from here, once, with the options it had; from then on it keeps itself current (web()
// in bin/web.mjs). One that already does leaves a note of itself in the store (web-keeper-<pid>.json) and is left
// alone. The page's address doesn't change; the server no longer belongs to the terminal it was started in
// (`channels web --stop` stops it), and what it prints goes to web.log in the store.
// This person's processes that run `<script> web …`, each with its options, the store it was started for (the
// CHANNELS_DIR the command gave it) and whether the installer's service runs it. On macOS `ps -E` prints a process's
// environment after its command; Linux's ps has no such option, and /proc says it.
export function webServers({ script, platform = process.platform, ps = null, proc = '/proc' }) {
  const found = !ps && platform === 'linux' ? procTable(proc)
    : psTable(`${ps ? ps() : spawnSync('ps', ['-Exwwo', 'pid=,ppid=,command='], { encoding: 'utf8', timeout: 10_000, maxBuffer: 64 * 1024 * 1024 }).stdout ?? ''}`);
  const out = [];
  for (const p of found) {
    const at = p.words.indexOf(script);
    if (at < 0 || p.words[at + 1] !== 'web') continue;
    const store = p.env.find((w) => w.startsWith('CHANNELS_DIR='))?.slice('CHANNELS_DIR='.length) ?? null;
    out.push({ pid: p.pid, ppid: p.ppid, args: p.words.slice(at + 2), store, service: p.env.includes('CHANNELS_WEB_SERVICE=1') });
  }
  return out;
}

function psTable(text) {
  return text.split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) return [];
    const words = m[3].split(/\s+/);
    const at = words.findIndex((w) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
    return [{ pid: Number(m[1]), ppid: Number(m[2]), words: at < 0 ? words : words.slice(0, at), env: at < 0 ? [] : words.slice(at) }];
  });
}

// Another person's processes don't let their environment be read, and are left out.
function procTable(proc) {
  const nul = (file) => readFileSync(file, 'utf8').split('\0').filter(Boolean);
  let pids = [];
  try { pids = readdirSync(proc).filter((n) => /^\d+$/.test(n)); } catch { return []; }
  return pids.flatMap((pid) => {
    try {
      const stat = readFileSync(join(proc, pid, 'stat'), 'utf8');
      return [{ pid: Number(pid), ppid: Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]), words: nul(join(proc, pid, 'cmdline')), env: nul(join(proc, pid, 'environ')) }];
    } catch { return []; }
  });
}
export function restartOldWeb({ script, wrapper, store, servers = webServers, kill = (pid, sig) => process.kill(pid, sig), start = spawn, waitMs = 8000 }) {
  try {
    const kept = (pid) => existsSync(join(store, `web-keeper-${pid}.json`));
    // Only a server that was started for this store, by this install's command: one whose store can't be told, or
    // that shows another command's store (--command), is left alone. --stop isn't a server.
    const old = servers({ script }).filter((s) => s.store === store && s.pid !== process.pid && !kept(s.pid) && !kept(s.ppid) && !s.args.includes('--command') && !s.args.includes('--stop'));
    const done = [];
    for (const s of old) {
      try { kill(s.pid, 'SIGTERM'); } catch { continue; }
      const until = Date.now() + waitMs;
      const gone = () => { try { kill(s.pid, 0); return false; } catch { return true; } };
      while (!gone() && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
      if (!gone()) { try { kill(s.pid, 'SIGKILL'); } catch { /* gone */ } }
      const args = s.args.filter((a) => a !== '--open');
      let log = 'ignore';
      try { log = openSync(join(store, 'web.log'), 'a'); } catch { /* nowhere to print */ }
      const child = start(wrapper, ['web', ...args], { detached: true, stdio: ['ignore', log, log] });
      child.on?.('error', () => { /* `channels web` starts it by hand */ });
      child.unref?.();
      if (typeof log === 'number') closeSync(log);
      const at = args.indexOf('--port');
      done.push({ pid: s.pid, port: at >= 0 ? args[at + 1] : '4780' });
    }
    return done;
  } catch { return []; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const o = parse(process.argv.slice(2));
    if (o.uninstall) {
      const gone = uninstall(o);
      console.log(gone.length ? `Removed:\n${gone.map((g) => `  ${g}`).join('\n')}` : 'Nothing from this install was found.');
      console.log(`The channel store and Claude Code's sessions are left in place.`);
      process.exit(0);
    }
    const r = install(o);
    if (r.remoteStore) {
      for (const dir of r.retired) console.log(`Removed the Herdr mod ${dir}.`);
      console.log(`Channels is no longer in Herdr. It is in the web app on ${o.on}: open it there, or at the address it is served at.`);
      process.exit(0);
    }
    const missing = Object.entries(r.found).filter(([, p]) => !p).map(([n]) => n);
    console.log(`${o.dryRun ? 'Would install' : 'Installed'} herdr-channels from ${REPO}:`);
    console.log(`  version  ${r.version ?? 'none: this clone has no release tag (git fetch --tags)'}`);
    console.log(`  command  ${r.wrapper}`);
    for (const dir of r.retired ?? []) console.log(`  herdr    ${dir} was removed: channels are in the web app now`);
    console.log(`  store    ${o.store}`);
    console.log(`  projects ${o.projects}`);
    if (r.own?.machine) console.log(`  machine  ${r.own.machine}`);
    if (r.own?.adapter) console.log(`  adapter  ${r.own.adapter}`);
    if (r.remote) console.log('  remote   on: only tasks run as `claude --bg` sessions show at claude.ai/code, not what the session host runs (--no-remote-control turns it off)');
    console.log(`  cloud    ${r.cloud ? 'on: channels start --cloud runs tasks at claude.ai/code (--no-cloud turns it off)' : 'off (--cloud turns it on; see the README, "Cloud tasks")'}`);
    console.log(`  codex    ${r.codex ? `on: channels start --harness codex runs tasks on Codex${r.codexAt ? '' : ' (codex isn\'t installed yet)'} (--no-codex turns it off)` : `off (--codex turns it on${r.codexAt ? '' : ', once codex is installed'}; see the README, "Codex tasks")`}`);
    if (r.timer) console.log(`  timer    ${r.timer.plist ? `${r.timer.plist}: ` : ''}${r.timer.state}`);
    if (r.host) console.log(`  host     ${r.host.plist ? `${r.host.plist}: ` : ''}${r.host.state}`);
    if (r.app) console.log(`  app      ${r.app.state}`);
    if (r.feed) console.log(`  feed     ${r.feed.state}`);
    for (const w of r.web ?? []) console.log(`  web      http://localhost:${w.port} was running an older version and was started again on this one. It updates by itself from now on; channels web --stop stops it.`);
    // python3 only gives the web app's ! commands a terminal of their own.
    if (missing.includes('claude')) console.log('\nNot found: claude. Install Claude Code and run this again.');
    if (r.noLinger) console.log('\nThese services stop when you log out, and start only once you log in. To keep them running on a server:\n  loginctl enable-linger');
    if (!`${process.env.PATH}`.split(delimiter).includes(o.bin)) console.log(`\n${o.bin} isn't on your PATH. Add it to use \`channels\` in a terminal; the app and chats find it without that.`);
    if (!o.dryRun && o.cloud != null && r.cloud !== r.cloudWas) console.log(`\nCloud tasks are now ${r.cloud ? 'on' : 'off'} here.${r.cloud ? ' They read Claude Code\'s stored claude.ai login and call its private API: see the README, "Cloud tasks".' : ''}`);
    if (!o.dryRun && r.codex !== r.codexWas && (o.codex != null || r.codex)) console.log(`\nCodex tasks are ${r.codex ? 'on' : 'off'} here. ${r.codex ? 'Tasks run on Claude Code unless you ask for Codex (channels start --harness codex, the web app, or a channel\'s Tasks run on). Codex must be signed in (codex login).' : 'Codex tasks already filed stay listed with what was last known.'}`);
    console.log(`\nA task starts only in a folder Claude Code trusts: run \`claude\` once in ${o.projects} and accept, if you haven't.`);
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
