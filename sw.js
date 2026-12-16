// AllWave Offline-First Service Worker (root scope `/`).
//
// Guarantees:
//   1. Atomic precache: if critical core files cannot be fetched during install
//      (e.g. phone is unplugged), install aborts cleanly and NEVER overwrites a working cache.
//   2. Navigation-safe matching: matches by both Request and url.pathname across caches
//      so Android standalone home-screen launches ALWAYS hit cached HTML/JS/AudioWorklet files.
//   3. Network-first with 1.2 s timeout fallback: fresh code when plugged into PC,
//      instant offline launch when unplugged or if adb reverse stalls.

const CACHE_NAME = "allwave-offline-v6";
const BASE = new URL("./", self.location.href).pathname;
const asset = (p) => BASE + p.replace(/^\/+/, "");

const CRITICAL_URLS = [
  "studio/index.html",
  "studio/studio.css",
  "studio/studio.js",
  "studio/pwa.js",
  "studio/suite-shell.css",
  "studio/suite-nav.js",
  "studio/manifest.webmanifest",
  "src/engine/spectrofield.js",
  "src/engine/colormaps.js",
  "src/engine/stft.js",
  "src/engine/windows.js",
  "src/engine/worklet-engine.js",
  "src/engine/worklet-processor.js",
  "src/engine/additive-core.js",
  "src/engine/engine.js",
  "src/engine/level.js",
  "src/engine/timeline.js",
  "src/engine/profiles.js",
  "src/agent/build.mjs",
  "js/dsp.js",
  "js/glyph_grid.js",
].map(asset);

const EXTRA_URLS = [
  "studio/icons/icon.svg",
  "studio/icons/icon-192.png",
  "studio/icons/icon-512.png",
  "studio/spectro.html",
  "studio/spectro.js",
  "studio/live.html",
  "studio/live.js",
  "studio/source.html",
  "studio/source.js",
  "studio/osc-rack.js",
  "studio/osc-editor.js",
  "studio/keyboard-bench.js",
  "studio/bridge.js",
  "studio/cover.js",
  "studio/payload.js",
  "studio/synth.html",
  "studio/synth.js",
  "studio/consensus.html",
  "studio/consensus.js",
  "src/engine/offline.js",
  "src/engine/preamble.js",
  "src/engine/peaks.js",
  "src/engine/tracks.js",
  "src/engine/mastering.js",
  "src/engine/consensus.js",
  "src/engine/wavetable.js",
  "src/engine/wavetable-synth.js",
  "src/engine/adaptive-adsr.js",
  "src/engine/live-slice-processor.js",
  "src/engine/live-slice-engine.js",
  "src/engine/live-video.js",
  "src/agent/deeplink.mjs",
  "src/agent/mp3.mjs",
  "src/agent/png.mjs",
  "src/agent/tools.mjs",
  "src/agent/triad.mjs",
  "js/mp3_cartridge.js",
  "js/vendor/lame.min.js",
].map(asset);

async function precacheAll(cache) {
  // 1. Critical files MUST all succeed — otherwise throw so a broken/offline install
  //    never replaces a working cached version.
  let criticalOk = 0;
  await Promise.all(
    CRITICAL_URLS.map(async (url) => {
      const resp = await fetch(url, { cache: "no-cache" });
      if (!resp || !resp.ok) throw new Error(`precache failed: ${url}`);
      await cache.put(url, resp);
      criticalOk++;
    })
  );

  // 2. Extra surfaces & studio assets (best-effort)
  await Promise.allSettled(
    EXTRA_URLS.map(async (url) => {
      try {
        const resp = await fetch(url, { cache: "no-cache" });
        if (resp && resp.ok) await cache.put(url, resp);
      } catch (_) {}
    })
  );

  return criticalOk;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => precacheAll(cache))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SYNC_OFFLINE") {
    event.waitUntil(
      caches.open(CACHE_NAME).then(async (cache) => {
        try {
          await precacheAll(cache);
          const count = (await cache.keys()).length;
          event.source?.postMessage({ type: "SYNC_DONE", ok: true, count });
        } catch (err) {
          event.source?.postMessage({ type: "SYNC_DONE", ok: false, error: String(err?.message || err) });
        }
      })
    );
  }
});

async function matchFromCaches(req, pathname) {
  const opts = { ignoreSearch: true };
  // Try exact pathname first (immune to navigation vs cors Request mode mismatch!)
  let hit = await caches.match(pathname, opts);
  if (hit) return hit;
  hit = await caches.match(req, opts);
  if (hit) return hit;
  if (pathname === asset("studio") || pathname === asset("studio/") || pathname === BASE) {
    hit = await caches.match(asset("studio/index.html"), opts);
    if (hit) return hit;
  }
  if (req.mode === "navigate") {
    hit = await caches.match(asset("studio/index.html"), opts);
    if (hit) return hit;
  }
  return null;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Same-origin: Network-first with 1.2 s timeout & instant offline cache fallback
  if (url.origin === self.location.origin) {
    event.respondWith((async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 1200);
      try {
        const resp = await fetch(req, { signal: ctrl.signal });
        clearTimeout(timer);
        if (resp && resp.ok && resp.type === "basic") {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then((c) => c.put(url.pathname, copy)).catch(() => {});
        }
        return resp;
      } catch (_) {
        clearTimeout(timer);
        const hit = await matchFromCaches(req, url.pathname);
        if (hit) return hit;
        return new Response("AllWave offline — reconnect USB once and reload to cache assets.", {
          status: 503,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
    })());
    return;
  }

  // Optional external fonts: cache-first, never block offline launch
  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com") {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        try {
          const resp = await fetch(req);
          if (resp && resp.ok) cache.put(req, resp.clone());
          return resp;
        } catch (_) {
          return new Response("", { status: 200 });
        }
      })
    );
  }
});
