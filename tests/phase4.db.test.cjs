'use strict';
// Phase 4 — admins and today's captains (database side). Throwaway PGlite database, fake golfers only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const pg = require('./helpers/pg.cjs');

const LP = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/legacy-league.json'), 'utf8')).league_players;
const count = async (db, t, where = '') => Number((await db.query(`select count(*)::int c from public.${t} ${where}`)).rows[0].c);
async function setNow(db, iso) {
  await db.exec(`create or replace function public._mgc_now() returns timestamptz language sql stable as $$ select '${iso}'::timestamptz $$`);
}
const MID = '2026-11-28T13:00:00Z';   // Sat Nov 28, 8:00 AM ET

// Mirrors production: when the Phase 4 file is applied, whoever is admin right then (Gabe) becomes the owner.
async function setup({ ownerFirst = true } = {}) {
  const db = await pg.newDb();
  await pg.applyMigrations(db, '20261127120000_phase3_register_today.sql');
  const owner = await pg.newUser(db, 'owner@example.test');
  await pg.rpc(db, owner, 'create_my_profile', ['Fake Owner']);
  if (ownerFirst) await db.query(`update public.golfer_accounts set is_admin = true where auth_user_id = $1`, [owner.id]);
  await pg.applyMigrations(db);
  await setNow(db, MID);
  return { db, owner };
}
async function golfer(db, email, name) { const u = await pg.newUser(db, email); await pg.rpc(db, u, 'create_my_profile', [name]); return u; }
const lpOf = async (db, u) => (await db.query(`select league_player_id from public.golfer_accounts where auth_user_id = $1`, [u.id])).rows[0].league_player_id;
const isAdmin = async (db, u) => (await db.query(`select is_admin from public.golfer_accounts where auth_user_id = $1`, [u.id])).rows[0].is_admin;
async function registered(db, names) {   // today's list: signed-in golfers via the Register button
  const out = {};
  for (const n of names) { const u = await golfer(db, n.toLowerCase().replace(/ /g, '') + '@example.test', n); await pg.rpc(db, u, 'register_for_today'); out[n] = u; }
  return out;
}
const rowOf = async (db, u) => (await db.query(`select id from public.players where auth_user_id = $1`, [u.id])).rows[0].id;
const teamId = async (db, n) => (await db.query(`select id from public.teams where team_number = $1`, [n])).rows[0].id;

test('P4: anonymous visitors cannot run any admin/captain function or read the new tables', async () => {
  const { db } = await setup();
  for (const [fn, args] of [['admin_set_admin', [LP[0].id, true]], ['admin_captain_board', []], ['admin_assign_captain', [1, null]], ['my_captain_today', []]]) {
    assert.match(await pg.rpcErr(db, null, fn, args) || '', /permission denied/, fn);
  }
  for (const t of ['league_owners', 'daily_captains', 'admin_audit_log']) {
    await assert.rejects(pg.run(db, null, `select * from public.${t}`), /permission denied/, t);
  }
  const u = await golfer(db, 'a@example.test', 'Fake Alpha');
  for (const t of ['league_owners', 'daily_captains', 'admin_audit_log']) {
    await assert.rejects(pg.run(db, u, `select * from public.${t}`), /permission denied/, t);
  }
  for (const sql of ['select public.golfer_accounts_protect_admins()', 'select public.teams_record_captain()']) {
    await assert.rejects(pg.run(db, u, sql), /permission denied|trigger functions can only be called as triggers/);
  }
});

test('P4: the admin at install time becomes the owner; non-admins cannot make admins', async () => {
  const { db, owner } = await setup();
  assert.equal(await count(db, 'league_owners'), 1);
  assert.equal((await db.query('select league_player_id from public.league_owners')).rows[0].league_player_id, await lpOf(db, owner));
  const a = await golfer(db, 'a@example.test', 'Fake Alpha');
  const b = await golfer(db, 'b@example.test', 'Fake Bravo');
  assert.match(await pg.rpcErr(db, a, 'admin_set_admin', [await lpOf(db, b), true]), /not_admin/);
  assert.match(await pg.rpcErr(db, a, 'admin_set_admin', [await lpOf(db, a), true]), /not_admin/, 'cannot promote yourself');
  assert.equal(await isAdmin(db, a), false);
});

