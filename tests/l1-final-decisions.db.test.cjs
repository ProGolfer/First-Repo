'use strict';
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const pg = require('./helpers/pg.cjs');

const FAKE = 'Fake L1Final ';
const SAT_OPEN = '2026-11-28T13:00:00Z'; // 8:00 AM EST, registration open

async function setNow(db, iso) {
  await db.exec(`create or replace function public._mgc_now() returns timestamptz language sql stable as $$ select '${iso}'::timestamptz $$`);
}

function errHas(msg, code) {
  assert.ok(msg, `expected error containing ${code}, got success`);
  assert.match(String(msg), new RegExp(code));
}

async function makeAdmin(db) {
  const u = await pg.newUser(db, 'fake-l1final-admin@example.test');
  await pg.rpc(db, u, 'create_my_profile', [`${FAKE}Admin`]);
  await db.query(`update public.golfer_accounts set is_admin = true where auth_user_id = $1`, [u.id]);
  return u;
}

async function makeGolfer(db, name, email) {
  const u = await pg.newUser(db, email);
  await pg.rpc(db, u, 'create_my_profile', [name]);
  const row = (await db.query(`select league_player_id as id from public.golfer_accounts where auth_user_id = $1`, [u.id])).rows[0];
  return { ...u, leaguePlayerId: row.id, name };
}

