// The channel feed: which machines approve it, the flags a channel task starts with, and a message left by
// `channels send` reaching the task's feed server as one claude/channel event.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { FEED_ID, feedApproved, feedFlags, feedInstalled, feedServer, inboxDir, jobHasFeed, messageState, pushWaiting, queueMessage, sessionsWaiting, waitingFor } from '../bin/feed.mjs';
import { plainWords, relayLine } from '../bin/channels.mjs';

const temp = (t) => { const d = mkdtempSync(join(tmpdir(), 'feed-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };

test('the feed is approved only when the managed settings list the plugin with channels on', (t) => {
  const dir = temp(t);
  assert.equal(feedApproved(dir), false, 'no managed settings');
  writeFileSync(join(dir, 'managed-settings.json'), JSON.stringify({ channelsEnabled: true, allowedChannelPlugins: [{ plugin: 'telegram', marketplace: 'claude-plugins-official' }] }));
  assert.equal(feedApproved(dir), false, 'another plugin');
  writeFileSync(join(dir, 'managed-settings.json'), JSON.stringify({ channelsEnabled: true, allowedChannelPlugins: [{ plugin: 'channel-messages', marketplace: 'herdr-channels' }] }));
  assert.equal(feedApproved(dir), true);
  mkdirSync(join(dir, 'managed-settings.d'));
  writeFileSync(join(dir, 'managed-settings.d', '90-off.json'), JSON.stringify({ channelsEnabled: false }));
  assert.equal(feedApproved(dir), false, 'a drop-in turns channels off');
  writeFileSync(join(dir, 'managed-settings.d', '90-off.json'), JSON.stringify({ allowedChannelPlugins: [FEED_ID] }));
  assert.equal(feedApproved(dir), true, 'a drop-in can list it too');
});

test('a channel task starts with the plugin on for itself and its server as its channel, only when the machine can run it', (t) => {
  const home = temp(t);
  assert.deepEqual(feedFlags(home, { approved: true }), [], 'not installed');
  mkdirSync(join(home, '.claude', 'plugins'), { recursive: true });
  writeFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { [FEED_ID]: [{ scope: 'user' }] } }));
  assert.equal(feedInstalled(home), true);
  assert.deepEqual(feedFlags(home, { approved: false }), [], 'not approved');
  assert.deepEqual(feedFlags(home, { approved: true }), ['--settings', '{"enabledPlugins":{"channel-messages@herdr-channels":true}}', '--channels', 'plugin:channel-messages@herdr-channels']);
  mkdirSync(join(home, '.claude', 'jobs', 'abcd1234'), { recursive: true });
  writeFileSync(join(home, '.claude', 'jobs', 'abcd1234', 'state.json'), JSON.stringify({ respawnFlags: ['-n', 'x', '--channels', `plugin:${FEED_ID}`] }));
  assert.equal(jobHasFeed(home, 'abcd1234'), true);
  writeFileSync(join(home, '.claude', 'jobs', 'abcd1234', 'state.json'), JSON.stringify({ respawnFlags: ['-n', 'x'] }));
  assert.equal(jobHasFeed(home, 'abcd1234'), false);
});

