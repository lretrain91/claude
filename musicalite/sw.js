// Garde l'appli disponible hors connexion : réseau d'abord, cache en secours.
const CACHE = "musicalite-v10";
const FILES = ["./", "./index.html", "./app.js", "./manifest.webmanifest", "./icon.svg",
  "./icon-192.png", "./icon-512.png", "../js/analysis.js", "../js/musicality.js", "./map.js"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  e.respondWith(fetch(e.request)
    .then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
      return res;
    })
    .catch(() => caches.match(e.request)));
});
