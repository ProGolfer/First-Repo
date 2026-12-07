'use strict';
// Phase 5 — notifications that clear, announcements -> notifications, phone alert subscriptions (database side).
// Throwaway PGlite database, fake golfers and fake notifications only.
const test = require('node:test');
const assert = require('node:assert/strict');
const pg = require('./helpers/pg.cjs');

const NOW = '2026-11-28T15:00:00Z';   // Sat Nov 28, 10:00 AM ET
async function setNow(db, iso) {
  await db.exec(`create or replace function public._mgc_now() returns timestamptz language sql stable as $$ select '${iso}'::timestamptz $$`);
}
async function golfer(db, email, name) { const u = await pg.newUser(db, email); await pg.rpc(db, u, 'create_my_profile', [name]); return u; }
const count = async (db, t, where = '') => Number((await db.query(`select count(*)::int c from public.${t} ${where}`)).rows[0].c);
async function addNote(db, { type = 'registration', title = '👤 New Registration', message = 'Fake is waiting for approval.', target = 'admin', at = NOW } = {}) {
  return (await db.query(`insert into public.notifications (type, title, message, target, created_at) values ($1,$2,$3,$4,$5) returning id`,
    [type, title, message, target, at])).rows[0].id;
}

// Production today: 46 admin "New Registration" rows going back to July, none marked read.
async function setup() {
  const db = await pg.newDb();
  for (let i = 0; i < 46; i++) await addNote(db, { at: new Date(Date.parse('2026-07-08T20:00:00Z') + i * 3.3 * 86400e3).toISOString() });
  await pg.applyMigrations(db, '20261127120000_phase3_register_today.sql');
  const admin = await pg.newUser(db, 'admin@example.test');
  await pg.rpc(db, admin, 'create_my_profile', ['Fake Admin']);
  await db.query(`update public.golfer_accounts set is_admin = true where auth_user_id = $1`, [admin.id]);
  const before = (await db.query('select * from public.notifications order by id')).rows;
  await pg.applyMigrations(db);
  await setNow(db, NOW);
  const alpha = await golfer(db, 'a@example.test', 'Fake Alpha');
  const bravo = await golfer(db, 'b@example.test', 'Fake Bravo');
  return { db, admin, alpha, bravo, before };
}
const mine = (db, u, n) => pg.rpc(db, u, 'my_notifications', n === undefined ? [] : [n]);
const sub = (i) => [`https://fcm.googleapis.com/fcm/send/fake-endpoint-${i}`, 'B'.repeat(87), 'a'.repeat(22), 'Mozilla/5.0 (Linux; Android 14) Chrome/131'];

test('P5: existing notification rows are untouched; new column is empty; old rows are not deleted', async () => {
  const { db, before } = await setup();
  const after = (await db.query('select id, type, title, message, target, is_read, created_at from public.notifications order by id')).rows;
  assert.equal(after.length, 46);
  assert.deepEqual(after, before);
  assert.equal(await count(db, 'notifications', 'where announcement_id is not null'), 0);
});

test('P5: anonymous visitors can read announcements but nothing else new, and cannot run the functions', async () => {
  const { db } = await setup();
  assert.deepEqual(await pg.run(db, null, 'select * from public.announcements'), []);
  await assert.rejects(pg.run(db, null, `insert into public.announcements (title, message) values ('x','y')`), /permission denied/);
  for (const t of ['notification_reads', 'notification_state', 'push_subscriptions']) {
    await assert.rejects(pg.run(db, null, `select * from public.${t}`), /permission denied/, t);
  }
  for (const [fn, args] of [['my_notifications', []], ['mark_notification_read', [1]], ['clear_all_notifications', []],
    ['admin_save_announcement', [null, 'T', 'M', 'normal', null, true]], ['save_push_subscription', sub(1)], ['push_targets', [1]]]) {
    assert.match(await pg.rpcErr(db, null, fn, args) || '', /permission denied/, fn);
  }
});

test('P5: signed-in golfers cannot touch the private tables or the Edge Function helpers', async () => {
  const { db, alpha, admin } = await setup();
  for (const u of [alpha, admin]) {
    for (const t of ['notification_reads', 'notification_state', 'push_subscriptions']) {
      await assert.rejects(pg.run(db, u, `select * from public.${t}`), /permission denied/, t);
    }
    await assert.rejects(pg.run(db, u, `update public.announcements set title = 'hacked'`), /permission denied/);
    assert.match(await pg.rpcErr(db, u, 'push_targets', [1]) || '', /permission denied/);
    assert.match(await pg.rpcErr(db, u, 'push_report', [1, 'gone']) || '', /permission denied/);
  }
});

