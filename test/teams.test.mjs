// Teams (bin/teams.mjs, docs/teams.md): who is on one, what each member is told and may do, the shared work list, and
// starting, listing and resolving a team with a stand-in for the session host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { dismiss, listChannels, LOCAL, readStore, reviveTask, runProgram, startTeam, teamWork, wakeTeam } from '../bin/channels.mjs';
import { taskSpec } from '../bin/hosted.mjs';
import * as T from '../bin/teams.mjs';

const cli = fileURLToPath(new URL('../bin/channels.mjs', import.meta.url));

test('a team is a lead and up to three teammates; a builder builds on Opus, every other role checks on Fable', () => {
  assert.deepEqual(T.parseMembers(['builder', 'reviewer']), [
    { role: 'lead', kind: 'lead', model: 'fable' },
    { role: 'builder', kind: 'build', model: 'opus' },
    { role: 'reviewer', kind: 'check', model: 'fable' },
  ]);
  assert.deepEqual(T.parseMembers(['Builder', 'builder', 'docs=build']).map((m) => [m.role, m.kind]), [['lead', 'lead'], ['builder', 'build'], ['builder-2', 'build'], ['docs', 'build']]);
  assert.throws(() => T.parseMembers([]), /at least one teammate/);
  assert.throws(() => T.parseMembers(['a', 'b', 'c', 'd']), /at most 4 members/);
  assert.throws(() => T.parseMembers(['lead']), /The lead is always on the team/);
  assert.throws(() => T.parseMembers(['tester=maybe']), /=build or tester=check/);
  assert.equal(T.slugOf('Cart badge: across tabs!'), 'cart-badge-across-tabs');
  assert.equal(T.slugOf('Cart badge', ['cart-badge', 'cart-badge-2']), 'cart-badge-3');
});

const TEAM = () => ({ id: 'tm_1', name: 'Cart badge', slug: 'cart-badge', folder: '/p/.teams/shop-cart-badge', branch: 'team/cart-badge', members: T.parseMembers(['builder', 'reviewer']), work: [], next: 0 });

