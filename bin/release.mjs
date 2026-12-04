// Versions and updates: herdr-channels is released on GitHub (semantic-release tags vX.Y.Z on every merge to main and
// publishes a GitHub Release), and an install learns about a newer release from there.
//
// - The version: install.mjs reads it from the clone (`git describe`): "1.2.0" on a release tag, "1.2.0+3.gabc1234"
//   past one, with ".dirty" for changes not committed, and null in a clone without tags. It goes into build.json in
//   the store, beside the build id.
// - The check: GET https://github.com/<repo>/releases.atom (the releases' Atom feed), unauthenticated, with a
//   generic User-Agent and the last answer's ETag (If-None-Match), and nothing else (no version, no machine, no
//   account). The answer is cached in the store (release.json, with the ETag); the timer's tick asks again once it is
//   CHECK_MS old, so every minute, and `channels update --check` asks at once. Unchanged, GitHub answers 304 with no
//   body. The feed is github.com's, not the REST API's: an unauthenticated API request counts against 60 an hour
//   for the whole IP even when it answers 304 (tested 2026-11-30), and the feed has no such limit.
// - The update, only when asked (the sidebar's Update button, or `channels update`): the clone is fast-forwarded to
//   the release tag, and install.mjs runs again with this Mac's options as the last install recorded them
//   (install.json in the store). That install starts the restart of the chats and tasks on the new build in a
//   process of its own and doesn't wait for it (see "updates" in channels.mjs), so the update is over in seconds
//   however many of them are open or mid-turn. It says each step as it takes it (`say`).
//   A clone with changes not committed, or one that has gone its own way, is left alone, and the reason given.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_SLUG = 'bensoutendijk/herdr-channels';
export const LATEST_URL = `https://github.com/${REPO_SLUG}/releases.atom`;
export const CHECK_MS = 50_000; // how old a check may be before the tick (every 60 s) asks again
export const RETRY_MS = 5 * 60_000; // after a failed check
export const UPDATE_MS = 15 * 60_000; // an update still "running" after this is taken to have died
const TAG = /^v(\d+\.\d+\.\d+)$/;
const NOTES = new RegExp(`^https://github\\.com/${REPO_SLUG.replace('/', '\\/')}/releases/tag/v\\d+\\.\\d+\\.\\d+$`);

// What the words call the computer channels runs on: it may be a Linux server.
export const computerName = (platform = process.platform) => (platform === 'darwin' ? 'this Mac' : 'this computer');
export const HERE_NAME = computerName();

// This clone (bin/..).
export const CLONE = dirname(dirname(fileURLToPath(import.meta.url)));

