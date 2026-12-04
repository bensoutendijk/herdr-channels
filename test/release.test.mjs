// Versions and updates (bin/release.mjs): the version from git describe, the cached check against GitHub Releases,
// the fast-forward to a release tag with its refusals, and the whole update.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkRelease, cloneVersion, compareVersions, fastForward, fetchLatest, parseFeed, parseLatest, readRelease, readUpdate, reinstall, releaseStatus, update, UpdateRefused, versionOf } from '../bin/release.mjs';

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
