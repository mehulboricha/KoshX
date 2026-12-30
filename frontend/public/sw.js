const CACHE_NAME = "koshx-static-v8";
const PAGE_CACHE_NAME = "koshx-pages-v1";
const MAX_IMMUTABLE_ENTRIES = 160;
const MAX_PAGE_ENTRIES = 50;
const NAV_NETWORK_TIMEOUT_MS = 750;
const STATIC_ASSETS = new Set([
  "/offline.html",
  "/manifest.json",
  "/logo.png",
  "/icon-64.png",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-touch-icon.png",
]);

async function trimCache(cache, maxEntries) {
  const keys = await cache.keys();
  if (keys.length <= maxEntries) return;
  const excess = keys.length - maxEntries;
  await Promise.all(keys.slice(0, excess).map((k) => cache.delete(k)));
}

async function handleAppShellFetch(event, request, isNavigate) {
  const pageCache = await caches.open(PAGE_CACHE_NAME);
  const cachedPage = await pageCache.match(request);

  const networkPromise = (async () => {
    const preloaded = isNavigate ? await event.preloadResponse : null;
    const resp = preloaded || (await fetch(request));
    if (resp && resp.ok && resp.type === "basic" && !resp.redirected) {
      void pageCache.put(request, resp.clone()).then(() => trimCache(pageCache, MAX_PAGE_ENTRIES));
    }
    return resp;
  })();

  if (cachedPage) {
    try {
      const winner = await Promise.race([
        networkPromise,
        new Promise((resolve) => setTimeout(() => resolve(null), NAV_NETWORK_TIMEOUT_MS)),
      ]);
      if (winner) return winner;
      return cachedPage;
    } catch {
      return cachedPage;
    }
  }

  try {
    return await networkPromise;
  } catch {
    if (isNavigate) {
      const staticCache = await caches.open(CACHE_NAME);
      return (await staticCache.match("/offline.html")) || Response.error();
    }
    return Response.error();
  }
}

self.addEventListener("message", (event) => {
  if (!event.data) return;
  if (event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  } else if (event.data.type === "CLEAR_USER_CACHES") {
    event.waitUntil(caches.delete(PAGE_CACHE_NAME).catch(() => undefined));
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
            keys
              .filter((key) => key !== CACHE_NAME && key !== PAGE_CACHE_NAME)
              .map((key) => caches.delete(key)),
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

  const isNavigate = request.mode === "navigate";
  const isRsc = !isNavigate && request.headers.get("RSC") === "1";

  // Navigation & Next.js RSC requests: fast NetworkFirst (750ms race) backed by bounded cache
  if (isNavigate || isRsc) {
    if (url.pathname === "/login") {
      if (!isNavigate) return;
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

    event.respondWith(handleAppShellFetch(event, request, isNavigate));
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
                await trimCache(cache, MAX_IMMUTABLE_ENTRIES);
              });
            }
            return response;
          }),
      ),
    );
  }
});
