// Shared Infinite Compassion Triad Navigation & AllWave Surface Switcher.
// Keeps every standalone tool clean while providing one-click orientation across
// The Infinite Compassion (Chime 3D <-> BitWave 1D <-> AllWave 2D/4D) and all 5 AllWave surfaces.

const STORAGE_KEY = "allwave.triad.urls.v1";
const LEGACY_STORAGE_KEY = "itwave.triad.urls.v1";

const DEFAULT_TRIAD_URLS = {
  chime: "http://127.0.0.1:8080/?preset=15",
  bitwave: "http://127.0.0.1:5173/",
};

export const ALLWAVE_SURFACES = [
  { id: "studio",    label: "Studio",        short: "Studio",   href: "./index.html",     desc: "Timeline · Optical Bench · 4-Osc" },
  { id: "synth",     label: "Live Synth",    short: "Synth",    href: "./synth.html",     desc: "Webcam / Screen Klein V4" },
  { id: "live",      label: "Live Mic",      short: "Mic",      href: "./live.html",      desc: "Room Microphone STFT" },
  { id: "source",    label: "Image → Air",   short: "Source",   href: "./source.html",    desc: "Mobile Photo → Audio" },
  { id: "consensus", label: "Category Wave", short: "Poll",     href: "./consensus.html", desc: "Acoustic Consensus" },
];
export const ITWAVE_SURFACES = ALLWAVE_SURFACES;

export function loadTriadUrls() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_TRIAD_URLS };
    const parsed = JSON.parse(raw);
    return {
      chime: typeof parsed.chime === "string" && parsed.chime.trim() ? parsed.chime.trim() : DEFAULT_TRIAD_URLS.chime,
      bitwave: typeof parsed.bitwave === "string" && parsed.bitwave.trim() ? parsed.bitwave.trim() : DEFAULT_TRIAD_URLS.bitwave,
    };
  } catch (_) {
    return { ...DEFAULT_TRIAD_URLS };
  }
}

export function saveTriadUrls(urls) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      chime: (urls.chime || DEFAULT_TRIAD_URLS.chime).trim(),
      bitwave: (urls.bitwave || DEFAULT_TRIAD_URLS.bitwave).trim(),
    }));
  } catch (_) {}
}

/**
 * Mounts the whisper-quiet Triad pill ("Chime · BitWave · AllWave") + optional
 * AllWave surface tabs + popover switcher into `container`.
 *
 * @param {HTMLElement} container
 * @param {{ activeSurface: string, showSurfaceTabs?: boolean, collapseMd?: boolean }} opts
 */