const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
function writeAtomic(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

// ---------- the version ----------

// `git describe --tags --long --dirty --match v*` → the version: "1.2.0", "1.2.0+3.gabc1234", "1.2.0+0.gabc1234.dirty".
export function versionOf(describe) {
  const m = /^v(\d+\.\d+\.\d+)-(\d+)-(g[0-9a-f]+)(-dirty)?$/.exec(`${describe ?? ''}`.trim());
  if (!m) return null;
  return m[2] === '0' && !m[4] ? m[1] : `${m[1]}+${m[2]}.${m[3]}${m[4] ? '.dirty' : ''}`;
}

export function cloneVersion(repo = CLONE, run = spawnSync) {
  const r = run('git', ['-C', repo, 'describe', '--tags', '--long', '--dirty', '--match', 'v[0-9]*.[0-9]*.[0-9]*'], { encoding: 'utf8', timeout: 10_000 });
  return r.status === 0 ? versionOf(r.stdout) : null;
}

// Version strings compared on their X.Y.Z (1.10.0 > 1.9.3); null when either isn't one.
export function compareVersions(a, b) {
  const pa = /^(\d+)\.(\d+)\.(\d+)/.exec(`${a ?? ''}`);
  const pb = /^(\d+)\.(\d+)\.(\d+)/.exec(`${b ?? ''}`);
  if (!pa || !pb) return null;
  for (let i = 1; i <= 3; i++) if (Number(pa[i]) !== Number(pb[i])) return Number(pa[i]) < Number(pb[i]) ? -1 : 1;
  return 0;
}

// ---------- the check ----------

const releaseFile = (dir) => join(dir, 'release.json'); // { checked_at, latest: { version, tag, url, published_at } | null, error }
const updateFile = (dir) => join(dir, 'update.json'); // { state: running | done | failed, to, message, at, pid }
const installFile = (dir) => join(dir, 'install.json'); // { repo, args, at }: what install.mjs was given, for an update

export const readRelease = (dir) => readJson(releaseFile(dir));
export const readUpdate = (dir) => readJson(updateFile(dir));
export const readInstall = (dir) => readJson(installFile(dir));
export const writeInstall = (dir, value) => writeAtomic(installFile(dir), `${JSON.stringify(value, null, 2)}\n`);
const writeUpdate = (dir, value) => writeAtomic(updateFile(dir), `${JSON.stringify({ ...value, at: new Date().toISOString() })}\n`);

// GitHub's answer for the latest release, as the parts we keep. Throws on anything else.
export function parseLatest(body) {
  const tag = `${body?.tag_name ?? ''}`;
  const m = TAG.exec(tag);
  if (!m) throw new Error(`the latest release has no vX.Y.Z tag (${tag || 'none'})`);
  return { version: m[1], tag, url: NOTES.test(`${body.html_url ?? ''}`) ? body.html_url : `https://github.com/${REPO_SLUG}/releases/tag/${tag}`, published_at: body.published_at ?? null };
}

// The feed's newest vX.Y.Z release, as the parts we keep. Throws when it has none.
export function parseFeed(xml) {
  const found = [];
  for (const m of `${xml ?? ''}`.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const href = /<link[^>]*href="([^"]+)"/.exec(m[1])?.[1] ?? '';
    const tag = /\/releases\/tag\/([^"/?#]+)$/.exec(href)?.[1] ?? /<title>([^<]*)<\/title>/.exec(m[1])?.[1] ?? '';
    const t = TAG.exec(tag);
    if (t) found.push({ version: t[1], tag, url: `https://github.com/${REPO_SLUG}/releases/tag/${tag}`, published_at: /<updated>([^<]*)<\/updated>/.exec(m[1])?.[1] ?? null });
  }
  if (!found.length) throw new Error('no release yet');
  return found.reduce((a, b) => (compareVersions(b.version, a.version) > 0 ? b : a));
}

// Asks for the latest release: { latest, etag }, or { unchanged: true } when `etag` is still current. The answer is
// the Atom feed, or the API's JSON (CHANNELS_RELEASES_URL may point at either: tests and sandboxes serve a file).
export async function fetchLatest({ url = process.env.CHANNELS_RELEASES_URL || LATEST_URL, etag = null, fetch = globalThis.fetch, timeoutMs = 15_000 } = {}) {
  const headers = { accept: 'application/atom+xml, application/json', 'user-agent': 'herdr-channels', ...(etag ? { 'if-none-match': etag } : {}) };
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (res.status === 304) return { unchanged: true };
  if (res.status === 404) throw new Error('no release yet');
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const text = await res.text();
  const latest = text.trimStart().startsWith('{') ? parseLatest(JSON.parse(text)) : parseFeed(text);
  return { latest, etag: res.headers.get('etag') ?? null };
}

// Asks GitHub when the last check is older than `maxAgeMs` (0: now), and caches the answer. Answers the cache.
// After a failure it waits RETRY_MS. `fetchLatest` answers { latest, etag }, { unchanged: true }, or the release itself.
export async function checkRelease({ dir, maxAgeMs = CHECK_MS, now = Date.now(), fetchLatest: look = fetchLatest } = {}) {
  const was = readRelease(dir);
  const age = was?.checked_at ? now - Date.parse(was.checked_at) : Infinity;
  if (age >= 0 && age < (was?.error && maxAgeMs ? Math.max(maxAgeMs, RETRY_MS) : maxAgeMs)) return was;
  let next;
  try {
    // An ETag is sent only while the cache holds what it stands for.
    const r = await look({ etag: was?.latest && !was.error ? was.etag ?? null : null });
    const got = r?.unchanged ? { latest: was?.latest ?? null, etag: was?.etag ?? null } : r?.version ? { latest: r, etag: null } : { latest: r?.latest ?? null, etag: r?.etag ?? null };
    next = { checked_at: new Date(now).toISOString(), latest: got.latest, etag: got.etag, error: null };
  } catch (err) {
    next = { checked_at: new Date(now).toISOString(), latest: was?.latest ?? null, etag: null, error: String(err?.message ?? err) };
  }
  writeAtomic(releaseFile(dir), `${JSON.stringify(next)}\n`);
  return next;
}

// What `channels list --json` says about releases (updates.release): the version installed, the latest release
// known, whether it is newer, and the last update's state. `current` null is an install from before versions.
export function releaseStatus({ dir, build, now = Date.now() }) {
  const cache = readRelease(dir);
  const latest = cache?.latest ?? null;
  const current = build?.version ?? null;
  let update = readUpdate(dir);
  if (update?.state === 'running' && !(now - Date.parse(update.at) < UPDATE_MS && alive(update.pid))) update = { ...update, state: 'failed', message: 'The update stopped before it finished.' };
  return {
    current,
    latest: latest?.version ?? null,
    tag: latest?.tag ?? null,
    url: latest?.url ?? null,
    available: Boolean(latest) && (current == null || compareVersions(current, latest.version) < 0),
    checked_at: cache?.checked_at ?? null,
    error: cache?.error ?? null,
    update: update ? { state: update.state, to: update.to ?? null, message: update.message ?? null, at: update.at ?? null } : null,
  };
}

function alive(pid) {
  if (!Number.isInteger(pid)) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

// ---------- the update ----------

export class UpdateRefused extends Error {}

// Fast-forwards the clone to `tag` (fetched first), or refuses with why, in a line short enough for the sidebar's
// updates toast (`channels update` names the clone). Answers { from, to, already }.
export function fastForward({ repo = CLONE, tag, git = gitRunner(repo) }) {
  const dirty = git(['status', '--porcelain', '--untracked-files=no']);
  if (dirty.code !== 0) throw new UpdateRefused(`${repo} isn't a git clone git can read: ${dirty.err || dirty.out}`);
  if (dirty.out.trim()) throw new UpdateRefused('The clone has changes not committed. Commit or drop them, then update again.');
  const fetched = git(['fetch', '--quiet', '--tags', '--force']);
  if (fetched.code !== 0) throw new UpdateRefused(`git fetch failed: ${(fetched.err || fetched.out).trim().split('\n').pop()}`);
  const target = git(['rev-parse', '--verify', '--quiet', `${tag}^{commit}`]).out.trim();
  if (!target) throw new UpdateRefused(`The release tag ${tag} isn't in the clone's remote.`);
  const head = git(['rev-parse', 'HEAD']).out.trim();
  if (head === target) return { from: head, to: target, already: true };
  if (git(['merge-base', '--is-ancestor', 'HEAD', target]).code !== 0) {
    const ahead = git(['merge-base', '--is-ancestor', target, 'HEAD']).code === 0;
    throw new UpdateRefused(ahead
      ? `The clone is past ${tag} already: it has newer commits.`
      : `The clone has commits that aren't in ${tag}. Update it by hand: git pull, then node install.mjs.`);
  }
  const branch = git(['symbolic-ref', '--quiet', '--short', 'HEAD']).out.trim();
  const moved = branch ? git(['merge', '--ff-only', '--quiet', target]) : git(['checkout', '--quiet', '--detach', target]);
  if (moved.code !== 0) throw new UpdateRefused(`git couldn't move the clone to ${tag}: ${(moved.err || moved.out).trim().split('\n').pop()}`);
  return { from: head, to: target, already: false };
}

function gitRunner(repo) {
  return (args) => {
    const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    return { code: r.status ?? 1, out: r.stdout ?? '', err: r.stderr ?? r.error?.message ?? '' };
  };
}

// install.mjs again, from the clone as it is now, with the options the last install recorded.
// CHANNELS_UPDATE tells it an update asks: the open tasks restart on it too, each once it is free.
export function reinstall({ repo = CLONE, args, node = process.execPath, run = spawnSync }) {
  const r = run(node, [join(repo, 'install.mjs'), ...args, '--no-switch'], { encoding: 'utf8', timeout: 15 * 60_000, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CHANNELS_UPDATE: '1' } });
  if (r.status !== 0) throw new Error(`install.mjs failed: ${`${r.stderr || r.stdout || r.error?.message || `exit ${r.status}`}`.trim().split('\n').pop()}`);
  const chats = /^\s*chats\s+(.*)$/m.exec(r.stdout ?? '');
  return { summary: chats ? chats[1].trim() : null };
}

// The whole update, recording its state for the sidebar. Answers { to, from, already, summary } or throws.
// `say` gets a line as each step starts (the command line prints them), so no step sits silent.
export async function update({ dir, repo = CLONE, look = fetchLatest, ff = fastForward, install = reinstall, say = () => {} } = {}) {
  const now = readUpdate(dir);
  if (now?.state === 'running' && now.pid !== process.pid && alive(now.pid) && Date.now() - Date.parse(now.at) < UPDATE_MS) throw new UpdateRefused('An update is running already.');
  const recorded = readInstall(dir);
  if (!Array.isArray(recorded?.args)) throw new UpdateRefused(`The install on ${HERE_NAME} is from before updates: run \`node install.mjs\` once in the clone, then update.`);
  writeUpdate(dir, { state: 'running', to: null, pid: process.pid });
  try {
    say('Looking up the latest release…');
    const cache = await checkRelease({ dir, maxAgeMs: 0, fetchLatest: look });
    if (!cache.latest || cache.error) throw new UpdateRefused(`Couldn't reach GitHub Releases: ${cache.error ?? 'no release'}.`);
    const to = cache.latest.version;
    writeUpdate(dir, { state: 'running', to, pid: process.pid });
    say(`Fetching ${to}…`);
    const moved = ff({ repo, tag: cache.latest.tag });
    say(`Installing ${to}…`);
    const done = install({ repo, args: recorded.args });
    const message = `${moved.already ? `Installed ${to} again` : `Updated to ${to}`}.${done.summary ? ` ${done.summary}` : ''}`;
    writeUpdate(dir, { state: 'done', to, message, pid: process.pid });
    return { to, from: moved.from, already: moved.already, summary: done.summary, message };
  } catch (err) {
    writeUpdate(dir, { state: 'failed', to: readUpdate(dir)?.to ?? null, message: String(err?.message ?? err), pid: process.pid });
    throw err;
  }
}

// The same in its own process, for the sidebar: it outlives the mod, which the install reloads.
export function updateInBackground({ dir, script, env = process.env }) {
  const now = readUpdate(dir);
  if (now?.state === 'running' && alive(now.pid) && Date.now() - Date.parse(now.at) < UPDATE_MS) return { started: false, why: 'An update is running already.' };
  const child = spawn(process.execPath, [script, 'update'], { detached: true, stdio: 'ignore', env });
  child.unref();
  writeUpdate(dir, { state: 'running', to: now?.to ?? null, pid: child.pid });
  return { started: true, pid: child.pid };
}
