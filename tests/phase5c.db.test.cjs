'use strict';
// Phase 5c — targeted notifications (captain picked, your turn to pick, scorekeeper hook). Database side.
// Throwaway PGlite database, fake golfers only.
const test = require('node:test');
const assert = require('node:assert/strict');
const pg = require('./helpers/pg.cjs');
const fs = require('node:fs');
const path = require('node:path');
const PHASE5C = path.join(__dirname, '../supabase/pending/20261130173000_phase5c_targeted_notifications.sql');


const MID = '2026-11-28T13:00:00Z';   // Sat Nov 28, 8:00 AM ET
async function setNow(db, iso) {
  await db.exec(`create or replace function public._mgc_now() returns timestamptz language sql stable as $$ select '${iso}'::timestamptz $$`);
}
async function golfer(db, email, name) { const u = await pg.newUser(db, email); await pg.rpc(db, u, 'create_my_profile', [name]); return u; }
const lpOf = async (db, u) => (await db.query(`select league_player_id from public.golfer_accounts where auth_user_id = $1`, [u.id])).rows[0].league_player_id;
const rowOf = async (db, u) => (await db.query(`select id from public.players where auth_user_id = $1`, [u.id])).rows[0].id;
const teamId = async (db, n) => (await db.query(`select id from public.teams where team_number = $1`, [n])).rows[0].id;
const items = async (db, u) => (await pg.rpc(db, u, 'my_notifications', [])).items;
const count = async (db, t, where = '') => Number((await db.query(`select count(*)::int c from public.${t} ${where}`)).rows[0].c);

async function setup() {
  const db = await pg.newDb();
  await pg.applyMigrations(db, '20261127120000_phase3_register_today.sql');
  const owner = await golfer(db, 'owner@example.test', 'Fake Owner');
  await db.query(`update public.golfer_accounts set is_admin = true where auth_user_id = $1`, [owner.id]);
  await pg.applyMigrations(db);
  await db.exec(fs.readFileSync(PHASE5C, 'utf8'));
  await setNow(db, MID);
  const g = {};
  for (const n of ['Fake Alpha', 'Fake Bravo', 'Fake Charlie', 'Fake Delta', 'Fake Echo', 'Fake Foxtrot']) {
    g[n] = await golfer(db, n.toLowerCase().replace(/ /g, '') + '@example.test', n);
    await pg.rpc(db, g[n], 'register_for_today');
  }
  return { db, owner, g };
}
async function captains(db, owner, g) {
  const t1 = await teamId(db, 1), t2 = await teamId(db, 2);
  await pg.rpc(db, owner, 'admin_assign_captain', [t1, await rowOf(db, g['Fake Alpha'])]);
  await pg.rpc(db, owner, 'admin_assign_captain', [t2, await rowOf(db, g['Fake Bravo'])]);
  await db.query(`update public.players set is_captain = true, team = $1 where id = $2`, [t1, await rowOf(db, g['Fake Alpha'])]);
  await db.query(`update public.players set is_captain = true, team = $1 where id = $2`, [t2, await rowOf(db, g['Fake Bravo'])]);
  return { t1, t2 };
}
const pick = async (db, u, team) => db.query(`update public.players set team = $1 where id = $2`, [team, await rowOf(db, u)]);

test('P5c: captain assignment sends a "You\'re a captain" alert to that golfer only', async () => {
  const { db, owner, g } = await setup();
  const { t1 } = await captains(db, owner, g);
  const a = await items(db, g['Fake Alpha']);
  const mine = a.filter(n => n.type === 'captain');
  assert.equal(mine.length, 1);
  assert.equal(mine[0].for_me, true);
  assert.equal(mine[0].target, 'player');
  assert.match(mine[0].title, /captain/i);
  assert.match(mine[0].message, /Team 1/);
  // nobody else sees Alpha's alert (Bravo sees only his own; Charlie and the admin see none)
  assert.deepEqual((await items(db, g['Fake Bravo'])).filter(n => n.type === 'captain').map(n => n.message.includes('Team 2')), [true]);
  assert.equal((await items(db, g['Fake Charlie'])).filter(n => n.type === 'captain').length, 0);
  assert.equal((await items(db, owner)).filter(n => n.type === 'captain').length, 0);
  // re-saving the same captain (or the old screens writing teams.captain_id again) does not repeat it
  await pg.rpc(db, owner, 'admin_assign_captain', [t1, await rowOf(db, g['Fake Alpha'])]);
  await db.query(`update public.teams set captain_id = captain_id where id = $1`, [t1]);
  assert.equal((await items(db, g['Fake Alpha'])).filter(n => n.type === 'captain').length, 1);
});

