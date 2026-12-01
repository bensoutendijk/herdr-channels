// A hub's store, read and written by this command as it is (docs/one-system.md, step 2). The hub keeps the same
// channels.json: version 2, the same channel and task fields, plus tasks on its other machines and its own
// keys. This command must list all of it and, when it writes, keep every key it doesn't use itself. The fixture's
// shapes are copied from a real hub store, with its names and folders made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/channels.mjs', import.meta.url));

const STORE = {
  v: 2,
  channels: [
    {
      id: 'ch_aaaaaaaaaaaa', name: 'general', icon: null, created_at: '2026-11-15T03:30:00.000Z', archived_at: null,
      chat: { machine: 'server', session_id: '6752b879-e0af-47b9-9733-501d3beaf2b3', started_at: '2026-11-15T03:38:44.615Z' },
      notify: '', harness: { tasks: 'claude', chat: 'claude' },
      judge: { hour: 498913, calls: 1, failures: 0, last_error: null },
      notices: [{ id: 'n-b90fafe8', task: 'mac/db738654-ff7a-42ed-9e94-c45a7266871b', text: 'Task "part 2" finished: merged.', queued_at: '2026-11-22T03:29:29.707Z', pushed_at: '2026-11-22T03:29:30.235Z' }],
      routines: [{
        id: 'rt_0b0062d7d2', name: 'ping', prompt: 'Reply with just the word ok.', schedule: 'daily 09:00', catchup_min: 0, enabled: false,
        created_at: '2026-11-22T19:10:45.723Z', since: '2026-11-22T19:20:22.418Z', done: '2026-11-22T19:20:00.000Z',
        last: { kind: 'manual', status: 'delivered', due_at: null, at: '2026-11-22T19:21:14.762Z', late_min: 0, message: '87c60595-fdfd-4426-82cc-207d35209954', delivered_at: '2026-11-22T19:21:15.190Z' },
      }],
      tasks: [
        // A task on the hub's own machine, on Codex.
        { machine: 'server', session_id: '01a20e4f-0175-7c82-a415-b7ff0d2d1708', job: null, harness: 'codex', codex: { mode: 'service', sandbox: 'workspace-write', approval: 'on-request', model: null }, name: 'Codex check', repo: null, folder: '/home/someone/projects', added_at: '2026-11-24T16:06:28.496Z', how: 'started', dismissed_at: null, dismissed_by: null, asked: null, unread: { kind: 'needs', at: '2026-11-24T16:07:15.780Z' }, gate: { do: 'wake', why: 'it needs the chat', by: 'rule', at: '2026-11-24T16:07:15.781Z' } },
        // Tasks on other machines the hub reaches.
        { machine: 'mac', session_id: '245d76d4-34af-4ed7-b5d8-c8c8d318e097', job: '245d76d4', name: 'a design talk', repo: null, folder: null, added_at: '2026-11-30T19:15:56.916Z', how: 'started', dismissed_at: null, dismissed_by: null, asked: { via: 'send', at: '2026-11-30T20:38:08.304Z', text: 'the words' }, revived_at: '2026-11-30T20:38:09.000Z' },
        { machine: 'laptop', session_id: '86d3f0f8-2a27-468a-a52b-3eefa4475de9', job: '86d3f0f8', name: 'gate design', repo: 'herdr-channels', folder: null, added_at: '2026-11-23T20:54:03.075Z', how: 'started', dismissed_at: null, dismissed_by: null, unread: { kind: 'done', at: '2026-11-23T22:56:29.485Z' }, asked: null, gate: { do: 'wake', why: 'reports a bug', by: 'judge', at: '2026-11-23T22:56:46.534Z' } },
      ],
    },
    { id: 'ch_bbbbbbbbbbbb', name: 'later', icon: '🧪', created_at: '2026-11-16T00:00:00.000Z', archived_at: null, chat: null, routines: [], tasks: [] },
  ],
};

