// Reusable 4-Oscillator 3D Isometric Wavetable Rack (Serum 2 x BitWave aesthetic).
// Pure 2D-Canvas isometric wireframe stacks (zero WebGL overhead) + 3 interactive
// SVG rotary arc knobs per oscillator: WT POS [SYNC], LEVEL (dB), and PHASE (deg).
//
// Used standalone by both Studio (Timeline-synced frame stacks / BitWave logs)
// and Live Synth (real-time 4-Voice Adaptive-ADSR Klein V4 streaming).

export const DEFAULT_OSC_SPECS = [
  {
    id: "OSC 1",
    sub: "+cos Sustain",
    rgb: [52, 222, 134],
    hex: "#34de86",
    soft: "#7dffbc",
    defaultPhase: 0,
    adsrPath: "M2,16 Q8,4 16,5 L32,5 Q38,5 40,16",
  },
  {
    id: "OSC 2",
    sub: "+sin Grain",
    rgb: [66, 212, 235],
    hex: "#42d4eb",
    soft: "#9ef0ff",
    defaultPhase: 90,
    adsrPath: "M2,16 L7,3 Q12,11 20,14 L40,16",
  },
  {
    id: "OSC 3",
    sub: "I/Q Overlap",
    rgb: [245, 166, 35],
    hex: "#f5a623",
    soft: "#ffd789",
    defaultPhase: 180,
    adsrPath: "M2,16 Q7,5 12,6 L24,8 Q33,9 40,16",
  },
  {
    id: "OSC 4",
    sub: "−cos Brake",
    rgb: [242, 100, 125],
    hex: "#f2647d",
    soft: "#ffadbd",
    defaultPhase: 270,
    adsrPath: "M2,16 L5,2 L11,15 L40,16",
  },
];

const KNOB_R = 10.5;
const KNOB_CX = 14;
const KNOB_CY = 14;
const START_DEG = 135; // 7:30 clock position
const SWEEP_DEG = 270; // 270 deg sweep to 4:30 clock position