test('P4 (+MGC-18): the owner makes another admin; since MGC-18 only the owner can make or remove admins; everything is logged', async () => {
  const { db, owner } = await setup();
  const a = await golfer(db, 'a@example.test', 'Fake Alpha');
  const b = await golfer(db, 'b@example.test', 'Fake Bravo');
  const r = await pg.rpc(db, owner, 'admin_set_admin', [await lpOf(db, a), true]);
  assert.deepEqual(r, { result: 'granted', name: 'Fake Alpha', is_admin: true });
  assert.equal(await isAdmin(db, a), true);
  assert.equal((await pg.rpc(db, a, 'my_golfer_profile')).is_admin, true);
  const g = (await db.query('select admin_granted_by, admin_granted_at from public.golfer_accounts where auth_user_id = $1', [a.id])).rows[0];
  assert.equal(g.admin_granted_by, await lpOf(db, owner)); assert.ok(g.admin_granted_at);
  assert.equal((await pg.rpc(db, owner, 'admin_set_admin', [await lpOf(db, a), true])).result, 'unchanged');
  // MGC-18: a co-admin can no longer make or remove admins (owner only)
  assert.match(await pg.rpcErr(db, a, 'admin_set_admin', [await lpOf(db, b), true]), /not_owner/);
  assert.equal(await isAdmin(db, b), false);
  await pg.rpc(db, owner, 'admin_set_admin', [await lpOf(db, b), true]);
  assert.match(await pg.rpcErr(db, a, 'admin_set_admin', [await lpOf(db, b), false]), /not_owner/);
  assert.equal((await pg.rpc(db, owner, 'admin_set_admin', [await lpOf(db, b), false])).result, 'revoked');
  assert.equal(await isAdmin(db, b), false);
  // a removed admin really loses the admin functions
  assert.match(await pg.rpcErr(db, b, 'admin_captain_board'), /not_admin/);
  const log = (await db.query(`select action, subject_name from public.admin_audit_log order by id`)).rows;
  assert.deepEqual(log, [
    { action: 'admin_grant', subject_name: 'Fake Alpha' }, { action: 'admin_grant', subject_name: 'Fake Bravo' }, { action: 'admin_revoke', subject_name: 'Fake Bravo' }]);
});

test('P4: the owner (Gabe) can never lose admin, be unlinked or relinked away — by any admin, any path', async () => {
  const { db, owner } = await setup();
  const a = await golfer(db, 'a@example.test', 'Fake Alpha');
  await pg.rpc(db, owner, 'admin_set_admin', [await lpOf(db, a), true]);
  const ownerLp = await lpOf(db, owner);
  assert.match(await pg.rpcErr(db, a, 'admin_set_admin', [ownerLp, false]), /owner_protected|not_owner/);   // MGC-18: co-admins stop at not_owner
  assert.match(await pg.rpcErr(db, owner, 'admin_set_admin', [ownerLp, false]), /owner_protected/, 'not even by himself');
  assert.match(await pg.rpcErr(db, a, 'admin_unlink_profile', [ownerLp]), /owner_protected/);
  // even direct SQL as the database owner is stopped by the safety trigger
  await assert.rejects(db.query(`update public.golfer_accounts set is_admin = false where league_player_id = $1`, [ownerLp]), /owner_protected/);
  await assert.rejects(db.query(`delete from public.golfer_accounts where league_player_id = $1`, [ownerLp]), /owner_protected/);
  await assert.rejects(db.query(`update public.golfer_accounts set auth_user_id = $2 where league_player_id = $1`, [ownerLp, a.id]), /owner_protected|duplicate/);
  assert.equal(await isAdmin(db, owner), true);
  // the other admin can still be removed normally
  assert.equal((await pg.rpc(db, owner, 'admin_set_admin', [await lpOf(db, a), false])).result, 'revoked');
});

