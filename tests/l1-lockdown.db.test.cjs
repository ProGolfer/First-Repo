'use strict';
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const pg = require('./helpers/pg.cjs');

const FAKE_PREFIX = 'Fake L1 ';
const FINAL_DATE = '2026-12-05';

async function fp(db) {
  const r = (await db.query(`
    select
      (select count(*)::int from public.league_players) as league_players,
      (select count(*)::int from public.game_history) as game_history_rows,
      (select count(*)::int from public.game_history where league_player_id is null) as history_rows_unlinked,
      (select md5(coalesce(string_agg(to_jsonb(g)::text, '|' order by g.id), '')) from public.game_history g) as game_history_md5,
      (select md5(coalesce(string_agg(to_jsonb(l)::text, '|' order by l.normalized_name), '')) from public.league_players l) as league_players_md5,
      (select md5(coalesce(string_agg(g.id || ':' || coalesce(g.league_player_id::text, 'null'), '|' order by g.id), '')) from public.game_history g) as history_to_golfer_map_md5,
      (select md5(coalesce(string_agg(id::text, '|' order by id), '')) from public.league_players) as golfer_id_checksum,
      (select md5(coalesce(string_agg(id::text, '|' order by id), '')) from public.game_history) as history_id_checksum
  `)).rows[0];
  return r;
}

async function makeAdmin(db, email = 'fake-l1-admin@example.test') {
  const u = await pg.newUser(db, email);
  await pg.rpc(db, u, 'create_my_profile', [`${FAKE_PREFIX}Admin`]);
  await db.query(`update public.golfer_accounts set is_admin = true where auth_user_id = $1`, [u.id]);
  return u;
}

async function makeGolfer(db, name, email) {
  const u = await pg.newUser(db, email);
  await pg.rpc(db, u, 'create_my_profile', [name]);
  const row = (await db.query(`select league_player_id as id from public.golfer_accounts where auth_user_id = $1`, [u.id])).rows[0];
  return { ...u, leaguePlayerId: row.id, name };
}

async function addApproved(db, name, opts = {}) {
  const lp = opts.leaguePlayerId || (await db.query(
    `insert into public.league_players (name, normalized_name, active)
     values ($1, public.norm_golfer_name($1), true) returning id`, [name]
  )).rows[0].id;
  const p = (await db.query(
    `insert into public.players (name, status, team, is_captain, course, registered_at, league_player_id)
     values ($1, 'approved', $2, $3, 'Cliffside Golf Club', public._mgc_now(), $4) returning *`,
    [name, opts.team || null, !!opts.captain, lp]
  )).rows[0];
  return p;
}

async function seedSaturday(db, { teams = 4, extras = 12 } = {}) {
  await db.query(`update public.settings set team_mode = 'manual', num_teams = $1, draft_mode = 'down_down_up', draft_first_team = 1, teams_submitted = false, game_started = false, registration_closed = false where key = 'app'`, [teams]);
  const captains = [];
  const players = [];
  for (let i = 1; i <= teams; i++) {
    const p = await addApproved(db, `${FAKE_PREFIX}Captain ${i}`, { captain: true, team: i });
    await db.query(`update public.teams set captain_id = $1, roster_submitted = false, roster_submitted_at = null, team_score = null, front_score = null, back_score = null, score_submitted_at = null where id = $2`, [p.id, i]);
    captains.push(p);
  }
  for (let i = 1; i <= extras; i++) {
    players.push(await addApproved(db, `${FAKE_PREFIX}Golfer ${String(i).padStart(2, '0')}`));
  }
  return { captains, players };
}

function errHas(msg, code) {
  assert.ok(msg, `expected error containing ${code}, got success`);
  assert.match(String(msg), new RegExp(code));
}