function polar(cx, cy, r, deg) {
  const rad = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

function arcPath(norm) {
  const n = Math.max(0.002, Math.min(1, norm));
  const a0 = START_DEG;
  const a1 = START_DEG + n * SWEEP_DEG;
  const [x0, y0] = polar(KNOB_CX, KNOB_CY, KNOB_R, a0);
  const [x1, y1] = polar(KNOB_CX, KNOB_CY, KNOB_R, a1);
  const large = n * SWEEP_DEG > 180 ? 1 : 0;
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${KNOB_R} ${KNOB_R} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

const FULL_TRACK_PATH = arcPath(1);

function knobSvg(color, norm) {
  const angle = START_DEG + Math.max(0, Math.min(1, norm)) * SWEEP_DEG;
  const [px, py] = polar(KNOB_CX, KNOB_CY, KNOB_R - 2.6, angle);
  return `
    <svg class="osc-knob" viewBox="0 0 28 28" aria-hidden="true">
      <circle cx="14" cy="14" r="9" fill="rgba(6,10,16,0.9)" stroke="rgba(164,198,214,0.14)" stroke-width="1"/>
      <path d="${FULL_TRACK_PATH}" fill="none" stroke="rgba(164,198,214,0.16)" stroke-width="2.2" stroke-linecap="round"/>
      <path class="k-arc" d="${arcPath(norm)}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linecap="round"/>
      <line class="k-ptr" x1="14" y1="14" x2="${px.toFixed(2)}" y2="${py.toFixed(2)}" stroke="#f2f7fc" stroke-width="1.6" stroke-linecap="round"/>
    </svg>
  `;
}

function updateKnobSvg(svg, norm) {
  const n = Math.max(0, Math.min(1, norm));
  const arc = svg.querySelector(".k-arc");
  const ptr = svg.querySelector(".k-ptr");
  if (arc) arc.setAttribute("d", arcPath(n));
  if (ptr) {
    const angle = START_DEG + n * SWEEP_DEG;
    const [px, py] = polar(KNOB_CX, KNOB_CY, KNOB_R - 2.6, angle);
    ptr.setAttribute("x2", px.toFixed(2));
    ptr.setAttribute("y2", py.toFixed(2));
  }
}

function fmtDb(level) {
  if (level <= 0.002) return "−∞ dB";
  const db = 20 * Math.log10(level);
  return `${db >= -0.05 ? "0.0" : db.toFixed(1)} dB`;
}

/** Generate a clean fallback synthetic wavetable stack so cards are alive before audio starts. */
function makeDefaultStack(oscIdx, slices = 12, pts = 48) {
  const out = [];
  for (let s = 0; s < slices; s++) {
    const z = slices > 1 ? s / (slices - 1) : 0;
    const arr = new Float32Array(pts);
    for (let i = 0; i < pts; i++) {
      const u = i / (pts - 1);
      const t = u * Math.PI * 2;
      if (oscIdx === 0) {
        arr[i] = 0.72 * Math.cos(t * (1 + z) + z * 1.4) + 0.22 * Math.cos(t * 2 - z * 2.2);
      } else if (oscIdx === 1) {
        const env = Math.exp(-Math.pow((u - (0.25 + 0.5 * z)) * 5.2, 2));
        arr[i] = (0.85 * Math.sin(t * 3 + z * 3) + 0.35 * Math.sin(t * 6)) * (0.25 + 0.75 * env);
      } else if (oscIdx === 2) {
        arr[i] = 0.58 * Math.sin(t * 2 + z * Math.PI) + 0.34 * Math.cos(t * 3 - z * 2.6);
      } else {
        const drop = Math.tanh((0.55 - u + (z - 0.5) * 0.25) * 7);
        arr[i] = -0.68 * Math.cos(t * 2.5 + z * 2) * (0.45 + 0.55 * Math.abs(drop));
      }
    }
    out.push(arr);
  }
  return out;
}

/**
 * Convert a sparse spectral voice column `spec[0..P-1]` (values in [0..1]) into a truthful,
 * rich 48-sample 1-cycle harmonic waveform slice in [-1, +1] for the 3D isometric wavetable stack.
 * Uses the actual active partial bins with the voice's quadrature polarity (+cos / +sin / -cos).
 */
export function spectrumToWaveSlice(spec, pts = 48, { quad = "cos", polarity = 1, phaseShiftRad = 0 } = {}) {
  const out = new Float32Array(pts);
  if (!spec || !spec.length) return out;
  const P = spec.length;

  // Gather active partials (fast sparse pass)
  let energy = 0;
  const activeIdx = [];
  const activeAmp = [];
  for (let p = 0; p < P; p++) {
    const a = Number(spec[p]) || 0;
    if (a > 0.012) {
      activeIdx.push(p);
      activeAmp.push(a);
      energy += a * a;
    }
  }
  if (!activeIdx.length || energy < 1e-6) return out;

  // Synthesize crisp multi-harmonic 1-cycle wave using AllWave's Schroeder phase progression
  // so dense spectra never flatten/cancel while sparse spectra show pure harmonic partials.
  const stride = Math.max(1, Math.ceil(activeIdx.length / 16));
  const qOff = quad === "sin" ? 0 : (Math.PI * 0.5);
  const sign = polarity < 0 ? -1 : 1;
  const raw = new Float32Array(pts);
  let maxAbs = 1e-6;

  for (let i = 0; i < pts; i++) {
    const u = i / (pts - 1);
    const win = 0.22 + 0.78 * Math.sin(Math.PI * u);
    let sum = 0;
    for (let k = 0; k < activeIdx.length; k += stride) {
      const p = activeIdx[k];
      const a = activeAmp[k];
      const cycles = 1 + (p / Math.max(1, P - 1)) * 6.5;
      const schroeder = (Math.PI * k * (k - 1)) / Math.max(2, activeIdx.length);
      sum += a * Math.sin(2 * Math.PI * cycles * u + qOff + schroeder + phaseShiftRad);
    }
    const v = sign * sum * win;
    raw[i] = v;
    const av = Math.abs(v);
    if (av > maxAbs) maxAbs = av;
  }

  const rmsScale = Math.min(1, Math.pow(Math.sqrt(energy / Math.max(1, activeIdx.length)) * 2.2, 0.55));
  const gain = (0.90 * rmsScale) / maxAbs;
  for (let i = 0; i < pts; i++) {
    out[i] = Math.max(-1, Math.min(1, raw[i] * gain));
  }
  return out;
}

/**
 * Downsample any column/waveform array to `pts` samples in [-1, 1] for crisp 3D isometric rendering.
 */
export function resampleSlice(src, pts = 48, { bipolar = true, phaseShiftRad = 0, quad = "cos", polarity = 1 } = {}) {
  if (!bipolar) {
    return spectrumToWaveSlice(src, pts, { quad, polarity, phaseShiftRad });
  }
  const out = new Float32Array(pts);
  if (!src || !src.length) return out;
  const n = src.length;
  for (let i = 0; i < pts; i++) {
    const u = i / (pts - 1);
    const idx = Math.min(n - 1, Math.floor(u * (n - 1)));
    out[i] = Math.max(-1, Math.min(1, Number(src[idx]) || 0));
  }
  return out;
}

export function createOscRack(container, opts = {}) {
  const specs = (opts.specs || DEFAULT_OSC_SPECS).map((s, i) => ({
    ...DEFAULT_OSC_SPECS[i % DEFAULT_OSC_SPECS.length],
    ...s,
  }));
  const onChange = typeof opts.onChange === "function" ? opts.onChange : () => {};
  const onScrub = typeof opts.onScrub === "function" ? opts.onScrub : () => {};
  const onEdit = typeof opts.onEdit === "function" ? opts.onEdit : null;

  const rackEl = document.createElement("section");
  rackEl.className = "osc-rack";
  rackEl.setAttribute("aria-label", "4-Oscillator 3D Wavetable Rack");

  const oscs = specs.map((spec, idx) => ({
    idx,
    spec,
    muted: false,
    solo: false,
    sync: true,
    wtPos: idx === 0 ? 0.25 : idx === 1 ? 0.45 : idx === 2 ? 0.62 : 0.78,
    level: 0.85,
    phaseDeg: spec.defaultPhase,
    rms: 0.22,
    stack: makeDefaultStack(idx, 12, 48),
    stackLabel: "",
    liveMode: false,
    canvas: null,
    ctx: null,
    els: {},
  }));

  function bindKnob(el, getVal, setVal, { min = 0, max = 1, defaultVal = 0.5, step = 0.01 } = {}) {
    let dragging = false;
    let startY = 0;
    let startV = 0;

    const apply = (v) => {
      const clamped = Math.max(min, Math.min(max, v));
      setVal(clamped);
    };

    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      dragging = true;
      startY = e.clientY;
      startV = getVal();
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
    });

    el.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const dy = startY - e.clientY;
      const span = max - min;
      const sensitivity = e.shiftKey ? 360 : 140;
      apply(startV + (dy / sensitivity) * span);
    });

    const stop = (e) => {
      if (!dragging) return;
      dragging = false;
      try { el.releasePointerCapture(e.pointerId); } catch (_) {}
    };
    el.addEventListener("pointerup", stop);
    el.addEventListener("pointercancel", stop);

    el.addEventListener("wheel", (e) => {
      e.preventDefault();
      const dir = e.deltaY < 0 ? 1 : -1;
      apply(getVal() + dir * step * (e.shiftKey ? 0.25 : 1));
    }, { passive: false });

    el.addEventListener("dblclick", () => apply(defaultVal));
  }

  // Build 4 cards
  for (const osc of oscs) {
    const card = document.createElement("article");
    card.className = "osc-card";
    card.dataset.osc = String(osc.idx);

    const [r, g, b] = osc.spec.rgb;
    card.innerHTML = `
      <div class="osc-head">
        <button type="button" class="osc-pwr" aria-pressed="true" title="Toggle ${osc.spec.id} on/off"></button>
        <span class="osc-id">${osc.spec.id}</span>
        <span class="osc-sub">${osc.spec.sub}</span>
        <div class="osc-head-acts">
          ${onEdit ? `<button type="button" class="osc-edit" title="Open Wavetable Frame Editor for ${osc.spec.id}" aria-label="Edit ${osc.spec.id} wavetable frames"><svg viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M9.6 2.2L11.8 4.4L4.7 11.5H2.5V9.3L9.6 2.2Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/></svg></button>` : ""}
          <button type="button" class="osc-solo" aria-pressed="false" title="Solo ${osc.spec.id}">S</button>
        </div>
      </div>
      <div class="osc-scope-wrap" title="${onEdit ? "Drag horizontally to scrub WT POS · Double-click to open Frame Editor" : "Drag horizontally to scrub WT POS"}">
        <canvas class="osc-canvas"></canvas>
        <span class="osc-frame-tag"></span>
        <svg class="osc-adsr-badge" viewBox="0 0 42 18" aria-hidden="true">
          <path d="${osc.spec.adsrPath} L40,17 L2,17 Z" fill="rgba(${r},${g},${b},0.16)"/>
          <path d="${osc.spec.adsrPath}" fill="none" stroke="${osc.spec.soft}" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </div>
      <div class="osc-knobs">
        <div class="osc-knob-unit" data-k="wt">
          ${knobSvg(osc.spec.hex, osc.wtPos)}
          <div class="osc-knob-meta">
            <div class="osc-knob-top">
              <span class="osc-knob-lbl">WT POS</span>
              <button type="button" class="osc-sync on" aria-pressed="true" title="Sync WT POS with timeline playhead">SYNC</button>
            </div>
            <span class="osc-knob-val" data-v="wt">${(osc.wtPos * 100).toFixed(1)}%</span>
          </div>
        </div>
        <div class="osc-knob-unit" data-k="lvl">
          ${knobSvg(osc.spec.hex, osc.level)}
          <div class="osc-knob-meta">
            <span class="osc-knob-lbl">LEVEL</span>
            <span class="osc-knob-val" data-v="lvl">${fmtDb(osc.level)}</span>
          </div>
        </div>
        <div class="osc-knob-unit" data-k="ph">
          ${knobSvg(osc.spec.hex, osc.phaseDeg / 360)}
          <div class="osc-knob-meta">
            <span class="osc-knob-lbl">PHASE</span>
            <span class="osc-knob-val" data-v="ph">${Math.round(osc.phaseDeg)}&deg;</span>
          </div>
        </div>
      </div>
    `;

    osc.canvas = card.querySelector(".osc-canvas");
    osc.ctx = osc.canvas.getContext("2d", { alpha: true });
    osc.els = {
      card,
      pwr: card.querySelector(".osc-pwr"),
      edit: card.querySelector(".osc-edit"),
      solo: card.querySelector(".osc-solo"),
      scopeWrap: card.querySelector(".osc-scope-wrap"),
      frameTag: card.querySelector(".osc-frame-tag"),
      sync: card.querySelector(".osc-sync"),
      wtSvg: card.querySelector('[data-k="wt"] .osc-knob'),
      lvlSvg: card.querySelector('[data-k="lvl"] .osc-knob'),
      phSvg: card.querySelector('[data-k="ph"] .osc-knob'),
      wtVal: card.querySelector('[data-v="wt"]'),
      lvlVal: card.querySelector('[data-v="lvl"]'),
      phVal: card.querySelector('[data-v="ph"]'),
    };

    // Power (Mute) toggle
    osc.els.pwr.addEventListener("click", () => {
      osc.muted = !osc.muted;
      syncCardDom(osc);
      drawOsc(osc);
      onChange(osc.idx, snapshotOsc(osc), "mute");
    });

    // Solo toggle
    osc.els.solo.addEventListener("click", () => {
      osc.solo = !osc.solo;
      syncCardDom(osc);
      renderAll();
      onChange(osc.idx, snapshotOsc(osc), "solo");
    });

    if (onEdit && osc.els.edit) {
      osc.els.edit.addEventListener("click", () => onEdit(osc.idx, snapshotOsc(osc)));
      osc.els.scopeWrap.addEventListener("dblclick", (e) => {
        e.preventDefault();
        onEdit(osc.idx, snapshotOsc(osc));
      });
    }

    // SYNC toggle
    osc.els.sync.addEventListener("click", () => {
      osc.sync = !osc.sync;
      syncCardDom(osc);
      onChange(osc.idx, snapshotOsc(osc), "sync");
    });

    // Rotary knobs
    bindKnob(osc.els.wtSvg, () => osc.wtPos, (v) => {
      osc.wtPos = v;
      syncCardDom(osc);
      drawOsc(osc);
      onChange(osc.idx, snapshotOsc(osc), "wtPos");
      if (osc.sync) onScrub(v, osc.idx);
    }, { min: 0, max: 1, defaultVal: 0, step: 0.03 });

    bindKnob(osc.els.lvlSvg, () => osc.level, (v) => {
      osc.level = v;
      syncCardDom(osc);
      drawOsc(osc);
      onChange(osc.idx, snapshotOsc(osc), "level");
    }, { min: 0, max: 1, defaultVal: 0.85, step: 0.04 });

    bindKnob(osc.els.phSvg, () => osc.phaseDeg, (v) => {
      osc.phaseDeg = ((v % 360) + 360) % 360;
      syncCardDom(osc);
      drawOsc(osc);
      onChange(osc.idx, snapshotOsc(osc), "phase");
    }, { min: 0, max: 360, defaultVal: osc.spec.defaultPhase, step: 15 });

    // Horizontal drag directly on 3D isometric scope scrubs WT POS smoothly
    let scrubbing = false;
    const scrubScope = (e) => {
      const r = osc.els.scopeWrap.getBoundingClientRect();
      const v = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
      osc.wtPos = v;
      syncCardDom(osc);
      drawOsc(osc);
      onChange(osc.idx, snapshotOsc(osc), "wtPos");
      if (osc.sync) onScrub(v, osc.idx);
    };
    osc.els.scopeWrap.addEventListener("pointerdown", (e) => {
      scrubbing = true;
      try { osc.els.scopeWrap.setPointerCapture(e.pointerId); } catch (_) {}
      scrubScope(e);
    });
    osc.els.scopeWrap.addEventListener("pointermove", (e) => { if (scrubbing) scrubScope(e); });
    osc.els.scopeWrap.addEventListener("pointerup", () => { scrubbing = false; });
    osc.els.scopeWrap.addEventListener("pointercancel", () => { scrubbing = false; });

    rackEl.appendChild(card);
  }

  container.innerHTML = "";
  container.appendChild(rackEl);

  function snapshotOsc(osc) {
    return {
      idx: osc.idx,
      muted: osc.muted,
      solo: osc.solo,
      sync: osc.sync,
      wtPos: osc.wtPos,
      level: osc.level,
      phaseDeg: osc.phaseDeg,
    };
  }

  function syncCardDom(osc) {
    const anySolo = oscs.some((o) => o.solo);
    const effectivelySilent = osc.muted || (anySolo && !osc.solo);
    osc.els.card.classList.toggle("is-muted", effectivelySilent);
    osc.els.card.classList.toggle("is-solo", osc.solo);
    osc.els.pwr.setAttribute("aria-pressed", String(!osc.muted));
    osc.els.solo.classList.toggle("on", osc.solo);
    osc.els.solo.setAttribute("aria-pressed", String(osc.solo));
    osc.els.sync.classList.toggle("on", osc.sync);
    osc.els.sync.setAttribute("aria-pressed", String(osc.sync));
    updateKnobSvg(osc.els.wtSvg, osc.wtPos);
    updateKnobSvg(osc.els.lvlSvg, osc.level);
    updateKnobSvg(osc.els.phSvg, osc.phaseDeg / 360);
    osc.els.wtVal.textContent = `${(osc.wtPos * 100).toFixed(1)}%`;
    osc.els.lvlVal.textContent = fmtDb(osc.level);
    osc.els.phVal.textContent = `${Math.round(osc.phaseDeg)}°`;
    if (osc.stack.length > 1) {
      const fIdx = Math.round(osc.wtPos * (osc.stack.length - 1)) + 1;
      osc.els.frameTag.textContent = osc.stackLabel
        ? `${osc.stackLabel} · ${fIdx}/${osc.stack.length}`
        : `${fIdx}/${osc.stack.length}`;
    } else {
      osc.els.frameTag.textContent = osc.stackLabel || "";
    }
  }

  function sizeCanvases() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    for (const osc of oscs) {
      const rect = osc.els.scopeWrap.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round(rect.height * dpr));
      if (osc.canvas.width !== w || osc.canvas.height !== h) {
        osc.canvas.width = w;
        osc.canvas.height = h;
      }
    }
  }

  // Pure 2D-Canvas 3D Isometric Wavetable Stack Renderer (BitWave x Serum 2 look)
  function drawOsc(osc) {
    const cv = osc.canvas;
    const g = osc.ctx;
    if (!cv || !g || !cv.width || !cv.height) return;

    const W = cv.width;
    const H = cv.height;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    g.clearRect(0, 0, W, H);

    const [r, gr, b] = osc.spec.rgb;
    const slices = osc.stack.length || 1;
    const visibleSlices = Math.min(14, slices);

    // Isometric projection basis:
    //   x_norm in [0..1] runs left-back -> right-front slightly downward
    //   z_norm in [0..1] runs right-back -> left-front (front = nearest viewer)
    //   y_val  in [-1..1] lifts vertically upward
    const cx = W * 0.50;
    const cy = H * 0.62;
    const spanX = W * 0.52;
    const spanZ = W * 0.30;
    const tiltX = H * 0.24;
    const tiltZ = H * 0.24;
    const ampScale = H * 0.23 * Math.max(0.15, osc.level);

    const project = (u, z, y) => {
      const ux = u - 0.5;
      const uz = z - 0.5;
      const px = cx + ux * spanX - uz * spanZ;
      const py = cy + ux * tiltX + uz * tiltZ - y * ampScale;
      return [px, py];
    };

    // 1. Delicate isometric wireframe cage (floor diamond + subtle back walls)
    const [fl0x, fl0y] = project(0, 0, 0);
    const [fl1x, fl1y] = project(1, 0, 0);
    const [fl2x, fl2y] = project(1, 1, 0);
    const [fl3x, fl3y] = project(0, 1, 0);

    g.save();
    g.strokeStyle = "rgba(164, 198, 214, 0.13)";
    g.lineWidth = Math.max(1, 0.85 * dpr);
    g.beginPath();
    g.moveTo(fl0x, fl0y);
    g.lineTo(fl1x, fl1y);
    g.lineTo(fl2x, fl2y);
    g.lineTo(fl3x, fl3y);
    g.closePath();
    g.stroke();

    // Subtle mid gridline on floor
    const [m0x, m0y] = project(0, 0.5, 0);
    const [m1x, m1y] = project(1, 0.5, 0);
    g.strokeStyle = "rgba(164, 198, 214, 0.065)";
    g.beginPath();
    g.moveTo(m0x, m0y);
    g.lineTo(m1x, m1y);
    g.stroke();

    // Vertical corner posts (faint)
    const cageH = 0.72;
    for (const [u, z] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const [bx, by] = project(u, z, -0.35);
      const [tx, ty] = project(u, z, cageH);
      g.strokeStyle = "rgba(164, 198, 214, 0.08)";
      g.beginPath();
      g.moveTo(bx, by);
      g.lineTo(tx, ty);
      g.stroke();
    }

    // Active slice continuous index
    const activeZ = osc.wtPos;
    const phaseOff = ((osc.phaseDeg - osc.spec.defaultPhase) / 360) * 1.0;

    // 2. Draw stacked depth slices back-to-front (z = 0 back -> z = 1 front)
    for (let k = 0; k < visibleSlices; k++) {
      const z = visibleSlices > 1 ? k / (visibleSlices - 1) : 0.5;
      const srcIdx = Math.min(slices - 1, Math.round(z * (slices - 1)));
      const arr = osc.stack[srcIdx];
      if (!arr || !arr.length) continue;

      const dist = Math.abs(z - activeZ);
      const nearActive = dist < (0.85 / Math.max(1, visibleSlices - 1));
      const depthAlpha = 0.14 + 0.24 * z;

      drawSliceCurve(g, arr, z, project, phaseOff, {
        stroke: `rgba(${r},${gr},${b},${nearActive ? 0.52 : depthAlpha.toFixed(3)})`,
        fill: `rgba(${r},${gr},${b},${(0.032 + 0.035 * z).toFixed(3)})`,
        lineWidth: Math.max(1, (nearActive ? 1.3 : 0.95) * dpr),
        glow: false,
      });
    }

    // 3. Draw luminous interpolated active slice right at `wtPos`
    const fExact = activeZ * (slices - 1);
    const i0 = Math.max(0, Math.min(slices - 1, Math.floor(fExact)));
    const i1 = Math.max(0, Math.min(slices - 1, i0 + 1));
    const frac = fExact - i0;
    const a0 = osc.stack[i0];
    const a1 = osc.stack[i1];
    if (a0 && a1) {
      const pts = a0.length;
      const interp = new Float32Array(pts);
      for (let i = 0; i < pts; i++) {
        interp[i] = a0[i] * (1 - frac) + (a1[i] ?? a0[i]) * frac;
      }
      drawSliceCurve(g, interp, activeZ, project, phaseOff, {
        stroke: osc.spec.soft,
        fill: `rgba(${r},${gr},${b},0.22)`,
        lineWidth: Math.max(1.8, 2.0 * dpr),
        glow: true,
        glowColor: osc.spec.hex,
        glowBlur: 9 * dpr,
      });
    }

    g.restore();
  }

  function drawSliceCurve(g, arr, z, project, phaseOff, style) {
    const n = arr.length;
    if (n < 2) return;
    const step = n > 64 ? Math.max(1, Math.floor(n / 64)) : 1;
    const [b0x, b0y] = project(0, z, 0);
    const [b1x, b1y] = project(1, z, 0);

    // Subtle filled curtain down to slice baseline
    g.beginPath();
    g.moveTo(b0x, b0y);
    for (let i = 0; i < n; i += step) {
      const u = i / (n - 1);
      const shiftedIdx = (((i + Math.round(phaseOff * n)) % n) + n) % n;
      const [px, py] = project(u, z, arr[shiftedIdx]);
      g.lineTo(px, py);
    }
    g.lineTo(b1x, b1y);
    g.closePath();
    g.fillStyle = style.fill;
    g.fill();

    // Glowing trace
    g.save();
    g.beginPath();
    for (let i = 0; i < n; i += step) {
      const u = i / (n - 1);
      const shiftedIdx = (((i + Math.round(phaseOff * n)) % n) + n) % n;
      const [px, py] = project(u, z, arr[shiftedIdx]);
      if (i === 0) g.moveTo(px, py);
      else g.lineTo(px, py);
    }
    g.strokeStyle = style.stroke;
    g.lineWidth = style.lineWidth;
    g.lineJoin = "round";
    g.lineCap = "round";
    if (style.glow) {
      g.shadowColor = style.glowColor;
      g.shadowBlur = style.glowBlur;
    }
    g.stroke();
    g.restore();
  }

  function renderAll() {
    sizeCanvases();
    for (const osc of oscs) drawOsc(osc);
  }

  const ro = typeof ResizeObserver !== "undefined"
    ? new ResizeObserver(() => renderAll())
    : null;
  if (ro) ro.observe(rackEl);
  window.addEventListener("resize", renderAll);

  // Initial DOM sync & paint
  for (const osc of oscs) syncCardDom(osc);
  requestAnimationFrame(renderAll);

  return {
    el: rackEl,
    oscs,

    setStack(oscIdx, frames, label = "") {
      const osc = oscs[oscIdx];
      if (!osc || !Array.isArray(frames) || !frames.length) return;
      osc.stack = frames;
      osc.stackLabel = label;
      osc.liveMode = false;
      syncCardDom(osc);
      drawOsc(osc);
    },

    pushLiveSlice(oscIdx, rawSlice, rms = 0, { bipolar = false, maxSlices = 14, quad = "cos", polarity = 1 } = {}) {
      const osc = oscs[oscIdx];
      if (!osc) return;
      if (!osc.liveMode) {
        osc.stack = [];
        osc.liveMode = true;
      }
      const resampled = resampleSlice(rawSlice, 48, {
        bipolar,
        quad,
        polarity,
        phaseShiftRad: (osc.phaseDeg * Math.PI) / 180,
      });
      osc.stack.push(resampled);
      if (osc.stack.length > maxSlices) osc.stack.shift();
      osc.rms = rms;
      if (osc.sync) {
        osc.wtPos = 1; // live newest slice at front of stack
        syncCardDom(osc);
      }
      drawOsc(osc);
    },

    setTimelinePos(frac) {
      const f = Math.max(0, Math.min(1, Number(frac) || 0));
      for (const osc of oscs) {
        if (!osc.sync) continue;
        if (Math.abs(osc.wtPos - f) > 0.0015) {
          osc.wtPos = f;
          syncCardDom(osc);
          drawOsc(osc);
        }
      }
    },

    setOscState(oscIdx, patch = {}) {
      const osc = oscs[oscIdx];
      if (!osc) return;
      if (patch.muted !== undefined) osc.muted = !!patch.muted;
      if (patch.solo !== undefined) osc.solo = !!patch.solo;
      if (patch.sync !== undefined) osc.sync = !!patch.sync;
      if (patch.wtPos !== undefined) osc.wtPos = Math.max(0, Math.min(1, Number(patch.wtPos) || 0));
      if (patch.level !== undefined) osc.level = Math.max(0, Math.min(1, Number(patch.level) || 0));
      if (patch.phaseDeg !== undefined) osc.phaseDeg = ((Number(patch.phaseDeg) || 0) % 360 + 360) % 360;
      if (patch.sub !== undefined) {
        osc.spec.sub = String(patch.sub);
        const el = osc.els.card.querySelector(".osc-sub");
        if (el) el.textContent = osc.spec.sub;
      }
      syncCardDom(osc);
      drawOsc(osc);
    },

    renderAll,
    getState() {
      return oscs.map(snapshotOsc);
    },
  };
}
