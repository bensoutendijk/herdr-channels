// install.mjs into a fake home: the command it writes runs, the services are written, what an earlier version added to
// the Herdr app is taken out, and the options such an install recorded still work for an update.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloneVersion } from '../bin/release.mjs';
import { retireMods } from '../install.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const script = join(repo, 'install.mjs');
function setup(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'install-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const appHome = join(home, '.config', 'herdr-app');
  mkdirSync(join(appHome, 'mods'), { recursive: true });
  mkdirSync(join(appHome, 'layouts'), { recursive: true });
  const env = { ...process.env, HOME: home, HERDR_APP_HOME: '', PATH: `/usr/bin:/bin` };
  const install = (...args) => {
    // --no-timer: a test never loads a launchd agent. The timer is tested below with a stand-in for launchctl.
    const r = spawnSync(process.execPath, [script, '--no-timer', ...args], { encoding: 'utf8', env, cwd: home });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    return r.stdout;
  };
  return { home, appHome, env, install };
}

// A mod as an earlier version installed it in the Herdr app, with its layout.
function oldMod(appHome, name, config) {
  mkdirSync(join(appHome, 'mods', name), { recursive: true });
  mkdirSync(join(appHome, 'layouts'), { recursive: true });
  writeFileSync(join(appHome, 'mods', name, '.herdr-channels.json'), JSON.stringify({ layout: name }));
  writeFileSync(join(appHome, 'mods', name, 'config.js'), `// Written by herdr-channels' install.mjs.\nexport default ${JSON.stringify(config, null, 2)};\n`);
  writeFileSync(join(appHome, 'layouts', `${name}.json`), '{}');
}

test('a fresh install writes the command with its store, and records the options an update installs with again', (t) => {
  const { home, appHome, env, install } = setup(t);
  const out = install('--by', 'sam');
  assert.match(out, /Installed herdr-channels/);
  const wrapper = join(home, '.local', 'bin', 'channels');
  // The command runs from anywhere with the store it was installed with.
  const r = spawnSync(wrapper, ['create', 'design'], { encoding: 'utf8', env: { ...env, CHANNELS_MACHINE: 'testmac' } });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(home, '.local', 'state', 'herdr-channels', 'channels.json')));
  const listed = JSON.parse(spawnSync(wrapper, ['list', '--json'], { encoding: 'utf8', env: { ...env, CHANNELS_MACHINE: 'testmac' } }).stdout);
  assert.deepEqual([listed.machine, listed.channels.map((c) => c.name)], ['testmac', ['design']]);
  // Nothing is added to the Herdr app.
  assert.deepEqual([readdirSync(join(appHome, 'mods')), readdirSync(join(appHome, 'layouts')), existsSync(join(appHome, 'shared.json'))], [[], [], false]);
  assert.ok(existsSync(join(home, 'projects')));
  const build = JSON.parse(readFileSync(join(home, '.local', 'state', 'herdr-channels', 'build.json'), 'utf8'));
  assert.match(build.id, /^[0-9a-f]{12}$/);
  assert.equal(build.version, cloneVersion());
  const store = join(home, '.local', 'state', 'herdr-channels');
  const recorded = JSON.parse(readFileSync(join(store, 'install.json'), 'utf8'));
  assert.deepEqual(recorded.args, ['--bin', join(home, '.local', 'bin'), '--store', store, '--projects', join(home, 'projects'), '--by', 'sam', '--label', 'dev.herdr-channels.tick', '--no-timer']);
});

test('the build id changes with the code a chat runs and with the command\'s settings', async () => {
  const { buildId } = await import('../install.mjs');
  const root = repo.replace(/\/$/, '');
  assert.equal(buildId(root, 'w1'), buildId(root, 'w1'));
  assert.notEqual(buildId(root, 'w1'), buildId(root, 'w2'), 'Remote Control or cloud turned on or off');
});

test('an update removes the task cards mod an earlier install copied for the chats; a folder it didn\'t make is left alone', (t) => {
  const { home, env, install } = setup(t);
  // What an earlier install left: the cards mod, marked as its own.
  const chatMod = join(home, '.local', 'share', 'herdr-channels', 'chat-mod');
  mkdirSync(join(chatMod, '.claude-plugin'), { recursive: true });
  writeFileSync(join(chatMod, '.claude-plugin', 'plugin.json'), '{}');
  writeFileSync(join(chatMod, '.herdr-channels.json'), '{}');
  install();
  assert.equal(existsSync(chatMod), false);
  const wrapper = readFileSync(join(home, '.local', 'bin', 'channels'), 'utf8');
  assert.doesNotMatch(wrapper, /CHANNELS_CHAT_MOD|CHANNELS_HERDR_MOD|CHANNELS_HERDR_HOME|CHANNELS_HERDR_APP/);
  // A folder there that this install didn't make is left alone, and the install goes on.
  const other = join(home, 'theirs');
  mkdirSync(other);
  writeFileSync(join(other, 'keep'), 'theirs');
  const r = spawnSync(process.execPath, [script, '--no-timer', '--chat-mod', other], { encoding: 'utf8', env, cwd: home });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(other, 'keep')));
});

