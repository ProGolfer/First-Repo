'use strict';
// Phase 5 — browser side: the REAL bell functions from netlify/index.html plus netlify/mgc-notify.js, against the
// real Phase 5 database functions in a throwaway PGlite database. Fake golfers and fake notifications only.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const pg = require('./helpers/pg.cjs');
const { makeBrowser } = require('./helpers/fake-client.cjs');
const { loadApp, index } = require('./helpers/load-app.cjs');

const NOTIFY_JS = fs.readFileSync(path.join(__dirname, '../netlify/mgc-notify.js'), 'utf8');
const NOW = new Date().toISOString();
const BELL = ['NOTIFICATIONS_KEY', 'NOTIFICATIONS_CLEARED_KEY', 'NOTIFICATIONS_READ_KEY', 'NOTIFICATIONS_ANNOUNCED_KEY', 'ADMIN_DEVICE_KEY',
  'NOTIFICATIONS_TABLE', 'NOTIFICATIONS_KEEP_DAYS', 'NOTIFICATIONS_CLEARED_BEFORE_KEY', 'ADMIN_DEVICE_ID_KEY', 'notificationDbAvailable',
  'notificationLastError', 'isAdminDevice', 'getAdminDeviceId', 'getDeviceScopedKey', 'getIdSet', 'saveIdSet', 'addToIdSet',
  'getReadNotificationRemoteIds', 'addReadNotificationRemoteIds', 'getAnnouncedNotificationRemoteIds', 'addAnnouncedNotificationRemoteIds',
  'getClearedNotificationRemoteIds', 'addClearedNotificationRemoteIds', 'normalizeNotification', 'getNotifications', 'saveNotifications',
  'syncNotificationsFromDb', 'markNotificationRead', 'markAllNotificationsRead', 'clearAllNotifications', 'updateNotificationBadge',
  'renderNotificationCenter', 'escapeHtml', 'timeAgo', 'shouldAutoAnnounceNotifications', 'toggleNotificationCenter'];

function fakeDoc() {
  const els = {};
  const mk = id => ({ id, innerHTML: '', textContent: '', style: {}, classList: { s: new Set(), add(c) { this.s.add(c); }, remove(c) { this.s.delete(c); }, toggle(c, f) { (f ?? !this.s.has(c)) ? this.s.add(c) : this.s.delete(c); }, contains(c) { return this.s.has(c); } }, addEventListener() {} });
  for (const id of ['notification-list', 'top-pending-badge', 'admin-mini-notifications', 'notification-panel', 'mgc-alerts-card', 'mgc-push-row']) els[id] = mk(id);
  return { els, getElementById: id => els[id] || null, createElement: () => mk(null), body: { appendChild(n) { if (n.id) els[n.id] = n; } }, head: { appendChild() {} } };
}