test('P4: the last admin can never be removed (even with no owner on record; since MGC-18 nobody but an owner may even try)', async () => {
  const db = await pg.newDb(); await pg.applyMigrations(db);   // no admin at install -> no owner row
  const a = await golfer(db, 'a@example.test', 'Fake Alpha');
  await db.query(`update public.golfer_accounts set is_admin = true where auth_user_id = $1`, [a.id]);
  assert.equal(await count(db, 'league_owners'), 0);
  assert.match(await pg.rpcErr(db, a, 'admin_set_admin', [await lpOf(db, a), false]), /last_admin|not_owner/);
  await assert.rejects(db.query(`update public.golfer_accounts set is_admin = false`), /last_admin/);
  assert.match(await pg.rpcErr(db, a, 'admin_unlink_profile', [await lpOf(db, a)]), /last_admin/);
  assert.equal(await isAdmin(db, a), true);
});

test('P4: only golfers who have signed in (and are active) can be made admin', async () => {
  const { db, owner } = await setup();
  assert.match(await pg.rpcErr(db, owner, 'admin_set_admin', [LP[0].id, true]), /not_linked/);
  const g = await pg.newUser(db, 'legacy@example.test');
  await pg.rpc(db, g, 'claim_legacy_profile', [LP[1].name]);
  const req = (await pg.rpc(db, owner, 'admin_list_claim_requests'))[0];
  await pg.rpc(db, owner, 'admin_approve_claim', [req.request_id]);
  await db.query(`update public.league_players set active = false where id = $1`, [LP[1].id]);
  assert.match(await pg.rpcErr(db, owner, 'admin_set_admin', [LP[1].id, true]), /profile_inactive/);
});

test('P4: admin picks today\'s captain — same fields the existing screens use, plus a permanent daily record', async () => {
  const { db, owner } = await setup();
  const g = await registered(db, ['Fake Alpha', 'Fake Bravo', 'Fake Charlie']);
  const t1 = await teamId(db, 1), t2 = await teamId(db, 2);
  const board = await pg.rpc(db, owner, 'admin_assign_captain', [t1, await rowOf(db, g['Fake Alpha'])]);
  assert.equal(board.teams.find(t => t.team_id === t1).captain_name, 'Fake Alpha');
  assert.equal(board.roster.length, 3);
  let p = (await db.query(`select is_captain, team from public.players where auth_user_id = $1`, [g['Fake Alpha'].id])).rows[0];
  assert.deepEqual(p, { is_captain: true, team: t1 });
  assert.equal((await db.query(`select captain_id from public.teams where id = $1`, [t1])).rows[0].captain_id, await rowOf(db, g['Fake Alpha']));
  let dc = (await db.query(`select * from public.daily_captains`)).rows;
  assert.equal(dc.length, 1);
  assert.equal(String(dc[0].golf_date instanceof Date ? dc[0].golf_date.toISOString().slice(0, 10) : dc[0].golf_date).slice(0, 10), '2026-11-28');
  assert.equal(dc[0].league_player_id, await lpOf(db, g['Fake Alpha']));
  assert.equal(dc[0].assigned_by, owner.id);
  assert.deepEqual(await pg.rpc(db, g['Fake Alpha'], 'my_captain_today'), { is_captain: true, team_id: t1, team_number: 1, team_name: 'Team 1' });
  assert.equal((await pg.rpc(db, g['Fake Bravo'], 'my_captain_today')).is_captain, false);

  // replace: Bravo becomes Team 1 captain; Alpha stays on Team 1 as a player
  await pg.rpc(db, owner, 'admin_assign_captain', [t1, await rowOf(db, g['Fake Bravo'])]);
  p = (await db.query(`select is_captain, team from public.players where auth_user_id = $1`, [g['Fake Alpha'].id])).rows[0];
  assert.deepEqual(p, { is_captain: false, team: t1 });
  assert.equal((await pg.rpc(db, g['Fake Alpha'], 'my_captain_today')).is_captain, false);
  // move: Bravo to Team 2 frees Team 1
  await pg.rpc(db, owner, 'admin_assign_captain', [t2, await rowOf(db, g['Fake Bravo'])]);
  assert.equal((await db.query(`select captain_id from public.teams where id = $1`, [t1])).rows[0].captain_id, null);
  dc = (await db.query(`select team_id, captain_name from public.daily_captains order by team_id`)).rows;
  assert.deepEqual(dc, [{ team_id: t2, captain_name: 'Fake Bravo' }]);
  // clear Team 2
  await pg.rpc(db, owner, 'admin_assign_captain', [t2, null]);
  assert.equal(await count(db, 'daily_captains'), 0);
  assert.equal((await db.query(`select is_captain from public.players where auth_user_id = $1`, [g['Fake Bravo'].id])).rows[0].is_captain, false);
  const acts = (await db.query(`select action from public.admin_audit_log where action like 'captain%' order by id`)).rows.map(r => r.action);
  assert.ok(acts.filter(a => a === 'captain_assign').length >= 3 && acts.includes('captain_remove'));
});