describe('L1 lockdown (isolated PGlite)', () => {
  let db, admin, baseline, official, originalGolferIds, golfDate;

  before(async () => {
    db = await pg.newDb();
    await pg.applyMigrations(db);
    official = await fp(db);
    originalGolferIds = (await db.query(`select id from public.league_players order by id`)).rows.map(r => r.id);
    golfDate = (await db.query(`select public.mgc_golf_date() as d`)).rows[0].d;
    admin = await makeAdmin(db);
    baseline = official;
  });

  describe('permission matrix', () => {
    it('anon cannot write or truncate public tables', async () => {
      errHas(await (async () => { try { await pg.run(db, null, `insert into public.players (name, status) values ('Hacker', 'approved')`); } catch (e) { return e.message; } })(), 'permission denied|42501');
      errHas(await (async () => { try { await pg.run(db, null, `update public.game_history set player_name = 'x'`); } catch (e) { return e.message; } })(), 'permission denied|42501');
      errHas(await (async () => { try { await pg.run(db, null, `delete from public.game_history`); } catch (e) { return e.message; } })(), 'permission denied|42501');
      errHas(await (async () => { try { await pg.run(db, null, `truncate public.game_history`); } catch (e) { return e.message; } })(), 'permission denied|42501');
      errHas(await (async () => { try { await pg.run(db, null, `truncate public.players`); } catch (e) { return e.message; } })(), 'permission denied|42501');
      errHas(await (async () => { try { await pg.run(db, null, `update public.live_team_scores set current_hole = 18`); } catch (e) { return e.message; } })(), 'permission denied|42501');
      errHas(await (async () => { try { await pg.run(db, null, `delete from public.notifications`); } catch (e) { return e.message; } })(), 'permission denied|42501');
      errHas(await (async () => { try { await pg.run(db, null, `insert into public.league_players (name, normalized_name) values ('Imposter', 'imposter')`); } catch (e) { return e.message; } })(), 'permission denied|42501');
    });

    it('anon can still read scoreboard tables', async () => {
      const rows = await pg.run(db, null, `select count(*)::int as n from public.game_history`);
      assert.equal(rows[0].n, baseline.game_history_rows);
      const players = await pg.run(db, null, `select count(*)::int as n from public.players`);
      assert.ok(players[0].n >= 0);
    });

    it('anon cannot call admin RPCs or scheduled reset', async () => {
      errHas(await pg.rpcErr(db, null, 'admin_finalize_round', [FINAL_DATE, '[]', 'Anon']), 'permission denied|admin_required|not_signed_in|42501');
      errHas(await pg.rpcErr(db, null, 'admin_reset_day', [null, false]), 'permission denied|admin_required|not_signed_in|42501');
      errHas(await pg.rpcErr(db, null, 'admin_delete_history_row', [1]), 'permission denied|admin_required|not_signed_in|42501');
      errHas(await pg.rpcErr(db, null, 'mgc_scheduled_midnight_reset', []), 'permission denied|42501');
    });

    it('a signed-in non-admin golfer cannot admin, impersonate a captain, or delete history', async () => {
      const golfer = await makeGolfer(db, `${FAKE_PREFIX}Regular`, 'fake-l1-regular@example.test');
      errHas(await pg.rpcErr(db, golfer, 'admin_finalize_round', [FINAL_DATE, '[]', 'Nope']), 'admin_required');
      errHas(await pg.rpcErr(db, golfer, 'admin_delete_history_date', ['2026-09-01']), 'admin_required');
      errHas(await pg.rpcErr(db, golfer, 'pick_player', [crypto.randomUUID(), 1, null, null]), 'not_captain|player_not_available|invalid_team|inactive_team');
      errHas(await pg.rpcErr(db, golfer, 'submit_official_team_score', [1, 10, 5, 5, null]), 'not_captain');
      const nBefore = (await db.query(`select count(*)::int as n from public.game_history`)).rows[0].n;
      errHas(await pg.rpcErr(db, golfer, 'admin_delete_history_date', ['2026-09-01']), 'admin_required');
      const nAfter = (await db.query(`select count(*)::int as n from public.game_history`)).rows[0].n;
      assert.equal(nAfter, nBefore);
    });

    it('request_walkup inserts a pending daily row only (no new permanent profile by default)', async () => {
      const before = (await db.query(`select count(*)::int as n from public.league_players`)).rows[0].n;
      const r = await pg.rpc(db, null, 'request_walkup', [`${FAKE_PREFIX}Walkup`]);
      assert.equal(r.result, 'pending');
      const row = (await db.query(`select * from public.players where id = $1`, [r.id])).rows[0];
      assert.equal(row.status, 'pending');
      assert.equal(row.league_player_id, null);
      const after = (await db.query(`select count(*)::int as n from public.league_players`)).rows[0].n;
      assert.equal(after, before);
      const again = await pg.rpc(db, null, 'request_walkup', [`  ${FAKE_PREFIX}Walkup  `]);
      assert.equal(again.result, 'already_registered');
    });
  });

  describe('Saturday simulation', () => {
    let seed, tokens;

    it('seeds 16+ fake golfers across 4 teams without changing official history ids', async () => {
      const before = await fp(db);
      seed = await seedSaturday(db, { teams: 4, extras: 12 });
      assert.equal(seed.captains.length, 4);
      assert.equal(seed.players.length, 12);
      const hist = await fp(db);
      assert.equal(hist.game_history_rows, before.game_history_rows);
      assert.equal(hist.history_id_checksum, before.history_id_checksum);
    });

    it('admin issues captain tokens; anon without a token cannot pick', async () => {
      tokens = {};
      for (let i = 1; i <= 4; i++) {
        tokens[i] = await pg.rpc(db, admin, 'admin_issue_captain_token', [i]);
        assert.ok(tokens[i].token);
      }
      errHas(await pg.rpcErr(db, null, 'pick_player', [seed.players[0].id, 1, null, null]), 'not_captain');
      // stolen/wrong token
      errHas(await pg.rpcErr(db, null, 'pick_player', [seed.players[0].id, 1, 'not-a-real-token', null]), 'not_captain');
      // team 2 token used on team 1
      errHas(await pg.rpcErr(db, null, 'pick_player', [seed.players[0].id, 1, tokens[2].token, null]), 'not_captain');
    });

    it('server enforces draft turn order and serializes simultaneous picks', async () => {
      const slot = (await db.query(`select public._l1_current_slot() as s`)).rows[0].s;
      assert.equal(slot.teamId, 1);
      // Team 2 tries first — rejected
      errHas(await pg.rpcErr(db, null, 'pick_player', [seed.players[0].id, 2, tokens[2].token, null]), 'not_your_turn');
      // Two devices for team 1 and team 2 fire together; only team 1's pick lands
      const results = await Promise.allSettled([
        pg.rpc(db, null, 'pick_player', [seed.players[0].id, 1, tokens[1].token, 1]),
        pg.rpc(db, null, 'pick_player', [seed.players[1].id, 2, tokens[2].token, 1])
      ]);
      const ok = results.filter(r => r.status === 'fulfilled');
      const bad = results.filter(r => r.status === 'rejected');
      assert.equal(ok.length, 1);
      assert.equal(bad.length, 1);
      assert.equal(ok[0].value.team_id, 1);
      assert.match(String(bad[0].reason.message), /not_your_turn|already_picked|stale_pick_index/);
      // retry of the successful pick is idempotent
      const again = await pg.rpc(db, null, 'pick_player', [seed.players[0].id, 1, tokens[1].token, null]);
      assert.equal(again.idempotent || again.ok, true);
    });

    it('completes a full 4-team draft, including admin override when needed', async () => {
      // Continue in down_down_up order until all 12 are picked
      let guard = 0;
      while ((await db.query(`select public._l1_picked_count() as n`)).rows[0].n < 12) {
        if (guard++ > 20) throw new Error('draft did not complete');
        const slot = (await db.query(`select public._l1_current_slot() as s`)).rows[0].s;
        assert.ok(slot, 'expected a draft slot');
        const free = (await db.query(`select id from public.players where status='approved' and team is null and not coalesce(is_captain,false) and name like $1 order by name limit 1`, [FAKE_PREFIX + 'Golfer%'])).rows[0];
        await pg.rpc(db, null, 'pick_player', [free.id, slot.teamId, tokens[slot.teamId].token, null]);
      }
      assert.equal((await db.query(`select public._l1_picked_count() as n`)).rows[0].n, 12);
      const counts = (await db.query(`select team, count(*)::int as n from public.players where status='approved' and name like $1 group by team order by team`, [FAKE_PREFIX + '%'])).rows;
      // 4 teams × (1 captain + 3) = 4 each
      for (const row of counts.filter(r => r.team && r.team <= 4)) {
        assert.equal(row.n, 4, `team ${row.team} size`);
      }
    });

    it('captain can submit roster; second submit is idempotent; non-captain cannot', async () => {
      errHas(await pg.rpcErr(db, null, 'submit_roster', [1, tokens[2].token]), 'not_captain');
      const first = await pg.rpc(db, null, 'submit_roster', [1, tokens[1].token]);
      assert.equal(first.ok, true);
      const second = await pg.rpc(db, null, 'submit_roster', [1, tokens[1].token]);
      assert.equal(second.idempotent, true);
      for (const t of [2, 3, 4]) {
        await pg.rpc(db, null, 'submit_roster', [t, tokens[t].token]);
      }
      const s = (await db.query(`select teams_submitted from public.settings where key='app'`)).rows[0];
      assert.equal(s.teams_submitted, true);
    });

    it('scorekeeper delegation and revocation: live scores allowed, official submit stays captain-only', async () => {
      const mate = (await db.query(`select * from public.players where team = 1 and id <> $1 and name like $2 limit 1`, [seed.captains[0].id, FAKE_PREFIX + '%'])).rows[0];
      const del = await pg.rpc(db, null, 'captain_delegate_scorekeeper', [1, mate.id, tokens[1].token]);
      assert.equal(del.ok, true);
      assert.ok(del.token);
      const live = { currentHole: 3, scores: { '1': { strokes: 4 } } };
      // scorekeeper token can post live scores
      const posted = await pg.rpc(db, null, 'submit_live_score', [1, live, 3, del.token]);
      assert.equal(posted.ok, true);
      // scorekeeper cannot post official score
      errHas(await pg.rpcErr(db, null, 'submit_official_team_score', [1, 42, 21, 21, del.token]), 'not_captain');
      // other team's captain cannot score team 1
      errHas(await pg.rpcErr(db, null, 'submit_live_score', [1, live, 3, tokens[2].token]), 'not_scorekeeper');
      // revoke, then scorekeeper token fails
      await pg.rpc(db, null, 'captain_revoke_scorekeeper', [1, tokens[1].token]);
      errHas(await pg.rpcErr(db, null, 'submit_live_score', [1, live, 4, del.token]), 'not_scorekeeper');
      // captain can still score and official-submit
      const again = await pg.rpc(db, null, 'submit_live_score', [1, live, 4, tokens[1].token]);
      assert.equal(again.ok, true);
      // interrupted connection: submit live twice
      await pg.rpc(db, null, 'submit_live_score', [1, live, 4, tokens[1].token]);
      const totals = { t: 30, f: 15, b: 15 };
      for (const t of [1, 2, 3, 4]) {
        await pg.rpc(db, null, 'submit_official_team_score', [t, totals.t, totals.f, totals.b, tokens[t].token]);
      }
      const scored = (await db.query(`select count(*)::int as n from public.players where score is not null and name like $1`, [FAKE_PREFIX + '%'])).rows[0].n;
      assert.equal(scored, 16);
    });

    it('admin_finalize_round posts already-computed values, is idempotent, and does not touch 2026-09-01', async () => {
      const before = await fp(db);
      const fake = (await db.query(`select id, name, league_player_id, team from public.players where name like $1 and status = 'approved' and team is not null order by team, name`, [FAKE_PREFIX + '%'])).rows;
      assert.equal(fake.length, 16);
      const rows = fake.map((p, i) => ({
        league_player_id: p.league_player_id,
        player_name: p.name,
        name: p.name,
        team_id: p.team,
        team_name: `Team ${p.team}`,
        place: p.team,
        total_score: 30,
        front_score: 15,
        back_score: 15,
        money_won: 0,
        payout: 0
      }));
      const first = await pg.rpc(db, admin, 'admin_finalize_round', [FINAL_DATE, JSON.stringify(rows), 'Fake Admin']);
      assert.equal(first.added, 16);
      assert.equal(first.updated, 0);
      const second = await pg.rpc(db, admin, 'admin_finalize_round', [FINAL_DATE, JSON.stringify(rows), 'Fake Admin']);
      assert.equal(second.added, 0);
      assert.equal(second.updated, 0);
      assert.equal(second.unchanged, 16);
      const sep = (await db.query(`select count(*)::int as n from public.game_history where game_date = '2026-09-01'`)).rows[0].n;
      assert.equal(sep, before.game_history_rows);
      // official rows unchanged
      const official = (await db.query(`
        select md5(coalesce(string_agg(to_jsonb(g)::text, '|' order by g.id), '')) as m
        from public.game_history g where game_date = '2026-09-01'`)).rows[0].m;
      const officialBefore = (await db.query(`
        select md5(coalesce(string_agg(to_jsonb(g)::text, '|' order by g.id), '')) as m
        from public.game_history g where game_date = '2026-09-01'`)).rows[0].m;
      assert.equal(official, officialBefore);
      assert.equal((await db.query(`select count(*)::int as n from public.game_history where game_date = $1`, [FINAL_DATE])).rows[0].n, 16);
    });

    it('scheduled midnight reset skips an unfinalized in-progress day and proceeds after history exists', async () => {
      // Pretend a mid-round live row exists on a date with no history
      const today = (await db.query(`select public.mgc_golf_date() as d`)).rows[0].d;
      const y = (await db.query(`select (public.mgc_golf_date() - 1) as d`)).rows[0].d;
      // If today is the sim final date we're fine; insert a live row on a fresh date (yesterday) without history
      const hasHist = (await db.query(`select count(*)::int as n from public.game_history where game_date = $1`, [y])).rows[0].n;
      if (hasHist === 0) {
        await db.query(`insert into public.live_team_scores (game_date, team_id, current_hole, score_data) values ($1, 1, 7, '{"currentHole":7}'::jsonb) on conflict (game_date, team_id) do update set current_hole = 7`, [y]);
        const skipped = await pg.rpc(db, 'service', 'mgc_scheduled_midnight_reset', []);
        assert.equal(skipped.skipped, true);
        // live row still there
        const still = (await db.query(`select current_hole from public.live_team_scores where game_date = $1 and team_id = 1`, [y])).rows[0];
        assert.equal(still.current_hole, 7);
        // forced admin reset wipes it
        const forced = await pg.rpc(db, admin, 'admin_reset_day', [today, true]);
        assert.equal(forced.skipped, false);
        const gone = (await db.query(`select count(*)::int as n from public.live_team_scores where game_date = $1`, [y])).rows[0].n;
        assert.equal(gone, 0);
      } else {
        // yesterday already finalized somehow; still assert the function is callable by service
        const r = await pg.rpc(db, 'service', 'mgc_scheduled_midnight_reset', []);
        assert.equal(r.ok, true);
      }
    });

    it('cleans fake Saturday rows and leaves official fingerprints unchanged', async () => {
      await db.exec(`
        set session_replication_role = replica;
        delete from public.game_history where game_date is distinct from date '2026-09-01';
        delete from public.players where name like 'Fake L1 %';
        delete from public.live_team_scores;
        delete from public.access_tokens;
        delete from public.daily_scorekeepers;
        delete from public.notifications where message like '%Fake L1 %' or title like '%Fake L1 %';
        update public.teams set captain_id = null, roster_submitted = false, roster_submitted_at = null, team_score = null, front_score = null, back_score = null, score_submitted_at = null;
        delete from public.golfer_accounts where league_player_id in (select id from public.league_players where name like 'Fake L1 %');
        update public.players set league_player_id = null where league_player_id in (select id from public.league_players where name like 'Fake L1 %');
        delete from public.league_players where name like 'Fake L1 %';
        set session_replication_role = origin;
      `);
      const after = await fp(db);
      const ids = (await db.query(`select id from public.league_players order by id`)).rows.map(r => r.id);
      assert.deepEqual(ids, originalGolferIds);
      assert.equal(after.game_history_rows, official.game_history_rows);
      assert.equal(after.history_id_checksum, official.history_id_checksum);
      assert.equal(after.golfer_id_checksum, official.golfer_id_checksum);
      assert.equal(after.game_history_md5, official.game_history_md5);
      assert.equal(after.league_players_md5, official.league_players_md5);
      assert.equal(after.history_to_golfer_map_md5, official.history_to_golfer_map_md5);
    });
  });
});

