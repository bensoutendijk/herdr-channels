// Versions and updates (bin/release.mjs): the version from git describe, the cached check against GitHub Releases,
// the fast-forward to a release tag with its refusals, the whole update, and the updates toast.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkRelease, cloneVersion, compareVersions, fastForward, fetchLatest, parseFeed, parseLatest, readRelease, readUpdate, reinstall, releaseStatus, update, UpdateRefused, versionOf } from '../bin/release.mjs';
import { BRIEF, DONE, FAILED, NEWS_MS, restartWanted, SHORT, STICKY, updateToast, versionLabel, WAIT_MS } from '../mods/channels/updates.js';

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'release-')));
const NOTES = (v) => `https://github.com/bensoutendijk/herdr-channels/releases/tag/v${v}`;
const latest = (v) => ({ version: v, tag: `v${v}`, url: NOTES(v), published_at: '2026-11-20T00:00:00Z' });

test('the version from git describe: a tag, past a tag, changes not committed, none', () => {
  assert.equal(versionOf('v1.2.0-0-gabc1234\n'), '1.2.0');
  assert.equal(versionOf('v1.2.0-3-gabc1234'), '1.2.0+3.gabc1234');
  assert.equal(versionOf('v1.2.0-0-gabc1234-dirty'), '1.2.0+0.gabc1234.dirty');
  assert.equal(versionOf('abc1234'), null);
  assert.equal(versionOf(''), null);
  assert.equal(compareVersions('1.10.0', '1.9.3'), 1);
  assert.equal(compareVersions('1.2.0+3.gabc1234', '1.2.0'), 0, 'past a tag is that release, not older');
  assert.equal(compareVersions('1.2.0', '1.2.1'), -1);
});

test('GitHub\'s latest release: its vX.Y.Z tag and this repo\'s notes link, nothing else', () => {
  assert.deepEqual(parseLatest({ tag_name: 'v1.0.1', html_url: NOTES('1.0.1'), published_at: 'x', body: 'notes', author: { login: 'someone' } }), { version: '1.0.1', tag: 'v1.0.1', url: NOTES('1.0.1'), published_at: 'x' });
  assert.equal(parseLatest({ tag_name: 'v1.0.1', html_url: 'https://example.com/evil' }).url, NOTES('1.0.1'), 'a link elsewhere is replaced');
  assert.throws(() => parseLatest({ tag_name: 'nightly' }), /no vX.Y.Z tag/);
});

test('the check is cached: asked again once it is a minute old, five minutes after a failure', async () => {
  const dir = tmp();
  let asked = 0;
  const look = async () => { asked++; return latest('1.0.1'); };
  const t0 = Date.parse('2026-11-20T10:00:00Z');
  assert.equal((await checkRelease({ dir, now: t0, fetchLatest: look })).latest.version, '1.0.1');
  await checkRelease({ dir, now: t0 + 30_000, fetchLatest: look });
  assert.equal(asked, 1, 'half a minute later: the cache');
  await checkRelease({ dir, now: t0 + 60_000, fetchLatest: look });
  assert.equal(asked, 2, 'the next tick, a minute later: asked again');
  await checkRelease({ dir, now: t0 + 61_000, maxAgeMs: 0, fetchLatest: look });
  assert.equal(asked, 3, '--check asks at once');
  // A failure keeps the last answer, and is retried after five minutes.
  const down = async () => { asked++; throw new Error('GitHub answered 503'); };
  const t1 = t0 + 10 * 60_000;
  const failed = await checkRelease({ dir, now: t1, fetchLatest: down });
  assert.equal(failed.error, 'GitHub answered 503');
  assert.equal(failed.latest.version, '1.0.1');
  await checkRelease({ dir, now: t1 + 2 * 60_000, fetchLatest: down });
  assert.equal(asked, 4);
  await checkRelease({ dir, now: t1 + 5 * 60_000 + 1000, fetchLatest: look });
  assert.equal(asked, 5);
  rmSync(dir, { recursive: true, force: true });
});