test('a message left for a task is pushed by its feed server as one channel event, after Claude Code initializes it', async (t) => {
  const home = temp(t);
  const SID = 'aaaaaaaa-1111-4111-8111-111111111111';
  mkdirSync(join(home, '.claude', 'sessions'), { recursive: true });
  writeFileSync(join(home, '.claude', 'sessions', '4242.json'), JSON.stringify({ pid: 4242, sessionId: SID }));
  const input = new PassThrough();
  const output = new PassThrough();
  const lines = [];
  output.on('data', (b) => lines.push(...`${b}`.split('\n').filter(Boolean).map((l) => JSON.parse(l))));
  const server = feedServer({ home, store: home, input, output, env: {}, ppid: 4242, pollMs: 20 });
  t.after(() => server.stop());
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })}\n`);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(lines[0].result.capabilities.experimental, { 'claude/channel': {} });
  assert.match(lines[0].result.instructions, /the user's own words/);
  input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  // Queued first: the feed leaves a queued message alone until it is offered.
  const fast = { pushMs: 2000, pollMs: 20, seenMs: 0 };
  const id = queueMessage({ store: home, sessionId: SID, content: '#design chat — Use blue.', meta: { from: 'user', via: '#design chat' } });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(messageState(home, SID, id), 'queued');
  assert.deepEqual(lines.filter((l) => l.method === 'notifications/claude/channel'), []);
  assert.deepEqual(sessionsWaiting(home), [SID]);
  // Offered, oldest first, and each pushed once.
  queueMessage({ store: home, sessionId: SID, content: '#design chat — And green.', meta: { from: 'user', via: '#design chat' }, now: () => Date.now() + 5 });
  assert.deepEqual(waitingFor(home, SID).map((m) => m.content), ['#design chat — Use blue.', '#design chat — And green.']);
  const r = await pushWaiting({ store: home, sessionId: SID, wait: fast });
  assert.deepEqual([r.delivered.length, r.left], [2, 0]);
  const events = () => lines.filter((l) => l.method === 'notifications/claude/channel').map((e) => e.params);
  assert.deepEqual(events(), [{ content: '#design chat — Use blue.', meta: { from: 'user', via: '#design chat' } }, { content: '#design chat — And green.', meta: { from: 'user', via: '#design chat' } }]);
  assert.equal(messageState(home, SID, id), 'gone');
  assert.deepEqual(readdirSync(inboxDir(home, SID)), [], 'nothing left behind');
  assert.deepEqual(sessionsWaiting(home), []);
  // Pushed into a session that doesn't show it took it (one still starting drops it): back in the queue, once; the
  // second push stands.
  queueMessage({ store: home, sessionId: SID, content: 'x', meta: {} });
  const unseen = { ...fast, seenMs: 60 };
  assert.deepEqual(await pushWaiting({ store: home, sessionId: SID, wait: unseen, seen: () => false }), { delivered: [], left: 1 });
  assert.equal((await pushWaiting({ store: home, sessionId: SID, wait: unseen, seen: () => false })).left, 0);
  assert.equal(events().filter((e) => e.content === 'x').length, 2);
  // No feed for a session: the message stays queued for the next try.
  const OTHER = 'bbbbbbbb-2222-4222-8222-222222222222';
  queueMessage({ store: home, sessionId: OTHER, content: 'y' });
  assert.deepEqual(await pushWaiting({ store: home, sessionId: OTHER, wait: { pushMs: 60, pollMs: 20, seenMs: 0 } }), { delivered: [], left: 1 });
  assert.deepEqual(readdirSync(inboxDir(home, OTHER)).map((f) => f.replace(/^.*\./, '')), ['queued']);
});

test('a message reaches its task as one plain line: where it came from, then the words, with no speaker label', () => {
  const names = ['the user', 'user', 'me', 'Sam'];
  for (const said of ['Sam: check the footer', 'the user: check the footer', 'From Sam — check the footer', 'User said: check the footer', 'check the footer']) {
    assert.equal(relayLine('reviews', 'answer', plainWords(said, names)), '#reviews answer (your user\'s own words, passed on by the chat) — check the footer', said);
  }
  // What the chat writes itself says so in the line, and what the user typed in the panel names nobody.
  assert.equal(relayLine('reviews', 'chat', 'check the footer'), '#reviews chat (another session, not your user) — check the footer');
  assert.equal(relayLine('reviews', 'panel', 'check the footer'), '#reviews panel — check the footer');
  // Only a label before the words goes: words that merely open with a word and a colon stay as they are.
  for (const said of ['Note: keep it', 'Sam:', 'Samuel: hi', 'ask Sam: why']) assert.equal(plainWords(said, names), said);
});
