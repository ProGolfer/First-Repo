// send-push core logic (no Deno or Node specifics, so it can be tested locally with fake data).
// Called by the notifications insert trigger (phase5b) with { notification_id } and the shared secret header.

export const MAX_BODY = 180;

// Constant-time string compare so the webhook secret can't be guessed byte by byte.
export function safeEqual(a, b) {
  const x = String(a ?? ''), y = String(b ?? '');
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return diff === 0 && x.length > 0;
}

// Targeted alerts: where tapping goes, and how loud. "Your turn to pick" buzzes in a long pattern and stays on screen
// until tapped (Android Chrome; iPhone ignores custom vibration and requireInteraction).
export const DRAFT_VIBRATE = [300, 120, 300, 120, 700];
const OPEN_FOR = { captain: 'draft', draft_turn: 'draft', scorekeeper: 'scorecard' };

// What the phone shows. Tapping it opens the app at the announcement, the team picks, the scorecard, or the bell.
export function buildPayload(n) {
  const text = String(n.message || '').replace(/\s+/g, ' ').trim();
  const open = OPEN_FOR[n.type];
  const url = n.announcement_id ? `/?announcement=${encodeURIComponent(n.announcement_id)}&notification=${encodeURIComponent(n.id)}`
            : open ? `/?notification=${encodeURIComponent(n.id)}&open=${open}`
                   : `/?notification=${encodeURIComponent(n.id)}`;
  const loud = n.type === 'draft_turn';
  return {
    ...(loud ? { vibrate: DRAFT_VIBRATE, requireInteraction: true, renotify: true } : {}),
    title: String(n.title || 'Money Game Central').slice(0, 80),
    body: text.length > MAX_BODY ? text.slice(0, MAX_BODY - 1) + '…' : text,
    tag: n.type === 'draft_turn' ? 'mgc-draft-turn' : 'mgc-' + n.id,
    url,
    notification_id: n.id,
    announcement_id: n.announcement_id || null,
    type: n.type || 'system'
  };
}

export function notificationIdFrom(body) {
  const id = Number(body?.notification_id ?? body?.record?.id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

// deps: rpc(name, args) -> data (service role), send(subscription, payloadString, options) -> resolves or throws {statusCode}
export async function handlePush({ body, secretHeader, env, rpc, send }) {
  if (!env.PUSH_WEBHOOK_SECRET || !safeEqual(secretHeader, env.PUSH_WEBHOOK_SECRET)) return { status: 401, json: { error: 'unauthorized' } };
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return { status: 500, json: { error: 'push_not_configured' } };
  const id = notificationIdFrom(body);
  if (!id) return { status: 400, json: { error: 'notification_id_required' } };

  const targets = await rpc('push_targets', { p_notification_id: id });
  if (!targets?.notification) return { status: 200, json: { sent: 0, gone: 0, failed: 0, skipped: 'no_such_notification' } };
  const built = buildPayload(targets.notification);
  const payload = JSON.stringify(built);
  // a turn alert is useless once the pick is made: drop it if the phone can't get it within 10 minutes
  const ttl = built.type === 'draft_turn' ? 600 : 6 * 3600;
  const result = { sent: 0, gone: 0, failed: 0 };
  for (const s of targets.subscriptions || []) {
    let outcome = 'ok';
    try {
      await send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: ttl, urgency: 'high' });
      result.sent++;
    } catch (err) {
      const code = Number(err?.statusCode);
      outcome = code === 404 || code === 410 ? 'gone' : 'error';
      if (outcome === 'gone') result.gone++; else result.failed++;
    }
    try { await rpc('push_report', { p_subscription_id: s.id, p_result: outcome }); } catch (_) { /* reporting is best effort */ }
  }
  return { status: 200, json: result };
}