// The releases' Atom feed, as github.com serves it (trimmed).
const FEED = (...vs) => `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>Release notes from herdr-channels</title>
${vs.map((v) => `  <entry>
    <id>tag:github.com,2008:Repository/1/v${v}</id>
    <updated>2026-11-30T00:44:20Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/bensoutendijk/herdr-channels/releases/tag/v${v}"/>
    <title>v${v}</title>
    <content type="html">&lt;h2&gt;notes&lt;/h2&gt;</content>
  </entry>`).join('\n')}
</feed>`;

test('the feed: its newest vX.Y.Z release, with this repo\'s notes link', () => {
  assert.deepEqual(parseFeed(FEED('1.14.2', '1.14.1')), { version: '1.14.2', tag: 'v1.14.2', url: NOTES('1.14.2'), published_at: '2026-11-30T00:44:20Z' });
  assert.equal(parseFeed(FEED('1.9.0', '1.10.0')).version, '1.10.0', 'by version, not by place');
  assert.throws(() => parseFeed(FEED()), /no release yet/);
  assert.throws(() => parseFeed('<html>'), /no release yet/);
});

test('an unchanged feed costs nothing: the ETag goes back, and a 304 keeps what the cache has', async () => {
  const dir = tmp();
  const seen = [];
  let body = FEED('1.0.1');
  const fetch = async (url, { headers }) => {
    seen.push(headers['if-none-match'] ?? null);
    const etag = `W/"${body.length}"`;
    if (headers['if-none-match'] === etag) return new Response(null, { status: 304 });
    return new Response(body, { status: 200, headers: { etag, 'content-type': 'application/atom+xml' } });
  };
  const look = (o) => fetchLatest({ ...o, url: 'https://example.invalid/releases.atom', fetch });
  const t0 = Date.parse('2026-11-30T10:00:00Z');
  assert.equal((await checkRelease({ dir, now: t0, fetchLatest: look })).latest.version, '1.0.1');
  const etag = readRelease(dir).etag;
  assert.ok(etag);
  const again = await checkRelease({ dir, now: t0 + 60_000, fetchLatest: look });
  assert.equal(again.latest.version, '1.0.1');
  assert.equal(again.etag, etag);
  body = FEED('1.1.0', '1.0.1');
  assert.equal((await checkRelease({ dir, now: t0 + 120_000, fetchLatest: look })).latest.version, '1.1.0', 'a new release is a new ETag');
  assert.deepEqual(seen, [null, etag, etag]);
  // The API's JSON still works (a sandbox's file).
  const json = async () => new Response(JSON.stringify({ tag_name: 'v2.0.0', html_url: NOTES('2.0.0') }), { status: 200 });
  assert.equal((await fetchLatest({ url: 'http://x', fetch: json })).latest.version, '2.0.0');
  rmSync(dir, { recursive: true, force: true });
});

test('a release is available when it is newer than the installed version, or the version is unknown', async () => {
  const dir = tmp();
  await checkRelease({ dir, fetchLatest: async () => latest('1.0.1') });
  assert.equal(releaseStatus({ dir, build: { version: '1.0.0' } }).available, true);
  assert.equal(releaseStatus({ dir, build: { version: '1.0.1' } }).available, false);
  assert.equal(releaseStatus({ dir, build: { version: '1.0.1+2.gabc1234' } }).available, false);
  assert.equal(releaseStatus({ dir, build: { version: '1.1.0' } }).available, false);
  assert.equal(releaseStatus({ dir, build: { id: 'x' } }).available, true, 'an install from before versions');
  assert.equal(releaseStatus({ dir: tmp(), build: { version: '1.0.0' } }).available, false, 'never checked');
  rmSync(dir, { recursive: true, force: true });
});

