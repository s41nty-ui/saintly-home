const CACHE = 'saintly-home-v18';
const FILES = ['./', 'manifest.webmanifest', 'vendor/tailwind.js', 'vendor/supabase.js', 'vendor/libre-caslon.woff2', 'vendor/hanken.woff2', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-180.png', 'icons/saint.png', 'icons/mam.png', 'icons/izzy.png', 'icons/isaac.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('saintly-home-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
// Use the newest version when online; fall back to the saved copy when offline.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy))); }
    return r;
  }).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) || (e.request.mode === 'navigate' ? caches.match('./') : Response.error())));
});
// Notifications sent by Supabase (supabase-notify.ts).
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(d.title || 'The Saintly Home', { body: d.body || '', icon: 'icons/icon-192.png', badge: 'icons/saint.png', tag: d.tag, data: { url: d.url || '' } }));
});
// Tapping one opens the app on the right tab.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const go = (e.notification.data && e.notification.data.url) || '';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    const c = cs.find(c => c.url.startsWith(self.registration.scope));
    if (c) { c.postMessage({ go }); return c.focus(); }
    return self.clients.openWindow(self.registration.scope + go);
  }));
});
