'use strict';
// Phase 4 — the browser side (Make/Remove admin buttons in mgc-accounts.js, captain picker in mgc-captains.js,
// small index.html hooks) against the real database functions in a throwaway PGlite database, fake golfers only.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const pg = require('./helpers/pg.cjs');
const { makeBrowser } = require('./helpers/fake-client.cjs');
const { index } = require('./helpers/load-app.cjs');

const NETLIFY = path.join(__dirname, '../netlify');
async function setNow(db, iso) {
  await db.exec(`create or replace function public._mgc_now() returns timestamptz language sql stable as $$ select '${iso}'::timestamptz $$`);
}
function loadAll(browser, extra = {}) {
  for (const id of ['mgc-register-today', 'mgc-admin-registration', 'mgc-captain-today', 'mgc-admin-captains']) browser.els[id] = { id, innerHTML: '', style: {}, value: '' };
  const ctx = vm.createContext({ ...browser.win, URL, URLSearchParams, ...extra });
  ctx.window = ctx; ctx.addEventListener = undefined;
  for (const f of ['mgc-accounts.js', 'mgc-registration.js', 'mgc-captains.js']) vm.runInContext(fs.readFileSync(path.join(NETLIFY, f), 'utf8'), ctx, { filename: f });
  return { ctx, A: ctx.MGCAccounts, R: ctx.MGCRegistration, C: ctx.MGCCaptains };
}
async function signedIn(db, email, name, { admin = false, extra } = {}) {
  const b = makeBrowser(db);
  const u = await b.loginAs(email);
  await pg.rpc(db, u, 'create_my_profile', [name]);
  if (admin) await db.query(`update public.golfer_accounts set is_admin = true where auth_user_id = $1`, [u.id]);
  const app = loadAll(b, extra);
  await app.A.init(); await app.R.refresh(); await app.C.refresh();
  return { b, u, ...app, el: id => b.els[id].innerHTML };
}
async function setup() {
  const db = await pg.newDb(); await pg.applyMigrations(db); await setNow(db, '2026-11-28T13:00:00Z');
  return db;
}

test('P4 UI: admin sees Make admin / Remove admin, with a confirm, and the change sticks', async () => {
  const db = await setup();
  const admin = await signedIn(db, 'admin@example.test', 'Fake Admin', { admin: true });
  // MGC-18: only the league owner can make or remove admins, so this admin is recorded as the owner
  await db.query(`insert into public.league_owners (league_player_id) select league_player_id from public.golfer_accounts where auth_user_id = $1`, [admin.u.id]);
  const alpha = await signedIn(db, 'a@example.test', 'Fake Alpha');
  await admin.A.renderAdminProfiles();
  const html = admin.el('admin-profiles-content');
  const rows = admin.A.state().adminRows;
  const ai = rows.findIndex(r => r.name === 'Fake Alpha');
  assert.match(html, new RegExp(`MGCAccounts.adminSetAdmin\\(${ai}, true\\)">Make admin`));
  assert.doesNotMatch(html, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/i, 'no internal ids on screen');
  const asked = [];
  admin.ctx.confirm = q => { asked.push(q); return false; };
  await admin.A.adminSetAdmin(ai, true);
  assert.equal((await db.query(`select is_admin from public.golfer_accounts where auth_user_id = $1`, [alpha.u.id])).rows[0].is_admin, false, 'cancel = no change');
  admin.ctx.confirm = q => { asked.push(q); return true; };
  await admin.A.adminSetAdmin(ai, true);
  assert.match(asked[0], /Make Fake Alpha an admin\?/);
  assert.equal((await db.query(`select is_admin from public.golfer_accounts where auth_user_id = $1`, [alpha.u.id])).rows[0].is_admin, true);
  assert.match(admin.el('admin-profiles-content'), /Fake Alpha is now an admin\./);
  assert.match(admin.el('admin-profiles-content'), new RegExp(`adminSetAdmin\\(${ai}, false\\)">Remove admin`));
  await admin.A.adminSetAdmin(ai, false);
  assert.match(asked[asked.length - 1], /Remove admin from Fake Alpha\?/);
  assert.equal((await db.query(`select is_admin from public.golfer_accounts where auth_user_id = $1`, [alpha.u.id])).rows[0].is_admin, false);
});

test('P4 UI: removing the last admin shows a plain message and changes nothing', async () => {
  const db = await setup();
  const admin = await signedIn(db, 'admin@example.test', 'Fake Admin', { admin: true });
  await admin.A.renderAdminProfiles();
  const me = admin.A.state().adminRows.findIndex(r => r.name === 'Fake Admin');
  await admin.A.adminSetAdmin(me, false);
  // no owner on record here: since MGC-18 that is refused as owner-only (before it was "at least one admin")
  assert.match(admin.el('admin-profiles-content'), /at least one admin|Only the league owner/);
  assert.equal((await db.query(`select is_admin from public.golfer_accounts where auth_user_id = $1`, [admin.u.id])).rows[0].is_admin, true);
});

