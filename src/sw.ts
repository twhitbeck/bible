/// <reference lib="webworker" />

// Cache name embeds a build-time identifier (injected via Vite `define`).
// Every fresh build gets a new cache; old caches are purged on activate.
declare const __SW_CACHE__: string;
const CACHE_NAME = `bible-cache-${__SW_CACHE__}`;

declare const self: ServiceWorkerGlobalScope;

self.addEventListener("install", () => {
  // Take over on first install without waiting for the next page load.
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((n) => n !== CACHE_NAME).map((n) => caches.delete(n)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Navigation requests (HTML shells) use network-first so a new deploy is
  // visible on the very next visit. Cache falls back when offline.
  if (req.mode === "navigate") {
    event.respondWith(networkFirst(req));
    return;
  }
  // Everything else — hashed JS/CSS bundles, fonts, the bible JSON, the
  // icon, the manifest — is content-addressable or stable, so cache-first
  // gives the fastest possible warm load.
  event.respondWith(cacheFirst(req));
});

async function networkFirst(req: Request): Promise<Response> {
  const cache = await caches.open(CACHE_NAME);
  try {
    const res = await fetch(req);
    if (res.ok && res.type === "basic") {
      cache.put(req, res.clone());
    }
    return res;
  } catch {
    const cached = await cache.match(req);
    if (cached) return cached;
    throw new Error("offline and not cached");
  }
}

async function cacheFirst(req: Request): Promise<Response> {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(req);
  if (cached) return cached;
  const res = await fetch(req);
  if (res.ok && res.type === "basic") {
    cache.put(req, res.clone());
  }
  return res;
}
