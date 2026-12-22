// Shows the dinner notifications and opens the app when one is tapped.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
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