function setup(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'channels-hub-store-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, 'store');
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(home, 'projects'), { recursive: true });
  writeFileSync(join(dir, 'channels.json'), JSON.stringify(STORE, null, 2));
  for (const c of STORE.channels) writeFileSync(join(dir, `${c.name}.md`), `# ${c.name}\n`);
  const env = { ...process.env, HOME: home, CHANNELS_DIR: dir, CHANNELS_PROJECTS: join(home, 'projects'), CHANNELS_MACHINE: 'server', CHANNELS_ADAPTER: '', CHANNELS_UPDATE_CHECK: 'off', CHANNELS_CLAUDE: '/usr/bin/false', CHANNELS_HC: '/usr/bin/false' };
  const ok = (...args) => { const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env, timeout: 30000 }); assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}${r.stdout}`); return r.stdout; };
  const stored = () => JSON.parse(readFileSync(join(dir, 'channels.json'), 'utf8'));
  stored.dir = dir;
  return { ok, stored };
}

test('a hub\'s store lists whole: every channel, task (on every machine), routine and setting', (t) => {
  const { ok, stored } = setup(t);
  const out = JSON.parse(ok('list', '--all', '--json'));
  assert.equal(out.machine, 'server');
  assert.deepEqual(out.channels.map((c) => c.name), ['general', 'later']);
  const [general] = out.channels;
  assert.deepEqual(general.chat, STORE.channels[0].chat);
  assert.deepEqual(general.tasks.map((x) => [x.id, x.machine, x.name, x.harness ?? 'claude']).sort(), [
    ['laptop/86d3f0f8-2a27-468a-a52b-3eefa4475de9', 'laptop', 'gate design', 'claude'],
    ['mac/245d76d4-34af-4ed7-b5d8-c8c8d318e097', 'mac', 'a design talk', 'claude'],
    ['server/01a20e4f-0175-7c82-a415-b7ff0d2d1708', 'server', 'Codex check', 'codex'],
  ]);
  assert.deepEqual(general.routines.map((r) => [r.name, r.enabled, r.schedule]), [['ping', false, 'daily 09:00']]);
  // Listing writes nothing.
  assert.deepEqual(stored(), STORE);
});

test('writing a hub\'s store keeps every key this command doesn\'t use itself', (t) => {
  const { ok, stored } = setup(t);
  ok('icon', 'general', '🌐');
  ok('notify', 'general', '--set', 'only when something fails');
  ok('dismiss', 'laptop/86d3f0f8-2a27-468a-a52b-3eefa4475de9', '--by', 'chat');
  ok('rename', 'later', 'someday');
  // The other commands that only touch the record work on another machine's task too.
  const MAC = 'mac/245d76d4-34af-4ed7-b5d8-c8c8d318e097';
  ok('seen', 'laptop/86d3f0f8');
  ok('viewing', MAC);
  ok('viewing', '--none');
  assert.match(ok('why', 'laptop/86d3f0f8'), /The gate/);
  const watch = spawnSync(process.execPath, [cli, 'watch', MAC, '--wake-on', 'finish'], { encoding: 'utf8', env: { ...process.env, HOME: tmpdir(), CHANNELS_DIR: join(stored.dir), CHANNELS_MACHINE: 'server', CHANNELS_ADAPTER: '' } });
  assert.equal(watch.status, 1);
  assert.match(watch.stderr, /is on mac: a wake can be registered on a task on server only/);
  const after = stored();
  assert.equal(after.v, 2);
  const [was] = STORE.channels;
  const [now] = after.channels;
  // What was asked changed.
  assert.equal(now.icon, '🌐');
  assert.equal(now.notify, 'only when something fails');
  assert.equal(after.channels[1].name, 'someday');
  const laptop = now.tasks.find((x) => x.machine === 'laptop');
  assert.equal(laptop.dismissed_by, 'chat');
  // Everything else is still there, as it was.
  assert.deepEqual(now.judge, was.judge);
  assert.deepEqual(now.notices, was.notices);
  assert.deepEqual(now.chat, was.chat);
  assert.deepEqual(now.routines[0].last, was.routines[0].last);
  for (const [i, before] of was.tasks.entries()) {
    for (const [k, v] of Object.entries(before)) {
      if (before === was.tasks[2] && (k === 'dismissed_at' || k === 'dismissed_by' || k === 'unread')) continue;
      assert.deepEqual(now.tasks[i][k], v, `task ${before.machine} keeps ${k}`);
    }
  }
});
