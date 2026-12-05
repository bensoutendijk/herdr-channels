// Teams in the web app: messages between sessions as items of a conversation, a team as one row of the task list,
// its members across an open member's conversation, and the shared work list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseThread, peerOf } from '../bin/web.mjs';
import { displayName, membersHtml, messageTo, peerHtml, roleLabel, teamMeta, teamRows, teamsOf, workListHtml } from '../web/teams.js';
import { waitsOf } from '../web/text.js';

const line = (o) => JSON.stringify(o);
const user = (text, extra = {}) => line({ type: 'user', uuid: `u${Math.random()}`, timestamp: '2026-01-05T10:00:00.000Z', origin: { kind: 'human' }, message: { content: text }, ...extra });
const said = (...content) => line({ type: 'assistant', uuid: `a${Math.random()}`, timestamp: '2026-01-05T10:00:05.000Z', message: { content } });
const use = (id, name, input) => ({ type: 'tool_use', id, name, input });
const result = (id, text, extra = {}) => line({ type: 'user', uuid: `r${id}`, timestamp: '2026-01-05T10:00:06.000Z', message: { content: [{ type: 'tool_result', tool_use_id: id, content: text, ...extra }] } });
const turnEnd = line({ type: 'system', subtype: 'turn_duration' });
const wrapped = (name, words) => `<cross-session-message from="uds:/tmp/s.sock" from-name="${name}" msg-id="m1">\n${words}\n</cross-session-message>`;

const TEAM = {
  id: 'tm1', name: 'Cart badge', slug: 'cart-badge', machine: 'studio',
  members: [
    { role: 'lead', kind: 'claude', model: 'claude-opus-5-5', name: 'cart-badge lead', task: 'studio/s-lead' },
    { role: 'builder', kind: 'claude', model: 'claude-sonnet-5-5', name: 'cart-badge builder', task: 'studio/s-build' },
    { role: 'reviewer', kind: 'claude', model: null, name: 'cart-badge reviewer', task: null },
  ],
  work: [
    { n: 1, text: 'Count the items', state: 'done', owner: 'builder', after: [], waits: [], blocked: false },
    { n: 2, text: 'Draw the <badge>', state: 'doing', owner: 'builder', after: [1], waits: [], blocked: false },
    { n: 3, text: 'Review it', state: 'open', owner: 'reviewer', after: [2], waits: [2], blocked: true },
    { n: 4, text: 'Write the note', state: 'open', owner: null, after: [], waits: [], blocked: false },
  ],
};
const task = (sid, role, extra = {}) => ({ id: sid, session_id: sid, machine: 'studio', name: `cart-badge ${role}`, standing: 'idle', team: { id: 'tm1', role, kind: 'claude' }, ...extra });
const refOf = (t) => `${t.machine}/${t.session_id}`;

test('a message between sessions is read from its wrapper; a helper’s report is not one', () => {
  assert.deepEqual(peerOf(wrapped('cart-badge builder', 'The count is in &amp; tested.')), { from: 'cart-badge builder', text: 'The count is in & tested.', key: null });
  // What the session recorded about it wins over the wrapper's own words.
  assert.deepEqual(peerOf(wrapped('x', 'escaped'), { kind: 'peer', name: 'cart-badge lead', body: 'Plain body', msg_id: 'm7' }), { from: 'cart-badge lead', text: 'Plain body', key: 'm7' });
  assert.deepEqual(peerOf('[Cross-session idle notice] "cart-badge builder" (uds:/tmp/s.sock) is idle now'), { idle: true, from: 'cart-badge builder', key: null });
  assert.equal(peerOf('<agent-message from="x">a helper reporting</agent-message>', { kind: 'peer' }), null);
  assert.equal(peerOf('Just words.'), null);
  assert.equal(peerOf(wrapped('x', '   ')), null);
});