test('P4 UI (+MGC-18): a co-admin who tries to add an admin gets the plain owner-only message', async () => {
  const db = await pg.newDb();
  await pg.applyMigrations(db, '20261127120000_phase3_register_today.sql');
  const ob = makeBrowser(db); const ou = await ob.loginAs('owner@example.test');
  await pg.rpc(db, ou, 'create_my_profile', ['Fake Owner']);
  await db.query(`update public.golfer_accounts set is_admin = true`);
  await pg.applyMigrations(db);
  const co = await signedIn(db, 'co@example.test', 'Fake Co', { admin: true });
  const alpha = await signedIn(db, 'a@example.test', 'Fake Alpha');
  co.ctx.confirm = () => true;
  await co.A.renderAdminProfiles();
  await co.A.adminSetAdmin(co.A.state().adminRows.findIndex(r => r.name === 'Fake Alpha'), true);
  assert.match(co.el('admin-profiles-content'), /Only the league owner \(Gabe\) can add or remove admins/);
  assert.equal((await db.query(`select is_admin from public.golfer_accounts where auth_user_id = $1`, [alpha.u.id])).rows[0].is_admin, false);
});

test('P4 UI: owner shows the owner message if anyone tries to remove him', async () => {
  const db = await pg.newDb();
  await pg.applyMigrations(db, '20261127120000_phase3_register_today.sql');
  const ob = makeBrowser(db); const ou = await ob.loginAs('owner@example.test');
  await pg.rpc(db, ou, 'create_my_profile', ['Fake Owner']);
  await db.query(`update public.golfer_accounts set is_admin = true`);
  await pg.applyMigrations(db);   // owner recorded
  const other = await signedIn(db, 'x@example.test', 'Fake Other', { admin: true });
  await other.A.renderAdminProfiles();
  const oi = other.A.state().adminRows.findIndex(r => r.name === 'Fake Owner');
  await other.A.adminSetAdmin(oi, false);
  assert.match(other.el('admin-profiles-content'), /league owner/);
});

test('P4 UI: captain picker lists today\'s golfers per team; picking saves through the server and refreshes the app', async () => {
  const db = await setup();
  const reloads = [];
  const extra = { loadAllData: async () => reloads.push('load'), renderAdminTeams: () => reloads.push('teams'), recordActivity: async () => reloads.push('activity'),
    getActiveTeams: () => [{ id: 1 }, { id: 2 }] };
  const admin = await signedIn(db, 'admin@example.test', 'Fake Admin', { admin: true, extra });
  const alpha = await signedIn(db, 'a@example.test', 'Fake Alpha');
  await alpha.R.register();
  await admin.C.refresh();
  let html = admin.el('mgc-admin-captains');
  assert.match(html, /Today’s captains/);
  assert.equal((html.match(/<select /g) || []).length, 2, 'only the teams in use today');
  assert.match(html, />Fake Alpha<\/option>/);
  const row = (await db.query(`select id from public.players where auth_user_id = $1`, [alpha.u.id])).rows[0].id;
  await admin.C.assign(1, row);
  html = admin.el('mgc-admin-captains');
  assert.match(html, new RegExp(`value="${row}" selected>Fake Alpha`));
  assert.match(html, /Fake Alpha is captain of Team 1 today\./);
  assert.ok(reloads.includes('load') && reloads.includes('teams') && reloads.includes('activity'));
  // the captain sees it on their home screen
  await alpha.C.refresh();
  assert.match(alpha.el('mgc-captain-today'), /You’re captain of Team 1 today\./);
  assert.match(alpha.el('mgc-admin-captains'), /Sign in with your admin email/);
  // clear
  await admin.C.assign(1, '');
  await alpha.C.refresh();
  assert.equal(alpha.el('mgc-captain-today'), '');
});

test('P4 UI: hides itself when the Phase 4 database functions are not installed (live today)', async () => {
  const db = await pg.newDb(); await pg.applyMigrations(db, '20261127120000_phase3_register_today.sql');
  const b = makeBrowser(db); const u = await b.loginAs('a@example.test');
  await pg.rpc(db, u, 'create_my_profile', ['Fake Alpha']);
  await db.query(`update public.golfer_accounts set is_admin = true`);
  const { A, C } = loadAll(b);
  await A.init(); await C.refresh();
  assert.equal(C.state().available, false);
  assert.equal(b.els['mgc-admin-captains'].innerHTML, '');
  assert.equal(b.els['mgc-captain-today'].innerHTML, '');
});

test('P4 hook: daily reset no longer clears teams.captain_id; resets only rosters submitted before today', async () => {
  const src = index().decls.get('resetDailyGameIfNeeded');
  const end = src.indexOf("'Daily reset teams'");
  const teams = src.slice(src.lastIndexOf(".from('teams')", end), end);
  assert.doesNotMatch(teams, /captain_id/);
  assert.match(teams, /roster_submitted: false/);
  assert.match(teams, /\.or\(`roster_submitted_at\.is\.null,roster_submitted_at\.lt\."\$\{startOfToday\.toISOString\(\)\}"`\)/);
  const html = index().html;
  assert.match(html, /<div id="mgc-admin-captains"><\/div>/);
  assert.match(html, /<div id="mgc-captain-today"><\/div>/);
  assert.match(html, /<script src="mgc-captains\.js"><\/script>/);
  assert.match(html, /if\(t==='teams' && window\.MGCCaptains\) MGCCaptains\.refresh\(\);/);
});
