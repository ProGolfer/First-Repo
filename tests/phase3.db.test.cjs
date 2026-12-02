'use strict';
// Phase 3 — "Register to Play Today" (database side). Throwaway PGlite database, fake golfers only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const pg = require('./helpers/pg.cjs');

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/legacy-league.json'), 'utf8'));
const LP = fixture.league_players;

const count = async (db, t, where = '') => Number((await db.query(`select count(*)::int c from public.${t} ${where}`)).rows[0].c);
// Pin the server clock (UTC instant) in the throwaway database only.
async function setNow(db, iso) {
  await db.exec(`create or replace function public._mgc_now() returns timestamptz language sql stable as $$ select '${iso}'::timestamptz $$`);
}
// Saturday Nov 28 2026 is Eastern Standard Time (UTC-5): 06:00 ET = 11:00Z, 09:30 ET = 14:30Z.
const SAT = { before: '2026-11-28T10:59:00Z', open: '2026-11-28T11:00:00Z', mid: '2026-11-28T13:00:00Z',
  lastMinute: '2026-11-28T14:29:59Z', lock: '2026-11-28T14:30:00Z', late: '2026-11-28T14:45:00Z' };

async function setup() {
  const db = await pg.newDb(); await pg.applyMigrations(db);
  const admin = await pg.newUser(db, 'admin@example.test');
  await pg.rpc(db, admin, 'create_my_profile', ['League Admin']);
  await db.query(`update public.golfer_accounts set is_admin = true, admin_granted_at = now() where auth_user_id = $1`, [admin.id]);
  return { db, admin };
}
async function golfer(db, email, name) { const u = await pg.newUser(db, email); await pg.rpc(db, u, 'create_my_profile', [name]); return u; }
async function legacyGolfer(db, admin, email, name) {
  const u = await pg.newUser(db, email);
  await pg.rpc(db, u, 'claim_legacy_profile', [name]);
  const req = (await pg.rpc(db, admin, 'admin_list_claim_requests')).find(r => r.name === name);
  await pg.rpc(db, admin, 'admin_approve_claim', [req.request_id]);
  return u;
}
const rosterFor = async (db, u) => (await db.query(`select * from public.players where auth_user_id = $1`, [u.id])).rows;

test('P3: anonymous visitors cannot run any registration function or read the new tables', async () => {
  const { db } = await setup();
  for (const fn of ['registration_status', 'register_for_today', 'unregister_for_today', 'admin_set_registration_window']) {
    const e = await pg.rpcErr(db, null, fn);
    assert.match(e || '', /permission denied/, fn);
  }
  for (const t of ['registration_windows', 'registration_log']) {
    await assert.rejects(pg.run(db, null, `select * from public.${t}`), /permission denied/);
    await assert.rejects(pg.run(db, { id: '00000000-0000-0000-0000-000000000001', email: 'x@example.test' }, `select * from public.${t}`), /permission denied/);
    await assert.rejects(pg.run(db, null, `insert into public.${t} (golf_date) values ('2026-11-28')`), /permission denied/);
  }
});

test('P3: signed-in golfers cannot call the internal helpers or move the clock', async () => {
  const { db } = await setup();
  const u = await golfer(db, 'a@example.test', 'Fake Alpha');
  for (const sql of ['select public._mgc_now()', 'select public.mgc_golf_date()', `select * from public._registration_window('2026-11-28')`,
    `select public._registration_state('2026-11-28')`, `select public._todays_player_row(gen_random_uuid(), gen_random_uuid())`]) {
    await assert.rejects(pg.run(db, u, sql), /permission denied/, sql);
  }
  await assert.rejects(pg.run(db, u, `create or replace function public._mgc_now() returns timestamptz language sql as $$ select now() $$`), /permission denied|must be owner/);
});

test('P3: default window is 6:00–9:30 AM Eastern, decided by the server clock', async () => {
  const { db } = await setup();
  const u = await golfer(db, 'a@example.test', 'Fake Alpha');
  const at = async iso => { await setNow(db, iso); return pg.rpc(db, u, 'registration_status'); };
  let s = await at(SAT.before);
  assert.equal(s.state, 'not_open'); assert.equal(s.open_time, '06:00'); assert.equal(s.lock_time, '09:30'); assert.equal(s.golf_date, '2026-11-28');
  assert.equal((await at(SAT.open)).state, 'open');
  assert.equal((await at(SAT.lastMinute)).state, 'open');
  assert.equal((await at(SAT.lock)).state, 'locked');
  // Summer (EDT, UTC-4): 6:00 ET = 10:00Z
  assert.equal((await at('2026-07-11T09:59:00Z')).state, 'not_open');
  assert.equal((await at('2026-07-11T10:00:00Z')).state, 'open');
  // 11:30 PM ET Friday is still Friday's golf date, not Saturday's (UTC already says Saturday)
  assert.equal((await at('2026-11-28T04:30:00Z')).golf_date, '2026-11-27');
  assert.doesNotMatch(JSON.stringify(s), /league_player_id/);
});

