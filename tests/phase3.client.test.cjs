'use strict';
// Phase 3 — the browser side (netlify/mgc-registration.js + the small index.html hooks), running against the
// real database functions in a throwaway PGlite database with fake golfers only.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const pg = require('./helpers/pg.cjs');
const { makeBrowser } = require('./helpers/fake-client.cjs');
const { loadApp, index } = require('./helpers/load-app.cjs');

const NETLIFY = path.join(__dirname, '../netlify');
async function setNow(db, iso) {
  await db.exec(`create or replace function public._mgc_now() returns timestamptz language sql stable as $$ select '${iso}'::timestamptz $$`);
}
// Load the REAL mgc-accounts.js and mgc-registration.js into one sandbox bound to the fake browser.
function loadBoth(browser, extra = {}) {
  for (const id of ['mgc-register-today', 'mgc-admin-registration']) browser.els[id] = { id, innerHTML: '', style: {}, value: '' };
  const ctx = vm.createContext({ ...browser.win, URL, URLSearchParams, ...extra });
  ctx.window = ctx; ctx.addEventListener = undefined;
  vm.runInContext(fs.readFileSync(path.join(NETLIFY, 'mgc-accounts.js'), 'utf8'), ctx, { filename: 'mgc-accounts.js' });
  vm.runInContext(fs.readFileSync(path.join(NETLIFY, 'mgc-registration.js'), 'utf8'), ctx, { filename: 'mgc-registration.js' });
  return { ctx, A: ctx.MGCAccounts, R: ctx.MGCRegistration };
}
async function signedInGolfer(db, email, name, extra) {
  const b = makeBrowser(db);
  const u = await b.loginAs(email);
  await pg.rpc(db, u, 'create_my_profile', [name]);
  const app = loadBoth(b, extra);
  await app.A.init();
  await app.R.refresh();
  return { b, u, ...app, card: () => b.els['mgc-register-today'].innerHTML, adminLine: () => b.els['mgc-admin-registration'].innerHTML };
}
async function fresh(upTo) { const db = await pg.newDb(); await pg.applyMigrations(db, upTo); return db; }

test('P3 UI: not signed in -> no Register card; the old name form keeps working', async () => {
  const db = await fresh();
  const b = makeBrowser(db);
  const { A, R } = loadBoth(b);
  await A.init(); await R.refresh();
  assert.equal(b.els['mgc-register-today'].innerHTML, '');
  assert.equal(R.canHandle(), false);
});

test('P3 UI: before 6:00 shows "opens at" with a countdown and a disabled button', async () => {
  const db = await fresh();
  await setNow(db, '2026-11-28T10:30:00Z');   // 5:30 AM ET
  const g = await signedInGolfer(db, 'a@example.test', 'Fake Alpha');
  assert.match(g.card(), /data-state="not_open"/);
  assert.match(g.card(), /Registration opens at 6:00 AM/);
  assert.match(g.card(), /Opens in 30m/);
  assert.match(g.card(), /disabled>Register to Play Today/);
  assert.doesNotMatch(g.card(), /[0-9a-f]{8}-[0-9a-f]{4}-/i, 'no internal ids on screen');
});

test('P3 UI: open -> Register to Play Today -> "You\'re in ✅" (auto-approved) -> Can\'t make it', async () => {
  const db = await fresh();
  await setNow(db, '2026-11-28T13:00:00Z');   // 8:00 AM ET
  const notes = [];
  const g = await signedInGolfer(db, 'a@example.test', 'Fake Alpha', { createNotification: async (...a) => notes.push(a), loadAllData: async () => {} });
  assert.match(g.card(), /data-state="open"/);
  assert.match(g.card(), /Locks at 9:30 AM · 1h 30m left/);
  assert.equal(g.R.canHandle(), true);
  const out = await g.R.register();
  assert.equal(out.result, 'registered');
  assert.match(g.card(), /data-state="registered"/);
  assert.match(g.card(), /You’re in ✅/);
  assert.doesNotMatch(g.card(), /Waiting for admin approval/);
  assert.equal((await db.query('select status from public.players')).rows[0].status, 'approved');
  assert.match(g.card(), /Can’t make it/);
  assert.equal(notes.length, 1, 'admin still gets the "new registration" alert');
  assert.match(notes[0][2], /Fake Alpha registered \(signed in, auto-approved\)/);
  assert.equal((await g.R.register()).result, 'already_registered');
  assert.equal(Number((await db.query('select count(*)::int c from public.players')).rows[0].c), 1);
  await g.R.unregister();
  assert.match(g.card(), /data-state="open"/);
  assert.equal(Number((await db.query('select count(*)::int c from public.players')).rows[0].c), 0);
});

test('P3 UI: after lock the card says locked; a tap cannot sneak in', async () => {
  const db = await fresh();
  await setNow(db, '2026-11-28T14:31:00Z');   // 9:31 AM ET
  const g = await signedInGolfer(db, 'a@example.test', 'Fake Alpha');
  assert.match(g.card(), /data-state="locked"/);
  assert.match(g.card(), /It locked at 9:30 AM/);
  await g.R.register();
  assert.match(g.card(), /Registration is locked for today/);
  assert.equal(Number((await db.query('select count(*)::int c from public.players')).rows[0].c), 0);
});