test('an update with the options an earlier install recorded takes its Herdr mod out, and no one else\'s', (t) => {
  const { home, appHome, env, install } = setup(t);
  const wrapper = join(home, '.local', 'bin', 'channels');
  oldMod(appHome, 'channels-2', { mod: 'channels-2', command: wrapper });
  oldMod(appHome, 'channels-hub', { mod: 'channels-hub', command: 'hub channels' });
  mkdirSync(join(appHome, 'mods', 'theirs'));
  writeFileSync(join(appHome, 'shared.json'), JSON.stringify({ layout: 'channels-2', other: 1 }));
  const chatMod = join(home, '.local', 'share', 'herdr-channels', 'chat-mod');
  const store = join(home, '.local', 'state', 'herdr-channels');
  const out = install('--app-home', appHome, '--bin', join(home, '.local', 'bin'), '--chat-mod', chatMod, '--store', store, '--projects', join(home, 'projects'), '--by', 'sam', '--name', 'channels-2', '--label', 'dev.herdr-channels.tick', '--herdr', '--no-switch');
  assert.match(out, /channels-2 was removed: channels are in the web app now/);
  assert.deepEqual(readdirSync(join(appHome, 'mods')).sort(), ['channels-hub', 'theirs']);
  assert.deepEqual(readdirSync(join(appHome, 'layouts')), ['channels-hub.json']);
  assert.deepEqual(JSON.parse(readFileSync(join(appHome, 'shared.json'), 'utf8')), { other: 1 });
  const recorded = JSON.parse(readFileSync(join(store, 'install.json'), 'utf8')).args;
  for (const gone of ['--app-home', '--chat-mod', '--name', '--herdr']) assert.ok(!recorded.includes(gone), gone);
  assert.ok(existsSync(wrapper) && env.HOME === home);
});

test('Remote Control is off unless asked for; --remote-control turns it on, an install with neither option keeps it, --no-remote-control turns it off', (t) => {
  const { home, env, install } = setup(t);
  const wrapper = join(home, '.local', 'bin', 'channels');
  const listed = () => JSON.parse(spawnSync(wrapper, ['list', '--json'], { encoding: 'utf8', env: { ...env, CHANNELS_MACHINE: 'testmac' } }).stdout).remote_control;
  assert.doesNotMatch(install(), /^ {2}remote /m);
  assert.equal(listed(), false);
  assert.doesNotMatch(readFileSync(wrapper, 'utf8'), /CHANNELS_REMOTE_CONTROL/);
  assert.match(install('--remote-control'), /remote {3}on: only tasks run as `claude --bg` sessions/);
  assert.equal(listed(), true);
  assert.match(readFileSync(wrapper, 'utf8'), /^export CHANNELS_REMOTE_CONTROL="\$\{CHANNELS_REMOTE_CONTROL:-1\}"$/m);
  assert.match(install(), /remote {3}on/, 'an update keeps it');
  assert.doesNotMatch(install('--dry-run', '--no-remote-control'), /^ {2}remote /m);
  assert.equal(listed(), true, 'a dry run changes nothing');
  install('--no-remote-control');
  assert.equal(listed(), false);
  // Claude Code's own settings are never written.
  assert.equal(existsSync(join(home, '.claude', 'settings.json')), false);
  assert.equal(existsSync(join(home, '.claude.json')), false);
});

test('a `channels` on PATH that this install didn\'t write is left alone', (t) => {
  const { home, env } = setup(t);
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  writeFileSync(join(home, '.local', 'bin', 'channels'), '#!/bin/sh\necho mine\n');
  const r = spawnSync(process.execPath, [script], { encoding: 'utf8', env });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /isn't from this install; it's left alone/);
  assert.equal(readFileSync(join(home, '.local', 'bin', 'channels'), 'utf8'), '#!/bin/sh\necho mine\n');
});