test('P3: register before open and after lock is refused by the server', async () => {
  const { db } = await setup();
  const u = await golfer(db, 'a@example.test', 'Fake Alpha');
  await setNow(db, SAT.before);
  assert.match(await pg.rpcErr(db, u, 'register_for_today'), /registration_not_open/);
  await setNow(db, SAT.lock);
  assert.match(await pg.rpcErr(db, u, 'register_for_today'), /registration_locked/);
  assert.equal(await count(db, 'players'), 0);
});

test('P3: register adds the signed-in golfer to today\'s roster already approved (no team), no duplicates', async () => {
  const { db } = await setup();
  const u = await golfer(db, 'a@example.test', 'Fake Alpha');
  await setNow(db, SAT.mid);
  const r = await pg.rpc(db, u, 'register_for_today');
  assert.deepEqual({ result: r.result, status: r.status, name: r.name }, { result: 'registered', status: 'approved', name: 'Fake Alpha' });
  assert.doesNotMatch(JSON.stringify(r), /league_player_id/);
  const rows = await rosterFor(db, u);
  assert.equal(rows.length, 1);
  const lp = (await db.query(`select league_player_id from public.golfer_accounts where auth_user_id = $1`, [u.id])).rows[0].league_player_id;
  assert.equal(rows[0].league_player_id, lp);
  assert.equal(rows[0].name, 'Fake Alpha');
  assert.equal(rows[0].status, 'approved', 'signed-in golfers are auto-approved');
  assert.equal(rows[0].team, null);
  assert.equal(rows[0].is_captain, false);
  assert.equal(rows[0].course, 'Cliffside Golf Club');
  // tapping again (or on a 2nd phone) does not add a second row
  for (let i = 0; i < 3; i++) assert.equal((await pg.rpc(db, u, 'register_for_today')).result, 'already_registered');
  await Promise.all([pg.rpc(db, u, 'register_for_today'), pg.rpc(db, u, 'register_for_today')]);
  assert.equal(await count(db, 'players'), 1);
  const s = await pg.rpc(db, u, 'registration_status');
  assert.equal(s.registered, true); assert.equal(s.status, 'approved'); assert.equal(s.can_unregister, true);
});

test('P3: a name already typed into the old form today is linked, not duplicated', async () => {
  const { db, admin } = await setup();
  await setNow(db, SAT.mid);
  const name = LP[0].name;
  await db.query(`insert into public.players (name, status, registered_at) values ($1, 'approved', '2026-11-28T12:30:00Z')`, [`  ${name.toLowerCase()} `]);
  const u = await legacyGolfer(db, admin, 'legacy@example.test', name);
  const r = await pg.rpc(db, u, 'register_for_today');
  assert.equal(r.result, 'already_registered'); assert.equal(r.status, 'approved');
  const rows = (await db.query('select * from public.players')).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].league_player_id, LP[0].id);
  assert.equal(rows[0].auth_user_id, u.id);
  assert.equal(rows[0].status, 'approved', 'existing approval is kept');
});

test('P3: an old-form golfer still waiting for approval stays pending when they later sign in and tap Register', async () => {
  const { db, admin } = await setup();
  await setNow(db, SAT.mid);
  const name = LP[3].name;
  await db.query(`insert into public.players (name, status, registered_at) values ($1, 'pending', '2026-11-28T12:10:00Z')`, [name]);
  await db.query(`insert into public.players (name, status, registered_at) values ('Fake Walk-in', 'pending', '2026-11-28T12:11:00Z')`);
  const u = await legacyGolfer(db, admin, 'pend@example.test', name);
  const r = await pg.rpc(db, u, 'register_for_today');
  assert.equal(r.result, 'already_registered'); assert.equal(r.status, 'pending');
  const st = (await db.query(`select name, status from public.players order by registered_at`)).rows;
  assert.deepEqual(st, [{ name, status: 'pending' }, { name: 'Fake Walk-in', status: 'pending' }], 'old-form rows unchanged');
});

test('P3: yesterday\'s leftover roster row does not count as registered today', async () => {
  const { db } = await setup();
  const u = await golfer(db, 'a@example.test', 'Fake Alpha');
  await setNow(db, '2026-11-21T13:00:00Z');
  await pg.rpc(db, u, 'register_for_today');
  await setNow(db, SAT.mid);
  assert.equal((await pg.rpc(db, u, 'registration_status')).registered, false);
  assert.equal((await pg.rpc(db, u, 'register_for_today')).result, 'registered');
  assert.equal((await rosterFor(db, u)).length, 2, 'old row is left for the daily reset; nothing is deleted by registration');
});

