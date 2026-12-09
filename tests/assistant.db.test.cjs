'use strict';
// MGC-18 migration (supabase/migrations/20261209120000_assistant_audit_coadmins.sql, applied live Dec 9, 2026).
// Throwaway PGlite database with fake golfers only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const pg = require('./helpers/pg.cjs');

const PENDING = path.join(__dirname, '../supabase/migrations/20261209120000_assistant_audit_coadmins.sql');
async function setup() {
  const db = await pg.newDb();
  await pg.applyMigrations(db, '20261127120000_phase3_register_today.sql');
  const owner = await pg.newUser(db, 'owner@example.test');
  await pg.rpc(db, owner, 'create_my_profile', ['Fake Owner']);
  await db.query(`update public.golfer_accounts set is_admin = true where auth_user_id = $1`, [owner.id]);
  await pg.applyMigrations(db, '20261208999999');   // everything that was live before MGC-18
  return { db, owner };
}
async function golfer(db, email, name) { const u = await pg.newUser(db, email); await pg.rpc(db, u, 'create_my_profile', [name]); return u; }
const lpOf = async (db, u) => (await db.query(`select league_player_id from public.golfer_accounts where auth_user_id = $1`, [u.id])).rows[0].league_player_id;
const audit = async db => (await db.query(`select * from public.admin_audit_log order by id`)).rows;

test('the assistant migration is in supabase/migrations, sorts after the last live one, and keeps its undo notes', () => {
  const files = fs.readdirSync(path.join(__dirname, '../supabase/migrations')).filter(f => f.endsWith('.sql')).sort();
  assert.equal(files[files.length - 1], path.basename(PENDING));
  assert.match(fs.readFileSync(PENDING, 'utf8'), /UNDO/);
});

test('applies cleanly on top of production migrations; existing audit rows untouched', async () => {
  const { db, owner } = await setup();
  const a = await golfer(db, 'a@example.test', 'Fake Alpha');
  await pg.rpc(db, owner, 'admin_set_admin', [await lpOf(db, a), true]);       // old (pre-assistant) audit row
  const before = await audit(db);
  await db.exec(fs.readFileSync(PENDING, 'utf8'));
  const after = await audit(db);
  assert.equal(after.length, before.length);
  for (const k of ['id', 'action', 'subject_name', 'acted_by']) assert.deepEqual(after.map(r => r[k]), before.map(r => r[k]), k);
  assert.ok(after.every(r => r.verified === true));
});

test('log_admin_action: signed-in admin is verified, password admin unverified, non-admin refused', async () => {
  const { db, owner } = await setup();
  await db.exec(fs.readFileSync(PENDING, 'utf8'));
  const g = await golfer(db, 'g@example.test', 'Fake Golfer');
  await pg.rpc(db, owner, 'log_admin_action', ['hole_score_edit', 'Fake Golfer · hole 9', 'Team 1', '{"strokes":4}', '{"strokes":3}', null, null, null]);
  await pg.rpc(db, null, 'log_admin_action', ['announcement_post', 'Lunch', null, null, '{"title":"Lunch"}', 'Admin (password login)', null, null]);
  assert.match(await pg.rpcErr(db, g, 'log_admin_action', ['announcement_post', 'x', null, null, null, null, null, null]), /not_admin/);
  assert.match(await pg.rpcErr(db, owner, 'log_admin_action', ['admin_grant', 'x', null, null, null, null, null, null]), /bad_action/, 'cannot forge grant rows');
  const rows = (await audit(db)).filter(r => ['hole_score_edit', 'announcement_post'].includes(r.action));
  assert.equal(rows.length, 2);
  const [h, an] = rows;
  assert.equal(h.verified, true); assert.equal(h.acted_by, owner.id); assert.deepEqual(h.before_value, { strokes: 4 }); assert.deepEqual(h.after_value, { strokes: 3 });
  assert.equal(an.verified, false); assert.equal(an.acted_by, null); assert.equal(an.actor_label, 'Admin (password login)');
});

test('admin_recent_actions / admin_list_admins: admins only', async () => {
  const { db, owner } = await setup();
  await db.exec(fs.readFileSync(PENDING, 'utf8'));
  const g = await golfer(db, 'g@example.test', 'Fake Golfer');
  for (const fn of ['admin_recent_actions', 'admin_list_admins']) {
    assert.match(await pg.rpcErr(db, null, fn) || '', /permission denied/, fn + ' anon');
    assert.match(await pg.rpcErr(db, g, fn) || '', /not_admin/, fn + ' golfer');
  }
  const admins = await pg.run(db, owner, 'select * from public.admin_list_admins()');
  assert.equal(admins.length, 1); assert.equal(admins[0].is_owner, true);
  assert.equal(await pg.rpc(db, owner, 'is_league_owner'), true);
  assert.equal(await pg.rpc(db, g, 'is_league_owner'), false);
});

test('admin_set_admin becomes owner-only, with before/after audit', async () => {
  const { db, owner } = await setup();
  await db.exec(fs.readFileSync(PENDING, 'utf8'));
  const a = await golfer(db, 'a@example.test', 'Fake Alpha');
  const b = await golfer(db, 'b@example.test', 'Fake Bravo');
  assert.equal((await pg.rpc(db, owner, 'admin_set_admin', [await lpOf(db, a), true])).result, 'granted');
  assert.match(await pg.rpcErr(db, a, 'admin_set_admin', [await lpOf(db, b), true]), /not_owner/, 'co-admin cannot make admins');
  assert.match(await pg.rpcErr(db, b, 'admin_set_admin', [await lpOf(db, b), true]), /not_admin/);
  assert.equal((await pg.rpc(db, owner, 'admin_set_admin', [await lpOf(db, a), false])).result, 'revoked');
  const rows = (await audit(db)).filter(r => /admin_(grant|revoke)/.test(r.action));
  assert.deepEqual(rows.map(r => [r.action, r.before_value, r.after_value]), [['admin_grant', { is_admin: false }, { is_admin: true }], ['admin_revoke', { is_admin: true }, { is_admin: false }]]);
});