test('a conversation shows what it sent another session and what it heard, each once', () => {
  const queued = (prompt, origin, extra = {}) => line({ type: 'attachment', uuid: `q${Math.random()}`, timestamp: '2026-01-05T10:00:07.000Z', attachment: { type: 'queued_command', prompt, commandMode: 'prompt', origin, ...extra } });
  const th = parseThread([
    user('Build the badge.'),
    said({ type: 'text', text: 'Asking the builder.' }, use('s1', 'SendMessage', { to: 'cart-badge builder', message: 'Start on item 2.' })),
    result('s1', 'Sent.'),
    turnEnd,
    // Heard between turns: its own record. The same message queued mid-turn must not show twice.
    user(wrapped('cart-badge builder', 'Item 2 is done.'), { isMeta: true, origin: { kind: 'peer', name: 'cart-badge builder', msg_id: 'p1' } }),
    queued(wrapped('cart-badge builder', 'Item 2 is done.'), { kind: 'peer', name: 'cart-badge builder', msg_id: 'p1' }, { isMeta: true }),
    queued(wrapped('cart-badge reviewer', 'Reviewing now.'), { kind: 'peer', name: 'cart-badge reviewer', msg_id: 'p2' }, { isMeta: true }),
    user('[Cross-session idle notice] "cart-badge builder" (uds:/tmp/s.sock) is idle now', { isMeta: true, origin: { kind: 'peer' } }),
    said({ type: 'text', text: 'All in.' }),
    turnEnd,
  ].join('\n'));
  assert.deepEqual(th.items.map((i) => [i.t, i.out ? `to ${i.to}` : i.idle ? `idle ${i.from}` : i.from ?? '', i.text ?? '']), [
    ['me', '', 'Build the badge.'],
    ['ai', '', 'Asking the builder.'],
    ['peer', 'to cart-badge builder', 'Start on item 2.'],
    ['peer', 'cart-badge builder', 'Item 2 is done.'],
    ['peer', 'cart-badge reviewer', 'Reviewing now.'],
    ['peer', 'idle cart-badge builder', ''],
    ['ai', '', 'All in.'],
  ]);
  assert.equal(th.working, false);
});

test('a message that could not be sent says so, and a send with no words stays a step', () => {
  const th = parseThread([
    user('Tell them.'),
    said(use('s1', 'SendMessage', { to: 'nobody', message: 'Hello?' }), use('s2', 'SendMessage', { to: 'cart-badge builder' })),
    result('s1', 'No session named nobody', { is_error: true }),
    result('s2', 'ok'),
    turnEnd,
  ].join('\n'));
  const sent = th.items.find((i) => i.t === 'peer');
  assert.equal(sent.out, true);
  assert.equal(sent.failed, 'No session named nobody');
  assert.equal(th.items.filter((i) => i.t === 'peer').length, 1);
  assert.ok(th.items.some((i) => i.t === 'steps'));
  assert.match(peerHtml(sent), /Not delivered: No session named nobody/);
});

test('roles and names as a person reads them', () => {
  assert.equal(roleLabel('builder-2'), 'Builder 2');
  assert.equal(roleLabel(''), 'Member');
  assert.equal(messageTo('lead'), 'Message the lead');
  assert.equal(messageTo('builder-2'), 'Message the builder 2');
  assert.equal(displayName('cart-badge builder', TEAM), 'Builder');
  assert.equal(displayName('cart-badge builder [3f9a]', TEAM), 'Builder');
  assert.equal(displayName('#storefront', TEAM), '#storefront');
  assert.equal(displayName('cart-badge builder', null), 'cart-badge builder');
  assert.equal(displayName('', TEAM), 'another session');
});

test('a team is one row: the lead’s, under the team’s name, standing where the team stands', () => {
  const teams = teamsOf([{ name: 'storefront', teams: [TEAM] }, { name: 'other' }]);
  assert.equal(teams.get('tm1').channel, 'storefront');
  const solo = { id: 'solo', session_id: 'solo', machine: 'studio', name: 'A plain task', standing: 'needs' };
  const lead = task('s-lead', 'lead', { said: { text: 'Splitting the work.' } });
  const builder = task('s-build', 'builder', { standing: 'working', doing: 'Editing badge.js' });

  let rows = teamRows([solo, builder, lead], teams, { refOf });
  assert.deepEqual(rows.map((r) => r.name), ['A plain task', 'Cart badge']);
  assert.equal(rows[1].standing, 'working');
  assert.equal(rows[1].session_id, 's-lead');
  assert.equal(rows[1].said.text, 'Splitting the work.');
  assert.equal(rows[1].doing, 'Editing badge.js');
  assert.deepEqual([rows[1].teamRow.open, rows[1].teamRow.lead, rows[1].teamRow.asking], ['studio/s-lead', 'studio/s-lead', null]);
  assert.equal(rows[1].teamRow.members.length, 2);

  // A member that needs you makes the team need you, and the row opens that member.
  rows = teamRows([lead, { ...builder, standing: 'needs', said: { text: 'asks: May I push?' } }], teams, { refOf });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].standing, 'needs');
  assert.deepEqual([rows[0].teamRow.open, rows[0].teamRow.asking, rows[0].said.text], ['studio/s-build', 'builder', 'asks: May I push?']);
  assert.equal(rows.filter((r) => r.standing === 'needs').length, 1, 'a team counts once');

  // Nobody busy: as the lead stands. A resolved lead's team is resolved whatever its members say.
  assert.equal(teamRows([lead, { ...builder, standing: 'idle' }], teams, { refOf })[0].standing, 'idle');
  const gone = teamRows([{ ...lead, dismissed: true, standing: 'done' }, { ...builder, standing: 'needs' }], teams, { refOf })[0];
  assert.deepEqual([gone.standing, gone.dismissed, gone.teamRow.open], ['done', true, 'studio/s-lead']);

  // A member whose team's record is missing stays a plain task.
  assert.deepEqual(teamRows([lead, builder], new Map(), { refOf }).map((r) => r.name), ['cart-badge lead', 'cart-badge builder']);
  assert.match(teamMeta(TEAM), /Team of 3 · lead, builder, reviewer · 1 of 4 done/);
});