export function mountSuiteNav(container, opts = {}) {
  if (!container) return null;
  const active = opts.activeSurface || "studio";
  const showTabs = opts.showSurfaceTabs !== false;
  const collapseCls = opts.collapseMd ? " ic-collapse-md" : "";
  let urls = loadTriadUrls();

  const wrap = document.createElement("div");
  wrap.className = "ic-triad-wrap";

  // 1. Quiet Infinite Compassion Triad Pill (Chime · BitWave · AllWave)
  const triad = document.createElement("nav");
  triad.className = "ic-triad";
  triad.setAttribute("aria-label", "The Infinite Compassion Triad");
  triad.innerHTML = `
    <a class="ic-triad-item" data-triad="chime" href="${urls.chime}" target="_blank" rel="noopener" title="Open The Ramanujan Chime (3D Vessel · Preset #15 z=0 Portal)">Chime</a>
    <span class="ic-triad-sep" aria-hidden="true">&middot;</span>
    <a class="ic-triad-item" data-triad="bitwave" href="${urls.bitwave}" target="_blank" rel="noopener" title="Open BitWave (1D Register & Frame Lab)">BitWave</a>
    <span class="ic-triad-sep" aria-hidden="true">&middot;</span>
    <button type="button" class="ic-triad-item active" data-triad-pop title="AllWave (2D/4D) — click for Suite Map & Surfaces">
      <i class="ic-feed-dot" aria-hidden="true"></i>
      <span>AllWave</span>
    </button>
  `;
  wrap.appendChild(triad);

  // 2. Inline AllWave Surface Switcher (optional — compact on narrow screens)
  if (showTabs) {
    const surfs = document.createElement("nav");
    surfs.className = `ic-surfaces${collapseCls}`;
    surfs.setAttribute("aria-label", "AllWave Surfaces");
    surfs.innerHTML = ALLWAVE_SURFACES.map((s) =>
      `<a class="ic-surf-link${s.id === active ? " active" : ""}" href="${s.href}" title="${s.desc}">${s.short}</a>`
    ).join("");
    wrap.appendChild(surfs);
  }

  // 3. Compact dropdown button for narrow viewports / mobile
  const curSurface = ALLWAVE_SURFACES.find((s) => s.id === active) || ALLWAVE_SURFACES[0];
  const menuBtn = document.createElement("button");
  menuBtn.type = "button";
  menuBtn.className = `ic-menu-btn${collapseCls}`;
  menuBtn.setAttribute("aria-haspopup", "true");
  menuBtn.setAttribute("aria-expanded", "false");
  menuBtn.innerHTML = `<span>${curSurface.short}</span><span style="opacity:.6">▾</span>`;
  wrap.appendChild(menuBtn);

  // 4. Shared Suite & Surfaces Popover
  const pop = document.createElement("div");
  pop.className = "ic-popover hidden";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "AllWave Surfaces and Infinite Compassion Triad");
  pop.innerHTML = `
    <div class="ic-pop-sec">
      <div class="ic-pop-lbl">AllWave Surfaces</div>
      <div class="ic-pop-links">
        ${ALLWAVE_SURFACES.map((s) => `
          <a class="ic-pop-link${s.id === active ? " active" : ""}" href="${s.href}">
            ${s.label}
            <span>${s.desc}</span>
          </a>
        `).join("")}
      </div>
    </div>
    <div class="ic-pop-sec">
      <div class="ic-pop-lbl">The Infinite Compassion Triad</div>
      <div class="ic-pop-triad-row">
        <span style="color:var(--cyan-soft)">Chime 3D</span>
        <input type="url" data-url-input="chime" value="${urls.chime}" aria-label="Ramanujan Chime URL">
        <a data-url-go="chime" href="${urls.chime}" target="_blank" rel="noopener">Open &nearr;</a>
      </div>
      <div class="ic-pop-triad-row">
        <span style="color:var(--green-soft)">BitWave 1D</span>
        <input type="url" data-url-input="bitwave" value="${urls.bitwave}" aria-label="BitWave URL">
        <a data-url-go="bitwave" href="${urls.bitwave}" target="_blank" rel="noopener">Open &nearr;</a>
      </div>
    </div>
  `;
  document.body.appendChild(pop);

  const togglePop = (anchorEl) => {
    const wasHidden = pop.classList.contains("hidden");
    if (wasHidden) {
      const r = anchorEl.getBoundingClientRect();
      pop.style.top = `${Math.round(r.bottom + 6)}px`;
      pop.style.left = `${Math.max(10, Math.min(window.innerWidth - 332, Math.round(r.left)))}px`;
      pop.classList.remove("hidden");
      menuBtn.setAttribute("aria-expanded", "true");
    } else {
      pop.classList.add("hidden");
      menuBtn.setAttribute("aria-expanded", "false");
    }
  };

  triad.querySelector("[data-triad-pop]").addEventListener("click", (e) => {
    e.stopPropagation();
    togglePop(triad);
  });
  menuBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    togglePop(menuBtn);
  });

  // Persist user-edited local URLs for Chime / BitWave
  for (const key of ["chime", "bitwave"]) {
    const inp = pop.querySelector(`[data-url-input="${key}"]`);
    const go = pop.querySelector(`[data-url-go="${key}"]`);
    const topLink = triad.querySelector(`[data-triad="${key}"]`);
    inp.addEventListener("change", () => {
      urls = { ...urls, [key]: inp.value.trim() || DEFAULT_TRIAD_URLS[key] };
      saveTriadUrls(urls);
      go.href = urls[key];
      topLink.href = urls[key];
    });
  }

  document.addEventListener("click", (e) => {
    if (!pop.classList.contains("hidden") && !pop.contains(e.target) && !wrap.contains(e.target)) {
      pop.classList.add("hidden");
      menuBtn.setAttribute("aria-expanded", "false");
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !pop.classList.contains("hidden")) {
      pop.classList.add("hidden");
      menuBtn.setAttribute("aria-expanded", "false");
    }
  });

  // Subtle BroadcastChannel('bitwave-feed') heartbeat pulse on the AllWave dot
  const dot = triad.querySelector(".ic-feed-dot");
  let pulseTimer = 0;
  function pulseDot() {
    if (!dot) return;
    dot.classList.add("pulse");
    clearTimeout(pulseTimer);
    pulseTimer = setTimeout(() => dot.classList.remove("pulse"), 360);
  }
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const ch = new BroadcastChannel("bitwave-feed");
      ch.addEventListener("message", pulseDot);
    } catch (_) {}
  }

  container.appendChild(wrap);
  return { wrap, pop, pulseDot };
}
