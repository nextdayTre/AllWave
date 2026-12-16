// Shared AllWave Offline PWA registration & 1-tap Android Install helper.

let deferredPrompt = null;
let swReady = false;
let cachedCount = 0;
let lastMsg = "";
const listeners = new Set();

function isStandalone() {
  return window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
}

async function refreshCacheCount() {
  if (!("caches" in window)) return 0;
  try {
    const keys = await caches.keys();
    let total = 0;
    for (const k of keys) {
      if (!k.startsWith("allwave-")) continue;
      const c = await caches.open(k);
      total += (await c.keys()).length;
    }
    cachedCount = total;
  } catch (_) {}
  return cachedCount;
}

function notify() {
  const info = {
    standalone: isStandalone(),
    canInstall: !!deferredPrompt && !isStandalone(),
    offlineReady: swReady && cachedCount >= 15,
    cachedCount,
    lastMsg,
  };
  for (const fn of listeners) {
    try { fn(info); } catch (_) {}
  }
}

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredPrompt = e;
  lastMsg = "";
  notify();
});

window.addEventListener("appinstalled", () => {
  deferredPrompt = null;
  lastMsg = "Installed to home screen!";
  notify();
});

export async function triggerInstall() {
  if (!deferredPrompt) {
    lastMsg = "Use Chrome ⋮ → Add to Home screen → Create shortcut";
    notify();
    return { ok: false, reason: "no_prompt" };
  }
  const p = deferredPrompt;
  deferredPrompt = null;
  try {
    await p.prompt();
    const choice = await p.userChoice;
    lastMsg = choice?.outcome === "accepted"
      ? "Added! Check your home screen (or swipe right for new pages)."
      : "Install dismissed — you can also use Chrome ⋮ → Add to Home screen → Create shortcut.";
    notify();
    return { ok: choice?.outcome === "accepted", outcome: choice?.outcome || "unknown" };
  } catch (err) {
    lastMsg = `Chrome blocked localhost install (${err?.message || err}) — use Chrome ⋮ → Add to Home screen → Create shortcut.`;
    notify();
    return { ok: false, reason: String(err?.message || err) };
  }
}

export function initPwa({ statusEl = null, installBtns = [], installBtn = null, onState = null } = {}) {
  const btns = [...(installBtns || []), ...(installBtn ? [installBtn] : [])].filter(Boolean);

  const render = (info) => {
    if (statusEl) {
      if (info.lastMsg) {
        statusEl.textContent = info.lastMsg;
      } else if (info.standalone) {
        statusEl.textContent = info.offlineReady
          ? `Standalone app · ${info.cachedCount} files cached (works unplugged)`
          : "Standalone app · connect USB once to sync offline cache";
      } else if (info.offlineReady) {
        statusEl.textContent = info.canInstall
          ? `Offline ready (${info.cachedCount} files cached) · tap Install below`
          : `Offline ready (${info.cachedCount} files cached) · safe to unplug!`;
      } else if (!window.isSecureContext) {
        statusEl.textContent = "Open via localhost (adb reverse) or HTTPS to enable offline install";
      } else {
        statusEl.textContent = "Caching app for offline use…";
      }
    }
    for (const b of btns) b.hidden = !info.canInstall;
    if (onState) onState(info);
  };

  listeners.add(render);

  for (const b of btns) {
    b.addEventListener("click", () => { triggerInstall(); });
  }

  if ("serviceWorker" in navigator && window.isSecureContext) {
    const swUrl = new URL("../sw.js", import.meta.url).href;
    const swScope = new URL("../", import.meta.url).pathname;
    navigator.serviceWorker.register(swUrl, { scope: swScope }).then(async (reg) => {
      if (reg.active) {
        swReady = true;
        await refreshCacheCount();
        notify();
      }
      await navigator.serviceWorker.ready;
      swReady = true;
      await refreshCacheCount();
      notify();
    }).catch(() => {
      notify();
    });
  } else {
    notify();
  }

  notify();
  return {
    triggerInstall,
    refreshCacheCount,
    get state() {
      return { standalone: isStandalone(), canInstall: !!deferredPrompt && !isStandalone(), offlineReady: swReady && cachedCount >= 15, cachedCount, lastMsg };
    },
  };
}