// Legacy tables-API stub for the not-signed-in path: records what the app asked for.
function tableClient(rows) {
  const asked = [];
  const q = { filters: {} };
  const b = {
    select() { return b; }, in(c, v) { q.filters.in = [c, v]; return b; }, gte(c, v) { q.filters.gte = [c, v]; return b; },
    order() { return b; }, limit() { return b; },
    then(res) { asked.push(JSON.parse(JSON.stringify(q.filters))); const [, t] = q.filters.in; const since = q.filters.gte?.[1] || '';
      return Promise.resolve({ data: rows.filter(r => t.includes(r.target) && r.created_at >= since), error: null }).then(res); }
  };
  return { asked, client: { from: () => b, rpc: async n => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.' + n } }) } };
}

function device({ supabaseClient, accounts, extra = {} }) {
  const document = fakeDoc();
  const app = loadApp(BELL, { document, setTimeout, Promise, URL, URLSearchParams, refreshNotificationDebugPanel() {}, formatError: e => String(e?.message || e),
    showToast() {}, playNotificationSound() {}, showBrowserNotification() {}, ...extra });
  const ctx = app.ctx;
  ctx.window = ctx; ctx.supabaseClient = supabaseClient; ctx.MGCAccounts = accounts; ctx.location = { origin: 'https://x.test', search: '', href: 'https://x.test/' };
  ctx.appState = { announcements: [] };
  vm.runInContext(NOTIFY_JS, ctx, { filename: 'mgc-notify.js' });
  return { ctx, document, N: ctx.MGCNotify, list: () => vm.runInContext('getNotifications()', ctx), badge: () => document.els['top-pending-badge'].textContent };
}

test('P5 UI (not signed in): golfer phones skip admin-only alerts, hide old ones, and Clear All sticks', async () => {
  const rows = [
    { id: 1, type: 'registration', title: '👤 New Registration', message: 'Fake is waiting', target: 'admin', created_at: NOW },
    { id: 2, type: 'announcement', title: '📢 Shotgun 8am', message: 'Be early', target: 'all', created_at: NOW },
    { id: 3, type: 'announcement', title: '📢 Old', message: 'July news', target: 'all', created_at: '2026-07-08T20:00:00Z' }
  ];
  const t = tableClient(rows);
  const d = device({ supabaseClient: t.client, accounts: { isLinked: () => false } });
  await d.ctx.syncNotificationsFromDb({});
  assert.deepEqual(t.asked[0].in, ['target', ['all']], 'a golfer phone no longer loads admin rows');
  assert.ok(t.asked[0].gte, 'only the last 14 days are loaded');
  assert.deepEqual(d.list().map(n => n.remoteId), [2]);
  assert.equal(d.badge(), 1);
  await d.ctx.clearAllNotifications();
  assert.equal(d.badge(), 0);
  await d.ctx.syncNotificationsFromDb({});
  assert.deepEqual(d.list(), [], 'still cleared after the next refresh');
  // admin device still gets admin alerts
  const t2 = tableClient(rows);
  const a = device({ supabaseClient: t2.client, accounts: { isLinked: () => false } });
  a.ctx.localStorage.setItem('gmg_admin_device', 'true');
  await a.ctx.syncNotificationsFromDb({});
  assert.deepEqual(t2.asked[0].in, ['target', ['admin', 'all']]);
  assert.deepEqual(a.list().map(n => n.remoteId).sort(), [1, 2]);
});

test('P5 UI: bell text is escaped (golfer names come from a public form)', async () => {
  const rows = [{ id: 9, type: 'announcement', title: '<img src=x onerror=alert(1)>', message: '<b>hi</b>', target: 'all', created_at: NOW }];
  const d = device({ supabaseClient: tableClient(rows).client, accounts: { isLinked: () => false } });
  await d.ctx.syncNotificationsFromDb({});
  const html = d.document.els['notification-list'].innerHTML;
  assert.doesNotMatch(html, /<img|<b>/);
  assert.match(html, /&lt;img/);
});

async function setupDb() {
  const db = await pg.newDb(); await pg.applyMigrations(db);
  await db.exec(`create or replace function public._mgc_now() returns timestamptz language sql stable as $$ select now() $$`);
  return db;
}
const browsers = new Map();   // one fake auth server per database (same golfer can sign in on several devices)
async function signedInDevice(db, email, name, { admin = false, extra } = {}) {
  if (!browsers.has(db)) browsers.set(db, new Map());
  const known = browsers.get(db);
  const b = makeBrowser(db);
  let u;
  if (known.has(email)) u = b.useUser(known.get(email));
  else { u = await b.loginAs(email); known.set(email, u); }
  const exists = (await db.query('select 1 from public.golfer_accounts where auth_user_id = $1', [u.id])).rows.length;
  if (!exists) await pg.rpc(db, u, 'create_my_profile', [name]);
  if (admin) await db.query(`update public.golfer_accounts set is_admin = true where auth_user_id = $1`, [u.id]);
  const d = device({ supabaseClient: b.client, accounts: { isLinked: () => true, isAdmin: () => admin }, extra });
  return { ...d, u, b };
}

test('P5 UI (signed in): read and Clear All follow the golfer to every device; admin rows stay admin-only', async () => {
  const db = await setupDb();
  await db.query(`insert into public.notifications (type, title, message, target) values ('registration','👤 New Registration','Fake waiting','admin'),
    ('announcement','📢 A','one','all'), ('announcement','📢 B','two','all')`);
  const phone = await signedInDevice(db, 'a@example.test', 'Fake Alpha');
  const pc = await signedInDevice(db, 'a@example.test', 'Fake Alpha');
  await phone.ctx.syncNotificationsFromDb({});
  assert.deepEqual(phone.list().map(n => n.title).sort(), ['📢 A', '📢 B']);
  assert.equal(phone.badge(), 2);
  const a = phone.list().find(n => n.title === '📢 A');
  await phone.ctx.markNotificationRead(a.id);
  await new Promise(r => setTimeout(r, 30));
  await pc.ctx.syncNotificationsFromDb({});
  assert.equal(pc.badge(), 1, 'read on the phone = read on the PC');
  await pc.ctx.clearAllNotifications();
  await phone.ctx.syncNotificationsFromDb({});
  assert.deepEqual(phone.list(), [], 'Clear All on the PC clears the phone too');
  const admin = await signedInDevice(db, 'admin@example.test', 'Fake Admin', { admin: true });
  await admin.ctx.syncNotificationsFromDb({});
  assert.ok(admin.list().some(n => n.title === '👤 New Registration'));
  assert.equal((await db.query('select count(*)::int c from public.notifications where is_read')).rows[0].c, 0, 'shared rows untouched');
});

test('P5 UI: an announcement posts a linked notification; tapping it opens the announcement', async () => {
  const db = await setupDb();
  const admin = await signedInDevice(db, 'admin@example.test', 'Fake Admin', { admin: true });
  const out = await admin.N.saveAnnouncement({ title: 'Frost delay', message: 'Tee times pushed 30 minutes.', priority: 'important', expires_at: null }, '', true);
  assert.ok(out.id && out.notification_id);
  const golfer = await signedInDevice(db, 'g@example.test', 'Fake Golfer');
  golfer.ctx.appState.announcements = (await pg.run(db, null, 'select * from public.announcements'));
  await golfer.ctx.syncNotificationsFromDb({});
  const n = golfer.list()[0];
  assert.equal(n.announcementId, out.id);
  assert.match(golfer.document.els['notification-list'].innerHTML, /Open announcement →/);
  await golfer.ctx.markNotificationRead(n.id);
  const sheet = golfer.document.els['mgc-ann-sheet'];
  assert.ok(sheet && sheet.classList.contains('open'));
  assert.match(sheet.innerHTML, /Frost delay/);
  assert.match(sheet.innerHTML, /Tee times pushed 30 minutes\./);
  assert.match(sheet.innerHTML, /Important/);
  // non-admin cannot publish
  await assert.rejects(golfer.N.saveAnnouncement({ title: 'x', message: 'y' }, '', true), /Only admins/);
  // without the Phase 5 functions the old path runs (returns false)
  const old = device({ supabaseClient: tableClient([]).client, accounts: { isLinked: () => true, isAdmin: () => true } });
  assert.equal(await old.N.saveAnnouncement({ title: 'x', message: 'y' }, '', true), false);
});

// A fake phone browser for the alerts card.
function phoneEnv({ ua = 'Mozilla/5.0 (Linux; Android 14) Chrome/131', perm = 'default', standalone = false, push = true } = {}) {
  const saved = { subscribeOpts: null, unsub: 0, shown: [] };
  let sub = null;
  const pushManager = {
    getSubscription: async () => sub,
    subscribe: async opts => { saved.subscribeOpts = opts; sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/fake-' + Math.random().toString(16).slice(2),
      toJSON() { return { endpoint: this.endpoint, keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } }; }, unsubscribe: async () => { saved.unsub++; sub = null; return true; } }; return sub; }
  };
  const reg = { pushManager, showNotification: async (t, o) => saved.shown.push([t, o]) };
  const Notification = { permission: perm, requestPermission: async () => (Notification.permission = 'granted') };
  const navigator = { userAgent: ua, platform: 'Linux', maxTouchPoints: 5, standalone,
    serviceWorker: push ? { getRegistration: async () => reg, register: async () => reg, ready: Promise.resolve(reg), addEventListener() {} } : undefined };
  const extra = { navigator, Notification, matchMedia: () => ({ matches: standalone }), atob: s => Buffer.from(s, 'base64').toString('binary'), MGC_PUSH_PUBLIC_KEY: 'BPu' + 'x'.repeat(84) };
  if (push) extra.PushManager = function () {};
  return { extra, saved };
}