test('P3: unregister works before lock, is refused after lock, and is refused once on a team', async () => {
  const { db } = await setup();
  const a = await golfer(db, 'a@example.test', 'Fake Alpha');
  const b = await golfer(db, 'b@example.test', 'Fake Bravo');
  await setNow(db, SAT.mid);
  assert.match(await pg.rpcErr(db, a, 'unregister_for_today'), /not_registered/);
  await pg.rpc(db, a, 'register_for_today');
  assert.equal((await pg.rpc(db, a, 'unregister_for_today')).result, 'unregistered');
  assert.equal(await count(db, 'players'), 0);
  // can sign back up
  await pg.rpc(db, a, 'register_for_today');
  await pg.rpc(db, b, 'register_for_today');
  await db.query(`update public.players set status = 'approved', team = 2 where auth_user_id = $1`, [b.id]);   // admin put Bravo on a team
  assert.match(await pg.rpcErr(db, b, 'unregister_for_today'), /on_team_ask_admin/);
  assert.equal((await pg.rpc(db, b, 'registration_status')).can_unregister, false);
  await setNow(db, SAT.late);
  assert.match(await pg.rpcErr(db, a, 'unregister_for_today'), /registration_locked/);
  assert.equal(await count(db, 'players'), 2);
  const log = (await db.query(`select action from public.registration_log order by id`)).rows.map(r => r.action);
  assert.deepEqual(log, ['register', 'unregister', 'register', 'register']);
});

test('P3: no profile yet (or request still waiting) -> cannot register; inactive profile cannot register', async () => {
  const { db, admin } = await setup();
  await setNow(db, SAT.mid);
  const fresh = await pg.newUser(db, 'fresh@example.test');
  assert.match(await pg.rpcErr(db, fresh, 'register_for_today'), /no_profile/);
  assert.equal((await pg.rpc(db, fresh, 'registration_status')).linked, false);
  const waiting = await pg.newUser(db, 'waiting@example.test');
  await pg.rpc(db, waiting, 'claim_legacy_profile', [LP[1].name]);
  assert.match(await pg.rpcErr(db, waiting, 'register_for_today'), /no_profile/);
  const gone = await legacyGolfer(db, admin, 'gone@example.test', LP[2].name);
  await db.query(`update public.league_players set active = false where id = $1`, [LP[2].id]);
  assert.match(await pg.rpcErr(db, gone, 'register_for_today'), /profile_inactive/);
  assert.equal(await count(db, 'players'), 0);
});

test('P3: only an admin can change the lock time; change is per golf date and copied to settings for today', async () => {
  const { db, admin } = await setup();
  const u = await golfer(db, 'a@example.test', 'Fake Alpha');
  await setNow(db, '2026-11-28T14:20:00Z');   // 9:20 AM ET
  assert.match(await pg.rpcErr(db, u, 'admin_set_registration_window', ['10:00']), /not_admin/);
  const w = await pg.rpc(db, admin, 'admin_set_registration_window', ['10:00']);
  assert.deepEqual({ o: w.open_time, l: w.lock_time, s: w.state }, { o: '06:00', l: '10:00', s: 'open' });
  const st = (await db.query(`select open_time, cutoff_time, registration_closed from public.settings where key = 'app'`)).rows[0];
  assert.deepEqual(st, { open_time: '06:00', cutoff_time: '10:00', registration_closed: false });
  await setNow(db, SAT.late);   // 9:45 AM — normally locked, now still open
  assert.equal((await pg.rpc(db, u, 'register_for_today')).result, 'registered');
  // next Saturday is back to the default
  await setNow(db, '2026-12-05T14:45:00Z');
  assert.equal((await pg.rpc(db, u, 'registration_status')).state, 'locked');
  assert.equal((await pg.rpc(db, u, 'registration_status')).lock_time, '09:30');
});

test('P3: admin can close early and reopen; bad windows and past dates are refused', async () => {
  const { db, admin } = await setup();
  const u = await golfer(db, 'a@example.test', 'Fake Alpha');
  await setNow(db, SAT.mid);
  await pg.rpc(db, admin, 'admin_set_registration_window', [null, null, true]);
  assert.equal((await pg.rpc(db, u, 'registration_status')).state, 'closed');
  assert.match(await pg.rpcErr(db, u, 'register_for_today'), /registration_closed/);
  assert.equal((await db.query(`select registration_closed from public.settings where key='app'`)).rows[0].registration_closed, true);
  await pg.rpc(db, admin, 'admin_set_registration_window', [null, null, false]);
  assert.equal((await pg.rpc(db, u, 'register_for_today')).result, 'registered');
  assert.match(await pg.rpcErr(db, admin, 'admin_set_registration_window', ['05:00']), /invalid_window/);
  assert.match(await pg.rpcErr(db, admin, 'admin_set_registration_window', ['09:00', '09:00']), /invalid_window/);
  assert.match(await pg.rpcErr(db, admin, 'admin_set_registration_window', ['10:00', null, null, '2026-11-21']), /past_date/);
  // a future date is saved but does not touch today's settings row
  await pg.rpc(db, admin, 'admin_set_registration_window', ['10:15', '06:30', null, '2026-12-05']);
  assert.equal((await db.query(`select cutoff_time from public.settings where key='app'`)).rows[0].cutoff_time, '09:30');
  await setNow(db, '2026-12-05T11:15:00Z');   // 6:15 ET on Dec 5 -> not open yet (opens 6:30)
  assert.equal((await pg.rpc(db, u, 'registration_status')).state, 'not_open');
  assert.equal(await count(db, 'registration_log', `where action = 'window'`), 3);
});

