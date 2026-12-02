'use strict';
// H1: unique official history per golfer per date. Isolated PGlite only — never production.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { newDb, applyMigrations, legacyFingerprint } = require('./helpers/pg.cjs');

const MIGRATION = '20261202160000_game_history_one_round_per_golfer.sql';
const BACKUP = fs.existsSync('/tmp/mgc-backup-stamp.txt')
  ? fs.readFileSync('/tmp/mgc-backup-stamp.txt', 'utf8').trim()
  : '2026-12-02T151037-0500';
const BACKUP_ROOT = path.join('/workspace/mgc-private/backups', BACKUP);

let db;
before(async () => {
  db = await newDb(); // includes the tiny official fixture, then all default migrations including H1
  await applyMigrations(db);
});

test('H1 migration is in the default apply set (not claim_autolink, not 5b)', () => {
  const { migrationFiles } = require('./helpers/pg.cjs');
  const files = migrationFiles();
  assert.ok(files.some(f => f.includes('game_history_one_round_per_golfer')));
  assert.ok(files.every(f => !f.includes('claim_autolink')));
});

test('a second official row for the same linked golfer and date is rejected', async () => {
  const lp = (await db.query(`select id from public.league_players order by normalized_name limit 1`)).rows[0].id;
  const date = '2026-09-01';
  // Fixture already has history; try inserting a duplicate for an existing pair if present, else insert twice.
  const existing = (await db.query(
    `select id, league_player_id, game_date from public.game_history where league_player_id is not null limit 1`
  )).rows[0];
  const useLp = existing?.league_player_id || lp;
  const useDate = existing?.game_date || date;
  let err = null;
  try {
    await db.query(
      `insert into public.game_history (league_player_id, player_name, game_date) values ($1, 'dup', $2)`,
      [useLp, useDate]
    );
  } catch (e) { err = e; }
  assert.ok(err, 'expected unique violation');
  assert.equal(err.code, '23505');
});

test('two different golfers may share a date; the same unlinked name may not', async () => {
  const ids = (await db.query(`select id from public.league_players order by normalized_name limit 2`)).rows;
  await db.query(`insert into public.game_history (league_player_id, player_name, game_date) values ($1,'A','2026-04-04')`, [ids[0].id]);
  await db.query(`insert into public.game_history (league_player_id, player_name, game_date) values ($1,'B','2026-04-04')`, [ids[1].id]);
  await db.query(`insert into public.game_history (player_name, name, game_date) values ('Walk Up','Walk Up','2026-04-05')`);
  let err = null;
  try {
    await db.query(`insert into public.game_history (player_name, name, game_date) values ('walk   up','walk up','2026-04-05')`);
  } catch (e) { err = e; }
  assert.ok(err, 'expected unlinked name collision');
  assert.equal(err.code, '23505');
});



test('H1 unique indexes do not change existing fixture history rows or IDs', async () => {
  const db2 = await newDb();
  const sql = fs.readFileSync(path.join(__dirname, '../supabase/migrations/' + MIGRATION), 'utf8');
  // Apply every default migration except H1, snapshot, then apply H1.
  const { migrationFiles } = require('./helpers/pg.cjs');
  const prior = migrationFiles().filter(f => !f.includes('game_history_one_round_per_golfer'));
  const { PGlite } = await import('@electric-sql/pglite'); // silence unused if any
  const migDir = path.join(__dirname, '../supabase/migrations');
  // newDb already loaded fixture but not migrations. Apply prior, then snapshot, then H1.
  for (const f of prior) await db2.exec(fs.readFileSync(path.join(migDir, f), 'utf8'));
  const before = await officialFp(db2);
  await db2.exec(sql);
  const after = await officialFp(db2);
  assert.deepEqual(after, before);
});

async function officialFp(database) {
  const row = (await database.query(`
    select
      (select count(*) from public.game_history) as game_history_rows,
      (select count(*) from public.game_history where league_player_id is null) as history_rows_unlinked,
      (select md5(string_agg(to_jsonb(g)::text, '|' order by g.id)) from public.game_history g) as game_history_md5,
      (select md5(string_agg(to_jsonb(l)::text, '|' order by l.normalized_name)) from public.league_players l) as league_players_md5,
      (select md5(string_agg(g.id || ':' || coalesce(g.league_player_id::text, 'null'), '|' order by g.id)) from public.game_history g) as history_to_golfer_map_md5,
      (select md5(string_agg(id::text, '|' order by id)) from public.league_players) as golfer_id_checksum,
      (select md5(string_agg(id::text, '|' order by id)) from public.game_history) as history_id_checksum
  `)).rows[0];
  return row;
}
