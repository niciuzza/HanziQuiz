// Offline support. Cache name is tied to the same "?v=N" the rest of the app already bumps on
// every data.js/script.js/style.css change (see script.js's APP_BUILD) — registered as
// sw.js?v=N, read back here via self.location.search, so a version bump automatically busts
// this cache too with no separate process to remember.
const params = new URLSearchParams(self.location.search);
const VERSION = params.get('v') || 'dev';
const CACHE_NAME = `hanziquiz-${VERSION}`;
// Keep cached Google Fonts subsets across app version bumps so megabytes of CJK font slices
// don't have to be re-downloaded on every deploy.
const FONT_CACHE = 'hanziquiz-fonts-v1';

const CORE_ASSETS = [
  './',
  './index.html',
  `./style.css?v=${VERSION}`,
  `./script.js?v=${VERSION}`,
  `./data.js?v=${VERSION}`,
  `./chars.js?v=${VERSION}`,
  './js/pinyin.js',
  './js/srs.js',
  './js/quiz-logic.js',
  './js/quiz-ui.js',
  './js/flashcards-ui.js',
  './js/progress-ui.js',
  './js/decks-ui.js',
  './js/private-decks.js',
  './js/examples.js',
  './js/examples/index.js',
  './js/backup.js',
  './js/activity.js',
  './js/writing.js',
  './js/composition.js',
  './js/prefs.js',
  './js/speech.js',
  './js/pwa.js',
  './js/sfx.js',
  './js/motion.js',
  './js/firebase-config.js',
  './js/sync-merge.js',
  './js/cloud-sync.js',
  './js/learning.js',
  './js/reader.js',
  './js/reader-articles.js',
  './js/char-grid-ui.js',
  './js/reader-ui.js',
  './js/i18n-th.js',
  './js/th/index.js',
  './js/th/es1.js',
  './js/th/es2.js',
  './js/th/hsk1.js',
  './js/th/hsk2.js',
  './js/th/hsk3.js',
  './js/th/hsk4.js',
  './js/th/hsk5.js',
  './js/th/hsk6.js',
  './js/th/reader.js',
  './manifest.json',
  './icons/favicon-32.png',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-192-maskable.png',
  './icons/icon-512-maskable.png',
  './icons/decks/hsk1.png',
  './icons/decks/hsk2.png',
  './icons/decks/hsk3.png',
  './icons/decks/hsk4.png',
  './icons/decks/hsk5.png',
  './icons/decks/hsk6.png',
  './icons/decks/es1.png',
  './icons/decks/es2.png',
  './icons/fox/fox-peek.png',
  './icons/fox/fox-brush.png',
  './icons/fox/fox-cheer.png',
  './icons/fox/fox-combo.png',
  './icons/fox/fox-wave.png',
  './icons/fox/fox-oops.png',
  './icons/fox/fox-sleep.png',
  './icons/fox/fox-think.png',
  './icons/fox/fox-read.png',
  './icons/fox/fox-tab-quiz.png',
  './icons/fox/fox-tab-learning.png',
  './icons/fox/fox-tab-decks.png',
  './icons/fox/fox-tab-progress.png',
  './icons/fox/fox-rate-unknown.png',
  './icons/fox/fox-rate-hesitant.png',
  './icons/fox/fox-rate-instant.png',
  './icons/fox/fox-dont-know.png',
  './icons/fox/fox-nav-quiz.png',
  './icons/fox/fox-nav-learning.png',
  './icons/fox/fox-nav-decks.png',
  './icons/fox/fox-nav-progress.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        CORE_ASSETS.map((url) =>
          fetch(new Request(url, { cache: 'no-cache' })).then((res) => {
            if (res && res.ok) return cache.put(url, res);
          })
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME && k !== FONT_CACHE)
          .map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);

  // this app's own files: network-first, so a new deploy is picked up on the very next online
  // load instead of getting stuck behind whichever build first got precached (see "Check for
  // updates" in Settings for a manual way to force this too) — falls back to the cached copy
  // when there's no network, so the app shell + vocabulary data still work fully offline
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' })
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return response;
        })
        .catch(() =>
          caches.match(event.request).then((hit) =>
            hit || (event.request.mode === 'navigate' ? caches.match('./index.html') : undefined)
          )
        )
    );
    return;
  }

  // Google Fonts: not precached in full (the CJK font family alone is many MB across its
  // per-character-range subset files), but cache-first in a separate persistent cache for
  // whatever gets requested during normal use, so characters already seen keep rendering in
  // the custom font offline too — anything never seen falls back to the system font
  if (url.origin === 'https://fonts.googleapis.com' || url.origin === 'https://fonts.gstatic.com') {
    event.respondWith(
      caches.open(FONT_CACHE).then((cache) =>
        cache.match(event.request).then((cached) => {
          if (cached) return cached;
          return fetch(event.request)
            .then((response) => {
              if (response && (response.ok || response.type === 'opaque')) {
                cache.put(event.request, response.clone());
              }
              return response;
            })
            .catch(() => new Response('', { status: 504 }));
        })
      )
    );
  }
});
