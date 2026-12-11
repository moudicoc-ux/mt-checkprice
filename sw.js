// Keeps the app working with no internet. Data itself is cached by the app (saved copy).
const CACHE = "mtcp-v1";
const SHELL = ["./", "index.html", "style.css", "app.js", "manifest.json",
  "vendor/html5-qrcode.min.js", "img/lettering.webp", "img/brothers.webp", "img/icon-192.png", "img/icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.pathname.endsWith("data.enc")) return;            // always network; app falls back to saved copy
  // network first for the app files (picks up updates), cache when offline
  e.respondWith(fetch(e.request).then((r) => {
    const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request).then((r) => r || caches.match("index.html"))));
});