// A remote with two releases, and a clone of it on the first.
function repos() {
  const root = tmp();
  const git = (cwd, ...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const origin = join(root, 'origin');
  mkdirSync(origin);
  git(origin, 'init', '-q', '-b', 'main');
  writeFileSync(join(origin, 'a.txt'), '1\n');
  git(origin, 'add', '.');
  git(origin, 'commit', '-qm', 'feat: one');
  git(origin, 'tag', 'v1.0.0');
  const clone = join(root, 'clone');
  git(root, 'clone', '-q', origin, clone);
  writeFileSync(join(origin, 'a.txt'), '2\n');
  git(origin, 'commit', '-qam', 'fix: two');
  git(origin, 'tag', 'v1.0.1');
  return { root, origin, clone, git };
}

test('the clone fast-forwards to the release tag', () => {
  const { root, origin, clone, git } = repos();
  assert.equal(cloneVersion(clone), '1.0.0');
  const r = fastForward({ repo: clone, tag: 'v1.0.1' });
  assert.equal(r.already, false);
  assert.equal(git(clone, 'rev-parse', 'HEAD'), git(origin, 'rev-parse', 'v1.0.1'));
  assert.equal(git(clone, 'symbolic-ref', '--short', 'HEAD'), 'main', 'still on its branch');
  assert.equal(cloneVersion(clone), '1.0.1');
  assert.equal(fastForward({ repo: clone, tag: 'v1.0.1' }).already, true);
  rmSync(root, { recursive: true, force: true });
});

test('a clone with changes, with its own commits, or past the release is left alone, with why', () => {
  let { root, clone, git } = repos();
  writeFileSync(join(clone, 'a.txt'), 'mine\n');
  assert.throws(() => fastForward({ repo: clone, tag: 'v1.0.1' }), (e) => e instanceof UpdateRefused && /changes not committed/.test(e.message));
  assert.equal(readFileSync(join(clone, 'a.txt'), 'utf8'), 'mine\n');
  rmSync(root, { recursive: true, force: true });

  ({ root, clone, git } = repos());
  writeFileSync(join(clone, 'b.txt'), 'mine\n');
  git(clone, 'add', '.');
  git(clone, 'commit', '-qm', 'my own');
  const head = git(clone, 'rev-parse', 'HEAD');
  assert.throws(() => fastForward({ repo: clone, tag: 'v1.0.1' }), /commits that aren't in v1.0.1/);
  assert.equal(git(clone, 'rev-parse', 'HEAD'), head);
  rmSync(root, { recursive: true, force: true });

  ({ root, clone, git } = repos());
  git(clone, 'pull', '-q', '--ff-only');
  writeFileSync(join(clone, 'c.txt'), 'x\n');
  git(clone, 'add', '.');
  git(clone, 'commit', '-qm', 'newer');
  assert.throws(() => fastForward({ repo: clone, tag: 'v1.0.1' }), /past v1.0.1 already/);
  assert.throws(() => fastForward({ repo: clone, tag: 'v9.9.9' }), /isn't in the clone's remote/);
  rmSync(root, { recursive: true, force: true });
});

test('update: checks now, moves the clone, installs with the recorded options, and records how it went', async () => {
  const { root, clone } = repos();
  const dir = join(root, 'store');
  const look = async () => latest('1.0.1');
  await assert.rejects(update({ dir, repo: clone, look }), /from before updates/);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'install.json'), JSON.stringify({ repo: clone, args: ['--store', dir, '--name', 'channels'] }));
  const calls = [];
  const said = [];
  const r = await update({ dir, repo: clone, look, say: (line) => said.push(line), install: ({ repo, args }) => { calls.push({ repo, args, version: cloneVersion(repo) }); return { summary: 'Restarted #general.' }; } });
  assert.deepEqual(calls, [{ repo: clone, args: ['--store', dir, '--name', 'channels'], version: '1.0.1' }], 'the install runs from the release');
  assert.equal(r.message, 'Updated to 1.0.1. Restarted #general.');
  assert.deepEqual(said, ['Looking up the latest release…', 'Fetching 1.0.1…', 'Installing 1.0.1…'], 'each step is said as it starts');
  // The install is told an update asks (the open tasks restart on it too), and its line about the chats is passed on.
  const ran = [];
  const done = reinstall({ repo: clone, args: ['--store', dir], node: 'node', run: (cmd, args, o) => { ran.push({ args, update: o.env.CHANNELS_UPDATE }); return { status: 0, stdout: 'Installed\n  chats    Chats and tasks restart by themselves.\n' }; } });
  assert.deepEqual(ran, [{ args: [join(clone, 'install.mjs'), '--store', dir, '--no-switch'], update: '1' }]);
  assert.equal(done.summary, 'Chats and tasks restart by themselves.');
  assert.deepEqual({ state: readUpdate(dir).state, to: readUpdate(dir).to }, { state: 'done', to: '1.0.1' });
  // A refusal is recorded for the sidebar too.
  writeFileSync(join(clone, 'a.txt'), 'mine\n');
  await assert.rejects(update({ dir, repo: clone, look: async () => latest('1.0.1') }), /changes not committed/);
  assert.equal(readUpdate(dir).state, 'failed');
  assert.match(releaseStatus({ dir, build: { version: '1.0.0' } }).update.message, /changes not committed/);
  rmSync(root, { recursive: true, force: true });
});