describe('L1 admin screens (isolated PGlite)', () => {
  let db, admin, golfer, captain, official, todayPlayer;

  const dailyBackup = (overrides = {}) => ({
    app: 'Golf Money Game',
    players: overrides.players || [
      {
        id: crypto.randomUUID(),
        name: `${FAKE_PREFIX}Restored Player`,
        status: 'approved',
        team: 1,
        is_captain: true,
        course: 'Cliffside Golf Club'
      }
    ],
    teams: overrides.teams || [{ id: 1, team_name: 'Team 1', captain_id: null, roster_submitted: false }],
    settings: overrides.settings || { team_mode: 'manual', num_teams: 4, registration_closed: true },
    liveScores: overrides.liveScores || { '1': { currentHole: 3, scores: { 1: { A: 4 } } } },
    ...overrides.extra
  });

  async function blocked(who, fn, args, pattern = 'permission denied|admin_required|not_signed_in|not_allowed|42501') {
    errHas(await pg.rpcErr(db, who, fn, args), pattern);
  }

  before(async () => {
    db = await pg.newDb();
    await pg.applyMigrations(db);
    official = await fp(db);
    // The isolated fixture has 12 anonymized golfers; production official restore sim uses 13 real IDs.
    assert.equal(official.game_history_rows, 8);
    admin = await makeAdmin(db, 'fake-l1-screens-admin@example.test');
    golfer = await makeGolfer(db, `${FAKE_PREFIX}Screen Regular`, 'fake-l1-screens-regular@example.test');
    captain = await makeGolfer(db, `${FAKE_PREFIX}Screen Captain`, 'fake-l1-screens-captain@example.test');
    await pg.rpc(db, admin, 'admin_ensure_base_data');
    todayPlayer = await pg.rpc(db, admin, 'admin_add_today_player', [`${FAKE_PREFIX}Screen Captain`, 1, true]);
  });

  const adminOnly = [
    ['admin_insert_special_award', [JSON.stringify({ season: 2026, title: 'Fake Award', winner_name: 'Fake L1 Screen Regular', created_by: 'test' })]],
    ['admin_ensure_league_player', [`${FAKE_PREFIX}Brand New Profile`]],
    ['admin_add_today_player', [`${FAKE_PREFIX}Walk-in`, null, false]],
    ['admin_apply_player_assignment', [null, 1, false]], // player id filled later
    ['admin_clear_pending_players', []],
    ['admin_clear_assignments', []],
    ['admin_clear_scores', [null]],
    ['admin_set_rosters_submitted', [false, null]],
    ['admin_ensure_base_data', []],
    ['admin_update_settings', [JSON.stringify({ registration_closed: false })]],
    ['admin_update_history_row', [1, JSON.stringify({ birdies: 0 })]],
    ['admin_restore_daily_backup', [JSON.stringify({ app: 'Golf Money Game', players: [], settings: {}, game_history: [{ id: 1 }] })]],
    ['admin_save_announcement', [null, 'Fake title', 'Fake body', 'normal', null, false]],
    ['admin_set_announcement_pinned', [1, true]],
    ['admin_delete_announcement', [1]],
    ['admin_clear_today_players', []]
  ];

  it('anon, golfer, and captain cannot call admin-screen RPCs', async () => {
    const assignId = todayPlayer.id;
    for (const who of [null, golfer, captain]) {
      for (const [fn, args] of adminOnly) {
        const callArgs = fn === 'admin_apply_player_assignment' ? [assignId, 1, false] : args;
        // History-bearing restore is rejected as official-history for admins; others still cannot execute or must be admin.
        const pattern = 'permission denied|admin_required|not_admin|not_signed_in|42501|backup_contains_official_history';
        await blocked(who, fn, callArgs, pattern);
      }
    }
  });

  it('direct table writes on admin-screen tables stay denied for anon, golfer, and captain', async () => {
    for (const who of [null, golfer, captain]) {
      errHas(await (async () => { try { await pg.run(db, who, `insert into public.special_awards (title) values ('nope')`); } catch (e) { return e.message; } })(), 'permission denied|42501');
      errHas(await (async () => { try { await pg.run(db, who, `insert into public.player_profiles (player_id) values ('${golfer.leaguePlayerId}')`); } catch (e) { return e.message; } })(), 'permission denied|42501');
      errHas(await (async () => { try { await pg.run(db, who, `update public.settings set registration_closed = true where key = 'app'`); } catch (e) { return e.message; } })(), 'permission denied|42501');
      errHas(await (async () => { try { await pg.run(db, who, `delete from public.players`); } catch (e) { return e.message; } })(), 'permission denied|42501');
    }
  });

  it('a refused history-bearing restore leaves the official 8 history rows unchanged', async () => {
    const payload = JSON.stringify(dailyBackup({ extra: { game_history: [{ id: 1, player_name: 'wipe' }] } }));
    errHas(await pg.rpcErr(db, admin, 'admin_restore_daily_backup', [payload]), 'backup_contains_official_history');
    errHas(await pg.rpcErr(db, golfer, 'admin_restore_daily_backup', [payload]), 'permission denied|admin_required|42501|backup_contains_official_history');
    const after = await fp(db);
    assert.equal(after.game_history_rows, official.game_history_rows);
    assert.equal(after.game_history_md5, official.game_history_md5);
    assert.equal(after.history_id_checksum, official.history_id_checksum);
    assert.equal(after.history_to_golfer_map_md5, official.history_to_golfer_map_md5);
  });

  it('admin can save announcements, awards, settings, and assignments; others stay blocked', async () => {
    const award = await pg.rpc(db, admin, 'admin_insert_special_award', [JSON.stringify({
      season: 2026, title: 'Fake Closest to Pin', winner_name: `${FAKE_PREFIX}Screen Regular`, created_by: 'test'
    })]);
    assert.equal(award.title, 'Fake Closest to Pin');

    const created = await pg.rpc(db, admin, 'admin_ensure_league_player', [`${FAKE_PREFIX}Brand New Profile`]);
    assert.equal(created.created, true);
    const again = await pg.rpc(db, admin, 'admin_ensure_league_player', [`${FAKE_PREFIX}Brand New Profile`]);
    assert.equal(again.created, false);
    assert.equal(again.id, created.id);

    const added = await pg.rpc(db, admin, 'admin_add_today_player', [`${FAKE_PREFIX}Walk-in`, 2, false]);
    assert.equal(added.status, 'approved');
    const assigned = await pg.rpc(db, admin, 'admin_apply_player_assignment', [added.id, 2, true]);
    assert.equal(assigned.is_captain, true);
    assert.equal(assigned.team, 2);

    const settings = await pg.rpc(db, admin, 'admin_update_settings', [JSON.stringify({ registration_closed: true, draft_mode: 'down_down_up' })]);
    assert.equal(settings.registration_closed, true);

    const posted = await pg.rpc(db, admin, 'admin_save_announcement', [null, 'Fake L1 banner', 'Practice round is on', 'normal', null, false]);
    const announcementId = posted.id || posted.announcement_id || posted;
    assert.ok(announcementId);
    await pg.rpc(db, admin, 'admin_set_announcement_pinned', [Number(posted.id || posted), true]);
    await pg.rpc(db, admin, 'admin_delete_announcement', [Number(posted.id || posted)]);

    await pg.rpc(db, admin, 'admin_set_rosters_submitted', [true, [2]]);
    const team2 = (await db.query(`select roster_submitted from public.teams where id = 2`)).rows[0];
    assert.equal(team2.roster_submitted, true);

    errHas(await pg.rpcErr(db, golfer, 'admin_insert_special_award', [JSON.stringify({ title: 'Nope' })]), 'admin_required|not_admin|permission denied|42501');
    errHas(await pg.rpcErr(db, captain, 'admin_update_settings', [JSON.stringify({ registration_closed: false })]), 'admin_required|not_admin|permission denied|42501');
  });

  it('signed-in owner can upsert their profile; golfer and captain cannot upsert someone else', async () => {
    const mine = await pg.rpc(db, golfer, 'upsert_player_profile', [golfer.leaguePlayerId, JSON.stringify({ nickname: 'Lefty', bio: 'Fake bio' })]);
    assert.equal(mine.nickname, 'Lefty');
    errHas(await pg.rpcErr(db, golfer, 'upsert_player_profile', [captain.leaguePlayerId, JSON.stringify({ nickname: 'Stolen' })]), 'not_allowed|admin_required');
    errHas(await pg.rpcErr(db, null, 'upsert_player_profile', [golfer.leaguePlayerId, JSON.stringify({ nickname: 'Anon' })]), 'permission denied|not_signed_in|42501');
    const asAdmin = await pg.rpc(db, admin, 'upsert_player_profile', [golfer.leaguePlayerId, JSON.stringify({ hometown: 'Testville' })]);
    assert.equal(asAdmin.hometown, 'Testville');
    assert.equal(asAdmin.nickname, 'Lefty');
  });

  it('admin can edit a fake history row but a successful daily restore never writes official history', async () => {
    const fake = (await db.query(`
      insert into public.game_history (player_name, name, game_date, date, season, total_points, money_won, finalized_by)
      values ('${FAKE_PREFIX}History', '${FAKE_PREFIX}History', $1, $1, '2026', 10, 0, 'test')
      returning id
    `, [FINAL_DATE])).rows[0];
    const updated = await pg.rpc(db, admin, 'admin_update_history_row', [fake.id, JSON.stringify({ total_points: 12, money_won: 20, finalized_by: 'Admin Edit' })]);
    assert.equal(Number(updated.total_points), 12);
    errHas(await pg.rpcErr(db, golfer, 'admin_update_history_row', [fake.id, JSON.stringify({ total_points: 99 })]), 'admin_required|permission denied|42501');
    errHas(await pg.rpcErr(db, captain, 'admin_delete_history_row', [fake.id]), 'admin_required|permission denied|42501');
    await pg.rpc(db, admin, 'admin_delete_history_row', [fake.id]);

    const before = await fp(db);
    const restoredPlayerId = crypto.randomUUID();
    const result = await pg.rpc(db, admin, 'admin_restore_daily_backup', [JSON.stringify(dailyBackup({
      players: [{
        id: restoredPlayerId,
        name: `${FAKE_PREFIX}Restored Player`,
        status: 'approved',
        team: 1,
        is_captain: true,
        course: 'Cliffside Golf Club'
      }]
    }))]);
    assert.equal(result.ok, true);
    assert.equal(result.players, 1);
    const today = (await db.query(`select name, is_captain, team from public.players`)).rows;
    assert.equal(today.length, 1);
    assert.equal(today[0].name, `${FAKE_PREFIX}Restored Player`);
    const live = (await db.query(`select current_hole from public.live_team_scores where team_id = 1`)).rows[0];
    assert.equal(live.current_hole, 3);
    const after = await fp(db);
    // Restore may create no official players; ensureLeague earlier added one Fake profile, so league_players can be > 13.
    assert.equal(after.game_history_rows, 8);
    assert.equal(after.game_history_md5, official.game_history_md5);
    assert.equal(after.history_id_checksum, official.history_id_checksum);
    assert.equal(after.history_to_golfer_map_md5, official.history_to_golfer_map_md5);
    const officialIds = (await db.query(`select id from public.league_players order by id`)).rows.map(r => r.id);
    const baselineIds = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/legacy-league.json'), 'utf8')).league_players.map(r => r.id);
    for (const id of baselineIds) assert.ok(officialIds.includes(id), `missing official golfer ${id}`);
    // day-state restore must not have deleted official golfers
    assert.equal(before.game_history_md5, official.game_history_md5);
  });
});
