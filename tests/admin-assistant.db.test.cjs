'use strict';
// MGC-19 pending migration (supabase/pending/20261209200000_admin_assistant_audit_actions.sql, NOT applied live).
// Throwaway PGlite database with fake golfers only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const pg = require('./helpers/pg.cjs');

const PENDING = path.join(__dirname, '../supabase/pending/20261209200000_admin_assistant_audit_actions.sql');
const NEW_ACTIONS = ['announcement_edit', 'announcement_pin', 'announcement_delete', 'schedule_change', 'registration_override', 'player_approve',
  'player_remove', 'player_add', 'team_assign', 'captain_set', 'team_count', 'teams_submit', 'game_start', 'game_end', 'hole_clear'];

async function setup() {
  const db = await pg.newDb();
  await pg.applyMigrations(db, '20261127120000_phase3_register_today.sql');
  const owner = await pg.newUser(db, 'owner@example.test');
  await pg.rpc(db, owner, 'create_my_profile', ['Fake Owner']);
  await db.query(`update public.golfer_accounts set is_admin = true where auth_user_id = $1`, [owner.id]);
  await pg.applyMigrations(db);                       // everything live today, including MGC-18
  return { db, owner };
}
const audit = async db => (await db.query(`select * from public.admin_audit_log order by id`)).rows;
const args = (action, subject) => [action, subject, 'detail', '{"a":1}', '{"a":2}', null, null, null];

test('the pending migration is NOT in supabase/migrations, says NOT APPLIED, and has undo notes', () => {
  assert.ok(!fs.readdirSync(path.join(__dirname, '../supabase/migrations')).some(f => f.includes('admin_assistant_audit_actions')));
  const sql = fs.readFileSync(PENDING, 'utf8');
  assert.match(sql, /NOT APPLIED/); assert.match(sql, /UNDO/);
  assert.doesNotMatch(sql, /\b(delete from|truncate|drop table)\b/i, 'never deletes data');
  for (const a of NEW_ACTIONS) assert.ok(sql.includes("'" + a + "'"), a);
  // every audit action the app can write is allowed by the migration
  const plugin = fs.readFileSync(path.join(__dirname, '../netlify/mgc-admin-commands.js'), 'utf8');
  for (const m of plugin.matchAll(/action: '([a-z_]+)'/g)) assert.ok(sql.includes("'" + m[1] + "'"), 'migration allows ' + m[1]);
});

test('before it is applied the live function refuses the new actions (app falls back on-device)', async () => {
  const { db, owner } = await setup();
  assert.match(await pg.rpcErr(db, owner, 'log_admin_action', args('schedule_change', 'Saturday')), /bad_action/);
});

test('applies cleanly on top of production; existing audit rows untouched; new actions logged verified', async () => {
  const { db, owner } = await setup();
  await pg.rpc(db, owner, 'log_admin_action', args('announcement_post', 'Old'));
  await pg.rpc(db, null, 'log_admin_action', ['announcement_post', 'Old pw', null, null, null, 'Admin (password login)', null, null]);
  const before = await audit(db);
  await db.exec(fs.readFileSync(PENDING, 'utf8'));
  const mid = await audit(db);
  assert.deepEqual(mid.map(r => [r.id, r.action, r.verified, r.actor_label]), before.map(r => [r.id, r.action, r.verified, r.actor_label]));
  for (const a of NEW_ACTIONS) await pg.rpc(db, owner, 'log_admin_action', args(a, 'Fake ' + a));
  const rows = (await audit(db)).slice(before.length);
  assert.deepEqual(rows.map(r => r.action), NEW_ACTIONS);
  assert.ok(rows.every(r => r.verified === true && r.acted_by === owner.id && r.actor_label === 'Fake Owner' && r.source === 'admin_assistant'));
});

test('after it: anon and password-style calls are refused, non-admins refused, unknown actions refused', async () => {
  const { db, owner } = await setup();
  await db.exec(fs.readFileSync(PENDING, 'utf8'));
  const g = await pg.newUser(db, 'g@example.test'); await pg.rpc(db, g, 'create_my_profile', ['Fake Golfer']);
  assert.match(await pg.rpcErr(db, null, 'log_admin_action', ['schedule_change', 'x', null, null, null, 'Admin (password login)', null, null]), /permission denied|not_signed_in/);
  assert.match(await pg.rpcErr(db, g, 'log_admin_action', args('schedule_change', 'x')), /not_admin/);
  assert.match(await pg.rpcErr(db, owner, 'log_admin_action', args('admin_grant', 'x')), /bad_action/, 'cannot forge grant rows');
  assert.match(await pg.rpcErr(db, owner, 'log_admin_action', args('drop_everything', 'x')), /bad_action/);
  // admin_recent_actions still reads everything for signed-in admins
  await pg.rpc(db, owner, 'log_admin_action', args('registration_override', 'Registration'));
  const recent = await pg.run(db, owner, 'select * from public.admin_recent_actions(5)', []);
  assert.equal(recent[0].action, 'registration_override'); assert.equal(recent[0].verified, true);
});
