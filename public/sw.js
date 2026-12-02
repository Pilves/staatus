/*
 * Staatus service worker . Registered on tenant hosts only.
 *
 * It caches nothing that belongs to a person. Signed-in pages, RSC payloads
 * and API answers always go to the network and are never stored, so a shared
 * phone cannot show one person's page to the next. What is cached:
 *   - build assets under /_next/static (content-hashed, so a hit is never stale),
 *     plus icons and flags;
 *   - /offline, a page with no personal data. The employee's last known shifts
 *     live in localStorage, written by the employee home and cleared on sign-out
 *     (lib/pwa/snapshot.ts); the offline page reads them in the browser.
 * A navigation that fails for lack of network answers with /offline.
 */

// Web Push handlers  live in their own file.
importScripts('/sw-push.js');
const STATIC = 'olek-static-v1';
const OFFLINE = 'olek-offline-v1';
const OFFLINE_URL = '/offline';
const STATIC_LIMIT = 300;
const REFRESH_AFTER_MS = 60 * 60 * 1000;

function isStatic(url) {
  return url.pathname.startsWith('/_next/static/')
    || url.pathname.startsWith('/icons/')
    || url.pathname.startsWith('/flags/')
    || url.pathname === '/icon.svg'
    || url.pathname === '/apple-icon.png';
}

async function putStatic(request, response) {
  const cache = await caches.open(STATIC);
  await cache.put(request, response);
  const keys = await cache.keys();
  // Oldest first: each deploy adds new hashed files and the old ones age out.
  for (const key of keys.slice(0, Math.max(0, keys.length - STATIC_LIMIT))) await cache.delete(key);
}

async function fromCacheOrNetwork(request) {
  const hit = await caches.match(request, { cacheName: STATIC });
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) await putStatic(request, response.clone());
  return response;
}

/** Stores /offline with the assets it loads, so it renders with no network at all. */
async function cacheOfflinePage({ force }) {
  const cache = await caches.open(OFFLINE);
  const cached = await cache.match(OFFLINE_URL);
  const age = cached ? Date.now() - Date.parse(cached.headers.get('date') ?? '') : Infinity;
  if (!force && age < REFRESH_AFTER_MS) return;
  const response = await fetch(OFFLINE_URL, { cache: 'no-store', redirect: 'error' });
  if (!response.ok) return;
  const html = await response.text();
  const assets = new Set(html.match(/\/_next\/static\/[^"'\s)\\]+/g) ?? []);
  await Promise.all([...assets].map((path) => fromCacheOrNetwork(new Request(path)).catch(() => null)));
  await cache.put(OFFLINE_URL, new Response(html, { status: response.status, headers: response.headers }));
}

self.addEventListener('install', (event) => {
  event.waitUntil(cacheOfflinePage({ force: true }).catch(() => null).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((names) => Promise.all(names.filter((name) => name !== STATIC && name !== OFFLINE).map((name) => caches.delete(name))))
    .then(() => self.clients.claim()));
});

// The employee home asks after each visit, so the offline page follows the
// current language and build without a fetch on every page view.
self.addEventListener('message', (event) => {
  if (event.data === 'refresh-offline') event.waitUntil(cacheOfflinePage({ force: false }).catch(() => null));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (isStatic(url)) {
    event.respondWith(fromCacheOrNetwork(request));
    return;
  }
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () =>
      (await caches.match(OFFLINE_URL, { cacheName: OFFLINE })) ?? Response.error()));
  }
});