test('P5 UI: "Turn on alerts" asks only after a tap, saves this phone for the golfer, and can be turned off', async () => {
  const db = await setupDb();
  const { extra, saved } = phoneEnv();
  const d = await signedInDevice(db, 'a@example.test', 'Fake Alpha', { extra });
  await d.N.refresh();
  assert.equal(d.N._html.cardState(), 'offer');
  assert.match(d.document.els['mgc-alerts-card'].innerHTML, /Turn on alerts/);
  assert.equal(extra.Notification.permission, 'default', 'nothing asked before the tap');
  assert.equal(await d.N.enablePush(), true);
  assert.equal(saved.subscribeOpts.userVisibleOnly, true);
  assert.equal(saved.subscribeOpts.applicationServerKey.length, 65, 'VAPID public key passed as bytes');
  assert.equal((await db.query('select count(*)::int c from public.push_subscriptions where auth_user_id = $1', [d.u.id])).rows[0].c, 1);
  assert.match(d.document.els['mgc-push-row'].innerHTML, /Alerts on this phone: <b>On<\/b>/);
  assert.equal(saved.shown[0][0], 'Alerts are on ✅');
  await d.N.disablePush();
  assert.equal(saved.unsub, 1);
  assert.equal((await db.query('select count(*)::int c from public.push_subscriptions')).rows[0].c, 0);
});

