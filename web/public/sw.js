// M8 오프라인 셸. API JSON은 토큰별로 web/src/lib/api.js가 Cache API에 저장한다.
const SHELL = "invest-shell-v1";
const CORE = ["./", "./manifest.webmanifest", "./icon.svg", "./apple-touch-icon.png", "./icon-192.png", "./icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then((cache) => cache.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((key) => key.startsWith("invest-shell-") && key !== SHELL).map((key) => caches.delete(key))
  )).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin || req.headers.has("Authorization")) return;
  const key = req.mode === "navigate" ? "./" : req;
  const hashedAsset = /\/assets\/[^/]+-[\w-]{8,}\.[\w]+$/.test(url.pathname);
  async function load() {
    if (hashedAsset) {
      const hit = await caches.match(key);
      if (hit) return hit;
    }
    try {
      const res = await fetch(req);
      if (res.ok) {
        // 저장을 기다리지 않고 바로 돌려준다. 복사본은 본문을 쓰기 전에 만든다.
        const copy = res.clone();
        event.waitUntil?.(caches.open(SHELL).then((cache) => cache.put(key, copy)).catch(() => {}));
      }
      return res;
    } catch (error) {
      const hit = await caches.match(key);
      if (hit) return hit;
      throw error;
    }
  }
  event.respondWith(load());
});
