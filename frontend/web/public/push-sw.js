// Notifications of the browser (src/lib/push.ts). Firebase Cloud Messaging
// delivers the message the API sends (cloudflare/api/src/push.ts) as a
// standard push: { notification: { title, body }, data: { link } }.
// No Firebase code here, so the page's CSP needs nothing more for this file.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch {
    message = {};
  }
  const notification = message.notification || {};
  const data = message.data || {};
  const link = typeof data.link === "string" && data.link.startsWith("/") ? data.link : "/notifications";
  event.waitUntil(
    (async () => {
      // An open page updates its bell at once.
      const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const page of pages) page.postMessage({ type: "viewzo-push" });
      await self.registration.showNotification(notification.title || "Viewzo", {
        body: notification.body || "",
        icon: "/icones/192.png",
        badge: "/icones/192.png",
        lang: "fr",
        data: { link },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.link || "/notifications", self.location.origin).href;
  event.waitUntil(
    (async () => {
      const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const page = pages.find((p) => new URL(p.url).origin === self.location.origin);
      if (page) {
        await page.focus();
        return page.navigate(url);
      }
      return self.clients.openWindow(url);
    })(),
  );
});
