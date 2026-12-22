import { LOCAL_PATH, MEDIA_PREFIX, byteRange } from '/offline-core.mjs';

const SHELL = 'aniwatch-shell-v15';
const ASSETS = ['/offline.html', '/playback-progress.js', '/offline-app.js', '/offline-store.mjs', '/offline-core.mjs', '/offline-register.js', '/offline.css', '/vendor/hls-1.7.5.min.js', '/icon.svg', '/apple-touch-icon.png', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png'];
self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(SHELL);
  await cache.addAll(ASSETS.map(path => new Request(new URL(path, self.location.origin), { cache: "reload" })));
  await self.skipWaiting();
})()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith('aniwatch-shell-') && name !== SHELL) await caches.delete(name);
  await self.clients.claim();
})()));

async function localMedia(request, url) {
  const id = url.pathname.split('/')[2];
  if (!/^[a-f0-9-]{36}$/.test(id)) return new Response('Invalid download', { status: 404 });
  const cache = await caches.open(MEDIA_PREFIX + id);
  const response = await cache.match(url.pathname);
  if (!response) return new Response('This download is incomplete or was removed from this device.', { status: 404 });
  if (request.method === 'HEAD') {
    const headers = new Headers(response.headers);
    if (!headers.has('Content-Length')) headers.set('Content-Length', String((await response.blob()).size));
    return new Response(null, { headers });
  }
  const range = request.headers.get('Range');
  if (!range) return response;
  const blob = await response.blob();
  const part = byteRange(range, blob.size);
  if (!part) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${blob.size}` } });
  return new Response(blob.slice(part.start, part.end + 1), { status: 206, headers: {
    'Content-Type': response.headers.get('Content-Type') || 'application/octet-stream',
    'Accept-Ranges': 'bytes', 'Content-Length': String(part.end - part.start + 1),
    'Content-Range': `bytes ${part.start}-${part.end}/${blob.size}`,
  } });
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !['GET', 'HEAD'].includes(event.request.method)) return;
  if (url.pathname.startsWith(LOCAL_PATH)) { event.respondWith(localMedia(event.request, url)); return; }
  if (event.request.method !== 'GET') return;
  if (ASSETS.includes(url.pathname)) {
    event.respondWith((async () => (await caches.open(SHELL)).match(url.pathname).then(response => response || fetch(event.request)))());
    return;
  }
  if (event.request.mode === 'navigate' && ['/', '/player.html'].includes(url.pathname)) {
    event.respondWith((async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);
      try {
        const response = await fetch(event.request, { signal: controller.signal });
        if (response.status < 500) return response;
      } catch { /* The private server may be switched off. */ }
      finally { clearTimeout(timeout); }
      return await (await caches.open(SHELL)).match('/offline.html') || new Response('The offline viewer was removed from this device. Reconnect to Aniwatch to set it up again.', { status: 503, headers: { 'Content-Type': 'text/plain' } });
    })());
  }
});
