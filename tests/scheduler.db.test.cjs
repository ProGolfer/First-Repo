'use strict';
// Weekly schedule — isolated PGlite only, fake golfers. Does not touch production.
// Applies the weekly schedule migration in this throwaway database (the file
// now lives in supabase/migrations on the release branch, but is not applied
// on production until Gabe approves go-live).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');
const pg = require('./helpers/pg.cjs');

const PENDING = path.join(__dirname, '../supabase/migrations/20261204120000_weekly_schedule_server.sql');

async function setNow(db, iso) {
  await db.exec(`create or replace function public._mgc_now() returns timestamptz language sql stable as $$ select '${iso}'::timestamptz $$`);
}
async function state(db) {
  const rows = await db.query(`select public._registration_state(public.mgc_golf_date()) as s, to_char(public.mgc_golf_date(), 'YYYY-MM-DD') as d`);
  return rows.rows[0];
}
async function putSchedule(db, schedule) {
  const json = JSON.stringify(schedule);
  await db.query(
    `insert into public.settings (key, value, updated_at) values ('weekly_schedule', $1, now())
     on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [json]
  );
}
function defaultSchedule(override = null) {
  const day = (enabled) => ({ enabled, open: '06:00', start: '09:30' });
  return {
    version: 1,
    days: {
      mon: day(false), tue: day(false), wed: day(false), thu: day(false),
      fri: day(false), sat: day(true), sun: day(false)
    },
    override
  };
}

async function setup() {
  const db = await pg.newDb();
  await pg.applyMigrations(db);
  await db.exec(fs.readFileSync(PENDING, 'utf8'));
  const admin = await pg.newUser(db, 'admin@example.test');
  await pg.rpc(db, admin, 'create_my_profile', ['League Admin']);
  await db.query(`update public.golfer_accounts set is_admin = true, admin_granted_at = now() where auth_user_id = $1`, [admin.id]);
  return { db, admin };
}
async function golfer(db, email, name) {
  const u = await pg.newUser(db, email);
  await pg.rpc(db, u, 'create_my_profile', [name]);
  return u;
}
async function registerErr(db, u) {
  return pg.rpcErr(db, u, 'register_for_today', []);
}
async function rosterCount(db) {
  return Number((await db.query('select count(*)::int c from public.players')).rows[0].c);
}

// Saturday Dec 5, 2026 is EST (UTC-5): 06:00 ET = 11:00Z, 09:30 ET = 14:30Z.
const SAT = {
  before: '2026-12-05T10:59:00Z',
  open: '2026-12-05T11:00:00Z',
  mid: '2026-12-05T13:00:00Z',
  lastMinute: '2026-12-05T14:29:59Z',
  start: '2026-12-05T14:30:00Z',
  late: '2026-12-05T15:00:00Z'
};
const FRI_MID = '2026-12-04T13:00:00Z'; // Friday 8:00 AM ET
// DST spring-forward 2027: Sat Mar 13 is still EST; Sun Mar 14 is EDT.
const DST_SAT_MID = '2027-03-13T13:00:00Z';      // 8:00 AM EST
const DST_SAT_START = '2027-03-13T14:30:00Z';    // 9:30 AM EST
const DST_SUN_MID = '2027-03-14T12:00:00Z';      // 8:00 AM EDT

test('isolated pending migration applies on a throwaway database', async () => {
  const { db } = await setup();
  const row = (await db.query(`select public._weekly_schedule() as s`)).rows[0].s;
  assert.equal(row.days.sat.enabled, true);
  assert.equal(row.days.fri.enabled, true);
  assert.equal(row.days.mon.enabled, true);
  assert.equal(row.days.sun.enabled, true);
  assert.equal(row.days.sat.open, '06:00');
  assert.equal(row.days.sat.start, '09:30');
});

test('Saturday: signed-in self-registration works from open time through just before golf start', async () => {
  const { db } = await setup();
  const g = await golfer(db, 'a@example.test', 'Fake Alpha');

  await setNow(db, SAT.before);
  assert.equal((await state(db)).s, 'not_open');
  assert.match(await registerErr(db, g), /registration_not_open/);
  assert.equal(await rosterCount(db), 0);

  await setNow(db, SAT.open);
  assert.equal((await state(db)).s, 'open');
  const first = await pg.rpc(db, g, 'register_for_today', []);
  assert.equal(first.result, 'registered');
  assert.equal(first.status, 'approved');
  assert.equal(await rosterCount(db), 1);

  await setNow(db, SAT.lastMinute);
  assert.equal((await state(db)).s, 'open');
  const again = await pg.rpc(db, g, 'register_for_today', []);
  assert.equal(again.result, 'already_registered');
  assert.equal(await rosterCount(db), 1);
});

test('Saturday: registration is rejected at the golf start time and after, with no offset', async () => {
  const { db } = await setup();
  const g = await golfer(db, 'b@example.test', 'Fake Bravo');
  await setNow(db, SAT.start);
  assert.equal((await state(db)).s, 'locked');
  assert.match(await registerErr(db, g), /registration_locked/);
  await setNow(db, SAT.late);
  assert.equal((await state(db)).s, 'locked');
  assert.match(await registerErr(db, g), /registration_locked/);
  assert.equal(await rosterCount(db), 0);
});

test('all-week default keeps Friday open at 8:00 AM, matching today\'s live window', async () => {
  const { db } = await setup();
  const g = await golfer(db, 'c@example.test', 'Fake Charlie');
  await setNow(db, FRI_MID);
  assert.equal((await state(db)).d, '2026-12-04');
  assert.equal((await state(db)).s, 'open');
  const out = await pg.rpc(db, g, 'register_for_today', []);
  assert.equal(out.result, 'registered');
});

test('a Saturday-only saved schedule still rejects Friday registration', async () => {
  const { db } = await setup();
  await putSchedule(db, defaultSchedule()); // helper is Saturday-only
  const g = await golfer(db, 'c2@example.test', 'Fake Charlie Two');
  await setNow(db, FRI_MID);
  assert.equal((await state(db)).s, 'no_game');
  assert.match(await registerErr(db, g), /registration_no_game/);
  assert.equal(await rosterCount(db), 0);
});

test('turning Friday on uses that day’s open and start times', async () => {
  const { db } = await setup();
  const sched = defaultSchedule();
  sched.days.fri = { enabled: true, open: '07:00', start: '08:15' };
  await putSchedule(db, sched);
  const g = await golfer(db, 'd@example.test', 'Fake Delta');

  await setNow(db, '2026-12-04T11:59:00Z'); // 6:59 AM ET
  assert.equal((await state(db)).s, 'not_open');
  assert.match(await registerErr(db, g), /registration_not_open/);

  await setNow(db, '2026-12-04T12:00:00Z'); // 7:00 AM ET
  assert.equal((await state(db)).s, 'open');
  const out = await pg.rpc(db, g, 'register_for_today', []);
  assert.equal(out.result, 'registered');
  assert.equal(out.status, 'approved');

  await db.query('delete from public.players');
  await setNow(db, '2026-12-04T13:15:00Z'); // 8:15 AM ET exactly
  assert.equal((await state(db)).s, 'locked');
  assert.match(await registerErr(db, g), /registration_locked/);
});

test('admin manual close today beats an open Saturday; return to automatic reopens the window', async () => {
  const { db } = await setup();
  const g = await golfer(db, 'e@example.test', 'Fake Echo');
  await setNow(db, SAT.mid);
  assert.equal((await state(db)).s, 'open');

  await putSchedule(db, defaultSchedule({ date: '2026-12-05', mode: 'closed' }));
  assert.equal((await state(db)).s, 'closed');
  assert.match(await registerErr(db, g), /registration_closed/);

  await putSchedule(db, defaultSchedule(null)); // back to automatic
  assert.equal((await state(db)).s, 'open');
  const out = await pg.rpc(db, g, 'register_for_today', []);
  assert.equal(out.result, 'registered');
});

test('admin manual open today beats a closed window and a no-game day; reopen after close works', async () => {
  const { db } = await setup();
  const g = await golfer(db, 'f@example.test', 'Fake Foxtrot');

  // Before Saturday open, admin opens today.
  await setNow(db, SAT.before);
  await putSchedule(db, defaultSchedule({ date: '2026-12-05', mode: 'open' }));
  assert.equal((await state(db)).s, 'open');
  const first = await pg.rpc(db, g, 'register_for_today', []);
  assert.equal(first.result, 'registered');
  await db.query('delete from public.players');

  // After start, close then reopen.
  await setNow(db, SAT.late);
  await putSchedule(db, defaultSchedule({ date: '2026-12-05', mode: 'closed' }));
  assert.equal((await state(db)).s, 'closed');
  assert.match(await registerErr(db, g), /registration_closed/);
  await putSchedule(db, defaultSchedule({ date: '2026-12-05', mode: 'open' }));
  assert.equal((await state(db)).s, 'open');
  const reopened = await pg.rpc(db, g, 'register_for_today', []);
  assert.equal(reopened.result, 'registered');
  await db.query('delete from public.players');

  // Friday (no game) can be opened by hand, then returned to automatic.
  await setNow(db, FRI_MID);
  await putSchedule(db, defaultSchedule({ date: '2026-12-04', mode: 'open' }));
  assert.equal((await state(db)).s, 'open');
  const friday = await pg.rpc(db, g, 'register_for_today', []);
  assert.equal(friday.result, 'registered');
  await db.query('delete from public.players');
  await putSchedule(db, defaultSchedule(null));
  assert.equal((await state(db)).s, 'no_game');
  assert.match(await registerErr(db, g), /registration_no_game/);
});

test('a stale override from another date is ignored', async () => {
  const { db } = await setup();
  await setNow(db, SAT.mid);
  await putSchedule(db, defaultSchedule({ date: '2026-12-04', mode: 'closed' }));
  assert.equal((await state(db)).s, 'open');
});

test('DST-safe: Saturday Mar 13 2027 (EST) is open at 8:00 AM ET and locked at 9:30 AM ET', async () => {
  const { db } = await setup();
  const g = await golfer(db, 'g@example.test', 'Fake Golf');
  await setNow(db, DST_SAT_MID);
  assert.equal((await state(db)).d, '2027-03-13');
  assert.equal((await state(db)).s, 'open');
  const out = await pg.rpc(db, g, 'register_for_today', []);
  assert.equal(out.result, 'registered');
  await db.query('delete from public.players');
  await setNow(db, DST_SAT_START);
  assert.equal((await state(db)).s, 'locked');
  assert.match(await registerErr(db, g), /registration_locked/);
});

test('DST-safe: Sunday Mar 14 2027 (EDT) is no game at 8:00 AM Eastern when only Saturday is on', async () => {
  const { db } = await setup();
  await putSchedule(db, defaultSchedule());
  const g = await golfer(db, 'h@example.test', 'Fake Hotel');
  await setNow(db, DST_SUN_MID);
  assert.equal((await state(db)).d, '2027-03-14');
  assert.equal((await state(db)).s, 'no_game');
  assert.match(await registerErr(db, g), /registration_no_game/);
});

const ALL_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
// 8:00 AM ET (13:00Z) for the week of Nov 30–Dec 6 2026.
const DAY_8AM_Z = {
  mon: '2026-11-30T13:00:00Z',
  tue: '2026-12-01T13:00:00Z',
  wed: '2026-12-02T13:00:00Z',
  thu: '2026-12-03T13:00:00Z',
  fri: '2026-12-04T13:00:00Z',
  sat: '2026-12-05T13:00:00Z',
  sun: '2026-12-06T13:00:00Z'
};
const DAY_YMD = {
  mon: '2026-11-30', tue: '2026-12-01', wed: '2026-12-02',
  thu: '2026-12-03', fri: '2026-12-04', sat: '2026-12-05', sun: '2026-12-06'
};

function scheduleOnly(key, times = { open: '06:00', start: '09:30' }) {
  const sched = defaultSchedule();
  ALL_DAYS.forEach(k => { sched.days[k] = { enabled: k === key, open: times.open, start: times.start }; });
  return sched;
}

test('register_for_today works for each of the 7 days when that day is enabled', async () => {
  const { db } = await setup();
  const g = await golfer(db, 'seven@example.test', 'Fake Seven');
  for (const key of ALL_DAYS) {
    await db.query('delete from public.players');
    await putSchedule(db, scheduleOnly(key, { open: '06:00', start: '09:30' }));
    await setNow(db, DAY_8AM_Z[key]);
    const st = await state(db);
    assert.equal(st.d, DAY_YMD[key], key + ' date');
    assert.equal(st.s, 'open', key + ' should be open at 8:00 AM');
    const out = await pg.rpc(db, g, 'register_for_today', []);
    assert.equal(out.result, 'registered', key);
    assert.equal(await rosterCount(db), 1, key);
  }
});

test('register_for_today works on every day when all 7 are enabled together', async () => {
  const { db } = await setup();
  const sched = defaultSchedule();
  ALL_DAYS.forEach(k => {
    sched.days[k] = {
      enabled: true,
      open: k === 'sun' ? '07:00' : '06:00',
      start: k === 'sun' ? '10:00' : (k === 'sat' ? '09:30' : '08:00')
    };
  });
  await putSchedule(db, sched);
  const g = await golfer(db, 'week@example.test', 'Fake Week');
  // Mid-window instants: weekdays 7:00 AM ET (12:00Z) inside 06:00–08:00;
  // Sat/Sun 8:00 AM ET (13:00Z) inside 06:00–09:30 / 07:00–10:00.
  const mid = {
    mon: '2026-11-30T12:00:00Z', tue: '2026-12-01T12:00:00Z', wed: '2026-12-02T12:00:00Z',
    thu: '2026-12-03T12:00:00Z', fri: '2026-12-04T12:00:00Z',
    sat: '2026-12-05T13:00:00Z', sun: '2026-12-06T13:00:00Z'
  };
  for (const key of ALL_DAYS) {
    await db.query('delete from public.players');
    await setNow(db, mid[key]);
    const st = await state(db);
    assert.equal(st.d, DAY_YMD[key], key);
    assert.equal(st.s, 'open', key + ' open mid-window with the all-week schedule');
    const out = await pg.rpc(db, g, 'register_for_today', []);
    assert.equal(out.result, 'registered', key);
  }
});


test('release smoke: default all-week seed lets a golfer register on each of the 7 days', async () => {
  const { db } = await setup();
  const g = await golfer(db, 'smoke@example.test', 'Fake Smoke');
  // No putSchedule — the migration default must already be all 7 days 06:00–09:30.
  for (const key of ALL_DAYS) {
    await db.query('delete from public.players');
    await setNow(db, DAY_8AM_Z[key]);
    const st = await state(db);
    assert.equal(st.d, DAY_YMD[key], key);
    assert.equal(st.s, 'open', key + ' default window is open at 8:00 AM');
    const out = await pg.rpc(db, g, 'register_for_today', []);
    assert.equal(out.result, 'registered', key);
  }
});

test('release smoke: save_weekly_schedule is admin-only and writes the weekly_schedule settings key', async () => {
  const { db, admin } = await setup();
  const g = await golfer(db, 'notadmin@example.test', 'Fake Not Admin');
  const sched = {
    version: 1,
    days: {
      mon: { enabled: true, open: '06:00', start: '08:00' },
      tue: { enabled: true, open: '06:00', start: '08:00' },
      wed: { enabled: true, open: '06:00', start: '08:00' },
      thu: { enabled: true, open: '06:00', start: '08:00' },
      fri: { enabled: true, open: '06:00', start: '08:00' },
      sat: { enabled: true, open: '06:00', start: '09:30' },
      sun: { enabled: true, open: '07:00', start: '10:00' }
    },
    override: null
  };
  const err = await pg.rpcErr(db, g, 'save_weekly_schedule', [sched]);
  assert.match(String(err), /not_admin/);
  const ok = await pg.rpc(db, admin, 'save_weekly_schedule', [sched]);
  assert.equal(ok.saved, 'remote');
  assert.equal(ok.key, 'weekly_schedule');
  const row = (await db.query(`select value from public.settings where key = 'weekly_schedule'`)).rows[0];
  assert.ok(row && row.value);
  const parsed = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
  assert.equal(parsed.days.wed.start, '08:00');
  assert.equal(parsed.days.sun.open, '07:00');
});