test('P4: captain rules — admins only, today\'s list only, declined golfers refused, unknown team refused', async () => {
  const { db, owner } = await setup();
  const g = await registered(db, ['Fake Alpha', 'Fake Bravo']);
  const t1 = await teamId(db, 1);
  assert.match(await pg.rpcErr(db, g['Fake Alpha'], 'admin_assign_captain', [t1, await rowOf(db, g['Fake Alpha'])]), /not_admin/);
  assert.match(await pg.rpcErr(db, g['Fake Alpha'], 'admin_captain_board'), /not_admin/);
  await db.query(`insert into public.players (name, status, registered_at) values ('Fake Yesterday', 'approved', '2026-11-27T14:00:00Z')`);
  const old = (await db.query(`select id from public.players where name = 'Fake Yesterday'`)).rows[0].id;
  assert.match(await pg.rpcErr(db, owner, 'admin_assign_captain', [t1, old]), /not_on_todays_list/);
  await db.query(`update public.players set status = 'declined' where auth_user_id = $1`, [g['Fake Bravo'].id]);
  assert.match(await pg.rpcErr(db, owner, 'admin_assign_captain', [t1, await rowOf(db, g['Fake Bravo'])]), /player_declined/);
  assert.match(await pg.rpcErr(db, owner, 'admin_assign_captain', [9999, await rowOf(db, g['Fake Alpha'])]), /team_not_found/);
  const board = await pg.rpc(db, owner, 'admin_captain_board');
  assert.deepEqual(board.roster.map(r => r.name), ['Fake Alpha'], 'picker lists only today\'s non-declined golfers');
  assert.equal(board.teams.length, 8);
});

test('P4: captains set from the EXISTING admin screens (not signed in) are recorded too, and never blocked', async () => {
  const { db } = await setup();
  await db.query(`insert into public.players (name, status, team, is_captain, registered_at) values ('Fake Walkup', 'approved', 3, true, '2026-11-28T12:00:00Z')`);
  const row = (await db.query(`select id from public.players where name = 'Fake Walkup'`)).rows[0].id;
  const t3 = await teamId(db, 3);
  await pg.run(db, null, `update public.teams set captain_id = $1 where id = $2`, [row, t3]);   // what the old screen does (anon key)
  const dc = (await db.query(`select captain_name, league_player_id, assigned_by from public.daily_captains`)).rows;
  assert.deepEqual(dc, [{ captain_name: 'Fake Walkup', league_player_id: null, assigned_by: null }]);
  // if recording breaks, the app's own captain change still goes through
  await db.exec(`alter table public.daily_captains rename to daily_captains_x`);
  await pg.run(db, null, `update public.teams set captain_id = null where id = $1`, [t3]);
  assert.equal((await db.query(`select captain_id from public.teams where id = $1`, [t3])).rows[0].captain_id, null);
});