test('the updates toast: one message at a time, never a question unless something failed', () => {
  const release = { current: '1.0.0', latest: '1.0.1', url: NOTES('1.0.1'), available: true, update: null };
  const at = '2026-11-20T22:20:11.000Z';
  const now = Date.parse(at) + 5000;
  const upd = { name: 'channels.update' };
  const chat = (channel, behind, state = 'idle') => ({ channel, behind, state, claude: '2.1.4' });
  const updates = (...chats) => ({ build: { id: 'b', label: 'abc1234' }, claude: '2.1.5', asked: null, chats });
  // A release out: the mod installs it at once, so the toast says it is being installed, with nothing to click.
  const updating = { key: 'updating:1.0.1', title: 'Updating herdr-channels to 1.0.1…', body: "Nothing to do. You'll get a note when it's done.", level: 'info', timeout: BRIEF, action: null };
  assert.deepEqual(updateToast({ release, now }), updating);
  assert.deepEqual(updateToast({ release, clicked: true, now }), updating);
  assert.deepEqual(updateToast({ release: { ...release, update: { state: 'running', to: '1.0.1', at } }, updates: updates(chat('general', ['channels'])), now }), updating);
  assert.deepEqual(updateToast({ release: { ...release, update: { state: 'running', to: '1.0.0', at } }, now }), updating, 'the record names the release before until the update has looked');
  // Failed: why, and a click tries again. A failure for an older release is stale: the new one is installed.
  assert.deepEqual(updateToast({ release: { ...release, update: { state: 'failed', to: '1.0.1', message: 'The clone has changes not committed. Commit or drop them, then update again.', at } }, now }),
    { key: `failed:${at}`, title: 'Update to 1.0.1 failed', body: 'The clone has changes not committed. Commit or drop them, then update again. Click to try again.', level: 'error', timeout: FAILED, action: upd });
  assert.equal(updateToast({ release: { ...release, update: { state: 'failed', to: '1.0.0', message: 'old', at } }, now }).key, 'updating:1.0.1');
  // Installed, a chat still to restart on it (mid-turn): the same "Updating…" toast stays, so nothing changes on screen.
  const done = { ...release, current: '1.0.1', available: false, update: { state: 'done', to: '1.0.1', message: 'Updated to 1.0.1. #design restarts when its turn ends.', at } };
  assert.deepEqual(updateToast({ release: done, updates: updates(chat('design', ['channels'], 'busy'), chat('ops', [])), now }), updating);
  // Every chat on it: done, said once, and it goes by itself.
  assert.deepEqual(updateToast({ release: done, updates: updates(chat('design', []), chat('ops', [])), now: now + 90_000 }),
    { key: `updated:${at}`, title: 'herdr-channels updated to 1.0.1', body: 'Every chat runs it now.', level: 'success', timeout: DONE, action: null });
  assert.equal(updateToast({ release: done, updates: updates(), now }).body, 'Nothing else to do.');
  // A chat that never comes free (a draft in its prompt): done after WAIT_MS all the same, naming it.
  assert.equal(updateToast({ release: done, updates: updates(chat('design', ['channels'])), now: Date.parse(at) + WAIT_MS + 1 }).body, '#design restarts on it when free.');
  assert.equal(updateToast({ release: done, updates: updates(), now: Date.parse(at) + NEWS_MS + 1 }), null, 'old news');
  // A newer Claude Code, or a chat behind with no update under way: no toast; the mod restarts them on its own.
  assert.equal(updateToast({ updates: updates(chat('general', ['claude']), chat('ops', ['claude'], 'busy')), now }), null);
  assert.equal(updateToast({ updates: updates(chat('general', ['channels'])), now }), null);
  assert.equal(updateToast({ release, updates: updates(chat('general', ['claude'])), now }).key, 'updating:1.0.1');
  // Restarting (Refresh all), then what it did.
  assert.deepEqual(updateToast({ release, refreshing: true, now }), { key: 'refreshing', title: 'Restarting chats…', body: 'Each one restarts once its turn ends. Nothing to do.', level: 'info', timeout: BRIEF, action: null });
  assert.deepEqual(updateToast({ refreshed: { message: 'Restarted #general.', at: now - 1000 }, now }), { key: `refreshed:${now - 1000}`, title: 'Chats restarted', body: 'Restarted #general.', level: 'success', timeout: SHORT, action: null });
  assert.equal(updateToast({ refreshed: { message: 'x', at: now - 1000, failed: true }, now }).level, 'error');
  // A mod-only install (a store on another machine): an update reloads the mod and restarts no chat, so it is done.
  assert.equal(updateToast({ release: done, updates: updates(chat('general', ['channels'], 'busy')), remote: true, now }).body, 'Nothing else to do.');
  assert.equal(updateToast({}), null);
  // None stays on screen: each goes by itself within seconds (and a click closes any of them).
  const all = [updateToast({ release, now }), updateToast({ release, refreshing: true, now }), updateToast({ release: done, updates: updates(), now }),
    updateToast({ release: { ...release, update: { state: 'failed', to: '1.0.1', message: 'x', at } }, now }), updateToast({ refreshed: { message: 'x', at: now - 1000 }, now })];
  for (const t of all) assert.ok(t.timeout <= 20000 && t.timeout !== STICKY, `${t.key} goes by itself`);
  assert.equal(versionLabel('1.0.1'), 'v1.0.1');
  assert.equal(versionLabel(null), null);
});