test('each member is told its part: the lead leads and alone reports, a teammate asks the lead and never the user', () => {
  const team = TEAM();
  const lead = T.teamPrompt({ team, role: 'lead', channel: 'shop' });
  assert.match(lead, /You lead the team "Cart badge" in #shop: 2 teammates/);
  assert.match(lead, /"cart-badge builder" builds/);
  assert.match(lead, /"cart-badge reviewer" checks: reads and runs, edits nothing/);
  assert.match(lead, /channels work add/);
  assert.match(lead, /never the same file to two/);
  assert.match(lead, /starts "Waiting on"/);
  assert.match(lead, /permission prompt, yours or a teammate's, is the user's alone to answer/);
  const builder = T.teamPrompt({ team, role: 'builder', channel: 'shop' });
  assert.match(builder, /You are the builder on the team "Cart badge"/);
  assert.match(builder, /"cart-badge lead" leads/);
  assert.match(builder, /Edit only the files the lead gave you/);
  assert.match(builder, /A question goes to the lead, never to the user/);
  assert.match(T.teamPrompt({ team, role: 'reviewer', channel: 'shop' }), /You read and run; you edit no files/);
  assert.equal(T.teamPrompt({ team, role: 'nobody', channel: 'shop' }), '');
});

test('a teammate has no question tool, a checker can’t edit, and every member takes messages from its team', () => {
  assert.deepEqual(T.teamSettings('lead'), { crossSessionInbound: 'accept' });
  assert.deepEqual(T.teamSettings('build').permissions.deny, ['AskUserQuestion']);
  assert.deepEqual(T.teamSettings('check').permissions.deny, ['AskUserQuestion', 'Edit', 'Write', 'NotebookEdit']);
  // The person's own rules stay beside the team's.
  assert.deepEqual(T.withTeamSettings({ outputStyle: 'Proactive', permissions: { allow: ['Bash(ls)'], deny: ['WebFetch'] } }, 'build'), {
    outputStyle: 'Proactive', crossSessionInbound: 'accept', permissions: { allow: ['Bash(ls)'], deny: ['WebFetch', 'AskUserQuestion'] },
  });
});

test('only the lead reports: a teammate’s finish is quiet, its permission prompt reaches the chat, a waiting lead is quiet', () => {
  const lead = { team: { id: 'tm_1', role: 'lead', kind: 'lead' } };
  const member = { team: { id: 'tm_1', role: 'builder', kind: 'build' } };
  assert.equal(T.gateFor({}, { kind: 'done' }), null, 'any other task is the gate’s');
  assert.deepEqual(T.gateFor(member, { kind: 'done' }), { do: 'quiet', why: 'a teammate reports to its lead' });
  assert.deepEqual(T.gateFor(member, { kind: 'needs' }), { do: 'quiet', why: 'a teammate reports to its lead' });
  assert.equal(T.gateFor(member, { kind: 'prompt' }).do, 'wake');
  assert.equal(T.gateFor(member, { kind: 'prompt', viewing: true }).do, 'quiet');
  assert.equal(T.gateFor(member, { kind: 'done', failed: true }), null, 'a failure is told as any task’s');
  assert.equal(T.gateFor(lead, { kind: 'done', last: 'Waiting on the builder for item 3.' }).do, 'quiet');
  assert.deepEqual(T.gateFor(lead, { kind: 'done', last: 'Done: the badge follows the cart.' }), { do: 'wake', why: T.REPORTS }, 'the report is told by rule');
  assert.equal(T.gateFor({ team: { ...lead.team, reported: '2026-01-01T00:00:00Z' } }, { kind: 'done', last: 'Nothing new.' }), null, 'what follows the report is the gate’s');
  assert.equal(T.gateFor(lead, { kind: 'needs', last: 'Waiting on you: which colour?' }), null);
});

test('the work list: the lead writes it, a member claims and finishes, an item waits on what it comes after', () => {
  const team = TEAM();
  assert.throws(() => T.workAdd(team, 'builder', { text: 'x' }), /Only the lead can add/);
  T.workAdd(team, 'lead', { text: 'Find the cause' });
  T.workAdd(team, 'lead', { text: 'Fix the store', owner: 'builder' });
  T.workAdd(team, 'lead', { text: 'Review the fix', owner: 'reviewer', after: [2] });
  assert.throws(() => T.workAdd(team, 'lead', { text: 'y', after: [9] }), /no item 9/);
  assert.throws(() => T.workAdd(team, 'lead', { text: 'y', owner: 'tester' }), /Nobody on this team is called tester/);
  assert.throws(() => T.workClaim(team, 'reviewer', 3), /Item 3 waits on item 2/);
  assert.throws(() => T.workClaim(team, 'reviewer', 2), /Item 2 is builder's/);
  assert.throws(() => T.workDone(team, 'builder', 1), /Claim item 1 first/);
  assert.equal(T.workClaim(team, 'builder', 2).state, 'doing');
  assert.deepEqual(T.workView(team).map((i) => [i.n, i.state, i.owner, i.blocked]), [[1, 'open', null, false], [2, 'doing', 'builder', false], [3, 'open', 'reviewer', true]]);
  T.workDone(team, 'builder', 2);
  assert.equal(T.workView(team)[2].blocked, false);
  T.workClaim(team, 'reviewer', 3);
  T.workDone(team, 'lead', 3);
  T.workGive(team, 'lead', 1, 'reviewer');
  assert.throws(() => T.workDrop(team, 'reviewer', 1), /Only the lead can drop/);
  assert.match(T.workLines(team), /Work list of "Cart badge": 2 of 3 done\.\n\[ \] 1\. Find the cause \(reviewer\)\n\[x\] 2\. Fix the store \(builder\)\n\[x\] 3\. Review the fix \(reviewer\)/);
  T.workDrop(team, 'lead', 2);
  assert.deepEqual(team.work.map((i) => [i.n, i.after]), [[1, []], [3, []]]);
  assert.equal(T.workAdd(team, 'lead', { text: 'One more' }).n, 4, 'a number is never used twice');
});

// ---------- with a store, a real repository and a stand-in host ----------

function fakeHost({ sessions = [], failAt = null } = {}) {
  const calls = [];
  let started = 0;
  return {
    calls,
    running: async () => true,
    status: async () => ({ protocol: 3, sessions }),
    register: async (...a) => { if (failAt != null && ++started > failAt) throw new Error('the host refused'); calls.push(['register', ...a]); return { ok: true }; },
    send: async (...a) => { calls.push(['send', ...a]); return { ok: true }; },
    effort: async (...a) => { calls.push(['effort', ...a]); return { ok: true }; },
    rest: async (...a) => { calls.push(['rest', ...a]); return { ok: true }; },
    forget: async (...a) => { calls.push(['forget', ...a]); return { ok: true }; },
  };
}

function setup(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'teams-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const projects = join(home, 'projects');
  const repo = join(projects, 'shop');
  mkdirSync(repo, { recursive: true });
  const git = (...args) => { const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), '# shop\n');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'first');
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: true } } }));
  const dir = join(home, 'store');
  const env = { ...process.env, HOME: home, CHANNELS_DIR: dir, CHANNELS_PROJECTS: projects };
  const run = (args, extra = {}) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...env, ...extra } });
  assert.equal(run(['create', 'storefront']).status, 0);
  const deps = { home, projects, claude: 'claude', run: runProgram, sleep: async () => {} };
  return { home, projects, repo, dir, deps, git, run, channel: () => readStore(dir).channels[0] };
}