test('P4: nightly roster clear keeps admins, owner, profiles, history, daily captain records and the audit log', async () => {
  const { db, owner } = await setup();
  const before = await pg.legacyFingerprint(db);
  const g = await registered(db, ['Fake Alpha', 'Fake Bravo']);
  await pg.rpc(db, owner, 'admin_set_admin', [await lpOf(db, g['Fake Alpha']), true]);
  await pg.rpc(db, owner, 'admin_assign_captain', [await teamId(db, 1), await rowOf(db, g['Fake Bravo'])]);
  const snap = async () => ({ ga: await count(db, 'golfer_accounts'), admins: await count(db, 'golfer_accounts', 'where is_admin'), lp: await count(db, 'league_players'),
    own: await count(db, 'league_owners'), dc: await count(db, 'daily_captains'), log: await count(db, 'admin_audit_log') });
  const s1 = await snap();
  await setNow(db, '2026-12-05T11:30:00Z');   // next Saturday morning: the app clears yesterday's list
  await pg.run(db, null, `delete from public.players where registered_at < '2026-12-05T05:00:00Z'`);
  assert.equal(await count(db, 'players'), 0);
  assert.equal((await db.query(`select count(*)::int c from public.teams where captain_id is not null`)).rows[0].c, 0, 'old captains cleared by the FK');
  assert.deepEqual(await snap(), s1, 'admins, owner, profiles, captain history and audit log all kept');
  assert.equal(s1.admins, 2);
  assert.deepEqual((await pg.legacyFingerprint(db)).gh, before.gh);
  assert.equal((await pg.rpc(db, g['Fake Bravo'], 'my_captain_today')).is_captain, false, 'yesterday\'s captain is not today\'s');
});

test('P4: a captain picked at 7:45 survives another phone opening the app at 8:00 (reset only clears earlier days)', async () => {
  const { db, owner } = await setup();
  const g = await registered(db, ['Fake Alpha']);
  const t1 = await teamId(db, 1);
  await pg.rpc(db, owner, 'admin_assign_captain', [t1, await rowOf(db, g['Fake Alpha'])]);
  // the app's reset, as changed in index.html: clear only rows registered before today; teams.captain_id not touched
  await pg.run(db, null, `delete from public.players where registered_at < '2026-11-28T05:00:00Z'`);
  await pg.run(db, null, `update public.teams set roster_submitted = false, roster_submitted_at = null where roster_submitted_at is null or roster_submitted_at < '2026-11-28T05:00:00Z'`);
  assert.equal((await db.query(`select captain_id from public.teams where id = $1`, [t1])).rows[0].captain_id, await rowOf(db, g['Fake Alpha']));
  assert.equal((await pg.rpc(db, g['Fake Alpha'], 'my_captain_today')).is_captain, true);
});

test('P4: the migration does not change any existing row and re-running is harmless', async () => {
  const db = await pg.newDb();
  await pg.applyMigrations(db, '20261127120000_phase3_register_today.sql');
  const u = await golfer(db, 'o@example.test', 'Fake Owner');
  await db.query(`update public.golfer_accounts set is_admin = true`);
  await db.query(`insert into public.players (name, status, team, is_captain) values ('Fake Today', 'approved', 1, true)`);
  await db.query(`update public.teams set captain_id = (select id from public.players limit 1) where team_number = 1`);
  const snap = async () => JSON.stringify((await db.query(`select (select json_agg(to_jsonb(p) - 'picked_at' order by id) from public.players p) a,
    (select json_agg(t order by id) from public.teams t) b, (select json_agg(g) from public.golfer_accounts g) c, (select json_agg(s) from public.settings s) d`)).rows);
  const before = await snap(); const fp = await pg.legacyFingerprint(db);
  await pg.applyMigrations(db);
  assert.equal(await snap(), before);
  assert.equal((await pg.legacyFingerprint(db)).sha, fp.sha);
  await pg.applyMigrations(db);
  assert.equal(await snap(), before);
  assert.equal(await count(db, 'league_owners'), 1);
  assert.ok(u);
});
