const CACHE_NAME = 'aerotrack-v96';
const APP_SHELL = [
  './manifest.json',
  './JS/png/icon-192.png',
  './JS/png/icon-512.png',
  './JS/vendor/pdf-lib.min.js',
  './JS/mapaProject/aip_2026_data.js',
  './JS/mapaProject/export_icao_fpl.js',
  './JS/mapaProject/mobile_keyboard.js',
  './JS/mapaProject/metar_weather.js',
  './assets/pdf/FPL_FORM_AFAC.PDF'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL))
  );
  self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const requestUrl = new URL(event.request.url);
  if (event.request.method !== 'GET' || requestUrl.origin !== self.location.origin) return;

  const apiPath = new URL('./api/', self.registration.scope).pathname;
  if (requestUrl.pathname.startsWith(apiPath) || requestUrl.pathname.endsWith('/config.js') || requestUrl.pathname.endsWith('/config.local.js')) return;

  const offlineResponse = async () => {
    const cached = await caches.match(event.request).catch(() => undefined);
    return cached ?? new Response('Unable to load this resource while offline.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  };

  const isPageOrCode =
    event.request.mode === 'navigate' ||
    requestUrl.pathname.endsWith('.html') ||
    requestUrl.pathname.endsWith('.css') ||
    requestUrl.pathname.endsWith('.js');

  if (isPageOrCode) {
    event.respondWith(
      fetch(event.request, { cache: 'reload' }).catch(offlineResponse)
    );
    return;
  }

  event.respondWith(
    (async () => {
      const response = await fetch(event.request).catch(() => null);
      if (!response) return offlineResponse();
      if (response.ok && response.status !== 206) {
        await caches.open(CACHE_NAME)
          .then(cache => cache.put(event.request, response.clone()))
          .catch(() => {});
      }
      return response;
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.map(key => {
        if (key !== CACHE_NAME) {
          return caches.delete(key);
        }
      }))
    )
  );
  self.clients.claim();
});

