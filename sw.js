// =============================================================
// TAILORFLOW — Service worker
// Réseau d'abord (toujours la dernière version), copie locale en secours.
// Les données Supabase ne sont JAMAIS mises en cache : elles sont privées.
// =============================================================
const CACHE = "tailorflow-v4";
const OFFLINE = "/hors-ligne.html";
const CORE = [OFFLINE, "/css/style.css", "/assets/fonts/manrope-variable.woff2", "/assets/img/logo.svg", "/assets/img/logo-blanc.svg", "/assets/img/motif.svg", "/favicon.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/assets/video/")) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        // Seuls les fichiers statiques sont conservés (pas les pages, dont l'adresse contient des identifiants).
        if (response.ok && response.type === "basic" && /^\/(css|js|assets)\//.test(url.pathname)) {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE).then((c) => c.put(request, copy)));
        }
        return response;
      })
      .catch(async () => (await caches.match(request)) || (request.mode === "navigate" ? caches.match(OFFLINE) : Response.error()))
  );
});
