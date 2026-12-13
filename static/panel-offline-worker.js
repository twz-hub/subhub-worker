'use strict';

const OFFLINE_CACHE = 'subhub-public-offline-v1';
const PUBLIC_FILES = ['/offline.html', '/offline.css', '/panel-offline-icon.svg'];
const PUBLIC_DIGESTS = {
  '/offline.html': 'a592f28d7160d617586b4e612b65399de426b2698823caa2ca6b41c00bc952cd',
  '/offline.css': 'ea739381fa3c46876048007450c3f2afbdb4857d888149c9a278e4065c8ea47f',
  '/panel-offline-icon.svg': 'ac6aef301ce7c69755bcef306cb6cd4285fcef09f23cfd9beab318bbc84ea28f',
};
const publicRequest = request => {
  const url = new URL(request.url);
  return request.method === 'GET' && url.origin === self.location.origin && !url.search && PUBLIC_FILES.includes(url.pathname);
};

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const responses = await Promise.all(PUBLIC_FILES.map(async path => {
      const response = await fetch(new Request(new URL(path, self.location.origin), { credentials: 'omit', cache: 'reload', redirect: 'error' }));
      if (!response.ok || response.type === 'opaque' || new URL(response.url).pathname !== path) throw new Error('Offline asset unavailable');
      const digest = await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer());
      const fingerprint = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
      if (fingerprint !== PUBLIC_DIGESTS[path]) throw new Error('Offline asset differs from public content');
      return [path, response];
    }));
    const cache = await caches.open(OFFLINE_CACHE);
    await Promise.all(responses.map(([path, response]) => cache.put(path, response)));
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.search) return;
  if (publicRequest(request)) {
    event.respondWith((async () => (await caches.open(OFFLINE_CACHE)).match(url.pathname).then(cached => cached || fetch(request)))());
    return;
  }
  if (request.mode !== 'navigate' || !['/', '/index.html'].includes(url.pathname)) return;
  event.respondWith(fetch(request).catch(async () => {
    const cached = await (await caches.open(OFFLINE_CACHE)).match('/offline.html');
    if (cached) return cached;
    return new Response('Offline. Reconnect and reload.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  }));
});