test('the members across a conversation: each a link to its own, the open one marked, none a dead link', () => {
  const rows = new Map([['studio/s-lead', task('s-lead', 'lead')], ['server/far-1', task('far-1', 'builder', { machine: 'server', standing: 'working' })]]);
  const far = { ...TEAM, members: [TEAM.members[0], { ...TEAM.members[1], task: 'server/far-1' }, TEAM.members[2]] };
  const html = membersHtml(far, 'builder', { rowOf: (r) => rows.get(r) ?? null, ring: (t) => `<i class="st ${t.standing}"></i>`, href: (r) => `/c/storefront/tasks?task=${encodeURIComponent(r)}`, model: (m) => m.replace('claude-', ''), words: (t) => t.standing });
  assert.match(html, /role="tablist"/);
  assert.match(html, /<a class="mb" role="tab" aria-selected="false" aria-label="Lead, idle" href="\/c\/storefront\/tasks\?task=studio%2Fs-lead" data-nav>/);
  // A member on another computer opens the same way.
  assert.match(html, /<a class="mb on" role="tab" aria-selected="true" aria-label="Builder, working" href="\/c\/storefront\/tasks\?task=server%2Ffar-1" data-nav>/);
  assert.match(html, /<small>sonnet-5-5<\/small>/);
  // No session yet: said so, not offered as a link.
  assert.match(html, /<span class="mb off"[^>]*aria-disabled="true"[^>]*title="This member has no session yet">/);
  assert.equal((html.match(/<a /g) ?? []).length, 2);
});

test('the work list: how far, who has what, what waits; folded to its line; said when empty', () => {
  const open = workListHtml(TEAM);
  assert.match(open, /data-act="work-toggle" data-key="tm1:todos" aria-expanded="true"/);
  assert.match(open, /1 of 4 done · Draw the &lt;badge&gt;/);
  assert.match(open, /class="todo wi done">.*1\.<\/span> Count the items<\/span><span class="ow">Builder</);
  assert.match(open, /class="todo wi now">.*Draw the &lt;badge&gt;/);
  assert.match(open, /class="todo wi blk">.*Review it<\/span><span class="ow">waits on 2 · Reviewer</);
  assert.match(open, /Write the note<\/span><span class="ow">open</);
  const shut = workListHtml(TEAM, { open: false });
  assert.match(shut, /aria-expanded="false"/);
  assert.doesNotMatch(shut, /class="todo/);
  const none = workListHtml({ ...TEAM, work: [] });
  assert.match(none, /The lead hasn’t written the work list yet\./);
  assert.doesNotMatch(none, /data-act/);
});

test('a message between sessions is drawn in place, a teammate by its part', () => {
  const heard = peerHtml({ t: 'peer', from: 'cart-badge builder', text: 'Done <b>.' }, { team: TEAM, attrs: 'id="m-1"' });
  assert.match(heard, /^<div class="msg peer" id="m-1" data-kind="peer">/);
  assert.match(heard, /<b>Builder<\/b>/);
  assert.match(heard, /Done &lt;b&gt;\./);
  const sent = peerHtml({ t: 'peer', out: true, to: 'cart-badge lead', text: 'Hi' }, { team: TEAM });
  assert.match(sent, /class="msg peer out"/);
  assert.match(sent, /To <b>Lead<\/b>/);
  assert.match(peerHtml({ t: 'peer', out: true, to: '#storefront', text: 'Hi' }, { team: TEAM }), /To <b>#storefront<\/b>/);
  const idle = peerHtml({ t: 'peer', idle: true, from: 'cart-badge builder' }, { team: TEAM });
  assert.match(idle, /class="notice"/);
  assert.match(idle, /<b>Builder<\/b> is idle/);
});

test('what waits on you names a team’s member by its team, and only the lead’s replies are news', () => {
  const data = { channels: [{ name: 'storefront', tasks: [
    task('s-lead', 'lead', { unread: 2 }),
    task('s-build', 'builder', { standing: 'needs' }),
    task('s-rev', 'reviewer', { unread: 1 }),
  ] }] };
  const waits = waitsOf(data, { chatPrompt: () => null, needs: (t) => t.standing === 'needs', refOf, nameOf: (t) => (t.team.role === 'lead' ? 'Cart badge' : `Cart badge: ${t.team.role}`) });
  assert.equal(waits.get('needs:studio/s-build').title, 'Cart badge: builder needs you');
  assert.equal(waits.get('new:studio/s-lead').title, 'Cart badge has new replies');
  assert.equal(waits.has('new:studio/s-rev'), false);
});