test('P5: golfers only get notifications meant for them; nothing older than 14 days', async () => {
  const { db, admin, alpha } = await setup();
  const r1 = await mine(db, alpha);
  assert.equal(r1.unread, 0, 'golfers no longer get the admin-only registration alerts');
  assert.deepEqual(r1.items, []);
  const a = await mine(db, admin, 100);
  // 46 rows from Jul 8 every 3.3 days -> only the ones in the last 14 days before Nov 28 show
  const cutoff = Date.parse(NOW) - 14 * 86400e3;
  const expected = (await db.query('select count(*)::int c from public.notifications where created_at > $1', [new Date(cutoff).toISOString()])).rows[0].c;
  assert.ok(expected > 0 && expected < 46);
  assert.equal(a.items.length, expected);
  assert.equal(a.unread, expected);
  assert.equal(a.keep_days, 14);
  await addNote(db, { type: 'announcement', title: '📢 Shotgun 8am', message: 'Be early', target: 'all' });
  assert.equal((await mine(db, alpha)).unread, 1);
  assert.equal((await mine(db, admin, 100)).unread, expected + 1);
});

test('P5: mark one read, mark all read, clear one, clear all — saved per golfer, not per device', async () => {
  const { db, alpha, bravo } = await setup();
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push(await addNote(db, { type: 'announcement', title: 'T' + i, target: 'all', at: new Date(Date.parse(NOW) - (3 - i) * 60e3).toISOString() }));
  await pg.rpc(db, alpha, 'mark_notification_read', [ids[0]]);
  let r = await mine(db, alpha);
  assert.equal(r.unread, 2);
  assert.equal(r.items.find(n => n.id === ids[0]).is_read, true);
  assert.equal((await mine(db, bravo)).unread, 3, 'Bravo is not affected by Alpha');
  await pg.rpc(db, alpha, 'clear_notification', [ids[1]]);
  r = await mine(db, alpha);
  assert.deepEqual(r.items.map(n => n.id).sort(), [ids[0], ids[2]].sort());
  await pg.rpc(db, alpha, 'mark_all_notifications_read');
  assert.equal((await mine(db, alpha)).unread, 0);
  await pg.rpc(db, alpha, 'clear_all_notifications');
  assert.deepEqual((await mine(db, alpha)).items, []);
  // something new after Clear all shows up again, unread
  await setNow(db, '2026-11-28T15:05:00Z');
  const fresh = await addNote(db, { type: 'announcement', title: 'New', target: 'all', at: '2026-11-28T15:05:00Z' });
  r = await mine(db, alpha);
  assert.deepEqual(r.items.map(n => n.id), [fresh]);
  assert.equal(r.unread, 1);
  // the shared rows themselves were never changed
  assert.equal(await count(db, 'notifications', 'where is_read'), 0);
  assert.equal(await count(db, 'notifications'), 46 + 4);
});

test('P5: a golfer cannot mark or clear a notification they cannot see', async () => {
  const { db, alpha } = await setup();
  const adminOnly = await addNote(db, {});
  assert.match(await pg.rpcErr(db, alpha, 'mark_notification_read', [adminOnly]) || '', /not_found/);
  assert.match(await pg.rpcErr(db, alpha, 'clear_notification', [999999]) || '', /not_found/);
});

test('P5: posting an announcement creates a linked notification for every golfer; only admins can post', async () => {
  const { db, admin, alpha } = await setup();
  assert.match(await pg.rpcErr(db, alpha, 'admin_save_announcement', [null, 'Hi', 'There', 'normal', null, true]) || '', /not_admin/);
  const out = await pg.rpc(db, admin, 'admin_save_announcement', [null, 'Frost delay', 'Tee times pushed 30 minutes.', 'important', null, true]);
  assert.ok(out.id && out.notification_id);
  const ann = (await pg.run(db, alpha, 'select title, message, priority, pinned, created_by from public.announcements')).at(0);
  assert.deepEqual(ann, { title: 'Frost delay', message: 'Tee times pushed 30 minutes.', priority: 'important', pinned: false, created_by: 'Fake Admin' });
  const n = (await mine(db, alpha)).items[0];
  assert.equal(n.type, 'announcement');
  assert.equal(n.title, '📢 Frost delay');
  assert.equal(n.announcement_id, out.id);
  assert.equal(n.is_read, false);
  // edit without notifying: no second notification
  await pg.rpc(db, admin, 'admin_save_announcement', [out.id, 'Frost delay', 'Now 45 minutes.', 'important', null, false]);
  assert.equal(await count(db, 'notifications', "where type = 'announcement'"), 1);
  // pin, then delete: the notification stays but its link empties
  assert.deepEqual(await pg.rpc(db, admin, 'admin_set_announcement_pinned', [out.id, true]), { id: out.id, pinned: true });
  await pg.rpc(db, admin, 'admin_delete_announcement', [out.id]);
  assert.equal(await count(db, 'announcements'), 0);
  assert.equal((await mine(db, alpha)).items[0].announcement_id, null);
  // validation
  assert.match(await pg.rpcErr(db, admin, 'admin_save_announcement', [null, ' ', 'x', 'normal', null, false]) || '', /title_and_message_required/);
  assert.match(await pg.rpcErr(db, admin, 'admin_save_announcement', [null, 'x', 'y', 'bogus', null, false]) || '', /bad_priority/);
  assert.match(await pg.rpcErr(db, admin, 'admin_save_announcement', [null, 'x', 'y', 'normal', '2026-11-01T00:00:00Z', false]) || '', /expires_in_past/);
});