test('P3: daily roster reset (delete all players) never touches permanent profiles, sign-ins, history or the registration log', async () => {
  const { db } = await setup();
  const before = await pg.legacyFingerprint(db);
  const users = [];
  await setNow(db, SAT.mid);
  for (let i = 0; i < 4; i++) { const u = await golfer(db, `g${i}@example.test`, `Fake Golfer ${i}`); users.push(u); await pg.rpc(db, u, 'register_for_today'); }
  const lpCount = await count(db, 'league_players'); const gaCount = await count(db, 'golfer_accounts');
  await db.query(`delete from public.players where id is not null`);   // what the app's daily reset does
  assert.equal(await count(db, 'players'), 0);
  assert.equal(await count(db, 'league_players'), lpCount);
  assert.equal(await count(db, 'golfer_accounts'), gaCount);
  assert.equal(await count(db, 'registration_log'), 4);
  const after = await pg.legacyFingerprint(db);
  assert.deepEqual(after.gh, before.gh, 'game_history unchanged');
  for (const lp of before.lp) assert.ok(after.lp.find(r => r.id === lp.id && r.name === lp.name), 'legacy golfer kept');
  await assert.rejects(db.query(`delete from public.league_players where id = (select league_player_id from public.golfer_accounts limit 1)`), /cannot be deleted/);
});

test('P3: simulation — 16 fake golfers over 2 golf days, every one on the roster once, history untouched', async () => {
  const { db, admin } = await setup();
  const before = await pg.legacyFingerprint(db);
  const golfers = [];
  for (const lp of LP) golfers.push(await legacyGolfer(db, admin, `${lp.normalized_name.replace(/ /g, '')}@example.test`, lp.name));
  for (let i = 0; i < 4; i++) golfers.push(await golfer(db, `new${i}@example.test`, `Fake Newbie ${i}`));
  assert.equal(golfers.length, 16);
  for (const day of ['2026-11-28', '2026-12-05']) {
    await db.query(`delete from public.players where id is not null`);   // nightly reset
    await setNow(db, `${day}T11:05:00Z`);
    await Promise.all(golfers.map(u => pg.rpc(db, u, 'register_for_today')));
    for (const u of golfers.slice(0, 5)) assert.equal((await pg.rpc(db, u, 'register_for_today')).result, 'already_registered');
    assert.equal(await count(db, 'players'), 16, day);
    assert.equal(Number((await db.query(`select count(distinct league_player_id)::int c from public.players`)).rows[0].c), 16);
    await setNow(db, `${day}T14:31:00Z`);
    const late = await pg.newUser(db, `late-${day}@example.test`); await pg.rpc(db, late, 'create_my_profile', [`Fake Late ${day.slice(-2)}`]);
    assert.match(await pg.rpcErr(db, late, 'register_for_today'), /registration_locked/);
  }
  const after = await pg.legacyFingerprint(db);
  assert.deepEqual(after.gh, before.gh);
  assert.equal(await count(db, 'registration_log', `where action = 'register'`), 32);
});

test('P3: the migration does not change any existing row', async () => {
  const db = await pg.newDb();
  await db.query(`insert into public.players (name, status, team) values ('Fake Today', 'approved', 1)`);
  const snap = async () => JSON.stringify((await db.query(`select (select json_agg(to_jsonb(p) - 'picked_at') from public.players p) a, (select json_agg(to_jsonb(s) - 'draft_mode' - 'draft_first_team' - 'draft_custom_sequence' - 'draft_default_mode' - 'draft_default_first_team' - 'draft_default_custom_sequence') from public.settings s) b`)).rows);
  const before = await snap(); const fp = await pg.legacyFingerprint(db);
  await pg.applyMigrations(db);
  assert.equal(await snap(), before);
  assert.equal((await pg.legacyFingerprint(db)).sha, fp.sha);
  await pg.applyMigrations(db);   // re-run is harmless
  assert.equal(await snap(), before);
});