test('a restart is wanted, without a click, whenever chats or tasks are behind and nobody asked yet', () => {
  const chat = (channel, behind, state = 'idle') => ({ channel, behind, state, claude: '2.1.4' });
  const updates = (chats, more = {}) => ({ build: { id: 'b', label: 'abc1234' }, claude: '2.1.5', asked: null, chats, ...more });
  assert.equal(restartWanted(null), null);
  assert.equal(restartWanted(updates([chat('general', [])])), null);
  assert.deepEqual(restartWanted(updates([chat('ops', ['claude'], 'busy'), chat('general', ['claude'])])), { key: '2.1.5//b:general=claude,ops=claude' });
  // The same chats behind a later Claude Code: a new ask.
  assert.notEqual(restartWanted({ ...updates([chat('general', ['claude'])]), claude: '2.1.6' }).key, restartWanted(updates([chat('general', ['claude'])])).key);
  // Asked already, the chat mid-turn: it restarts after its turn without another ask.
  assert.equal(restartWanted(updates([chat('ops', ['claude'], 'busy')], { asked: '2.1.5' })), null);
  // Tasks behind count too.
  assert.deepEqual(restartWanted(updates([], { tasks: [{ channel: 'ops', ref: 'studio/s1', behind: ['claude'], state: 'working' }] })), { key: '2.1.5//b:studio/s1=claude' });
});
