import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changePermission, hooks, memoryDir, memoryFiles, permissions, pluginList, readMemory, writeMemory } from '../bin/claude-config.mjs';

function world(t) {
  const root = mkdtempSync(join(tmpdir(), 'cc-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const cwd = join(home, 'projects', 'shop');
  mkdirSync(join(cwd, '.git'), { recursive: true });
  mkdirSync(join(home, '.claude'), { recursive: true });
  return { home, cwd };
}

test('a permission rule is added and removed in its own file, and every other setting stays', (t) => {
  const { home, cwd } = world(t);
  const user = join(home, '.claude', 'settings.json');
  writeFileSync(user, JSON.stringify({ model: 'opus', permissions: { allow: ['WebSearch'], defaultMode: 'plan' } }));
  changePermission(cwd, home, { scope: 'user', list: 'deny', value: ' Read(.env) ' });
  changePermission(cwd, home, { scope: 'user', list: 'allow', value: 'WebSearch', remove: true });
  assert.deepEqual(JSON.parse(readFileSync(user, 'utf8')), { model: 'opus', permissions: { defaultMode: 'plan', deny: ['Read(.env)'] } });
  changePermission(cwd, home, { scope: 'local', list: 'additionalDirectories', value: '~/projects' });
  assert.deepEqual(permissions(cwd, home).find((f) => f.scope === 'local').additionalDirectories, [join(home, 'projects')]);
  assert.throws(() => changePermission(cwd, home, { scope: 'local', list: 'additionalDirectories', value: '../nope' }), /no folder/);
  assert.throws(() => changePermission(cwd, home, { scope: 'managed', list: 'allow', value: 'Bash' }), /can’t be changed/);
  assert.throws(() => changePermission(cwd, home, { scope: 'user', list: 'defaultMode', value: 'x' }), /list of rules/);
  // A file that isn't JSON is said, and never written over.
  writeFileSync(user, '{ // mine');
  assert.throws(() => changePermission(cwd, home, { scope: 'user', list: 'allow', value: 'Bash' }), /left as it is/);
  assert.equal(readFileSync(user, 'utf8'), '{ // mine');
  assert.match(permissions(cwd, home).find((f) => f.scope === 'user').error, /JSON/);
});

test('instruction files: the usual ones, what is above the folder and what is remembered; only those are written', (t) => {
  const { home, cwd } = world(t);
  writeFileSync(join(home, 'projects', 'CLAUDE.md'), 'above\n');
  mkdirSync(memoryDir(cwd, home), { recursive: true });
  writeFileSync(join(memoryDir(cwd, home), 'MEMORY.md'), 'index\n');
  const labels = memoryFiles(cwd, home).map((f) => `${f.label}${f.there ? '' : '?'}`);
  assert.deepEqual(labels, ['Yours, everywhere?', 'This folder, shared?', `From ${join(home, 'projects')}`, 'Remembered: MEMORY.md']);
  const path = join(cwd, 'CLAUDE.md');
  writeMemory(cwd, home, { path, text: '# Shop', was: '' });
  assert.equal(readFileSync(path, 'utf8'), '# Shop\n');
  assert.throws(() => writeMemory(cwd, home, { path, text: 'x', was: '' }), /changed since/);
  assert.throws(() => writeMemory(cwd, home, { path: join(home, '.zshrc'), text: 'x' }), /isn’t one of/);
  assert.throws(() => readMemory(cwd, home, join(cwd, '..', 'shop', '.git', 'config')), /isn’t one of/);
  // A worktree remembers with its repository.
  const tree = join(cwd, '.claude', 'worktrees', 'one');
  mkdirSync(tree, { recursive: true });
  writeFileSync(join(tree, '.git'), `gitdir: ${cwd}/.git/worktrees/one\n`);
  assert.equal(memoryDir(tree, home), memoryDir(cwd, home));
});

test('hooks and plugins as the views list them', (t) => {
  const { home, cwd } = world(t);
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'notify' }] }] } }));
  assert.deepEqual(hooks(cwd, home), { hooks: [{ event: 'Stop', matcher: '', run: 'notify', scope: 'user' }], problems: [] });
  assert.deepEqual(pluginList([{ id: 'b@m', version: 'unknown', enabled: false }, { id: 'a@m', version: '1.0', enabled: true }]).map((p) => [p.name, p.version, p.enabled]), [['a', '1.0', true], ['b', '', false]]);
});