test('P5: phone subscriptions are tied to the signed-in golfer, validated, and capped at 10 devices', async () => {
  const { db, alpha, bravo } = await setup();
  assert.deepEqual(await pg.rpc(db, alpha, 'save_push_subscription', sub(1)), { subscribed: true, devices: 1 });
  assert.deepEqual(await pg.rpc(db, alpha, 'my_push_status'), { devices: 1 });
  assert.match(await pg.rpcErr(db, alpha, 'save_push_subscription', ['http://evil.example/x', 'B'.repeat(87), 'a'.repeat(22), 'ua']) || '', /bad_subscription/);
  assert.match(await pg.rpcErr(db, alpha, 'save_push_subscription', [sub(2)[0], 'short', 'a'.repeat(22), 'ua']) || '', /bad_subscription/);
  // Bravo signs in on Alpha's phone: that phone now belongs to Bravo
  await pg.rpc(db, bravo, 'save_push_subscription', sub(1));
  assert.deepEqual(await pg.rpc(db, alpha, 'my_push_status'), { devices: 0 });
  assert.deepEqual(await pg.rpc(db, bravo, 'my_push_status'), { devices: 1 });
  // Alpha cannot remove Bravo's phone
  assert.deepEqual(await pg.rpc(db, alpha, 'delete_push_subscription', [sub(1)[0]]), { removed: 0 });
  for (let i = 10; i < 22; i++) { await db.query(`select 1`); await pg.rpc(db, alpha, 'save_push_subscription', sub(i)); }
  assert.deepEqual(await pg.rpc(db, alpha, 'my_push_status'), { devices: 10 });
  assert.deepEqual(await pg.rpc(db, bravo, 'delete_push_subscription', [sub(1)[0]]), { removed: 1 });
});

test('P5: push_targets sends admin alerts only to admins, everything else to everyone; read ones are skipped', async () => {
  const { db, admin, alpha, bravo } = await setup();
  await pg.rpc(db, admin, 'save_push_subscription', sub(1));
  await pg.rpc(db, alpha, 'save_push_subscription', sub(2));
  await pg.rpc(db, bravo, 'save_push_subscription', sub(3));
  const reg = await addNote(db, {});
  const t1 = await pg.rpc(db, 'service', 'push_targets', [reg]);
  assert.deepEqual(t1.subscriptions.map(s => s.endpoint), [sub(1)[0]]);
  const { notification_id: nid } = await pg.rpc(db, admin, 'admin_save_announcement', [null, 'Hi all', 'Fake message', 'normal', null, true]);
  let t2 = await pg.rpc(db, 'service', 'push_targets', [nid]);
  assert.deepEqual(t2.subscriptions.map(s => s.endpoint), [sub(1)[0], sub(2)[0], sub(3)[0]]);
  assert.ok(t2.notification.announcement_id);
  await pg.rpc(db, bravo, 'mark_notification_read', [nid]);
  t2 = await pg.rpc(db, 'service', 'push_targets', [nid]);
  assert.deepEqual(t2.subscriptions.map(s => s.endpoint), [sub(1)[0], sub(2)[0]]);
  // reports: 5 failures -> skipped; gone -> removed
  const alphaSubId = t2.subscriptions[1].id;
  for (let i = 0; i < 5; i++) await pg.rpc(db, 'service', 'push_report', [alphaSubId, 'error']);
  t2 = await pg.rpc(db, 'service', 'push_targets', [nid]);
  assert.deepEqual(t2.subscriptions.map(s => s.endpoint), [sub(1)[0]]);
  await pg.rpc(db, 'service', 'push_report', [t2.subscriptions[0].id, 'gone']);
  assert.equal(await count(db, 'push_subscriptions'), 2);
  assert.deepEqual((await pg.rpc(db, 'service', 'push_targets', [987654])).subscriptions, []);
});
