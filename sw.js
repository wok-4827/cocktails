"use strict";
// Offline-Betrieb: hält die Seite selbst bereit. Die Cocktails speichert app.js.
// VERSION bei jeder Änderung an einer der Dateien erhöhen, sonst zeigen die Geräte weiter den alten Stand.
// Alle Seiten unter derselben github.io-Adresse teilen sich den Speicher, daher der Vorsatz "cocktails-".
const VERSION = "3";
const PREFIX = "cocktails-seite-";
const SHELL = PREFIX + VERSION;
const FILES = ["./", "app.js", "style.css", "icon.png"];

self.addEventListener("install", event => event.waitUntil((async () => {
  const cache = await caches.open(SHELL);
  await cache.addAll(FILES.map(f => new Request(f, { cache: "reload" })));
  await self.skipWaiting();
})()));

self.addEventListener("activate", event => event.waitUntil((async () => {
  for (const name of await caches.keys())
    if (name.startsWith(PREFIX) && name !== SHELL) await caches.delete(name);
  await self.clients.claim();
})()));

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url), scope = new URL(self.registration.scope);
  if (event.request.method !== "GET" || url.origin !== scope.origin
      || !url.pathname.startsWith(scope.pathname)) return;
  const name = url.pathname.slice(scope.pathname.length);
  if (name !== "" && !FILES.includes(name)) return;   // nicht Teil der Seite
  event.respondWith((async () => {
    const cache = await caches.open(SHELL);
    return await cache.match(event.request, { ignoreSearch: true }) || fetch(event.request);
  })());
});