describe('L1 final decisions (isolated PGlite)', () => {
  let db, admin, golfer;

  before(async () => {
    db = await pg.newDb();
    await pg.applyMigrations(db);
    admin = await makeAdmin(db);
    golfer = await makeGolfer(db, `${FAKE}Self`, 'fake-l1final-self@example.test');
    await setNow(db, SAT_OPEN);
  });

  it('signed-in self-registration is approved immediately; unsigned walk-ups stay pending until admin approval', async () => {
    const before = (await db.query(`select count(*)::int as n from public.league_players`)).rows[0].n;
    const registered = await pg.rpc(db, golfer, 'register_for_today');
    assert.equal(registered.result, 'registered');
    assert.equal(registered.status, 'approved');
    const row = (await db.query(`select status, league_player_id from public.players where auth_user_id = $1`, [golfer.id])).rows[0];
    assert.equal(row.status, 'approved');
    assert.equal(row.league_player_id, golfer.leaguePlayerId);
    assert.equal((await db.query(`select count(*)::int as n from public.league_players`)).rows[0].n, before);

    const walk = await pg.rpc(db, null, 'request_walkup', [`${FAKE}Walkup`]);
    assert.equal(walk.status, 'pending');
    const walkRow = (await db.query(`select status, league_player_id from public.players where id = $1`, [walk.id])).rows[0];
    assert.equal(walkRow.status, 'pending');
    assert.equal(walkRow.league_player_id, null);
    assert.equal((await db.query(`select count(*)::int as n from public.league_players`)).rows[0].n, before);

    errHas(await pg.rpcErr(db, golfer, 'admin_approve_player', [walk.id]), 'admin_required');
    const approved = await pg.rpc(db, admin, 'admin_approve_player', [walk.id]);
    assert.equal(approved.status, 'approved');
    const after = (await db.query(`select status, league_player_id from public.players where id = $1`, [walk.id])).rows[0];
    assert.equal(after.status, 'approved');
    assert.ok(after.league_player_id);
    assert.equal((await db.query(`select count(*)::int as n from public.league_players`)).rows[0].n, before + 1);
  });

  it('old-client direct table writes are denied for anon and for a signed-in non-admin golfer', async () => {
    const statements = [
      `insert into public.players (name, status) values ('Old Client', 'approved')`,
      `update public.settings set registration_closed = true where key = 'app'`,
      `update public.teams set captain_id = null`,
      `delete from public.players`,
      `insert into public.game_history (player_name, name, game_date, date, season) values ('Old', 'Old', '2026-09-01', '2026-09-01', '2026')`,
      `update public.game_history set player_name = 'x' where game_date = '2026-09-01'`,
      `delete from public.game_history where game_date = '2026-09-01'`,
      `truncate public.game_history`,
      `insert into public.league_players (name, normalized_name) values ('Imposter', 'imposter')`,
      `insert into public.live_team_scores (game_date, team_id, current_hole, score_data) values (current_date, 1, 1, '{}'::jsonb)`,
      `delete from public.notifications`,
      `insert into public.special_awards (title) values ('Nope')`
    ];
    const beforeFp = (await db.query(`select md5(coalesce(string_agg(id::text, '|' order by id), '')) as h from public.game_history`)).rows[0].h;
    for (const who of [null, golfer]) {
      for (const sql of statements) {
        let msg;
        try { await pg.run(db, who, sql); } catch (e) { msg = e.message; }
        errHas(msg, 'permission denied|42501');
      }
    }
    const afterFp = (await db.query(`select md5(coalesce(string_agg(id::text, '|' order by id), '')) as h from public.game_history`)).rows[0].h;
    assert.equal(afterFp, beforeFp);
  });

  it('scheduler fires once at 12:05 ET across the Nov 2026, Mar 2027, and Nov 2027 DST changes, and never wipes an unfinished round', async () => {
    const slots = [
      // Fall back 2026 (Sun Nov 1 2:00 AM EDT -> 1:00 AM EST). 12:05 AM is still EDT = 04:05 UTC.
      { at: '2026-11-01T04:05:00Z', expect: 'reset', label: 'Nov 1 2026 12:05 AM EDT' },
      { at: '2026-11-01T05:05:00Z', expect: 'not_in_window', label: 'Nov 1 2026 1:05 AM EDT (wrong UTC slot)' },
      { at: '2026-11-02T04:05:00Z', expect: 'not_in_window', label: 'Nov 1 2026 11:05 PM EDT (early UTC slot for Nov 2)' },
      { at: '2026-11-02T05:05:00Z', expect: 'reset', label: 'Nov 2 2026 12:05 AM EST' },
      // Spring forward 2027 (Sun Mar 14 2:00 AM EST -> 3:00 AM EDT). 12:05 AM is still EST = 05:05 UTC.
      { at: '2027-03-14T04:05:00Z', expect: 'not_in_window', label: 'Mar 13 2027 11:05 PM EST' },
      { at: '2027-03-14T05:05:00Z', expect: 'reset', label: 'Mar 14 2027 12:05 AM EST' },
      { at: '2027-03-15T04:05:00Z', expect: 'reset', label: 'Mar 15 2027 12:05 AM EDT' },
      { at: '2027-03-15T05:05:00Z', expect: 'not_in_window', label: 'Mar 15 2027 1:05 AM EDT (wrong UTC slot)' },
      // Fall back 2027 (Sun Nov 7).
      { at: '2027-11-07T04:05:00Z', expect: 'reset', label: 'Nov 7 2027 12:05 AM EDT' },
      { at: '2027-11-07T05:05:00Z', expect: 'not_in_window', label: 'Nov 7 2027 1:05 AM EDT' },
      { at: '2027-11-08T05:05:00Z', expect: 'reset', label: 'Nov 8 2027 12:05 AM EST' }
    ];

    for (const slot of slots) {
      await db.query(`delete from public.daily_reset_log`);
      // These slots prove the clock gate, so start each one with a clean daily state.
      await db.query(`delete from public.live_team_scores`);
      await db.query(`update public.teams set captain_id = null`);
      await db.query(`delete from public.players`);
      const result = await pg.rpc(db, 'service', 'mgc_scheduled_midnight_reset_at', [slot.at]);
      const reason = result.reason || (result.skipped ? 'not_in_window' : 'reset');
      if (slot.expect === 'not_in_window') {
        assert.equal(reason, 'not_in_window', slot.label);
        assert.equal(result.skipped, true, slot.label);
      } else {
        assert.ok(reason === 'reset' || result.skipped === false, `${slot.label} got ${JSON.stringify(result)}`);
        const logged = (await db.query(`select skipped from public.daily_reset_log where golf_date = $1`, [result.golf_date])).rows[0];
        assert.ok(logged, slot.label);
        assert.equal(logged.skipped, false, slot.label);
        const again = await pg.rpc(db, 'service', 'mgc_scheduled_midnight_reset_at', [slot.at]);
        assert.equal(again.reason, 'already_reset', `${slot.label} second fire`);
        assert.equal(again.skipped, true, `${slot.label} second fire`);
      }
    }

    // Unfinished Saturday: live scores exist for yesterday, no official history, 12:05 AM next day.
    await db.query(`delete from public.daily_reset_log`);
    // Monday 2026-11-02 00:05 EST. Previous golf date is Nov 1.
    await db.query(`insert into public.live_team_scores (game_date, team_id, current_hole, score_data)
                    values ('2026-11-01', 1, 7, '{"currentHole":7}'::jsonb)
                    on conflict (game_date, team_id) do update set current_hole = 7`);
    const skipped = await pg.rpc(db, 'service', 'mgc_scheduled_midnight_reset_at', ['2026-11-02T05:05:00Z']);
    assert.equal(skipped.skipped, true);
    assert.match(String(skipped.reason || ''), /in_progress/);
    const still = (await db.query(`select current_hole from public.live_team_scores where game_date = '2026-11-01' and team_id = 1`)).rows[0];
    assert.equal(still.current_hole, 7);
    errHas(await pg.rpcErr(db, golfer, 'mgc_scheduled_midnight_reset', []), 'permission denied|42501');
    errHas(await pg.rpcErr(db, null, 'mgc_scheduled_midnight_reset', []), 'permission denied|42501');
  });

  it('history edits and deletes write an audit trail that only an admin can read', async () => {
    const fake = (await db.query(`
      insert into public.game_history (player_name, name, game_date, date, season, total_points, money_won, finalized_by)
      values ('${FAKE}History', '${FAKE}History', '2026-12-05', '2026-12-05', '2026', 10, 0, 'test')
      returning id, total_points
    `)).rows[0];
    const updated = await pg.rpc(db, admin, 'admin_update_history_row', [fake.id, JSON.stringify({ total_points: 12 })]);
    assert.equal(Number(updated.total_points), 12);
    const log = await pg.rpc(db, admin, 'admin_list_history_audit', [50]);
    const edit = (Array.isArray(log) ? log : []).find(r => r.history_id === fake.id && r.action === 'update');
    assert.ok(edit, 'expected an update audit row');
    assert.equal(Number(edit.before_row.total_points), 10);
    assert.equal(Number(edit.after_row.total_points), 12);
    assert.equal(edit.actor_user_id, admin.id);
    assert.ok(edit.acted_at);
    errHas(await pg.rpcErr(db, golfer, 'admin_list_history_audit', [10]), 'admin_required');
    errHas(await pg.rpcErr(db, null, 'admin_list_history_audit', [10]), 'permission denied|not_signed_in|42501|admin_required');
    let selectMsg;
    try { await pg.run(db, golfer, 'select * from public.game_history_audit'); } catch (e) { selectMsg = e.message; }
    errHas(selectMsg, 'permission denied|42501');
    let anonMsg;
    try { await pg.run(db, null, 'select * from public.game_history_audit'); } catch (e) { anonMsg = e.message; }
    errHas(anonMsg, 'permission denied|42501');
    await pg.rpc(db, admin, 'admin_delete_history_row', [fake.id]);
    const afterDelete = await pg.rpc(db, admin, 'admin_list_history_audit', [50]);
    const del = afterDelete.find(r => r.history_id === fake.id && r.action === 'delete');
    assert.ok(del);
    assert.equal(Number(del.before_row.total_points), 12);
    assert.equal(del.after_row, null);
  });

  it('a second finalize of the same golfer and date does not overwrite the official row', async () => {
    const lp = (await db.query(`select id, name from public.league_players where name = $1`, [`${FAKE}Self`])).rows[0];
    const first = await pg.rpc(db, admin, 'admin_finalize_round', ['2026-12-12', JSON.stringify([{
      league_player_id: lp.id, player_name: lp.name, name: lp.name, total_points: 30, money_won: 5
    }]), 'Admin']);
    assert.equal(first.added, 1);
    const second = await pg.rpc(db, admin, 'admin_finalize_round', ['2026-12-12', JSON.stringify([{
      league_player_id: lp.id, player_name: lp.name, name: lp.name, total_points: 99, money_won: 99
    }]), 'Admin']);
    assert.equal(second.added, 0);
    assert.equal(second.updated, 0);
    assert.equal(second.unchanged, 1);
    const row = (await db.query(`select total_points, money_won from public.game_history where league_player_id = $1 and game_date = '2026-12-12'`, [lp.id])).rows[0];
    assert.equal(Number(row.total_points), 30);
    assert.equal(Number(row.money_won), 5);
    await db.query(`delete from public.game_history where league_player_id = $1 and game_date = '2026-12-12'`, [lp.id]);
  });
});
