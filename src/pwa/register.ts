/**
 * Register the service worker after first paint. Production only — in dev,
 * any previously-installed SW is unregistered so Vite's HMR isn't blocked.
 *
 * When a new SW is detected (replacing an active one), this shows a small
 * "new version" affordance that the user can click to reload. We don't
 * auto-reload because that would lose scroll position mid-read.
 */
export function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator)) return;

  if (!import.meta.env.PROD) {
    // Dev mode: clean up any SW from a previous prod session.
    void navigator.serviceWorker.getRegistrations().then((regs) => {
      for (const reg of regs) void reg.unregister();
    });
    return;
  }

  const doRegister = () =>
    void navigator.serviceWorker.register("/sw.js").then((reg) => {
      // If a new SW is waiting (e.g., user already had v1 installed), surface it.
      if (reg.waiting && navigator.serviceWorker.controller) {
        showUpdateBanner();
      }
      reg.addEventListener("updatefound", () => {
        const next = reg.installing;
        if (!next) return;
        next.addEventListener("statechange", () => {
          // installed + an existing controller means this is a *new* version
          // replacing a running one (first-ever install has no controller).
          if (next.state === "installed" && navigator.serviceWorker.controller) {
            showUpdateBanner();
          }
        });
      });
    });

  // If the page is already loaded (script ran after `load` fired) register
  // immediately; otherwise wait for `load` so registration doesn't compete
  // with first paint.
  if (document.readyState === "complete") {
    doRegister();
  } else {
    window.addEventListener("load", doRegister, { once: true });
  }
}

function showUpdateBanner(): void {
  if (document.querySelector(".sw-update-banner")) return;
  const el = document.createElement("button");
  el.className = "sw-update-banner";
  el.type = "button";
  el.textContent = "New version available — tap to reload";
  el.addEventListener("click", () => {
    location.reload();
  });
  document.body.appendChild(el);
}