const BRIEF = 'Make the cart badge follow the cart in every open tab.';
const begin = (x, host, extra = {}) => startTeam({ dir: x.dir, deps: x.deps, name: 'storefront', repo: 'shop', title: 'Cart badge', brief: BRIEF, members: ['builder', 'reviewer'], client: host, ...extra });

test('a team starts as one session per member, in one copy of the code on one branch, teammates first', async (t) => {
  const x = setup(t);
  const host = fakeHost();
  const { team, tasks } = await begin(x, host);
  assert.equal(team.slug, 'cart-badge');
  assert.equal(team.folder, join(x.projects, '.teams', 'shop-cart-badge'));
  assert.equal(team.branch, 'team/cart-badge');
  assert.ok(existsSync(join(team.folder, 'README.md')), 'the team’s own checkout');
  assert.match(x.git('branch', '--list', 'team/cart-badge'), /team\/cart-badge/);

  const registered = host.calls.filter((c) => c[0] === 'register');
  assert.deepEqual(registered.map((c) => c[2].name), ['cart-badge builder', 'cart-badge reviewer', 'cart-badge lead']);
  const spec = Object.fromEntries(registered.map((c) => [c[2].name.split(' ')[1], c[2].spec]));
  assert.deepEqual([spec.lead.model, spec.builder.model, spec.reviewer.model], ['fable', 'opus', 'fable']);
  for (const s of Object.values(spec)) {
    assert.equal(s.cwd, team.folder);
    assert.equal(s.permissionMode, 'auto');
    assert.equal(s.settings.crossSessionInbound, 'accept');
    assert.equal(s.env.CHANNELS_TEAM, team.id);
    assert.equal(s.env.CHANNELS_DIR, x.dir);
    assert.match(s.append, /You are a task in the channel #storefront/);
  }
  assert.equal(spec.builder.env.CHANNELS_MEMBER, 'builder');
  assert.equal(spec.lead.settings.permissions, undefined);
  assert.deepEqual(spec.reviewer.settings.permissions.deny, ['AskUserQuestion', 'Edit', 'Write', 'NotebookEdit']);
  assert.match(spec.lead.append, /You lead the team "Cart badge"/);
  assert.match(spec.reviewer.append, /You are the reviewer on the team/);

  const sent = host.calls.filter((c) => c[0] === 'send').map((c) => c[2]);
  assert.match(sent[0].text, /^You are the builder on the team "Cart badge"\. This is the job's brief[^]*Make the cart badge follow/);
  assert.match(sent[2].text, /^Make the cart badge follow the cart in every open tab\.\n\nYou lead a team on this: "cart-badge builder", "cart-badge reviewer"\.$/);

  // Filed: the team on its channel, each member a task marked with its part.
  const c = x.channel();
  assert.deepEqual(c.teams.map((y) => y.id), [team.id]);
  assert.deepEqual(c.tasks.map((y) => [y.name, y.team.role, y.runs_on, y.launch.model]), [['cart-badge lead', 'lead', 'host', 'fable'], ['cart-badge reviewer', 'reviewer', 'host', 'fable'], ['cart-badge builder', 'builder', 'host', 'opus']]);
  assert.equal(tasks.length, 3);
  // A later look at a member describes it the same way, so its session isn't restarted.
  const builder = c.tasks.find((y) => y.team.role === 'builder');
  assert.deepEqual(taskSpec({ dir: x.dir, deps: x.deps, channel: c, task: builder }), spec.builder);

  // As list shows it.
  const row = listChannels({ dir: x.dir, home: x.home }).channels[0];
  assert.deepEqual(row.teams[0].members.map((m) => [m.role, m.kind, m.model, m.name, m.task]), c.tasks.map((y) => [y.team.role, y.team.kind, y.launch.model, y.name, `${LOCAL}/${y.session_id}`]).sort((a, b) => ['lead', 'builder', 'reviewer'].indexOf(a[0]) - ['lead', 'builder', 'reviewer'].indexOf(b[0])));
  assert.deepEqual(row.tasks.map((y) => y.team.id), [team.id, team.id, team.id]);

  // A second team on the same job is told apart by name, folder and branch.
  const again = await begin(x, fakeHost());
  assert.equal(again.team.slug, 'cart-badge-2');
  assert.equal(again.team.branch, 'team/cart-badge-2');
});

test('a team that can’t start whole starts not at all', async (t) => {
  const x = setup(t);
  const host = fakeHost({ failAt: 2 });
  await assert.rejects(begin(x, host), /the host refused/);
  assert.equal(host.calls.filter((c) => c[0] === 'forget').length, 2, 'the two that started are let go');
  assert.equal(existsSync(join(x.projects, '.teams', 'shop-cart-badge')), false);
  assert.equal(x.git('branch', '--list', 'team/cart-badge'), '');
  assert.equal(x.channel().teams, undefined);
  assert.deepEqual(x.channel().tasks, []);
  await assert.rejects(begin(x, fakeHost(), { members: [] }), /at least one teammate/);
  await assert.rejects(begin(x, fakeHost(), { repo: 'nope' }), /--repo is a folder/);
  await assert.rejects(begin(x, { ...fakeHost(), status: async () => { throw new Error('down'); } }), /A team runs on the session host/);
});

test('members change the work list from their sessions; anyone can read it', async (t) => {
  const x = setup(t);
  const { team } = await begin(x, fakeHost());
  const as = (role, ...args) => x.run(['work', ...args], { CHANNELS_TEAM: team.id, CHANNELS_MEMBER: role });
  assert.match(as('lead', 'add', 'Fix the store', '--for', 'builder').stdout, /^Added item 1 for builder: Fix the store/);
  assert.match(as('lead', 'add', 'Review the fix', '--after', '1').stdout, /^Added item 2, open to claim, after 1/);
  const refused = as('reviewer', 'claim', '2');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Item 2 waits on item 1/);
  assert.match(as('builder', 'claim', '1').stdout, /^Item 1 is yours/);
  assert.match(as('builder', 'done', '1').stdout, /^Item 1 is done/);
  assert.match(as('reviewer', 'claim', '2').stdout, /\[~\] 2\. Review the fix \(reviewer, at work\)/);
  assert.match(as('builder', 'add', 'More').stderr, /Only the lead can add/);
  // From outside the team: read only.
  assert.match(x.run(['work', '--team', team.id]).stdout, /Work list of "Cart badge": 1 of 2 done/);
  assert.match(x.run(['work', 'add', 'x', '--team', team.id]).stderr, /changed by the team's own members/);
  assert.match(x.run(['team', 'show', team.id]).stdout, /Team "Cart badge" \(tm_[0-9a-f]{8}\) in #storefront[^]*- lead \(leads, fable\): "cart-badge lead"[^]*\[x\] 1\. Fix the store \(builder\)/);
  assert.deepEqual(teamWork({ dir: x.dir, key: team.id, who: 'lead', change: (tm, who) => T.workAdd(tm, who, { text: 'Third' }) }).item.n, 3);
  assert.deepEqual(listChannels({ dir: x.dir, home: x.home }).channels[0].teams[0].done, 1);
});

test('a team is resolved whole and comes back whole; a teammate that was let go is woken', async (t) => {
  const x = setup(t);
  const { team, tasks } = await begin(x, fakeHost());
  const lead = tasks.find(T.isLead);
  const r = dismiss({ dir: x.dir, ref: `${LOCAL}/${lead.session_id}`, by: 'chat' });
  assert.equal(r.team.length, 2);
  assert.ok(x.channel().tasks.every((y) => y.dismissed_at));
  assert.ok(x.channel().teams[0].resolved_at);
  assert.equal(reviveTask(x.dir, `${LOCAL}/${lead.session_id}`, new Date(Date.now() + 1000).toISOString()), true);
  assert.ok(x.channel().tasks.every((y) => !y.dismissed_at));
  assert.equal(x.channel().teams[0].resolved_at, null);

  // Only those with no running session are woken, with channels' own words.
  const builder = tasks.find((y) => y.team.role === 'builder');
  const host = fakeHost({ sessions: [{ id: lead.session_id, live: true }, { id: builder.session_id, live: true }] });
  const woke = await wakeTeam({ dir: x.dir, deps: x.deps, key: team.id, client: host });
  assert.deepEqual(woke.woke, ['reviewer']);
  const sent = host.calls.filter((c) => c[0] === 'send');
  assert.equal(sent.length, 1);
  assert.equal(sent[0][2].from, 'other');
  assert.match(sent[0][2].text, /^\[from channels, not the user\] Your team is active again/);
});

test('a lead’s report survives a late word after it', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { leadSaid } = await import('../bin/harness/claude.mjs');
  const say = (text) => JSON.stringify({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text }] } });
  const peer = JSON.stringify({ type: 'user', isMeta: true, origin: { kind: 'peer' }, message: { content: 'a teammate’s message' } });
  const file = join(mkdtempSync(join(tmpdir(), 'hc-lead-')), 't.jsonl');
  writeFileSync(file, [say('An old report.'), peer, say('Waiting on the reviewer.'), peer, say('The badge counts quantities.'), peer, say('Nothing new from that notice.')].join('\n') + '\n');
  assert.equal(leadSaid('/nowhere', 'x', file), 'The badge counts quantities.\n\nNothing new from that notice.');
  writeFileSync(file, [say('A report.'), JSON.stringify({ type: 'user', message: { content: 'And the tests?' } }), say('They pass.')].join('\n') + '\n');
  assert.equal(leadSaid('/nowhere', 'x', file), 'They pass.', 'a typed message starts a new answer');
});