test('P5 UI: iPhone in Safari gets Add-to-Home-Screen steps; blocked phones get settings help; signed out = sign in', async () => {
  const db = await setupDb();
  const ios = phoneEnv({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Safari/604.1', push: false });
  const d1 = await signedInDevice(db, 'i@example.test', 'Fake Iphone', { extra: ios.extra });
  await d1.N.refresh();
  assert.equal(d1.N._html.cardState(), 'ios');
  assert.match(d1.document.els['mgc-alerts-card'].innerHTML, /Add to Home Screen/);
  const iosApp = phoneEnv({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X)', standalone: true });
  const d2 = await signedInDevice(db, 'i@example.test', 'Fake Iphone', { extra: iosApp.extra });
  await d2.N.refresh();
  assert.equal(d2.N._html.cardState(), 'offer', 'Home Screen app on iOS 16.4+ can turn alerts on');
  const blocked = phoneEnv({ perm: 'denied' });
  const d3 = await signedInDevice(db, 'b@example.test', 'Fake Bravo', { extra: blocked.extra });
  await d3.N.refresh();
  assert.equal(d3.N._html.cardState(), 'blocked');
  d3.N.snooze(7);
  assert.equal(d3.N._html.cardState(), 'hidden', 'Not now hides it for a week');
  const out = device({ supabaseClient: tableClient([]).client, accounts: { isLinked: () => false }, extra: phoneEnv().extra });
  assert.equal(out.N._html.cardState(), 'signin');
  // before the migration is live (functions missing) the card stays hidden for signed-in golfers
  const pre = device({ supabaseClient: tableClient([]).client, accounts: { isLinked: () => true, isAdmin: () => false }, extra: phoneEnv().extra });
  await pre.N.refresh();
  assert.equal(pre.N._html.cardState(), 'hidden');
});

test('P5: index.html hooks are in place and the scoring code is not referenced by the new module', () => {
  const { html } = index();
  assert.match(html, /<div id="mgc-alerts-card"><\/div>/);
  assert.match(html, /<div id="mgc-push-row"><\/div>/);
  assert.match(html, /onclick="clearAllNotifications\(\)">Clear All</);
  assert.match(html, /<link rel="manifest" href="\/manifest.json">/);
  assert.ok(html.indexOf('mgc-push-config.js') < html.indexOf('mgc-notify.js'));
  assert.doesNotMatch(NOTIFY_JS, /calculateHolePoints|scoreToPoints|getTeamMoneyTotals|getRunningTotal|live_team_scores|game_history/);
  const sw = fs.readFileSync(path.join(__dirname, '../netlify/mgc-sw.js'), 'utf8');
  assert.doesNotMatch(sw, /addEventListener\('fetch'/, 'service worker never intercepts page loads');
});
