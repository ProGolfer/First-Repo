'use strict';
// send-push Edge Function: core logic with fake data, plus a real web-push encryption round trip on a fake phone.
// Nothing here talks to a real push service or the live database. Keys are generated per test run and never printed.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');
const webpush = require('web-push');
const ece = require('http_ece');

const core = () => import(path.join(__dirname, '../supabase/functions/send-push/core.mjs'));
const ENV = { PUSH_WEBHOOK_SECRET: 'test-secret-' + crypto.randomBytes(8).toString('hex'), VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' };
const NOTE = { id: 42, type: 'announcement', title: '📢 Frost delay', message: 'Tee times pushed 30 minutes.', target: 'all', announcement_id: 7 };

function fakeRpc(subs, note = NOTE) {
  const reports = [];
  return { reports, rpc: async (name, args) => {
    if (name === 'push_targets') return args.p_notification_id === note?.id ? { notification: note, subscriptions: subs } : { notification: null, subscriptions: [] };
    if (name === 'push_report') { reports.push([args.p_subscription_id, args.p_result]); return null; }
    throw new Error('unexpected rpc ' + name);
  } };
}

test('push: rejects calls without the shared secret, or when keys are not set', async () => {
  const { handlePush } = await core();
  const { rpc } = fakeRpc([]);
  const send = async () => { throw new Error('should not send'); };
  assert.equal((await handlePush({ body: { notification_id: 42 }, secretHeader: null, env: ENV, rpc, send })).status, 401);
  assert.equal((await handlePush({ body: { notification_id: 42 }, secretHeader: 'wrong', env: ENV, rpc, send })).status, 401);
  assert.equal((await handlePush({ body: { notification_id: 42 }, secretHeader: '', env: { ...ENV, PUSH_WEBHOOK_SECRET: '' }, rpc, send })).status, 401);
  assert.equal((await handlePush({ body: { notification_id: 42 }, secretHeader: ENV.PUSH_WEBHOOK_SECRET, env: { ...ENV, VAPID_PRIVATE_KEY: '' }, rpc, send })).status, 500);
  assert.equal((await handlePush({ body: {}, secretHeader: ENV.PUSH_WEBHOOK_SECRET, env: ENV, rpc, send })).status, 400);
});

test('push: sends to every phone, removes phones that are gone (410/404), counts other failures', async () => {
  const { handlePush } = await core();
  const subs = [1, 2, 3, 4].map(i => ({ id: i, endpoint: `https://push.example.test/${i}`, p256dh: 'k' + i, auth: 'a' + i }));
  const { rpc, reports } = fakeRpc(subs);
  const sent = [];
  const send = async (sub, payload, opts) => {
    sent.push({ sub, payload: JSON.parse(payload), opts });
    if (sub.endpoint.endsWith('/2')) throw Object.assign(new Error('gone'), { statusCode: 410 });
    if (sub.endpoint.endsWith('/3')) throw Object.assign(new Error('nf'), { statusCode: 404 });
    if (sub.endpoint.endsWith('/4')) throw Object.assign(new Error('busy'), { statusCode: 503 });
  };
  const out = await handlePush({ body: { type: 'INSERT', record: { id: 42 } }, secretHeader: ENV.PUSH_WEBHOOK_SECRET, env: ENV, rpc, send });
  assert.deepEqual(out, { status: 200, json: { sent: 1, gone: 2, failed: 1 } });
  assert.deepEqual(reports, [[1, 'ok'], [2, 'gone'], [3, 'gone'], [4, 'error']]);
  assert.deepEqual(sent[0].sub, { endpoint: 'https://push.example.test/1', keys: { p256dh: 'k1', auth: 'a1' } });
  assert.deepEqual(sent[0].payload, { title: '📢 Frost delay', body: 'Tee times pushed 30 minutes.', tag: 'mgc-42',
    url: '/?announcement=7&notification=42', notification_id: 42, announcement_id: 7, type: 'announcement' });
  assert.equal(sent[0].opts.urgency, 'high');
});

test('push: a missing notification sends nothing; long messages are trimmed', async () => {
  const { handlePush, buildPayload } = await core();
  const { rpc } = fakeRpc([{ id: 1, endpoint: 'https://push.example.test/1', p256dh: 'k', auth: 'a' }]);
  const out = await handlePush({ body: { notification_id: 99 }, secretHeader: ENV.PUSH_WEBHOOK_SECRET, env: ENV, rpc, send: async () => assert.fail('sent') });
  assert.equal(out.json.sent, 0);
  const p = buildPayload({ id: 5, title: '👤 New Registration', message: 'x'.repeat(500) });
  assert.equal(p.body.length, 180);
  assert.equal(p.url, '/?notification=5');
});

test('push: a real encrypted web-push message decrypts on a fake phone and carries a valid VAPID signature', async () => {
  const { buildPayload } = await core();
  const vapid = webpush.generateVAPIDKeys();                        // throwaway keys for this test only
  const phone = crypto.createECDH('prime256v1'); phone.generateKeys();
  const authSecret = crypto.randomBytes(16);
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/fake-phone', keys: { p256dh: phone.getPublicKey('base64url'), auth: authSecret.toString('base64url') } };
  const payload = JSON.stringify(buildPayload(NOTE));
  const req = webpush.generateRequestDetails(sub, payload, { vapidDetails: { subject: 'mailto:test@example.test', publicKey: vapid.publicKey, privateKey: vapid.privateKey }, TTL: 60 });
  assert.equal(req.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(req.endpoint, sub.endpoint);
  // the phone can read it
  const plain = ece.decrypt(req.body, { version: 'aes128gcm', privateKey: phone, authSecret: sub.keys.auth });
  assert.deepEqual(JSON.parse(plain.toString('utf8')), JSON.parse(payload));
  // the push service can verify who sent it
  const m = /^vapid t=([^,]+), k=(.+)$/.exec(req.headers.Authorization);
  assert.ok(m, 'VAPID authorization header');
  assert.equal(m[2], vapid.publicKey);
  const [h, b, s] = m[1].split('.');
  const claims = JSON.parse(Buffer.from(b, 'base64url').toString());
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.sub, 'mailto:test@example.test');
  const raw = Buffer.from(vapid.publicKey, 'base64url');
  const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(h + '.' + b), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
});