test('the repo names no person, home folder or host of its own', () => {
  const files = spawnSync('git', ['ls-files'], { cwd: repo, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  // Spelled in pieces, so this file doesn't match itself.
  const words = [['bo', 'ris'], ['/home/', 'b', 'en'], ['/Users/', 'b', 'en'], ['\\bb', 'en\\b'], ['agent', '-os']].map((w) => new RegExp(w.join(''), 'i'));
  const hits = [];
  for (const f of files) {
    if (!existsSync(join(repo, f))) continue;
    const bytes = readFileSync(join(repo, f));
    // Images and other binary files aren't text: their bytes can spell a word by chance. A NUL marks them.
    if (bytes.includes(0)) continue;
    let text = bytes.toString('utf8');
    // The license's copyright line names the author, on purpose.
    if (f === 'LICENSE') text = text.replace(/^Copyright \(c\) .*$/m, '');
    for (const w of words) if (w.test(text)) hits.push(`${f}: ${w}`);
  }
  assert.deepEqual(hits, []);
});

test('the routines timer: a launchd agent that runs `channels tick` every minute with this home; reinstalling reloads it', async (t) => {
  const { home } = setup(t);
  const { installTimer, plistPath, LABEL } = await import('../install.mjs');
  const calls = [];
  const run = (args) => { calls.push(args); return { status: 0, stdout: '', stderr: '' }; };
  const store = join(home, 'store');
  const r = installTimer({ label: 'dev.herdr-channels.test.abc', wrapper: join(home, 'bin', 'channels'), store, home, platform: 'darwin', run });
  assert.equal(r.plist, plistPath(home, 'dev.herdr-channels.test.abc'));
  assert.match(r.state, /loaded as dev.herdr-channels.test.abc/);
  const plist = readFileSync(r.plist, 'utf8');
  for (const s of ['<key>Label</key><string>dev.herdr-channels.test.abc</string>', `<string>${join(home, 'bin', 'channels')}</string><string>tick</string>`,
    '<key>StartInterval</key><integer>60</integer>', '<key>RunAtLoad</key><true/>', `<key>HOME</key><string>${home}</string>`, `<string>${join(store, 'launchd.log')}</string>`]) assert.ok(plist.includes(s), s);
  assert.deepEqual(calls.map((c) => c[0]), ['bootout', 'bootstrap']);
  assert.equal(calls[1][2], r.plist);
  assert.equal(LABEL, 'dev.herdr-channels.tick');
  // Neither launchd nor systemd: nothing is written.
  assert.equal(installTimer({ label: 'x', wrapper: 'w', store, home, platform: 'freebsd', run }).plist, null);
});

test('--uninstall removes the timer, the command and what an earlier version added to the Herdr app, and leaves everything else', async (t) => {
  const { home, appHome, install } = setup(t);
  const { installTimer, uninstall, parse, plistPath } = await import('../install.mjs');
  install();
  mkdirSync(join(appHome, 'mods', 'theirs'));
  oldMod(appHome, 'channels-hc', { mod: 'channels-hc', command: 'hub channels' });
  const o = parse(['--label', 'dev.herdr-channels.test.abc'], { HERDR_APP_HOME: '' }, home);
  const calls = [];
  const run = (args) => { calls.push(args); return { status: 0 }; };
  installTimer({ label: o.label, wrapper: join(o.bin, 'channels'), store: o.store, home, platform: 'darwin', run });
  writeFileSync(join(home, 'Library', 'LaunchAgents', 'com.someone.else.plist'), 'theirs');
  const gone = uninstall(o, { home, platform: 'darwin', run, log: () => {} });
  assert.deepEqual(calls.at(-1), ['bootout', `gui/${process.getuid()}/dev.herdr-channels.test.abc`]);
  assert.equal(existsSync(plistPath(home, o.label)), false);
  assert.equal(existsSync(join(home, '.local', 'bin', 'channels')), false);
  assert.equal(gone.length, 3);
  assert.deepEqual(readdirSync(join(appHome, 'mods')), ['theirs']);
  assert.ok(existsSync(join(home, 'Library', 'LaunchAgents', 'com.someone.else.plist')));
});

test('cloud tasks are off unless asked for and never asked about; --cloud turns them on, an install with neither keeps it, --no-cloud turns them off', (t) => {
  const { home, env, install } = setup(t);
  const wrapper = join(home, '.local', 'bin', 'channels');
  const listed = () => JSON.parse(spawnSync(wrapper, ['list', '--json'], { encoding: 'utf8', env: { ...env, CHANNELS_MACHINE: 'testmac' } }).stdout).cloud.on;
  assert.match(install(), /cloud {4}off \(--cloud turns it on; see the README, "Cloud tasks"\)/);
  assert.equal(listed(), false);
  assert.doesNotMatch(readFileSync(wrapper, 'utf8'), /CHANNELS_CLOUD/);
  assert.match(install('--cloud'), /cloud {4}on: channels start --cloud runs tasks at claude\.ai\/code[\s\S]*Cloud tasks are now on here[\s\S]*private API/);
  assert.equal(listed(), true);
  assert.match(readFileSync(wrapper, 'utf8'), /^export CHANNELS_CLOUD="\$\{CHANNELS_CLOUD:-1\}"$/m);
  const again = install();
  assert.match(again, /cloud {4}on/, 'an update keeps it');
  assert.doesNotMatch(again, /Cloud tasks are now/);
  assert.match(install('--dry-run', '--no-cloud'), /cloud {4}off/);
  assert.equal(listed(), true, 'a dry run changes nothing');
  assert.match(install('--no-cloud'), /Cloud tasks are now off/);
  assert.equal(listed(), false);
  // Independent of Remote Control, and Claude Code's own settings are never written.
  assert.doesNotMatch(install('--cloud'), /^ {2}remote /m);
  assert.equal(existsSync(join(home, '.claude', 'settings.json')), false);
  assert.equal(existsSync(join(home, '.claude.json')), false);
});

test('an update of an install for a store on another machine takes its mod out and says where channels is now', (t) => {
  const { home, appHome, env, install } = setup(t);
  oldMod(appHome, 'channels-hc', { mod: 'channels-hc', command: ['hub', 'channels'], on: 'server' });
  oldMod(appHome, 'channels', { mod: 'channels', command: '/h/.local/bin/channels' });
  const args = ['--on', 'server', '--command', 'hub channels', '--local', 'laptop', '--projects', '/srv/projects', '--by', 'me', '--name', 'channels-hc', '--app-home', appHome, '--store', join(home, 'store'), '--no-switch'];
  const out = install(...args);
  assert.match(out, /Removed the Herdr mod .*channels-hc/);
  assert.match(out, /in the web app on server/);
  assert.deepEqual(readdirSync(join(appHome, 'mods')), ['channels']);
  assert.deepEqual(readdirSync(join(appHome, 'layouts')), ['channels.json']);
  assert.equal(existsSync(join(home, '.local', 'bin', 'channels')), false);
  // Again, with nothing left to take out: still fine.
  assert.match(install(...args), /in the web app on server/);
  assert.equal(env.HOME, home);
});

test('the channel feed: its plugin is copied into the store with the command\'s own path, registered, installed and left off', async (t) => {
  const { installFeed } = await import('../install.mjs');
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'install-feed-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const store = join(home, 'store');
  const calls = [];
  const run = (cmd, args) => {
    calls.push(args.join(' '));
    if (args[0] === 'plugin' && args[1] === 'install') {
      mkdirSync(join(home, '.claude', 'plugins'), { recursive: true });
      writeFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'channel-messages@herdr-channels': [{}] } }));
    }
    return { status: 0, stdout: '', stderr: '' };
  };
  assert.deepEqual(installFeed({ claude: null, store, wrapper: '/w/channels', home, run }), { state: 'not installed (claude not found)' });
  const r = installFeed({ claude: 'claude', store, wrapper: '/w/channels', home, run });
  assert.deepEqual(calls, ['plugin marketplace list', `plugin marketplace add ${join(store, 'plugins')}`, 'plugin install channel-messages@herdr-channels', 'plugin disable channel-messages@herdr-channels']);
  const plugin = JSON.parse(readFileSync(join(store, 'plugins', 'channel-messages', '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.deepEqual(plugin.mcpServers.channel, { command: '/w/channels', args: ['feed'] });
  assert.deepEqual(plugin.channels, [{ server: 'channel', displayName: 'channel' }]);
  assert.match(r.state, /installed|on for new channel tasks/);
  // Again: the marketplace is updated and the plugin updated, not added twice.
  calls.length = 0;
  const again = (cmd, args) => (args[1] === 'marketplace' && args[2] === 'list' ? { status: 0, stdout: '❯ herdr-channels\n', stderr: '' } : run(cmd, args));
  installFeed({ claude: 'claude', store, wrapper: '/w/channels', home, run: (c, a) => { calls.push(a.join(' ')); return again(c, a); } });
  assert.ok(calls.includes('plugin marketplace update herdr-channels') && calls.includes('plugin update channel-messages@herdr-channels'));
});

test('the session host: an agent of its own, never replaced while a session is at work', async (t) => {
  const { home } = setup(t);
  const { installHost, hostLabel, plistPath, parse, installArgs, LABEL } = await import('../install.mjs');
  assert.equal(hostLabel(LABEL), 'dev.herdr-channels.host');
  assert.equal(hostLabel('dev.herdr-channels.sb.x'), 'dev.herdr-channels.sb.x.host');
  const store = join(home, 'store');
  const calls = [];
  let loaded = false;
  const run = (args) => {
    calls.push(args[0]);
    if (args[0] === 'print') return { status: loaded ? 0 : 1 };
    if (args[0] === 'bootstrap') loaded = true;
    if (args[0] === 'bootout') loaded = false;
    return { status: 0, stdout: '', stderr: '' };
  };
  let working = false;
  const o = { label: 'dev.herdr-channels.test.abc', node: '/opt/node', store, wrapper: join(home, 'bin', 'channels'), home, path: '/opt:/usr/bin', platform: 'darwin', run, sdk: () => ({ ok: true }), busy: () => working, wait: () => {} };
  const first = installHost(o);
  assert.equal(first.plist, plistPath(home, 'dev.herdr-channels.test.abc.host'));
  const plist = readFileSync(first.plist, 'utf8');
  for (const s of ['<string>/opt/node</string>', `<string>--dir</string><string>${store}</string>`, `<string>--sidekick</string><string>${o.wrapper}</string>`, '<key>KeepAlive</key><true/>', '<key>PATH</key><string>/opt:/usr/bin</string>']) assert.ok(plist.includes(s), s);
  assert.deepEqual(calls.splice(0), ['print', 'bootstrap']);
  // Installed again with nothing to change: left running.
  installHost(o);
  assert.deepEqual(calls.splice(0), ['print']);
  working = true;
  assert.match(installHost({ ...o, path: '/elsewhere' }).state, /left running/);
  assert.deepEqual(calls.splice(0), ['print']);
  working = false;
  installHost({ ...o, path: '/elsewhere' });
  assert.deepEqual(calls.splice(0), ['print', 'bootout', 'bootstrap']);
  // Without the SDK there is no host, and the install says why.
  assert.match(installHost({ ...o, sdk: () => ({ ok: false, why: 'npm wasn\'t found' }) }).state, /not added \(npm wasn't found\)/);
  assert.equal(installHost({ ...o, platform: 'freebsd' }).plist, null);
  assert.deepEqual(installArgs(parse(['--no-host'], { HERDR_APP_HOME: '' }, home)).slice(-1), ['--no-host']);
});

test('the SDK is installed only when it isn\'t there at the version package.json names', async (t) => {
  const { home } = setup(t);
  const { installSdk } = await import('../install.mjs');
  const clone = join(home, 'clone');
  const sdk = join(clone, 'node_modules', '@anthropic-ai', 'claude-agent-sdk');
  mkdirSync(sdk, { recursive: true });
  writeFileSync(join(clone, 'package.json'), JSON.stringify({ dependencies: { '@anthropic-ai/claude-agent-sdk': '1.2.3' } }));
  const bin = join(home, 'node-bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'npm'), '');
  const calls = [];
  const run = (cmd, args) => { calls.push(args.join(' ')); writeFileSync(join(sdk, 'package.json'), JSON.stringify({ version: '1.2.3' })); return { status: 0 }; };
  assert.deepEqual(installSdk({ node: join(bin, 'node'), repo: clone, run }), { ok: true });
  assert.deepEqual(installSdk({ node: join(bin, 'node'), repo: clone, run }), { ok: true });
  assert.deepEqual(calls, ['ci --omit=optional --omit=dev --no-audit --no-fund']);
  writeFileSync(join(sdk, 'package.json'), JSON.stringify({ version: '1.0.0' }));
  assert.match(installSdk({ node: join(bin, 'node'), repo: clone, run: () => ({ status: 1, stderr: 'offline' }) }).why, /offline/);
});

test('the web app is kept running: installed beside the host, taking over from one started by hand, never beside one with options of your own', async (t) => {
  const { installWeb, webLabel, LABEL } = await import('../install.mjs');
  const home = mkdtempSync(join(tmpdir(), 'web-agent-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const store = join(home, 'store');
  assert.equal(webLabel(LABEL), 'dev.herdr-channels.web');
  let loaded = false;
  const seen = [];
  const run = (args) => { seen.push(args[0]); if (args[0] === 'print') return { status: loaded ? 0 : 1 }; if (args[0] === 'bootstrap') loaded = true; return { status: 0 }; };
  const o = { label: LABEL, script: '/clone/bin/channels.mjs', wrapper: join(home, 'channels'), store, home, path: '/usr/bin', platform: 'darwin', run, wait: () => {} };
  const mine = installWeb({ ...o, servers: () => [{ pid: 9, store, args: ['--port', '4999'] }] });
  assert.equal(mine.plist, null);
  assert.match(mine.state, /options of your own/);
  const did = [];
  const first = installWeb({ ...o, servers: () => [{ pid: 9, store, args: ['--open'] }], stop: () => did.push('stop'), kill: (pid) => did.push(pid) });
  assert.deepEqual(did, ['stop', 9]);
  assert.match(first.state, /localhost:4780/);
  const plist = readFileSync(first.plist, 'utf8');
  assert.match(plist, /<string>web<\/string><\/array>/);
  assert.match(plist, /SuccessfulExit/);
  seen.length = 0;
  installWeb({ ...o, servers: () => [] });
  assert.deepEqual(seen, ['print', 'kickstart'], 'left as it is, and started again if it had been stopped');
});

test('an install takes away the mod it had added to Herdr, and no one else’s', (t) => {
  const appHome = mkdtempSync(join(tmpdir(), 'retire-'));
  t.after(() => rmSync(appHome, { recursive: true, force: true }));
  oldMod(appHome, 'channels', { mod: 'channels', command: '/me/.local/bin/channels' });
  oldMod(appHome, 'channels-hub', { mod: 'channels-hub', command: 'hub channels' });
  writeFileSync(join(appHome, 'shared.json'), JSON.stringify({ layout: 'channels', theme: 'x' }));
  assert.deepEqual(retireMods(appHome, '/me/.local/bin/channels'), [join(appHome, 'mods', 'channels')]);
  assert.deepEqual(readdirSync(join(appHome, 'mods')), ['channels-hub']);
  assert.deepEqual(readdirSync(join(appHome, 'layouts')), ['channels-hub.json']);
  assert.deepEqual(JSON.parse(readFileSync(join(appHome, 'shared.json'), 'utf8')), { theme: 'x' });
  assert.deepEqual(retireMods(join(appHome, 'none'), '/x'), []);
});

// ---------- Linux: systemd user units, with a stand-in for systemctl ----------

// systemctl --user as the installer uses it: what is active, and what was asked.
function fakeSystemd() {
  const active = new Set();
  const calls = [];
  const run = (args) => {
    calls.push(args.join(' '));
    const [verb] = args;
    const unit = args.at(-1);
    if (verb === 'is-active') return { status: active.has(unit) ? 0 : 3 };
    if (verb === 'restart') active.add(unit);
    if (verb === 'stop') active.delete(unit);
    return { status: 0, stdout: '', stderr: '' };
  };
  return { run, calls, active, took: () => calls.splice(0) };
}

test('Linux: the routines timer is a oneshot service and a timer every minute, and what a tick leaves running outlives it', async (t) => {
  const { home } = setup(t);
  const { installTimer, unitPath } = await import('../install.mjs');
  const sd = fakeSystemd();
  const store = join(home, 'store');
  const r = installTimer({ label: 'dev.herdr-channels.test.abc', wrapper: join(home, 'my bin', 'channels'), store, home, path: '/n/bin:/usr/bin', shell: '/bin/bash', platform: 'linux', run: sd.run });
  assert.equal(r.plist, unitPath(home, 'dev.herdr-channels.test.abc.timer'));
  assert.equal(r.plist, join(home, '.config', 'systemd', 'user', 'dev.herdr-channels.test.abc.timer'));
  assert.match(r.state, /started as dev\.herdr-channels\.test\.abc\.timer, every minute/);
  const service = readFileSync(unitPath(home, 'dev.herdr-channels.test.abc.service'), 'utf8');
  for (const s of ['Type=oneshot', 'KillMode=process', `ExecStart="${join(home, 'my bin', 'channels')}" "tick"`, `Environment="HOME=${home}"`, 'Environment="PATH=/n/bin:/usr/bin"', 'Environment="SHELL=/bin/bash"', `StandardOutput=append:${join(store, 'systemd.log')}`]) assert.ok(service.includes(s), s);
  const timer = readFileSync(r.plist, 'utf8');
  for (const s of ['OnCalendar=minutely', 'OnActiveSec=1', 'Persistent=true', 'Unit=dev.herdr-channels.test.abc.service', 'WantedBy=timers.target']) assert.ok(timer.includes(s), s);
  assert.deepEqual(sd.took(), ['daemon-reload', 'enable dev.herdr-channels.test.abc.timer', 'restart dev.herdr-channels.test.abc.timer']);
  // systemctl that can't be reached is said, not hidden.
  assert.match(installTimer({ label: 'x', wrapper: 'w', store, home, platform: 'linux', run: () => ({ status: 1, stderr: 'Failed to connect to bus' }) }).state, /couldn't load it: Failed to connect to bus/);
});

test('Linux: "%" and "$" in a unit file are written so systemd reads them as themselves', async () => {
  const { tickUnits } = await import('../install.mjs');
  const { service } = tickUnits({ label: 'x', wrapper: '/a%b/$c/"d"', home: '/h', path: '/p%q', shell: '/bin/sh', log: '/l%/x.log' });
  assert.ok(service.includes('ExecStart="/a%%b/$$c/\\"d\\"" "tick"'), service);
  assert.ok(service.includes('Environment="PATH=/p%%q"') && service.includes('append:/l%%/x.log'));
});

test('Linux: the session host’s unit lets turns finish, and isn’t replaced while a session is at work', async (t) => {
  const { home } = setup(t);
  const { installHost, unitPath } = await import('../install.mjs');
  const sd = fakeSystemd();
  const store = join(home, 'store');
  let working = false;
  const o = { label: 'dev.herdr-channels.tick', node: '/opt/node', store, wrapper: join(home, 'bin', 'channels'), home, path: '/opt:/usr/bin', shell: '/bin/bash', platform: 'linux', run: sd.run, sdk: () => ({ ok: true }), busy: () => working };
  const unit = 'dev.herdr-channels.host.service';
  const first = installHost(o);
  assert.equal(first.plist, unitPath(home, unit));
  assert.match(first.state, /^running as dev\.herdr-channels\.host$/);
  const text = readFileSync(first.plist, 'utf8');
  for (const s of ['ExecStart="/opt/node"', `"--dir" "${store}" "--sidekick" "${o.wrapper}"`, 'Restart=always', 'KillMode=mixed', 'TimeoutStopSec=infinity', 'StartLimitIntervalSec=0', 'Environment="PATH=/opt:/usr/bin"', 'Environment="SHELL=/bin/bash"', 'WantedBy=default.target']) assert.ok(text.includes(s), s);
  // Not waited for: a restart takes as long as the turns under way.
  assert.deepEqual(sd.took(), [`is-active ${unit}`, 'daemon-reload', `enable ${unit}`, `restart --no-block ${unit}`]);
  installHost(o);
  assert.deepEqual(sd.took(), [`is-active ${unit}`, `enable ${unit}`]);
  working = true;
  assert.match(installHost({ ...o, path: '/elsewhere' }).state, /left running/);
  assert.deepEqual(sd.took(), [`is-active ${unit}`]);
  assert.equal(readFileSync(first.plist, 'utf8'), text, 'the unit is left as it was, so the next install sees the change');
  working = false;
  installHost({ ...o, path: '/elsewhere' });
  assert.deepEqual(sd.took(), [`is-active ${unit}`, 'daemon-reload', `enable ${unit}`, `restart --no-block ${unit}`]);
  // A computer that only runs another's tasks (`channels worker install`): no sidekick.
  const worker = installHost({ ...o, label: 'dev.herdr-channels.worker', name: 'dev.herdr-channels.worker', wrapper: null });
  assert.equal(worker.plist, unitPath(home, 'dev.herdr-channels.worker.service'));
  assert.match(readFileSync(worker.plist, 'utf8'), new RegExp(`"--dir" "${store}"\\n`));
});

test('Linux: the web app’s unit keeps what its updates started alive, and takes new options with a restart', async (t) => {
  const { home } = setup(t);
  const { installWeb, unitPath, stampOf } = await import('../install.mjs');
  const sd = fakeSystemd();
  const store = join(home, 'store');
  const unit = 'dev.herdr-channels.web.service';
  const o = { label: 'dev.herdr-channels.tick', script: '/clone/bin/channels.mjs', wrapper: join(home, 'channels'), store, home, path: '/usr/bin', shell: '/bin/bash', platform: 'linux', run: sd.run, wait: () => {}, servers: () => [] };
  const first = installWeb(o);
  assert.equal(first.plist, unitPath(home, unit));
  assert.match(first.state, /^http:\/\/localhost:4780, kept running as dev\.herdr-channels\.web from now on/);
  const text = readFileSync(first.plist, 'utf8');
  for (const s of [`ExecStart="${o.wrapper}" "web"\n`, 'Environment="CHANNELS_WEB_SERVICE=1"', `Environment="CHANNELS_WEB_UNIT=${unit}"`, 'Restart=always', 'KillMode=process', 'WantedBy=default.target']) assert.ok(text.includes(s), s);
  assert.deepEqual(sd.took(), [`is-active ${unit}`, 'daemon-reload', `enable ${unit}`, `restart ${unit}`]);
  installWeb(o);
  assert.deepEqual(sd.took(), [`is-active ${unit}`, `enable ${unit}`], 'left running');
  // A new address, and settings of the command's own: a restart, even with the service's own server running.
  const changed = installWeb({ ...o, port: 4790, listen: '127.0.0.2', origin: 'https://box.example:4790', stamp: stampOf(null, 'box'), servers: () => [{ pid: 9, store, args: [], service: true }] });
  assert.match(changed.state, /^http:\/\/127\.0\.0\.2:4790 and https:\/\/box\.example:4790, kept running/);
  const now = readFileSync(changed.plist, 'utf8');
  assert.ok(now.includes('"web" "--port" "4790" "--listen" "127.0.0.2" "--origin" "https://box.example:4790"'), now);
  assert.match(now, /settings [0-9a-f]{12}/);
  assert.deepEqual(sd.took(), [`is-active ${unit}`, 'daemon-reload', `enable ${unit}`, `restart ${unit}`]);
  // One someone started with options of their own is theirs.
  sd.active.clear();
  assert.match(installWeb({ ...o, servers: () => [{ pid: 9, store, args: ['--port', '4999'], service: false }] }).state, /options of your own/);
});

test('Linux: install writes the units and no Herdr mod; your own options are recorded and kept; --uninstall takes the units away', async (t) => {
  const { home, appHome } = setup(t);
  const { install, installedOwn, uninstall, parse, unitPath } = await import('../install.mjs');
  const sd = fakeSystemd();
  const adapter = join(home, 'adapter.mjs');
  writeFileSync(adapter, 'export default () => ({});\n');
  const env = { PATH: '/usr/bin:/bin', HOME: home, SHELL: '/bin/bash', CHANNELS_CLAUDE: '/usr/bin/false' };
  const deps = { home, env, platform: 'linux', run: sd.run, sdk: () => ({ ok: true }), linger: () => false, log: () => {} };
  const go = (...args) => install(parse(['--no-codex', ...args], { HERDR_APP_HOME: '' }, home), deps);
  const store = join(home, '.local', 'state', 'herdr-channels');
  const bin = join(home, '.local', 'bin');
  const recorded = () => JSON.parse(readFileSync(join(store, 'install.json'), 'utf8')).args;
  const units = () => readdirSync(join(home, '.config', 'systemd', 'user')).sort();

  const r = go('--adapter', adapter, '--machine', 'box', '--web-listen', '127.0.0.2', '--web-origin', 'https://box.example:4780/');
  assert.deepEqual(units(), ['dev.herdr-channels.host.service', 'dev.herdr-channels.tick.service', 'dev.herdr-channels.tick.timer', 'dev.herdr-channels.web.service']);
  assert.equal(r.noLinger, true);
  assert.deepEqual(readdirSync(join(appHome, 'mods')), []);
  const wrapper = readFileSync(join(bin, 'channels'), 'utf8');
  assert.match(wrapper, /^export CHANNELS_MACHINE="\$\{CHANNELS_MACHINE:-box\}"$/m);
  assert.ok(wrapper.includes(`export CHANNELS_ADAPTER="\${CHANNELS_ADAPTER:-${adapter}}"`));
  const own = { adapter, machine: 'box', webListen: '127.0.0.2', webOrigin: 'https://box.example:4780' };
  assert.deepEqual(installedOwn(bin), own);
  const args = recorded();
  assert.deepEqual(args.slice(-8), ['--adapter', adapter, '--machine', 'box', '--web-listen', '127.0.0.2', '--web-origin', 'https://box.example:4780']);
  const web = () => readFileSync(unitPath(home, 'dev.herdr-channels.web.service'), 'utf8');
  assert.ok(web().includes('"--listen" "127.0.0.2" "--origin" "https://box.example:4780"'));
  const host = readFileSync(unitPath(home, 'dev.herdr-channels.host.service'), 'utf8');
  assert.ok(host.includes(`"--sidekick" "${join(bin, 'channels')}"`) && host.includes(join(home, '.local', 'bin')) && host.includes(dirname(process.execPath)));

  // An install that names none keeps what the command had; so does `channels update`, which names what was recorded.
  const before = web();
  go();
  assert.deepEqual(installedOwn(bin), own);
  assert.deepEqual(recorded(), args);
  assert.equal(web(), before);
  // An empty value clears one.
  go('--machine', '');
  assert.deepEqual(installedOwn(bin), { ...own, machine: null });
  assert.ok(!recorded().includes('--machine'));
  assert.notEqual(web(), before, 'the web app starts again on the change');
  assert.throws(() => go('--web-origin', ''), /--web-listen goes with --web-origin/);
  assert.throws(() => go('--adapter', join(home, 'none.mjs')), /isn't there/);

  writeFileSync(unitPath(home, 'someone-else.service'), 'theirs');
  sd.took();
  const o = parse([], { HERDR_APP_HOME: '' }, home);
  const gone = uninstall(o, { home, platform: 'linux', run: sd.run, log: () => {} });
  assert.deepEqual(units(), ['someone-else.service']);
  assert.ok(gone.includes(unitPath(home, 'dev.herdr-channels.tick.timer')));
  assert.deepEqual(sd.took(), ['disable dev.herdr-channels.tick.timer', 'stop dev.herdr-channels.tick.timer', 'disable dev.herdr-channels.web.service', 'stop dev.herdr-channels.web.service', 'disable dev.herdr-channels.host.service', 'stop --no-block dev.herdr-channels.host.service', 'stop dev.herdr-channels.tick.service', 'daemon-reload']);
  // With no units there, systemctl isn't called at all.
  uninstall(o, { home, platform: 'linux', run: sd.run, log: () => {} });
  assert.deepEqual(sd.took(), []);
});

test('Linux: --no-host, --no-timer, --no-web and --dry-run write no unit for what they leave out, and no Herdr mod', async (t) => {
  const { home, appHome } = setup(t);
  const { install, parse } = await import('../install.mjs');
  const sd = fakeSystemd();
  const deps = { home, env: { PATH: '/usr/bin:/bin', CHANNELS_CLAUDE: '/usr/bin/false' }, platform: 'linux', run: sd.run, sdk: () => ({ ok: true }), linger: () => true, log: () => {} };
  const go = (...args) => install(parse(['--no-codex', ...args], { HERDR_APP_HOME: '' }, home), deps);
  const dir = join(home, '.config', 'systemd', 'user');
  go('--dry-run');
  assert.equal(existsSync(dir), false);
  assert.equal(existsSync(join(home, '.local', 'bin', 'channels')), false);
  go('--no-timer');
  assert.equal(existsSync(dir), false);
  assert.deepEqual(sd.took(), []);
  go('--no-host');
  assert.deepEqual(readdirSync(dir).sort(), ['dev.herdr-channels.tick.service', 'dev.herdr-channels.tick.timer']);
  go('--no-web');
  assert.ok(!readdirSync(dir).includes('dev.herdr-channels.web.service'));
  assert.deepEqual(readdirSync(join(appHome, 'mods')), []);
});

test('--adapter, --machine, --web-listen and --web-origin are checked', async () => {
  const { parse } = await import('../install.mjs');
  const p = (...a) => parse(a, {}, '/h');
  assert.equal(p('--adapter', '~/a.mjs').adapter, '/h/a.mjs');
  assert.throws(() => p('--adapter', 'a.mjs'), /absolute path/);
  assert.throws(() => p('--adapter', '/a.js'), /absolute path/);
  assert.throws(() => p('--machine', 'Not A Name'), /--machine/);
  assert.throws(() => p('--web-listen', '0.0.0.0'), /--web-listen/);
  assert.throws(() => p('--web-origin', 'https://x.example/path'), /--web-origin/);
});

test('on Linux the running web apps are read from /proc', async (t) => {
  const { webServers } = await import('../install.mjs');
  const proc = mkdtempSync(join(tmpdir(), 'proc-'));
  t.after(() => rmSync(proc, { recursive: true, force: true }));
  const add = (pid, ppid, argv, env) => {
    mkdirSync(join(proc, `${pid}`));
    writeFileSync(join(proc, `${pid}`, 'stat'), `${pid} (node (x)) S ${ppid} 1 1\n`);
    writeFileSync(join(proc, `${pid}`, 'cmdline'), `${argv.join('\0')}\0`);
    writeFileSync(join(proc, `${pid}`, 'environ'), `${env.join('\0')}\0`);
  };
  add(101, 1, ['/n/node', '/c/bin/channels.mjs', 'web', '--port', '4790'], ['CHANNELS_DIR=/a store', 'CHANNELS_WEB_SERVICE=1']);
  add(102, 1, ['/n/node', '/c/bin/channels.mjs', 'tick'], ['CHANNELS_DIR=/a store']);
  mkdirSync(join(proc, '103')); // gone, or another person's: left out
  mkdirSync(join(proc, 'self'));
  assert.deepEqual(webServers({ script: '/c/bin/channels.mjs', platform: 'linux', proc }), [{ pid: 101, ppid: 1, args: ['--port', '4790'], store: '/a store', service: true }]);
});

test('channels web --stop stops a server systemd keeps running through systemd, not by killing it', (t) => {
  const { home, env, install } = setup(t);
  install();
  const store = join(home, '.local', 'state', 'herdr-channels');
  const fake = join(home, 'fake');
  mkdirSync(fake);
  writeFileSync(join(fake, 'systemctl'), `#!/bin/sh\necho "$@" >> "${join(fake, 'calls')}"\n`, { mode: 0o755 });
  // This test's own process stands for the server: it must not be signalled.
  writeFileSync(join(store, `web-keeper-${process.pid}.json`), JSON.stringify({ pid: process.pid, port: 4780, unit: 'dev.herdr-channels.web.service' }));
  const r = spawnSync(process.execPath, [join(repo, 'bin', 'channels.mjs'), 'web', '--stop'], { encoding: 'utf8', env: { ...env, CHANNELS_DIR: store, PATH: `${fake}:/usr/bin:/bin` } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Stopped Channels in the browser\. systemctl --user start dev\.herdr-channels\.web\.service starts it again\./);
  assert.equal(readFileSync(join(fake, 'calls'), 'utf8').trim(), '--user stop dev.herdr-channels.web.service');
});

test('`channels worker install` takes the --label it names', async () => {
  const { parseArgs } = await import('../bin/channels.mjs');
  assert.deepEqual(parseArgs(['install', '--label', 'dev.herdr-channels.test.worker']), { opts: { label: 'dev.herdr-channels.test.worker' }, pos: ['install'] });
});