test('P3 UI: admin lock-time control follows the existing Save / Close buttons; non-admin cannot change it', async () => {
  const db = await fresh();
  await setNow(db, '2026-11-28T14:20:00Z');   // 9:20 AM ET
  const admin = await signedInGolfer(db, 'admin@example.test', 'League Admin');
  await db.query(`update public.golfer_accounts set is_admin = true where auth_user_id = $1`, [admin.u.id]);
  await admin.A.refreshAccount(); await admin.R.refresh();
  assert.match(admin.adminLine(), /Register button today: <strong>OPEN<\/strong> · opens 6:00 AM, locks 9:30 AM/);
  await admin.R.syncFromAdmin('06:00', '10:00');
  assert.match(admin.adminLine(), /locks 10:00 AM/);
  await admin.R.syncFromAdmin(null, null, true);
  assert.match(admin.adminLine(), /CLOSED BY ADMIN/);
  await admin.R.syncFromAdmin(null, null, false);

  const golfer = await signedInGolfer(db, 'a@example.test', 'Fake Alpha');
  assert.match(golfer.adminLine(), /Sign in with your admin email/);
  assert.equal(await golfer.R.syncFromAdmin('06:00', '11:00'), null);
  await setNow(db, '2026-11-28T14:45:00Z');   // 9:45 — open only because the admin moved the lock to 10:00
  await golfer.R.refresh();
  assert.match(golfer.card(), /Locks at 10:00 AM · 15m left/);
  assert.equal((await golfer.R.register()).result, 'registered');
});

test('P3 UI: hides itself when the Phase 3 database functions are not installed (live today)', async () => {
  const db = await fresh('20261118184500_phase2_suggest_similar_names.sql');
  const b = makeBrowser(db);
  const u = await b.loginAs('a@example.test');
  await pg.rpc(db, u, 'create_my_profile', ['Fake Alpha']);
  const { A, R } = loadBoth(b);
  await A.init(); await R.refresh();
  assert.equal(R.state().available, false);
  assert.equal(R.canHandle(), false);
  assert.equal(b.els['mgc-register-today'].innerHTML, '');
  assert.equal(b.els['mgc-admin-registration'].innerHTML, '');
});

test('P3 hook: registerPlayer() hands signed-in golfers to the server; others still use the old form', async () => {
  const calls = [];
  const app = loadApp(['registerPlayer'], {
    window: {
      MGCAccounts: { isLinked: () => true },
      MGCRegistration: { canHandle: () => true, register: async () => calls.push('server') }
    },
    MGCAccounts: { isLinked: () => true },
    MGCRegistration: { canHandle: () => true, register: async () => calls.push('server') },
    showView: v => calls.push('view:' + v), alert: m => calls.push('alert:' + m), document: { getElementById: () => ({ value: '' }) }
  });
  await app.run('registerPlayer()');
  assert.deepEqual(calls, ['server', 'view:view-home']);
  const app2 = loadApp(['registerPlayer'], {
    window: {}, MGCAccounts: undefined, alert: m => calls.push('alert:' + m),
    document: { getElementById: () => ({ value: '' }) }
  });
  calls.length = 0;
  await app2.run('registerPlayer()');
  assert.deepEqual(calls, ['alert:Enter name'], 'old form path unchanged');
});

test('P3 hook: daily reset only clears roster rows from before today (6 AM sign-ups survive a phone opening at 8 AM)', async () => {
  const src = index().decls.get('resetDailyGameIfNeeded');
  assert.match(src, /devices no longer delete the shared Saturday tables|admin_reset_day|mgc_scheduled_midnight_reset/);
  assert.doesNotMatch(src, /Daily reset registered players/);
  const startNew = index().decls.get('startNewDay');
  assert.match(startNew, /MGC_L1\.resetDay/);
  const db = await fresh();
  const adminU = await pg.newUser(db, 'fake-reset-admin@example.test');
  await pg.rpc(db, adminU, 'create_my_profile', ['Fake Reset Admin']);
  await db.query(`update public.golfer_accounts set is_admin = true where auth_user_id = $1`, [adminU.id]);
  await db.query(`insert into public.players (name, registered_at) values ('Fake Yesterday', now() - interval '1 day'), ('Fake Today', now())`);
  await db.query(`insert into public.live_team_scores (game_date, team_id, current_hole) values ((public.mgc_golf_date() - 1), 1, 1)`);
  const today = (await db.query(`select public.mgc_golf_date() as d`)).rows[0].d;
  const r = await pg.rpc(db, adminU, 'admin_reset_day', [today, true]);
  assert.equal(r.skipped, false);
  assert.deepEqual((await db.query(`select name from public.players where name like 'Fake %' order by name`)).rows.map(x => x.name), ['Fake Today']);
});
