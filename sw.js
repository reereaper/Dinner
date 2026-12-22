// Always opens the newest version of the app, shows the dinner notifications, and opens the app when one is tapped.
let updating = false;
self.addEventListener('install', () => { updating = !!self.registration.active; self.skipWaiting(); });
self.addEventListener('activate', e => e.waitUntil((async () => {
  await self.clients.claim();
  if (updating) for (const c of await self.clients.matchAll({ type: 'window' })) c.navigate(c.url).catch(() => {});
})()));
self.addEventListener('fetch', e => {
  if (e.request.mode === 'navigate') e.respondWith(fetch(e.request.url, { cache: 'no-store' }).catch(() => fetch(e.request)));
});
self.addEventListener('push', e => {
  let m = {};
  try { m = e.data.json(); } catch (x) {}
  e.waitUntil(self.registration.showNotification(m.title || 'Our big dinner', { body: m.body || '', tag: m.tag || 'dinner', icon: 'icon.png', data: m.go === 'try' ? 'try' : '' }));
});
self.addEventListener('notificationclick', e => {
  const go = e.notification.data === 'try' ? 'try' : '';
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(w => {
    if (!w.length) return self.clients.openWindow(go ? './?try=1' : './');
    if (go) w[0].postMessage(go);
    return w[0].focus();
  }));
});
