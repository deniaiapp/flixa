// The worker of the page remote devices open. It exists so a phone's browser can show a
// notification the page asks for (they accept none from a page without a worker). It
// fetches nothing, caches nothing, and receives no push messages: tapping a notification
// brings the page back, and that is all it does.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) {
          return client.focus();
        }
      }
      return self.clients.openWindow("/");
    }),
  );
});
