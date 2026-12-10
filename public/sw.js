/* tropiAd: no service worker is registered. Neutralize stale browser lookups. */
self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    self.clients.claim().then(() =>
      self.registration.unregister().catch(() => undefined)
    )
  );
});
