// The app's service worker, for push messages only (bin/web-push.mjs): it shows each one and, when it is pressed,
// brings the app to what it is about. It has no fetch handler and caches nothing, so every page is the server's own
// and the app keeps updating itself.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data?.json() ?? {}; } catch { /* shown all the same: a browser insists */ }
  e.waitUntil(self.registration.showNotification(m.title || 'Channels', { body: m.body || '', tag: m.tag, icon: '/icon-192.png', data: { url: m.url || '/' } }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin);
  if (url.origin !== self.location.origin) return;
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const page = open.find((c) => !new URL(c.url).pathname.startsWith('/artifact/'));
    if (!page) return self.clients.openWindow(url.href);
    page.postMessage({ open: url.pathname + url.search });
    return page.focus().catch(() => {});
  })());
});
