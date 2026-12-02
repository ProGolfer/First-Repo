'use strict';
// claim_autolink migration is NOT applied live and is skipped by the default test runner.
// These tests apply it on purpose to a throwaway database of fake golfers only.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const pg = require('./helpers/pg.cjs');

const FILE = path.join(__dirname, '../supabase/migrations/20261202120000_claim_autolink.sql');
async function setup() {
  const db = await pg.newDb();
  await pg.applyMigrations(db);                         // live shape, including admin-approval claims
  const owner = await pg.newUser(db, 'owner@example.test');
  await pg.rpc(db, owner, 'create_my_profile', ['Fake Owner']);
  await db.query(`update public.golfer_accounts set is_admin = true where auth_user_id = $1`, [owner.id]);
  await db.query(`insert into public.league_players (name, normalized_name) values ('Fake Legacy', public.norm_golfer_name('Fake Legacy'))`);
  return { db, owner };
}

test('claim autolink (unapplied live): after the file is applied, a signed-in golfer is linked immediately', async () => {
  const { db } = await setup();
  const u = await pg.newUser(db, 'a@example.test');
  // Before the file: still pending (live behavior).
  const pending = await pg.rpc(db, u, 'claim_legacy_profile', ['Fake Legacy']);
  assert.equal(pending.status, 'pending');
  assert.equal((await db.query(`select count(*)::int c from public.golfer_accounts where auth_user_id = $1`, [u.id])).rows[0].c, 0);

  await db.exec(fs.readFileSync(FILE, 'utf8'));
  const linked = await pg.rpc(db, u, 'claim_legacy_profile', ['Fake Legacy']);
  assert.equal(linked.linked, true);
  assert.equal(linked.name, 'Fake Legacy');
  assert.equal((await db.query(`select claim_method from public.golfer_accounts where auth_user_id = $1`, [u.id])).rows[0].claim_method, 'claimed');
  assert.equal((await db.query(`select status from public.profile_claim_requests where auth_user_id = $1`, [u.id])).rows[0].status, 'approved');
});

test('claim autolink (unapplied live): already-claimed names stay protected; anon still cannot claim', async () => {
  const { db, owner } = await setup();
  await db.exec(fs.readFileSync(FILE, 'utf8'));
  const a = await pg.newUser(db, 'a@example.test');
  await pg.rpc(db, a, 'claim_legacy_profile', ['Fake Legacy']);
  const b = await pg.newUser(db, 'b@example.test');
  assert.match(await pg.rpcErr(db, b, 'claim_legacy_profile', ['Fake Legacy']) || '', /already_claimed/);
  assert.match(await pg.rpcErr(db, null, 'claim_legacy_profile', ['Fake Legacy']) || '', /permission denied|not_signed_in/);
  // Owner (already linked) cannot grab another name
  assert.match(await pg.rpcErr(db, owner, 'claim_legacy_profile', ['Fake Legacy']) || '', /already_linked|already_claimed/);
});
