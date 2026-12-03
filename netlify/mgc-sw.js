/* Money Game Central — service worker for phone alerts (web push) only.
   It does NOT cache pages or intercept requests (no fetch handler), so the app always loads fresh. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil((async () => {
  // Wipe caches left by any older worker so a stale app page cannot stay installed.
  const names = await caches.keys();
  await Promise.all(names.map(name => caches.delete(name)));
  await self.clients.claim();
})()));

self.addEventListener('push', event => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (_) { d = { body: event.data ? event.data.text() : '' }; }
  const title = d.title || 'Money Game Central';
  event.waitUntil(self.registration.showNotification(title, {
    body: d.body || '',
    tag: d.tag || 'money-game-central',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: { url: d.url || '/' },
    // "Your turn to pick": buzz pattern + stays until tapped (Android Chrome). iPhone ignores these two.
    ...(Array.isArray(d.vibrate) ? { vibrate: d.vibrate } : {}),
    ...(d.requireInteraction ? { requireInteraction: true } : {}),
    ...(d.renotify ? { renotify: true } : {})
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === self.location.origin) {
        await w.focus();
        w.postMessage({ type: 'mgc-open', url });
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});
