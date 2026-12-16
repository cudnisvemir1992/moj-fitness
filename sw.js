// Change this version whenever an app-shell asset changes.
const PREFIX = 'moj-fitness-';
const CACHE = PREFIX + 'shell-v8-catalog-guides';
const base = new URL(self.registration.scope);
const shellFiles = [
  'index.html', 'styles.css', 'app.mjs', 'model.mjs', 'storage.mjs', 'manifest.webmanifest',
  'guides.mjs',
  ...['seated-db-press', 'machine-reverse-fly', 'tricep-pushdown', 'plate-loaded-glute-drive',
    'hammer-curl', 'leg-press', 'pec-deck'].flatMap(id =>
    ['start', 'peak'].map(phase => 'guides/repdb/' + id + '-' + phase + '.webp')),
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-192.png', 'icons/icon-maskable-512.png'
];
const shellUrls = new Map(shellFiles.map(path => [new URL(path, base).href, path]));
const indexUrl = new URL('index.html', base).href;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(
    Array.from(shellUrls.keys(), url => new Request(url, {cache: 'reload'}))
  )));
  // An update waits until the old app closes. Never force a reload of an open draft.
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(name => name.startsWith(PREFIX) && name !== CACHE)
    .map(name => caches.delete(name)))));
});
self.addEventListener('fetch', event => {
  const {request} = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== base.origin) return;
  const simple = url.origin + url.pathname;
  const file = request.mode === 'navigate'
    ? (simple === base.href || simple === indexUrl ? indexUrl : null)
    : (shellUrls.has(simple) ? simple : null);
  if (!file) return;
  event.respondWith(caches.open(CACHE).then(async cache => (await cache.match(file)) || fetch(request)));
});
