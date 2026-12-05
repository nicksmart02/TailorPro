// =============================================================
// TAILORFLOW — Application installable (service worker)
// =============================================================
import "./icons.js";

if ("serviceWorker" in navigator && window.location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch((err) => console.warn("Service worker :", err));
}
