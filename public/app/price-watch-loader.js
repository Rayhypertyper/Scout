/* global document, window */
// Keep this optional widget outside the listings module graph and first paint.
// Slow images and other window-load dependencies must not hide it indefinitely.
function schedulePriceWatch(doc, win, importModule) {
  let started = false;
  let attempt = 0;
  const load = async () => {
    try { await importModule(attempt++); }
    catch {
      // A failed dynamic import is cached for that URL. Each retry uses a fresh
      // URL so a recovered server can actually deliver the module again.
      win.setTimeout(() => { void load(); }, 30_000);
    }
  };
  const start = () => {
    if (started) return;
    started = true;
    win.setTimeout(() => {
      if ("requestIdleCallback" in win) win.requestIdleCallback(() => { void load(); }, { timeout: 8000 });
      else void load();
    }, 3000);
  };
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  schedulePriceWatch(document, window, (attempt) => attempt === 0
    ? import("./price-watch.js")
    : import(`/app/price-watch.js?retry=${attempt}`));
}
