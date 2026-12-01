// The command's backend (bin/backends/, docs/one-system.md): the local one unless CHANNELS_ADAPTER names a module,
// and the seam a hub's adapter plugs into, proven here with a fake adapter. This repo ships no adapter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BackendError, checkBackend, loadBackend, otherMachines } from '../bin/backends/index.mjs';
import { FEATURES } from '../bin/channels.mjs';

const cli = fileURLToPath(new URL('../bin/channels.mjs', import.meta.url));
const ID = '7d1f3c2a-5b6e-4f80-9a1b-2c3d4e5f6a7b';

// A fake adapter: reaches one other machine, "far", and logs each call it gets to log.jsonl beside it.
const FAKE = (log) => `import { appendFileSync } from 'node:fs';
const note = (m, a) => appendFileSync(${JSON.stringify(log)}, JSON.stringify({ m, a }) + '\\n');
export default function createBackend({ machine }) {
  return {
    id: 'fake',
    features: ['machines', 'refresh'],
    async machines() { return [{ name: machine, connected: true }, { name: 'far', connected: true }]; },
    async read(a) { note('read', a); return { summary: { id: a.id, title: 'far task', state: 'done', doing: 'finished', folder: '/x' }, messages: [{ role: 'assistant', text: 'all done' }] }; },
    async deliver(a) { note('deliver', a); return { delivered_as: 'resumed' }; },
  };
}
`;

function setup(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'channels-backends-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const log = join(home, 'log.jsonl');
  const adapter = join(home, 'adapter.mjs');
  writeFileSync(adapter, FAKE(log));
  mkdirSync(join(home, 'projects'), { recursive: true });
  const env = (extra = {}) => ({ ...process.env, HOME: home, CHANNELS_DIR: join(home, 'store'), CHANNELS_PROJECTS: join(home, 'projects'), CHANNELS_MACHINE: 'studio', CHANNELS_ADAPTER: '', CHANNELS_UPDATE_CHECK: 'off', ...extra });
  const run = (args, extra) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: env(extra), timeout: 30000 });
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { home, adapter, run, calls };
}

test('without CHANNELS_ADAPTER the backend is the local one: this machine, no extra features', async () => {
  const b = await loadBackend({ env: {}, machine: 'studio' });
  assert.equal(b.id, 'local');
  assert.deepEqual(b.features, []);
  assert.deepEqual(await b.machines(), [{ name: 'studio', connected: true }]);
  assert.deepEqual([...await otherMachines(b, 'studio')], []);
});

test('without an adapter, another machine is refused as before, and capabilities are the command\'s own', (t) => {
  const { run } = setup(t);
  const r = run(['read', `far/${ID}`]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Channels here are this machine's only: "far" isn't studio/);
  const caps = JSON.parse(run(['capabilities', '--json']).stdout);
  assert.deepEqual(caps.features, FEATURES);
});

test('an adapter adds its features, and read and send on its machines go through it with the core\'s words', (t) => {
  const { adapter, run, calls } = setup(t);
  const extra = { CHANNELS_ADAPTER: adapter };
  const caps = JSON.parse(run(['capabilities', '--json'], extra).stdout);
  assert.deepEqual(caps.features, [...FEATURES, 'machines']); // 'refresh' was already there: no repeat

  const read = run(['read', `far/${ID}`, '--json'], extra);
  assert.equal(read.status, 0, read.stderr);
  const out = JSON.parse(read.stdout);
  assert.equal(out.summary.machine, 'far');
  assert.equal(out.summary.id, ID);
  assert.equal(out.messages[0].text, 'all done');

  const sent = run(['send', `far/${ID}`, 'carry', 'on', '--by', 'user'], extra);
  assert.equal(sent.status, 0, sent.stderr);
  assert.match(sent.stdout, new RegExp(`Sent to far/${ID}\\. Delivered on far \\(resumed\\)\\.`));
  assert.deepEqual(calls(), [
    { m: 'read', a: { machine: 'far', id: ID, limit: 10 } },
    { m: 'deliver', a: { machine: 'far', id: ID, text: 'carry on', by: 'user' } },
  ]);

  // --wake-on is the core's listener's, which watches this machine only for now.
  const wake = run(['send', `far/${ID}`, 'hi', '--wake-on', 'finish'], extra);
  assert.equal(wake.status, 1);
  assert.match(wake.stderr, /--wake-on is for a task on studio/);
  // A machine the adapter doesn't reach is still refused.
  assert.match(run(['read', `elsewhere/${ID}`], extra).stderr, /"elsewhere" isn't studio/);
});

test('a bare id or this machine\'s name never loads the adapter, so a broken one can\'t break local work', (t) => {
  const { home, run } = setup(t);
  const broken = join(home, 'broken.mjs');
  writeFileSync(broken, 'throw new Error("boom");\n');
  const r = run(['read', ID], { CHANNELS_ADAPTER: broken });
  assert.doesNotMatch(r.stderr, /adapter/);
  const far = run(['read', `far/${ID}`], { CHANNELS_ADAPTER: broken });
  assert.equal(far.status, 1);
  assert.match(far.stderr, /The adapter in CHANNELS_ADAPTER \(.*broken\.mjs\) didn't load: boom/);
});

test('an adapter that isn\'t a backend is refused with what is wrong', async () => {
  await assert.rejects(loadBackend({ env: { CHANNELS_ADAPTER: 'relative.mjs' }, machine: 'studio' }), /absolute path of an \.mjs module/);
  assert.throws(() => checkBackend({ id: 'x', features: [] }), (e) => e instanceof BackendError && /no machines\(\)/.test(e.message));
  assert.throws(() => checkBackend({ id: 'x', features: ['Bad Word'], machines() {} }), /features are lowercase words/);
  assert.throws(() => checkBackend({ id: 'x', features: [], machines() {}, read: 'no' }), /read isn't a function/);
});
