// Network-first service worker: always tries to get the newest app version, falls back to cache offline.
// live (/liftlog/) and staging (/liftlog/staging/) share one origin: each keeps its own cache
const SCOPE = new URL(self.registration.scope).pathname;
const CACHE = 'liftlog-v38@' + SCOPE;
const isOwn = k => k.endsWith('@' + SCOPE) || !k.includes('@');  // '@'-less names are caches from before the split
const SHELL = ['./', 'index.html', 'styles.css', 'config.js', 'api.js', 'icons.js', 'trainstyle.js', 'builder.js', 'expicker.js', 'pdfimport.js', 'sheetimport.js', 'pdfwrite.js', 'export.js', 'schedule.js', 'coach.js', 'app.js', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE && isOwn(k)).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (!url.pathname.startsWith(SCOPE) || (!SCOPE.includes('/staging/') && url.pathname.includes('/staging/'))) return;  // staging has its own worker
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then(res => { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return res; })
      .catch(() => caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true }).then(r => r || c.match('index.html'))))
  );
});
