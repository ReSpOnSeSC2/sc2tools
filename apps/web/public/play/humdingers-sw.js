// Registered only for /play/humdingers*. Never cache a Clerk response, Next
// page, API call, or admin replay. A real sign-in redirect always wins.
const HOST = "/play/humdingers";
const GAME = HOST + ".html";
const SHELL = "/play/offline.html";
const CACHE = "humdingers-download-v1";
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || request.mode !== "navigate" || url.origin !== self.location.origin) return;
  if (url.pathname === HOST && !url.searchParams.has("sync")) {
    event.respondWith(fetch(request).catch(async () => {
      const cache = await caches.open(CACHE);
      return await cache.match(SHELL, { ignoreVary: true }) || await caches.match("/offline.html") || Response.error();
    }));
  }
  if (url.pathname === GAME && request.destination !== "document" && url.search === "?offline=1") {
    event.respondWith(caches.open(CACHE).then(async cache => await cache.match(GAME, { ignoreVary: true }) || Response.error()));
  }
});
