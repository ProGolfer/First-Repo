'use strict';
// players.picked_at — set by the database when a golfer joins a team. Throwaway PGlite database, fake golfers only.
const test = require('node:test');
const assert = require('node:assert/strict');
const pg = require('./helpers/pg.cjs');

async function setup() {
  const db = await pg.newDb();
  await db.query(`insert into public.players (name, status) values ('Fake Old', 'approved')`);
  const before = (await db.query(`select * from public.players order by id`)).rows;
  await pg.applyMigrations(db);
  return { db, before };
}
const row = async (db, name) => (await db.query(`select * from public.players where name = $1`, [name])).rows[0];

test('picked_at: existing rows untouched (null, nothing else changed)', async () => {
  const { db, before } = await setup();
  const after = (await db.query(`select * from public.players order by id`)).rows;
  assert.equal(after.length, before.length);
  after.forEach((r, i) => { assert.equal(r.picked_at, null); const { picked_at, ...rest } = r; assert.deepEqual(rest, before[i]); });
});

test('picked_at: set when joining a team, kept on a move, cleared when removed; server writes still set it', async () => {
  const { db } = await setup();
  await pg.run(db, 'service', `insert into public.players (name, status) values ('Fake A', 'approved')`);
  await assert.rejects(pg.run(db, null, `insert into public.players (name, status) values ('Fake Anon', 'approved')`), /permission denied/);
  assert.equal((await row(db, 'Fake A')).picked_at, null);
  await pg.run(db, 'service', `update public.players set team = 2 where name = 'Fake A' and team is null`);   // captain Add, as the app does it
  const t1 = (await row(db, 'Fake A')).picked_at;
  assert.ok(t1 instanceof Date);
  await pg.run(db, 'service', `update public.players set team = 3, picked_at = '2001-01-01' where name = 'Fake A'`);   // admin move; client can't overwrite
  assert.equal((await row(db, 'Fake A')).picked_at.getTime(), t1.getTime());
  assert.equal((await row(db, 'Fake A')).team, 3);
  await pg.run(db, 'service', `update public.players set status = 'approved', name = 'Fake A' where name = 'Fake A'`);
  assert.equal((await row(db, 'Fake A')).picked_at.getTime(), t1.getTime());
  await pg.run(db, 'service', `update public.players set team = null where name = 'Fake A'`);                 // Remove
  assert.equal((await row(db, 'Fake A')).picked_at, null);
  await pg.run(db, 'service', `insert into public.players (name, status, team, is_captain) values ('Fake Walkup', 'approved', 1, true)`);
  assert.ok((await row(db, 'Fake Walkup')).picked_at instanceof Date);
  await pg.run(db, 'service', `delete from public.players where name = 'Fake Walkup'`);                       // nightly clear still works
  assert.equal(await row(db, 'Fake Walkup'), undefined);
});

test('picked_at: trigger function is not callable by app users', async () => {
  const { db } = await setup();
  for (const who of [null, await pg.newUser(db, 'x@example.test')]) {
    await assert.rejects(pg.run(db, who, `select public.players_set_picked_at()`), /permission denied|trigger functions can only be called/);
  }
});