test('P5c: captain set from the OLD admin screens (direct teams update) also notifies; unlinked walk-ups are skipped quietly', async () => {
  const { db, g } = await setup();
  const t3 = await teamId(db, 3);
  await db.query(`update public.teams set captain_id = $1 where id = $2`, [await rowOf(db, g['Fake Charlie']), t3]);
  assert.equal((await items(db, g['Fake Charlie'])).filter(n => n.type === 'captain').length, 1);
  const walk = (await db.query(`insert into public.players (name, status, registered_at) values ('Fake Walkup', 'approved', $1) returning id`, [MID])).rows[0].id;
  const t4 = await teamId(db, 4);
  const before = await count(db, 'notifications');
  await db.query(`update public.teams set captain_id = $1 where id = $2`, [walk, t4]);   // must not fail
  assert.equal(await count(db, 'notifications'), before);
  assert.equal((await db.query(`select captain_id from public.teams where id = $1`, [t4])).rows[0].captain_id, walk);
});

test('P5c: your-turn-to-pick: one alert per pick, only to the captain on the clock, server re-checks the pick number', async () => {
  const { db, owner, g } = await setup();
  const { t1, t2 } = await captains(db, owner, g);
  // pick #1: Team 1 (Alpha). Admin device and Alpha's device both report it; only one alert is created.
  assert.deepEqual(await pg.rpc(db, owner, 'notify_draft_turn', [t1, 0]).then(r => [r.created, r.reason]), [true, 'sent']);
  assert.deepEqual(await pg.rpc(db, g['Fake Alpha'], 'notify_draft_turn', [t1, 0]).then(r => [r.created, r.reason]), [false, 'already_sent']);
  let a = (await items(db, g['Fake Alpha'])).filter(n => n.type === 'draft_turn');
  assert.equal(a.length, 1); assert.match(a[0].message, /pick #1/);
  assert.equal((await items(db, g['Fake Bravo'])).filter(n => n.type === 'draft_turn').length, 0);
  // a stale/future pick number is refused (no alert)
  assert.deepEqual(await pg.rpc(db, g['Fake Bravo'], 'notify_draft_turn', [t2, 1]).then(r => r.reason), 'stale_pick');
  // Alpha picks Charlie -> pick #2 is Team 2 (Bravo)
  await pick(db, g['Fake Charlie'], t1);
  assert.equal((await pg.rpc(db, g['Fake Alpha'], 'notify_draft_turn', [t2, 1])).created, true);
  const b = (await items(db, g['Fake Bravo'])).filter(n => n.type === 'draft_turn');
  assert.equal(b.length, 1); assert.match(b[0].message, /pick #2/);
  // Bravo picks Delta, then (end of round) Team 2 picks again: same captain twice in a row -> no second buzz
  await pick(db, g['Fake Delta'], t2);
  assert.equal((await pg.rpc(db, g['Fake Bravo'], 'notify_draft_turn', [t2, 2])).reason, 'same_captain');
  assert.equal((await items(db, g['Fake Bravo'])).filter(n => n.type === 'draft_turn').length, 1);
  // next turn goes back to Alpha -> a new alert
  await pick(db, g['Fake Echo'], t2);
  assert.equal((await pg.rpc(db, owner, 'notify_draft_turn', [t1, 3])).created, true);
  assert.equal((await items(db, g['Fake Alpha'])).filter(n => n.type === 'draft_turn').length, 2);
});

test('P5c: only admins and today\'s captains may announce a turn; anon cannot at all', async () => {
  const { db, owner, g } = await setup();
  const { t1 } = await captains(db, owner, g);
  assert.match(await pg.rpcErr(db, g['Fake Charlie'], 'notify_draft_turn', [t1, 0]) || '', /not_allowed/);
  assert.match(await pg.rpcErr(db, null, 'notify_draft_turn', [t1, 0]) || '', /permission denied/);
  assert.match(await pg.rpcErr(db, owner, 'notify_draft_turn', [t1, -1]) || '', /bad_pick/);
  assert.equal(await count(db, 'notifications', `where type = 'draft_turn'`), 0);
});

test('P5c: draft turn with no captain or a captain who is not a signed-in golfer: no alert, no error', async () => {
  const { db, owner } = await setup();
  const t5 = await teamId(db, 5);
  assert.equal((await pg.rpc(db, owner, 'notify_draft_turn', [t5, 0])).reason, 'no_captain');
  const walk = (await db.query(`insert into public.players (name, status, is_captain, team, registered_at) values ('Fake Walkup', 'approved', true, $2, $1) returning id`, [MID, t5])).rows[0].id;
  await db.query(`update public.teams set captain_id = $1 where id = $2`, [walk, t5]);
  assert.equal((await pg.rpc(db, owner, 'notify_draft_turn', [t5, 0])).reason, 'captain_not_signed_in');
});

test('P5c: scorekeeper hook is ready (internal only), targeted to one golfer, once per team per day', async () => {
  const { db, owner, g } = await setup();
  const t1 = await teamId(db, 1);
  const lp = await lpOf(db, g['Fake Delta']);
  const id1 = (await db.query(`select public._notify_scorekeeper('2026-11-28', $1, $2, 'Fake Alpha') as id`, [t1, lp])).rows[0].id;
  const id2 = (await db.query(`select public._notify_scorekeeper('2026-11-28', $1, $2, 'Fake Alpha') as id`, [t1, lp])).rows[0].id;
  assert.ok(id1); assert.equal(id2, null);
  const d = (await items(db, g['Fake Delta'])).filter(n => n.type === 'scorekeeper');
  assert.equal(d.length, 1); assert.match(d[0].message, /picked by Fake Alpha/);
  assert.equal((await items(db, owner)).filter(n => n.type === 'scorekeeper').length, 0);
  for (const u of [null, g['Fake Delta'], owner]) {
    assert.match(await pg.rpcErr(db, u, '_notify_scorekeeper', ['2026-11-28', t1, lp, null]) || '', /permission denied/);
    assert.match(await pg.rpcErr(db, u, '_notify_golfer', [lp, 'x', 'x', 'x', 'k', null]) || '', /permission denied/);
  }
});

test('P5c: targeted alerts can be read/cleared only by their golfer; push goes only to that golfer\'s phones', async () => {
  const { db, owner, g } = await setup();
  await captains(db, owner, g);
  const note = (await items(db, g['Fake Alpha'])).find(n => n.type === 'captain');
  assert.match(await pg.rpcErr(db, g['Fake Bravo'], 'mark_notification_read', [note.id]) || '', /not_found/);
  assert.match(await pg.rpcErr(db, owner, 'clear_notification', [note.id]) || '', /not_found/);
  await pg.rpc(db, g['Fake Alpha'], 'mark_notification_read', [note.id]);
  assert.equal((await items(db, g['Fake Alpha'])).find(n => n.id === note.id).is_read, true);
  // phones: Alpha, Bravo, admin
  const sub = i => [`https://fcm.googleapis.com/fcm/send/fake-${i}`, 'B'.repeat(87), 'a'.repeat(22), 'Android Chrome'];
  for (const [i, u] of [[1, g['Fake Alpha']], [2, g['Fake Bravo']], [3, owner]]) await pg.rpc(db, u, 'save_push_subscription', sub(i));
  const t1 = await teamId(db, 1);
  const r = await pg.rpc(db, owner, 'notify_draft_turn', [t1, 0]);
  const targets = await pg.rpc(db, 'service', 'push_targets', [r.notification_id]);
  assert.equal(targets.notification.type, 'draft_turn');
  assert.deepEqual(targets.subscriptions.map(s => s.endpoint), ['https://fcm.googleapis.com/fcm/send/fake-1']);
  // announcements ('all') still reach every phone
  const ann = await pg.rpc(db, owner, 'admin_save_announcement', [null, 'Fake news', 'Fake body', 'normal', null, true]);
  assert.equal((await pg.rpc(db, 'service', 'push_targets', [ann.notification_id])).subscriptions.length, 3);
  for (const u of [g['Fake Alpha'], g['Fake Bravo']]) assert.match(await pg.rpcErr(db, u, 'push_targets', [r.notification_id]) || '', /permission denied/);
});

test('P5c: existing notifications untouched; new pieces locked; draft picks unchanged by notifying', async () => {
  const { db, owner, g } = await setup();
  const before = (await db.query(`select id, type, title, message, target, is_read, created_at from public.notifications order by id`)).rows;
  const { t1 } = await captains(db, owner, g);
  const players = (await db.query(`select id, team, is_captain, status from public.players order by id`)).rows;
  await pg.rpc(db, owner, 'notify_draft_turn', [t1, 0]);
  assert.deepEqual((await db.query(`select id, team, is_captain, status from public.players order by id`)).rows, players);
  const after = (await db.query(`select id, type, title, message, target, is_read, created_at from public.notifications where id <= $1 order by id`,
    [before.length ? before[before.length - 1].id : 0])).rows;
  assert.deepEqual(after, before);
  await assert.rejects(pg.run(db, null, 'select * from public.notification_dedupe'), /permission denied/);
  await assert.rejects(pg.run(db, g['Fake Alpha'], 'select * from public.notification_dedupe'), /permission denied/);
  assert.equal(await count(db, 'notifications', `where target = 'player' and target_league_player_id is null`), 0);
});
