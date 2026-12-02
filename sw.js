"use strict";
// Guarda sólo los archivos de la app para abrirla sin señal. Nunca guarda datos de Supabase.
// La versión visible y la caché toman el mismo número de version.js.
importScripts("version.js");
const VERSION = self.SURTIDO_VERSION.numero;
const PREFIX = "surtido-app-", CACHE = PREFIX + VERSION;
// No agregues "index.html": Cloudflare Pages lo redirige a "./", y Chrome no acepta una copia
// redirigida para abrir la página.
const FILES = ["./", "version.js", "styles.css", "config.js", "local.js", "camara.js", "excel.js", "reportes.js", "listas.js", "instalar.js", "app.js", "manifest.webmanifest",
  "vendor/supabase-2.45.4.js", "icons/icon-192.png", "icons/icon-512.png", "icons/logo-oscuro.svg", "icons/logo-claro.svg"];
const URLS = new Set(FILES.map(f => new URL(f, self.registration.scope).href));

// Si falla la descarga de un archivo, no se instala: sigue funcionando la versión anterior completa.
self.addEventListener("install", e => e.waitUntil(
  caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: "reload" }))))));
self.addEventListener("activate", e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim())));
// La versión nueva espera a que la persona toque Actualizar o cierre la app.
self.addEventListener("message", e => { if (e.data === "actualizar") self.skipWaiting(); });
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== self.location.origin) return;
  u.search = ""; u.hash = "";
  const key = e.request.mode === "navigate" ? new URL("./", self.registration.scope).href : u.href;
  if (!URLS.has(key)) return;
  e.respondWith(caches.open(CACHE).then(c => c.match(key)).then(r => r || fetch(e.request)));
});
