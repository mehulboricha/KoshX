const CACHE_NAME = "koshx-static-v5";
const MAX_IMMUTABLE_ENTRIES = 160;
const STATIC_ASSETS = new Set([
  "/offline.html",
  "/manifest.json",
  "/logo.png",
  "/icon-64.png",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-touch-icon.png",
]);

async function trimStaticCache(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_IMMUTABLE_ENTRIES) return;
  const excess = keys.length - MAX_IMMUTABLE_ENTRIES;
  await Promise.all(keys.slice(0, excess).map((k) => cache.delete(k)));
}

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(Array.from(STATIC_ASSETS)).catch(() => undefined)),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)),
          ),
        ),
      self.registration.navigationPreload?.enable?.().catch(() => undefined),
    ]).then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never cache financial/auth API responses or the Service Worker script itself
  if (url.pathname.startsWith("/api/") || url.pathname === "/sw.js") return;

  // Navigation requests: use navigationPreload if available, falling back to precached offline shell
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const preloaded = await event.preloadResponse;
          if (preloaded) return preloaded;
          return await fetch(request);
        } catch {
          const cache = await caches.open(CACHE_NAME);
          return (await cache.match("/offline.html")) || Response.error();
        }
      })(),
    );
    return;
  }

  // Stale-while-revalidate for unhashed PWA icons & manifest so updates propagate
  if (STATIC_ASSETS.has(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        const netPromise = fetch(request)
          .then((response) => {
            if (response && response.ok && response.type === "basic") {
              cache.put(request, response.clone());
            }
            return response;
          })
          .catch(() => cached);
        return cached || netPromise;
      }),
    );
    return;
  }

  // Cache-first for hashed Next.js static chunks & fonts with bounded eviction
  const isImmutableChunk =
    url.pathname.startsWith("/_next/static/") ||
    /\.(?:woff2?)$/i.test(url.pathname);

  if (isImmutableChunk) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response && response.ok && response.type === "basic") {
              const copy = response.clone();
              caches.open(CACHE_NAME).then(async (cache) => {
                await cache.put(request, copy);
                await trimStaticCache(cache);
              });
            }
            return response;
          }),
      ),
    );
  }
});
