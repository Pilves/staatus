/*
 * Web Push handling for the Staatus service worker . Pulled into the
 * worker with importScripts('/sw-push.js'), so the install/offline worker
 *  and push stay in separate files.
 *
 * The payload is { title, body, url } and nothing else. The URL is a path on
 * this origin; anything that resolves elsewhere falls back to the inbox.
 */
function sameOriginUrl(path) {
  try {
    const url = new URL(path, self.location.origin);
    if (url.origin === self.location.origin) return url.href;
  } catch {
    // fall through
  }
  return new URL('/employee/notifications', self.location.origin).href;
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'Staatus';
  event.waitUntil(self.registration.showNotification(title, {
    body: typeof data.body === 'string' ? data.body : '',
    data: { url: sameOriginUrl(typeof data.url === 'string' ? data.url : '/') },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = sameOriginUrl(event.notification.data && event.notification.data.url);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin !== self.location.origin) continue;
      await client.focus();
      if (client.url !== target && 'navigate' in client) await client.navigate(target);
      return;
    }
    await self.clients.openWindow(target);
  })());
});
