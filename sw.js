/* Einstein Math service worker — caches app shell + curriculum + panels for offline play */
const CACHE = 'einstein-math-v2.9.1';
// W1b: on-device comic-avatar model (~40 MB) is cached on first use only, and kept across app versions
const MODEL_CACHE = 'einstein-math-models-v1';
// X2: subject packs (data/subjects/<id>.json). math is precached (default subject, offline after first visit);
// any other pack is cached here on first use, served cache-first and refreshed in the background when online
const PACK_CACHE = 'einstein-math-packs-v1';
// Heavy slow-changing vendor libraries & narrated audio: cached lazily on first use and kept across app versions
const VENDOR_CACHE = 'einstein-math-vendor-v1';
const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/theme.css',
  './css/comic.css',
  './vendor/fonts/5431535aff_css2.css',
  './vendor/fonts/042b255167_X7n64b87HvSqjb_WIi2yDCRwoQ_k7367_DWs89Xg.woff2',
  './vendor/fonts/2565db8a3e_tDbv2o-flEEny0FZhsfKu5WU4zr3E_BX0PnT8RD8.woff2',
  './vendor/fonts/2a30139e9e_XRXV3I6Li01BKofIO-aBTMnFcQIG.woff2',
  './vendor/fonts/3cce17b1d9_XRXV3I6Li01BKofIOuaBTMnFcQIG.woff2',
  './vendor/fonts/57f464a472_XRXV3I6Li01BKofINeaBTMnFcQ.woff2',
  './vendor/fonts/582d545fbe_FeVQS0BTqb0h60ACH5FQ2J5hm25mww.woff2',
  './vendor/fonts/6074d4556c_XRXV3I6Li01BKofIOOaBTMnFcQIG.woff2',
  './vendor/fonts/6104823b96_XRXV3I6Li01BKofIMeaBTMnFcQIG.woff2',
  './vendor/fonts/79a1a60a14_FeVQS0BTqb0h60ACH55Q2J5hm24.woff2',
  './vendor/fonts/7d292ef0b1_FeVQS0BTqb0h60ACH5BQ2J5hm25mww.woff2',
  './vendor/fonts/856c310c71_tDbv2o-flEEny0FZhsfKu5WU4zr3E_BX0PnT8RD8.woff2',
  './vendor/fonts/9326b4c9bf_tDbv2o-flEEny0FZhsfKu5WU4zr3E_BX0PnT8RD8.woff2',
  './vendor/fonts/a07c36cf8a_tDbv2o-flEEny0FZhsfKu5WU4zr3E_BX0PnT8RD8.woff2',
  './vendor/fonts/a1bdbbe693_X7n64b87HvSqjb_WIi2yDCRwoQ_k7367_DWg89Xg.woff2',
  './vendor/fonts/add2d251bd_tDbv2o-flEEny0FZhsfKu5WU4zr3E_BX0PnT8RD8.woff2',
  './vendor/fonts/b87346fdc7_tDbv2o-flEEny0FZhsfKu5WU4zr3E_BX0PnT8RD8.woff2',
  './vendor/fonts/c57139b317_X7n64b87HvSqjb_WIi2yDCRwoQ_k7367_DWu89Xg.woff2',
  './js/storage.js',
  './js/backup.js',
  './js/subjects.js',
  './js/space.js',
  './js/datalab-catalog.js',
  './js/comicify.js',
  './js/einstein.js',
  './js/student.js',
  './js/generators.js',
  './js/arcade.js',
  './js/app.js',
  './data/subjects/math.json',
  './assets/einstein-badge.svg',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/panels/idle.png',
  './assets/panels/explain.png',
  './assets/panels/cheer.png',
  './assets/panels/think.png',
  './assets/student/panels/think.png',
  './assets/student/panels/cheer.png',
  './assets/student/panels/explain.png',
  './assets/student/panels/idle.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) =>
      Promise.all(PRECACHE.map((u) => fetch(new Request(u, { cache: 'reload' })).then((r) => (r.ok ? cache.put(u, r) : undefined))))
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE && k !== MODEL_CACHE && k !== PACK_CACHE && k !== VENDOR_CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Network-first for HTML navigations so updates land; fall back to cache offline
  const isNav = req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html');
  // v2.5.0+: Standalone portal pages (cosmos/, data-lab/, dev-jokes/) are their own HTML documents — cache them under their own path
  // (query stripped, so ?mode= deep links share one entry) and never let them overwrite the app shell's ./index.html.
  const isSpace = url.pathname.includes('/cosmos/') || url.pathname.includes('/data-lab/') || url.pathname.includes('/dev-jokes/');
  if (isNav) {
    const spaceKey = isSpace ? new Request(url.origin + url.pathname) : null;
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          if (res && res.ok) caches.open(CACHE).then((c) => c.put(isSpace ? spaceKey : './index.html', copy));
          return res;
        })
        .catch(() => (isSpace ? caches.match(spaceKey) : caches.match('./index.html')))
    );
    return;
  }

  // Heavy slow-changing vendor libraries & narrated audio: lazy cache-first in long-lived VENDOR_CACHE.
  // Handled BEFORE the generic /data-lab/ branch so audio is not swept into the versioned CACHE.
  if (url.pathname.includes('/vendor/pglite/') || url.pathname.includes('/vendor/three/') || url.pathname.includes('/data-lab/audio/')) {
    event.respondWith(
      caches.open(VENDOR_CACHE).then((c) => c.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res && res.ok) c.put(req, res.clone());
        return res;
      })))
    );
    return;
  }

  // Standalone portal assets (cosmos/*, data-lab/* except audio, dev-jokes/*) are lazy like the sims —
  // not precached; cache-first in this version's cache on first use, replaced on the next version.
  if (isSpace) {
    event.respondWith(
      caches.open(CACHE).then((c) => c.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res && res.ok) c.put(req, res.clone());
        return res;
      })))
    );
    return;
  }

  // Subject packs: this version's precache first, then the pack cache; refresh the pack cache when online
  if (url.pathname.includes('/data/subjects/')) {
    event.respondWith(
      caches.open(CACHE).then((c) => c.match(req)).then((pre) => {
        if (pre) return pre;
        return caches.open(PACK_CACHE).then((pc) => pc.match(req).then((hit) => {
          const refresh = fetch(req).then((res) => {
            if (res && res.ok) pc.put(req, res.clone());
            return res;
          });
          if (hit) {
            event.waitUntil(refresh.catch(() => {}));
            return hit;
          }
          return refresh;
        }));
      })
    );
    return;
  }

  // X4: physics sim code (js/sims/*) is lazy — never precached, so math-only visits don't download it.
  // Cache-first in this version's cache on first use (offline after the first lab), replaced on the next version.
  if (url.pathname.includes('/js/sims/')) {
    event.respondWith(
      caches.open(CACHE).then((c) => c.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res && res.ok) c.put(req, res.clone());
        return res;
      })))
    );
    return;
  }

  // Comic-avatar model files: cache-first in their own long-lived cache (never precached)
  if (url.pathname.includes('/vendor/mediapipe/')) {
    event.respondWith(
      caches.open(MODEL_CACHE).then((c) => c.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res && res.ok) c.put(req, res.clone());
        return res;
      })))
    );
    return;
  }

  // Cache-first for app shell assets; populate cache on miss when online
  event.respondWith(
    caches.match(req).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      }).catch(() => caches.match(req));
    })
  );
});
