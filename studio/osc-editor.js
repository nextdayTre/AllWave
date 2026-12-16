// Serum 2 x BitWave x Chime Wavetable Frame Editor Overlay.
//
// Single shared modal/overlay editing all 4 oscillators (`OSC 1..4`) cleanly without
// cluttering the default Studio workspace. All DSP/math delegates to src/engine/wavetable.js.

import {
  FRAME_SIZE,
  MAX_FRAMES_PER_OSC,
  WAVETABLE_PRESETS,
  analyzeFrameFFT,
  synthesizeFromFFT,
  frameToBitWaveHex,
  quantizeFrameLattice,
  removeDC,
  normalizeFrame,
  zeroCrossFrame,
  invertPolarity,
  rotateFramePhase,
  quadraturePartnerFrame,
  octaveTileFrame,
  mirrorSymmetry,
  applyGeometryEnvelope,
  applyHarmonicPhasePreset,
  morphFrameRange,
  deriveFrameStack,
  applyBrushSegment,
  evalWaveExpression,
  makePresetStack,
  exportOscToBitWaveJson,
  exportBankToChimeTriad,
  importTriadToFrames,
} from "../src/engine/wavetable.js";
import { DEFAULT_OSC_SPECS } from "./osc-rack.js";

const BRUSHES = [
  {
    id: "line",
    title: "Line / Freehand draw",
    svg: '<path d="M3 10.5L13 5.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  },
  {
    id: "sine",
    title: "Smooth S-Curve / Sine",
    svg: '<path d="M2.5 8C4.5 3 6.5 3 8 8C9.5 13 11.5 13 13.5 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
  },
  {
    id: "step",
    title: "BitWave Nibble Staircase",
    svg: '<path d="M2.5 11H5.5V7H9.5V4.5H13.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  {
    id: "arch",
    title: "Arch / Parabolic Curve",
    svg: '<path d="M2.5 11.5Q8 2 13.5 11.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
  },
  {
    id: "smooth",
    title: "Smooth / Low-pass brush",
    svg: '<path d="M2.5 8Q5.2 5 8 8T13.5 8" stroke="currentColor" stroke-width="1.5" stroke-dasharray="1.8 1.5" stroke-linecap="round"/>',
  },
  {
    id: "noise",
    title: "Deterministic Texture / Noise",
    svg: '<path d="M2.5 8L4.3 4.5L6.1 11.5L7.9 5.5L9.8 11L11.6 6L13.5 8.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>',
  },
];

const FFT_ZOOMS = [
  { label: "4×", bins: 32 },
  { label: "2×", bins: 64 },
  { label: "1×", bins: 128 },
];

export function createOscEditor({
  bank,
  onBankChange = () => {},
  onAuditionToggle = () => {},
  onCaptureTimeline = () => null,
  onSendTimeline = () => {},
  onBroadcastChime = () => {},
  getCavityRatio = () => 0.7,
} = {}) {
  const ed = {
    open: false,
    oscIdx: 0,
    brush: "line",
    mirror: false,
    showCavity: false,
    autoFft: true,
    fftZoomIdx: 1, // 64 bins default
    gridX: 16,     // BitWave 16-nibble default!
    gridY: 16,     // 4-bit 0x0..0xF default!
    procScope: "single", // "single" | "all"
    sendDomain: "spectrum",
    clipboardFrame: null,
    auditioning: false,
    cachedFft: null,
    hoverInfo: "",
  };

  // Build lightweight overlay root
  const backdrop = document.createElement("div");
  backdrop.className = "wte-backdrop hidden";
  backdrop.id = "wte-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-label", "Wavetable Frame Editor");

  backdrop.innerHTML = `
    <div class="wte-shell" id="wte-shell">
      <!-- TOP BAR -->
      <header class="wte-top">
        <div class="wte-top-l">
          <span class="wte-brand mono">ALLWAVE &middot; FRAME EDITOR</span>
          <span class="wte-osc-pill mono" id="wte-osc-pill">OSC 1 &middot; +cos Sustain</span>
          <span class="wte-status mono" id="wte-status">16&times;16 BitWave lattice</span>
        </div>
        <div class="wte-top-r">
          <button type="button" class="wte-btn accent" id="wte-audition" aria-pressed="false" title="Hold C3 to audition 4-Osc Wavetable Bank live while editing">&#9654; Audition</button>
          <button type="button" class="wte-btn" id="wte-capture" title="Capture current Studio timeline slots into this oscillator's frames">Capture</button>
          <div class="wte-send-grp">
            <select id="wte-send-domain" class="wte-sel compact" title="Domain when baking oscillator frames onto Studio timeline">
              <option value="spectrum" selected>Spec</option>
              <option value="waveform">Wave</option>
            </select>
            <button type="button" class="wte-btn" id="wte-send-tl" title="Bake this oscillator's frame bank onto the Studio timeline">Send &rarr; Timeline</button>
          </div>
          <button type="button" class="wte-btn" id="wte-exp-bw" title="Download native .bitwave.json frame log">.bitwave</button>
          <button type="button" class="wte-btn" id="wte-send-chime" title="Broadcast chime-triad/1 packet to Ramanujan Chime &amp; BitWave">&rarr; Chime</button>
          <button type="button" class="wte-close" id="wte-close" title="Close Frame Editor (Esc)" aria-label="Close">&times;</button>
        </div>
      </header>

      <!-- UPPER HARMONIC FFT STRIP (Serum 2 Green Magnitude + Phase Bars) -->
      <section class="wte-fft-band" aria-label="Harmonic FFT editor">
        <div class="wte-osc-rail">
          <span class="wte-mini-lbl mono">OSC</span>
          <div class="wte-osc-tabs" id="wte-osc-tabs">
            <button type="button" class="wte-osc-tab on" data-osc="0">1</button>
            <button type="button" class="wte-osc-tab" data-osc="1">2</button>
            <button type="button" class="wte-osc-tab" data-osc="2">3</button>
            <button type="button" class="wte-osc-tab" data-osc="3">4</button>
          </div>
          <button type="button" class="wte-mini-toggle on" id="wte-auto-fft" aria-pressed="true" title="Automatically synchronize FFT bars with 2D waveform edits">FFT</button>
        </div>

        <div class="wte-fft-wrap">
          <canvas id="wte-fft-canvas" class="wte-fft-canvas"></canvas>
          <span class="wte-fft-hud mono" id="wte-fft-hud">Drag top bars: Partial Amp &middot; Bottom bars: Phase</span>
        </div>

        <div class="wte-fft-right">
          <button type="button" class="wte-mini-btn mono" id="wte-fft-zoom" title="Cycle harmonic bin zoom (32 / 64 / 128 partials)">2&times;</button>
          <span class="wte-mini-lbl mono">PHASE</span>
          <div class="wte-phase-btns">
            <button type="button" class="wte-tiny-btn" data-ph="zero" title="Zero-phase all harmonics">0&deg;</button>
            <button type="button" class="wte-tiny-btn" data-ph="quad" title="+90° quadrature phase">90&deg;</button>
            <button type="button" class="wte-tiny-btn" data-ph="schroeder" title="Schroeder low-crest harmonic phases">Schr</button>
          </div>
        </div>
      </section>

      <!-- CENTER 3-COLUMN WORKSPACE: BRUSHES | 2D WAVEFORM CANVAS | PROCESS & GRID -->
      <section class="wte-mid">
        <!-- LEFT BRUSH RAIL -->
        <aside class="wte-brush-rail" aria-label="Waveform brushes">
          <span class="wte-sec-lbl mono">BRUSH</span>
          <div class="wte-brush-grid" id="wte-brush-grid">
            ${BRUSHES.map((b) => `
              <button type="button" class="wte-brush-btn${b.id === "line" ? " on" : ""}" data-brush="${b.id}" title="${b.title}" aria-label="${b.title}">
                <svg viewBox="0 0 16 16" fill="none">${b.svg}</svg>
              </button>
            `).join("")}
          </div>
          <button type="button" class="wte-rail-toggle" id="wte-mirror" aria-pressed="false" title="Odd mirror symmetry while painting">&harr; Mirror</button>
          <button type="button" class="wte-rail-toggle" id="wte-cavity" aria-pressed="false" title="Overlay red ±r cavity rails">&plusmn;r Rail</button>
        </aside>

        <!-- CENTER 2D SINGLE-FRAME WAVEFORM CANVAS -->
        <div class="wte-wave-wrap" id="wte-wave-wrap">
          <canvas id="wte-wave-canvas" class="wte-wave-canvas"></canvas>
          <span class="wte-wave-hud mono" id="wte-wave-hud"></span>
        </div>

        <!-- RIGHT PROCESS / MORPH / GRID RAIL -->
        <aside class="wte-proc-rail" aria-label="Frame processing and grid controls">
          <div class="wte-proc-block">
            <select id="wte-preset" class="wte-sel" aria-label="Load wavetable preset">
              <option value="">Preset&hellip;</option>
              ${WAVETABLE_PRESETS.map((p) => `<option value="${p.id}">${p.label}</option>`).join("")}
            </select>
            <div class="wte-row-2">
              <button type="button" class="wte-mini-btn" id="wte-import" title="Import BitWave hex, .bitwave.json, or chime-triad/1">IMPORT</button>
              <button type="button" class="wte-mini-btn" id="wte-scope" title="Toggle Process scope: Single frame vs All frames">SINGLE</button>
            </div>
          </div>

          <div class="wte-proc-block">
            <span class="wte-sec-lbl mono">PROCESS</span>
            <select id="wte-proc-sel" class="wte-sel" aria-label="Apply waveform transform">
              <option value="">Apply Op&hellip;</option>
              <option value="norm">Normalize Peak</option>
              <option value="dc">Remove DC</option>
              <option value="zc">Zero-Cross Edges</option>
              <option value="inv">Invert Polarity (&Oslash;)</option>
              <option value="quant4">BitWave 4-Bit Snap (&kappa;)</option>
              <option value="rol">ROL +1/16 (Phase L)</option>
              <option value="ror">ROR &minus;1/16 (Phase R)</option>
              <option value="quad">+90&deg; Quad Partner</option>
              <option value="tile2">Octave Tile 2&times; (2^1)</option>
              <option value="sphere">Sphere Taper (Morlet)</option>
              <option value="odd">Odd Symmetry</option>
              <option value="even">Even Symmetry</option>
            </select>
            <select id="wte-derive-sel" class="wte-sel" aria-label="Derive stack from sibling oscillators">
              <option value="">Triad Derive&hellip;</option>
              <option value="quad1">OSC 1 &rarr; +90&deg; Quad</option>
              <option value="quant1">OSC 1 &rarr; 4-Bit Skeleton</option>
              <option value="diff13">Null Diff (OSC 1 &minus; OSC 3)</option>
              <option value="xor12">BitWave XOR (OSC 1 &oplus; 2)</option>
            </select>
            <select id="wte-morph-sel" class="wte-sel" aria-label="Morph frames">
              <option value="">Morph&hellip;</option>
              <option value="spectral">Spectral Morph (8f)</option>
              <option value="quadrature">Quadrature &mu; Morph (8f)</option>
              <option value="linear">Linear X-Fade (8f)</option>
            </select>
          </div>

          <div class="wte-proc-block">
            <div class="wte-grid-hdr">
              <span class="wte-sec-lbl mono">GRID</span>
              <button type="button" class="wte-tiny-btn on" id="wte-grid-bw" title="Snap to BitWave 16x16 4-bit hex nibble lattice">16&times;16</button>
            </div>
            <div class="wte-row-2">
              <label class="wte-grid-ctl mono">
                <span>X</span>
                <select id="wte-gx" class="wte-sel compact">
                  <option value="0">Free</option>
                  <option value="8">8</option>
                  <option value="16" selected>16</option>
                  <option value="32">32</option>
                  <option value="64">64</option>
                </select>
              </label>
              <label class="wte-grid-ctl mono">
                <span>Y</span>
                <select id="wte-gy" class="wte-sel compact">
                  <option value="0">Free</option>
                  <option value="8">8</option>
                  <option value="16" selected>16</option>
                </select>
              </label>
            </div>
            <div class="wte-nudge-row">
              <button type="button" class="wte-tiny-btn" data-nudge="l" title="Shift waveform left (ROL)">&lt;</button>
              <button type="button" class="wte-tiny-btn" data-nudge="r" title="Shift waveform right (ROR)">&gt;</button>
              <button type="button" class="wte-tiny-btn" data-nudge="u" title="Boost amplitude +10%">&and;</button>
              <button type="button" class="wte-tiny-btn" data-nudge="d" title="Attenuate amplitude -10%">&or;</button>
            </div>
          </div>
        </aside>
      </section>

      <!-- BOTTOM FRAME STRIP (Single-Canvas Thumbnail Filmstrip) -->
      <section class="wte-strip-wrap" aria-label="Oscillator frame bank">
        <canvas id="wte-strip-canvas" class="wte-strip-canvas"></canvas>
      </section>

      <!-- FOOTER CONTROL BAR + BITWAVE HEX / FORMULA BAR -->
      <footer class="wte-foot">
        <div class="wte-wt-pos mono">
          <span class="wte-pos-num" id="wte-pos-num">1 / 8</span>
          <button type="button" class="wte-tiny-btn" id="wte-prev" title="Previous frame">&minus;</button>
          <button type="button" class="wte-tiny-btn" id="wte-next" title="Next frame">+</button>
        </div>
        <div class="wte-frame-acts">
          <button type="button" class="wte-mini-btn" id="wte-copy" title="Copy current frame">COPY</button>
          <button type="button" class="wte-mini-btn" id="wte-paste" title="Paste copied frame">PASTE</button>
          <button type="button" class="wte-mini-btn" id="wte-dup" title="Duplicate current frame after it">DUP</button>
          <button type="button" class="wte-mini-btn danger" id="wte-remove" title="Remove current frame">REMOVE</button>
        </div>
        <form class="wte-formula-form" id="wte-formula-form">
          <span class="wte-formula-tag mono">HEX / FX</span>
          <input type="text" id="wte-formula" class="wte-formula-inp mono" placeholder="BitWave hex (8ADEFEDA85210125) or formula (sin(pi*x) + 0.35*sin(3*pi*x))" autocomplete="off" spellcheck="false" aria-label="BitWave hex register or waveform formula">
          <button type="submit" class="wte-mini-btn">Apply</button>
        </form>
      </footer>
    </div>
  `;

  document.body.appendChild(backdrop);

  const $ = (sel) => backdrop.querySelector(sel);
  const elShell = $("#wte-shell");
  const elOscPill = $("#wte-osc-pill");
  const elStatus = $("#wte-status");
  const elAudition = $("#wte-audition");
  const elFftCanvas = $("#wte-fft-canvas");
  const elWaveCanvas = $("#wte-wave-canvas");
  const elStripCanvas = $("#wte-strip-canvas");
  const elFftHud = $("#wte-fft-hud");
  const elWaveHud = $("#wte-wave-hud");
  const elPosNum = $("#wte-pos-num");
  const elFormula = $("#wte-formula");
  const elScopeBtn = $("#wte-scope");
  const elZoomBtn = $("#wte-fft-zoom");
  const elGridX = $("#wte-gx");
  const elGridY = $("#wte-gy");
  const elGridBw = $("#wte-grid-bw");

  const fftCtx = elFftCanvas.getContext("2d");
  const waveCtx = elWaveCanvas.getContext("2d");
  const stripCtx = elStripCanvas.getContext("2d");

  function curOsc() {
    return bank[ed.oscIdx] || bank[0];
  }
  function curSpec() {
    return DEFAULT_OSC_SPECS[ed.oscIdx % DEFAULT_OSC_SPECS.length];
  }
  function curFrame() {
    const o = curOsc();
    o.activeFrame = Math.max(0, Math.min(o.frames.length - 1, o.activeFrame || 0));
    return o.frames[o.activeFrame];
  }
  function setCurFrame(samples, { notify = true, syncHex = true } = {}) {
    const o = curOsc();
    o.activeFrame = Math.max(0, Math.min(o.frames.length - 1, o.activeFrame || 0));
    o.frames[o.activeFrame] = samples;
    if (ed.autoFft) ed.cachedFft = analyzeFrameFFT(samples);
    if (syncHex) syncFormulaHex();
    if (notify) notifyChange();
    renderAll();
  }
  function syncWtPosFromActiveFrame() {
    const o = curOsc();
    o.wtPos = o.frames.length > 1 ? o.activeFrame / (o.frames.length - 1) : 0;
  }
  function syncFormulaHex() {
    if (document.activeElement === elFormula) return;
    elFormula.value = frameToBitWaveHex(curFrame(), 16);
  }
  function setStatus(msg) {
    elStatus.textContent = msg;
  }
  function notifyChange(kind = "frames") {
    onBankChange(ed.oscIdx, curOsc(), kind);
  }

  // ---------------------------------------------------------------- Canvas Sizing & Drawing

  function sizeCanvas(cv) {
    const rect = cv.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (cv.width !== w || cv.height !== h) {
      cv.width = w;
      cv.height = h;
    }
    return { w, h, dpr };
  }

  function drawFFT() {
    const { w: W, h: H, dpr } = sizeCanvas(elFftCanvas);
    const g = fftCtx;
    g.clearRect(0, 0, W, H);

    const spec = curSpec();
    const [r, gr, b] = spec.rgb;
    const fft = ed.cachedFft || analyzeFrameFFT(curFrame());
    ed.cachedFft = fft;

    const zoom = FFT_ZOOMS[ed.fftZoomIdx];
    const bins = Math.min(zoom.bins, fft.half - 1);
    const splitY = Math.round(H * 0.68);

    // Background bands
    g.fillStyle = "#06090e";
    g.fillRect(0, 0, W, H);
    g.fillStyle = "rgba(12, 19, 28, 0.55)";
    g.fillRect(0, splitY, W, H - splitY);

    // Subtle octave gridlines (bins 1, 2, 4, 8, 16, 32, 64)
    g.strokeStyle = "rgba(148, 186, 206, 0.10)";
    g.lineWidth = Math.max(1, dpr);
    for (let p = 1; p < bins; p <<= 1) {
      const x = ((p - 1) / bins) * W;
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, H);
      g.stroke();
    }
    // Split line
    g.strokeStyle = "rgba(148, 186, 206, 0.22)";
    g.beginPath();
    g.moveTo(0, splitY);
    g.lineTo(W, splitY);
    g.stroke();

    // Draw harmonic magnitude + phase bars
    const barW = W / bins;
    const pad = Math.max(1, barW * 0.16);
    const phaseMid = splitY + (H - splitY) * 0.5;
    const phaseHalf = (H - splitY) * 0.42;

    for (let k = 1; k <= bins; k++) {
      const x = (k - 1) * barW + pad * 0.5;
      const bw = Math.max(1.2, barW - pad);
      const mag = Math.min(1, fft.mags[k] || 0);
      // Slight perceptual gamma curve so overtones remain clearly editable
      const magVis = Math.pow(mag, 0.72);
      const bh = Math.max(mag > 0.002 ? 2 * dpr : 0, magVis * (splitY - 4 * dpr));

      // Magnitude bar (top)
      if (bh > 0) {
        const grad = g.createLinearGradient(0, splitY - bh, 0, splitY);
        grad.addColorStop(0, spec.soft);
        grad.addColorStop(1, `rgba(${r},${gr},${b},0.35)`);
        g.fillStyle = grad;
        g.fillRect(x, splitY - bh, bw, bh);
        // Glowing top cap
        g.fillStyle = spec.soft;
        g.fillRect(x, splitY - bh, bw, Math.max(1.5, 1.5 * dpr));
      } else {
        g.fillStyle = "rgba(148, 186, 206, 0.06)";
        g.fillRect(x, splitY - 2 * dpr, bw, 2 * dpr);
      }

      // Phase bar (bottom, centered at 0 rad)
      const phNorm = (fft.phases[k] || 0) / Math.PI; // [-1, 1]
      const phH = phNorm * phaseHalf;
      g.fillStyle = mag > 0.008 ? "rgba(130, 212, 232, 0.65)" : "rgba(148, 186, 206, 0.14)";
      if (phH >= 0) {
        g.fillRect(x, phaseMid - phH, bw, Math.max(1.5 * dpr, phH));
      } else {
        g.fillRect(x, phaseMid, bw, Math.max(1.5 * dpr, -phH));
      }
    }
  }

  function drawWave() {
    const { w: W, h: H, dpr } = sizeCanvas(elWaveCanvas);
    const g = waveCtx;
    g.clearRect(0, 0, W, H);

    const spec = curSpec();
    const [r, gr, b] = spec.rgb;
    const samples = curFrame();
    const n = samples.length;
    const padY = Math.round(12 * dpr);
    const plotH = Math.max(10, H - padY * 2);
    const midY = padY + plotH * 0.5;
    const ampY = plotH * 0.5;

    // Background
    g.fillStyle = "#070b11";
    g.fillRect(0, 0, W, H);

    // Grid X & Grid Y
    const gx = ed.gridX >= 2 ? ed.gridX : 8;
    const gy = ed.gridY >= 2 ? ed.gridY : 8;

    g.lineWidth = Math.max(1, 0.85 * dpr);
    for (let i = 1; i < gx; i++) {
      const x = (i / gx) * W;
      const major = i === gx / 2 || (gx === 16 && i % 4 === 0);
      g.strokeStyle = major ? "rgba(164, 202, 222, 0.16)" : "rgba(164, 202, 222, 0.065)";
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, H);
      g.stroke();
    }
    for (let j = 1; j < gy; j++) {
      const y = padY + (j / gy) * plotH;
      const center = Math.abs(j / gy - 0.5) < 0.001;
      g.strokeStyle = center ? "rgba(164, 202, 222, 0.24)" : "rgba(164, 202, 222, 0.065)";
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(W, y);
      g.stroke();
    }

    // Center 0x8 zero-line if gridY is odd/free
    g.strokeStyle = "rgba(164, 202, 222, 0.22)";
    g.beginPath();
    g.moveTo(0, midY);
    g.lineTo(W, midY);
    g.stroke();

    // Optional red ±r Cavity threshold rails
    if (ed.showCavity) {
      const eta = Math.max(0.1, Math.min(1, Number(getCavityRatio()) || 0.7));
      const yTop = midY - eta * ampY;
      const yBot = midY + eta * ampY;
      g.save();
      g.strokeStyle = "rgba(242, 100, 125, 0.55)";
      g.setLineDash([5 * dpr, 4 * dpr]);
      g.lineWidth = Math.max(1, 1.15 * dpr);
      g.beginPath();
      g.moveTo(0, yTop); g.lineTo(W, yTop);
      g.moveTo(0, yBot); g.lineTo(W, yBot);
      g.stroke();
      g.restore();
    }

    // Subtle BitWave 0xF / 0x8 / 0x0 labels on left margin when 16x16 active
    if (ed.gridX === 16 && ed.gridY === 16) {
      g.save();
      g.font = `500 ${Math.round(9.5 * dpr)}px "JetBrains Mono", monospace`;
      g.fillStyle = "rgba(164, 202, 222, 0.36)";
      g.fillText("0xF", 6 * dpr, padY + 9 * dpr);
      g.fillText("0x8", 6 * dpr, midY - 3 * dpr);
      g.fillText("0x0", 6 * dpr, H - padY - 3 * dpr);
      g.restore();
    }

    // Filled phosphor curtain down to midpoint (Serum 2 green glow look)
    g.beginPath();
    g.moveTo(0, midY);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * W;
      const y = midY - samples[i] * ampY;
      g.lineTo(x, y);
    }
    g.lineTo(W, midY);
    g.closePath();
    const fillGrad = g.createLinearGradient(0, padY, 0, H - padY);
    fillGrad.addColorStop(0, `rgba(${r},${gr},${b},0.28)`);
    fillGrad.addColorStop(0.5, `rgba(${r},${gr},${b},0.06)`);
    fillGrad.addColorStop(1, `rgba(${r},${gr},${b},0.28)`);
    g.fillStyle = fillGrad;
    g.fill();

    // Luminous trace
    g.save();
    g.beginPath();
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * W;
      const y = midY - samples[i] * ampY;
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.strokeStyle = spec.soft;
    g.lineWidth = Math.max(1.8, 2.0 * dpr);
    g.lineJoin = "round";
    g.shadowColor = spec.hex;
    g.shadowBlur = 10 * dpr;
    g.stroke();
    g.restore();

    const hex = frameToBitWaveHex(samples, 16);
    elWaveHud.textContent = ed.hoverInfo
      ? `${ed.hoverInfo} · HEX ${hex}`
      : `HEX ${hex} · ${curOsc().frames.length}f`;
  }

  function drawStrip() {
    const { w: W, h: H, dpr } = sizeCanvas(elStripCanvas);
    const g = stripCtx;
    g.clearRect(0, 0, W, H);
    g.fillStyle = "#06090e";
    g.fillRect(0, 0, W, H);

    const o = curOsc();
    const spec = curSpec();
    const [r, gr, b] = spec.rgb;
    const frames = o.frames;
    const tileW = Math.round(52 * dpr);
    const gap = Math.round(5 * dpr);
    const pad = Math.round(6 * dpr);
    const tileH = H - pad * 2;
    const labelH = Math.round(13 * dpr);
    const waveH = tileH - labelH;

    // Draw each frame thumbnail + trailing "+" tile
    const totalSlots = Math.min(MAX_FRAMES_PER_OSC, frames.length + 1);
    for (let idx = 0; idx < totalSlots; idx++) {
      const x = pad + idx * (tileW + gap);
      if (x > W) break;

      if (idx === frames.length) {
        // "+" add frame tile
        g.fillStyle = "rgba(18, 28, 38, 0.72)";
        g.strokeStyle = "rgba(148, 186, 206, 0.24)";
        g.lineWidth = Math.max(1, dpr);
        g.beginPath();
        g.roundRect(x, pad, tileW, tileH, 4 * dpr);
        g.fill();
        g.stroke();

        const cx = x + tileW * 0.5;
        const cy = pad + tileH * 0.5;
        const arm = 6 * dpr;
        g.strokeStyle = "rgba(195, 224, 240, 0.72)";
        g.lineWidth = Math.max(1.4, 1.5 * dpr);
        g.beginPath();
        g.moveTo(cx - arm, cy); g.lineTo(cx + arm, cy);
        g.moveTo(cx, cy - arm); g.lineTo(cx, cy + arm);
        g.stroke();
        continue;
      }

      const active = idx === o.activeFrame;
      g.fillStyle = active ? `rgba(${r},${gr},${b},0.14)` : "rgba(12, 18, 26, 0.85)";
      g.strokeStyle = active ? spec.hex : "rgba(148, 186, 206, 0.16)";
      g.lineWidth = active ? Math.max(1.5, 1.6 * dpr) : Math.max(1, dpr);
      g.beginPath();
      g.roundRect(x, pad, tileW, tileH, 4 * dpr);
      g.fill();
      g.stroke();

      // Mini waveform
      const arr = frames[idx];
      const midY = pad + waveH * 0.5;
      const amp = waveH * 0.40;
      g.beginPath();
      const step = Math.max(1, Math.floor(arr.length / 48));
      for (let i = 0; i < arr.length; i += step) {
        const px = x + 3 * dpr + (i / (arr.length - 1)) * (tileW - 6 * dpr);
        const py = midY - arr[i] * amp;
        if (i === 0) g.moveTo(px, py);
        else g.lineTo(px, py);
      }
      g.strokeStyle = active ? spec.soft : `rgba(${r},${gr},${b},0.72)`;
      g.lineWidth = Math.max(1, 1.2 * dpr);
      g.stroke();

      // Frame number footer
      g.fillStyle = active ? spec.hex : "rgba(148, 186, 206, 0.12)";
      g.fillRect(x + 1, pad + waveH, tileW - 2, labelH - 1);
      g.font = `600 ${Math.round(9 * dpr)}px "JetBrains Mono", monospace`;
      g.fillStyle = active ? "#05070a" : "rgba(195, 216, 232, 0.72)";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(String(idx + 1), x + tileW * 0.5, pad + waveH + labelH * 0.52);
    }

    // Subtle empty placeholder slots to echo Serum 2's strip feel
    let emptyX = pad + totalSlots * (tileW + gap);
    while (emptyX + tileW < W - pad) {
      g.fillStyle = "rgba(10, 15, 22, 0.45)";
      g.strokeStyle = "rgba(148, 186, 206, 0.07)";
      g.lineWidth = Math.max(1, dpr);
      g.beginPath();
      g.roundRect(emptyX, pad, tileW, tileH, 4 * dpr);
      g.fill();
      g.stroke();
      emptyX += tileW + gap;
    }
  }

  function syncUiState() {
    const o = curOsc();
    const spec = curSpec();
    elShell.dataset.osc = String(ed.oscIdx);
    elOscPill.textContent = `${o.id} · ${o.sub || ""}`.trim();
    elPosNum.textContent = `${o.activeFrame + 1} / ${o.frames.length}`;
    elScopeBtn.textContent = ed.procScope === "all" ? "ALL" : "SINGLE";
    elScopeBtn.classList.toggle("on", ed.procScope === "all");
    elZoomBtn.textContent = FFT_ZOOMS[ed.fftZoomIdx].label;
    elGridX.value = String(ed.gridX);
    elGridY.value = String(ed.gridY);
    elGridBw.classList.toggle("on", ed.gridX === 16 && ed.gridY === 16);
    elAudition.classList.toggle("on", ed.auditioning);
    elAudition.setAttribute("aria-pressed", String(ed.auditioning));
    elAudition.innerHTML = ed.auditioning ? "&#9632; Stop C3" : "&#9654; Audition";

    for (const btn of backdrop.querySelectorAll(".wte-osc-tab")) {
      const idx = Number(btn.dataset.osc);
      const ob = bank[idx];
      btn.classList.toggle("on", idx === ed.oscIdx);
      btn.classList.toggle("is-muted", !!(ob && ob.muted));
    }
    elShell.style.setProperty("--wte-accent", spec.hex);
    elShell.style.setProperty("--wte-soft", spec.soft);
    syncFormulaHex();
  }

  function renderAll() {
    if (!ed.open) return;
    syncUiState();
    drawFFT();
    drawWave();
    drawStrip();
  }

  // ---------------------------------------------------------------- Interactions: 2D Waveform Painting

  let waveDrag = null;
  function waveCoords(e) {
    const r = elWaveCanvas.getBoundingClientRect();
    const u = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
    const padFrac = 12 / Math.max(24, r.height);
    const yNorm = ((e.clientY - r.top) / Math.max(1, r.height) - padFrac) / Math.max(0.1, 1 - 2 * padFrac);
    const v = Math.max(-1, Math.min(1, 1 - 2 * yNorm));
    return { u, v };
  }

  elWaveCanvas.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    const pt = waveCoords(e);
    waveDrag = { u: pt.u, v: pt.v };
    try { elWaveCanvas.setPointerCapture(e.pointerId); } catch (_) {}
    const next = applyBrushSegment(curFrame(), pt.u, pt.v, pt.u, pt.v, {
      brush: ed.brush,
      gridX: ed.gridX,
      gridY: ed.gridY,
      mirror: ed.mirror,
    });
    setCurFrame(next);
  });

  elWaveCanvas.addEventListener("pointermove", (e) => {
    const pt = waveCoords(e);
    const nib = Math.max(0, Math.min(15, Math.round(pt.v * 7.5 + 7.5))).toString(16).toUpperCase();
    const col = Math.min(15, Math.floor(pt.u * 16));
    ed.hoverInfo = `N${col} · 0x${nib} (${pt.v >= 0 ? "+" : ""}${pt.v.toFixed(2)})`;
    if (waveDrag) {
      const next = applyBrushSegment(curFrame(), waveDrag.u, waveDrag.v, pt.u, pt.v, {
        brush: ed.brush,
        gridX: ed.gridX,
        gridY: ed.gridY,
        mirror: ed.mirror,
      });
      waveDrag = { u: pt.u, v: pt.v };
      setCurFrame(next);
    } else {
      elWaveHud.textContent = `${ed.hoverInfo} · HEX ${frameToBitWaveHex(curFrame(), 16)}`;
    }
  });

  const endWaveDrag = (e) => {
    if (!waveDrag) return;
    waveDrag = null;
    try { elWaveCanvas.releasePointerCapture(e.pointerId); } catch (_) {}
  };
  elWaveCanvas.addEventListener("pointerup", endWaveDrag);
  elWaveCanvas.addEventListener("pointercancel", endWaveDrag);
  elWaveCanvas.addEventListener("pointerleave", () => {
    ed.hoverInfo = "";
    if (!waveDrag && ed.open) drawWave();
  });

  // ---------------------------------------------------------------- Interactions: FFT Bar Painting

  let fftDragMode = null; // "mag" | "phase"
  function paintFftAt(e) {
    const r = elFftCanvas.getBoundingClientRect();
    const zoom = FFT_ZOOMS[ed.fftZoomIdx];
    const fft = ed.cachedFft || analyzeFrameFFT(curFrame());
    const bins = Math.min(zoom.bins, fft.half - 1);

    const xNorm = Math.max(0, Math.min(0.9999, (e.clientX - r.left) / Math.max(1, r.width)));
    const yNorm = Math.max(0, Math.min(1, (e.clientY - r.top) / Math.max(1, r.height)));
    const k = Math.max(1, Math.min(bins, Math.floor(xNorm * bins) + 1));

    if (!fftDragMode) {
      fftDragMode = yNorm < 0.68 ? "mag" : "phase";
    }

    const mags = new Float32Array(fft.mags);
    const phases = new Float32Array(fft.phases);

    if (fftDragMode === "mag") {
      const mVis = Math.max(0, Math.min(1, 1 - yNorm / 0.68));
      const val = e.altKey ? 0 : Math.pow(mVis, 1 / 0.72);
      mags[k] = val;
      elFftHud.textContent = `Harmonic #${k} · Amp ${(val * 100).toFixed(0)}%`;
    } else {
      const pNorm = Math.max(-1, Math.min(1, 1 - ((yNorm - 0.68) / 0.32) * 2));
      const ph = e.altKey ? 0 : pNorm * Math.PI;
      phases[k] = ph;
      elFftHud.textContent = `Harmonic #${k} · Phase ${Math.round((ph * 180) / Math.PI)}°`;
    }

    ed.cachedFft = { ...fft, mags, phases };
    const wave = synthesizeFromFFT(mags, phases, { normalize: false });
    const o = curOsc();
    o.frames[o.activeFrame] = wave;
    syncFormulaHex();
    notifyChange("fft");
    drawFFT();
    drawWave();
    drawStrip();
  }

  elFftCanvas.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    fftDragMode = null;
    try { elFftCanvas.setPointerCapture(e.pointerId); } catch (_) {}
    paintFftAt(e);
  });
  elFftCanvas.addEventListener("pointermove", (e) => {
    if (fftDragMode) paintFftAt(e);
  });
  const endFftDrag = (e) => {
    if (!fftDragMode) return;
    fftDragMode = null;
    try { elFftCanvas.releasePointerCapture(e.pointerId); } catch (_) {}
    if (ed.autoFft) ed.cachedFft = analyzeFrameFFT(curFrame());
    drawFFT();
  };
  elFftCanvas.addEventListener("pointerup", endFftDrag);
  elFftCanvas.addEventListener("pointercancel", endFftDrag);

  // ---------------------------------------------------------------- Interactions: Frame Strip

  elStripCanvas.addEventListener("pointerdown", (e) => {
    const r = elStripCanvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const tileW = 52;
    const gap = 5;
    const pad = 6;
    const idx = Math.floor((x - pad) / (tileW + gap));
    const o = curOsc();
    if (idx < 0) return;
    if (idx === o.frames.length && o.frames.length < MAX_FRAMES_PER_OSC) {
      // "+" clicked -> duplicate current frame at end
      o.frames.push(new Float32Array(curFrame()));
      o.activeFrame = o.frames.length - 1;
      syncWtPosFromActiveFrame();
      ed.cachedFft = analyzeFrameFFT(curFrame());
      setStatus(`Added frame ${o.frames.length}`);
      notifyChange("frames");
      renderAll();
      return;
    }
    if (idx < o.frames.length) {
      o.activeFrame = idx;
      syncWtPosFromActiveFrame();
      ed.cachedFft = analyzeFrameFFT(curFrame());
      notifyChange("wtPos");
      renderAll();
    }
  });

  // ---------------------------------------------------------------- Toolbar & Button Handlers

  function selectOsc(idx) {
    ed.oscIdx = Math.max(0, Math.min(bank.length - 1, idx));
    ed.cachedFft = analyzeFrameFFT(curFrame());
    renderAll();
  }

  for (const btn of backdrop.querySelectorAll(".wte-osc-tab")) {
    btn.onclick = () => selectOsc(Number(btn.dataset.osc));
  }

  for (const btn of backdrop.querySelectorAll(".wte-brush-btn")) {
    btn.onclick = () => {
      ed.brush = btn.dataset.brush;
      for (const b of backdrop.querySelectorAll(".wte-brush-btn")) {
        b.classList.toggle("on", b.dataset.brush === ed.brush);
      }
      setStatus(`Brush: ${ed.brush}`);
    };
  }

  $("#wte-auto-fft").onclick = (e) => {
    ed.autoFft = !ed.autoFft;
    e.currentTarget.classList.toggle("on", ed.autoFft);
    e.currentTarget.setAttribute("aria-pressed", String(ed.autoFft));
    if (ed.autoFft) {
      ed.cachedFft = analyzeFrameFFT(curFrame());
      drawFFT();
    }
  };

  elZoomBtn.onclick = () => {
    ed.fftZoomIdx = (ed.fftZoomIdx + 1) % FFT_ZOOMS.length;
    elZoomBtn.textContent = FFT_ZOOMS[ed.fftZoomIdx].label;
    drawFFT();
  };

  for (const btn of backdrop.querySelectorAll(".wte-phase-btns [data-ph]")) {
    btn.onclick = () => {
      const preset = btn.dataset.ph;
      const o = curOsc();
      if (ed.procScope === "all") {
        o.frames = o.frames.map((f) => applyHarmonicPhasePreset(f, preset));
      } else {
        o.frames[o.activeFrame] = applyHarmonicPhasePreset(curFrame(), preset);
      }
      ed.cachedFft = analyzeFrameFFT(curFrame());
      setStatus(`Phase: ${preset}`);
      notifyChange("frames");
      renderAll();
    };
  }

  $("#wte-mirror").onclick = (e) => {
    ed.mirror = !ed.mirror;
    e.currentTarget.classList.toggle("on", ed.mirror);
    e.currentTarget.setAttribute("aria-pressed", String(ed.mirror));
  };

  $("#wte-cavity").onclick = (e) => {
    ed.showCavity = !ed.showCavity;
    e.currentTarget.classList.toggle("on", ed.showCavity);
    e.currentTarget.setAttribute("aria-pressed", String(ed.showCavity));
    drawWave();
  };

  elScopeBtn.onclick = () => {
    ed.procScope = ed.procScope === "single" ? "all" : "single";
    syncUiState();
  };

  elGridX.onchange = () => {
    ed.gridX = Number(elGridX.value) || 0;
    syncUiState();
    drawWave();
  };
  elGridY.onchange = () => {
    ed.gridY = Number(elGridY.value) || 0;
    syncUiState();
    drawWave();
  };
  elGridBw.onclick = () => {
    if (ed.gridX === 16 && ed.gridY === 16) {
      ed.gridX = 0; ed.gridY = 0;
      setStatus("Free draw (grid off)");
    } else {
      ed.gridX = 16; ed.gridY = 16;
      setStatus("16×16 BitWave lattice");
    }
    syncUiState();
    drawWave();
  };

  function applyOp(fn, label) {
    const o = curOsc();
    if (ed.procScope === "all") {
      o.frames = o.frames.map((f) => fn(f));
    } else {
      o.frames[o.activeFrame] = fn(curFrame());
    }
    ed.cachedFft = analyzeFrameFFT(curFrame());
    setStatus(label);
    notifyChange("frames");
    renderAll();
  }

  $("#wte-proc-sel").onchange = (e) => {
    const op = e.target.value;
    e.target.value = "";
    if (!op) return;
    switch (op) {
      case "norm": applyOp((f) => normalizeFrame(f, 0.98), "Normalized"); break;
      case "dc": applyOp(removeDC, "Removed DC"); break;
      case "zc": applyOp(zeroCrossFrame, "Zero-crossed edges"); break;
      case "inv": applyOp(invertPolarity, "Inverted polarity Ø"); break;
      case "quant4": applyOp((f) => quantizeFrameLattice(f, { bits: 4, kappa: 1, stepsX: 16 }), "4-bit BitWave lattice"); break;
      case "rol": applyOp((f) => rotateFramePhase(f, 1 / 16), "ROL +1/16"); break;
      case "ror": applyOp((f) => rotateFramePhase(f, -1 / 16), "ROR -1/16"); break;
      case "quad": applyOp(quadraturePartnerFrame, "+90° Quadrature partner"); break;
      case "tile2": applyOp((f) => octaveTileFrame(f, 1, { mode: ed.gridX === 16 && ed.gridY === 16 ? "bitwise" : "continuous" }), "Octave Tile 2×"); break;
      case "sphere": applyOp((f) => applyGeometryEnvelope(f, "sphere"), "Sphere Morlet taper"); break;
      case "odd": applyOp((f) => mirrorSymmetry(f, "odd"), "Odd symmetry"); break;
      case "even": applyOp((f) => mirrorSymmetry(f, "even"), "Even symmetry"); break;
    }
  };

  $("#wte-derive-sel").onchange = (e) => {
    const op = e.target.value;
    e.target.value = "";
    if (!op) return;
    const o = curOsc();
    if (op === "quad1") {
      o.frames = deriveFrameStack(bank[0].frames, null, "quad");
      setStatus("Derived = OSC 1 +90° Quad");
    } else if (op === "quant1") {
      o.frames = deriveFrameStack(bank[0].frames, null, "quant4");
      setStatus("Derived = OSC 1 4-Bit Skeleton");
    } else if (op === "diff13") {
      o.frames = deriveFrameStack(bank[0].frames, bank[2].frames, "sub");
      setStatus("Derived = Null Diff (OSC 1 − OSC 3)");
    } else if (op === "xor12") {
      o.frames = deriveFrameStack(bank[0].frames, bank[1].frames, "xor");
      setStatus("Derived = BitWave XOR (OSC 1 ⊕ 2)");
    }
    o.activeFrame = Math.min(o.activeFrame, o.frames.length - 1);
    syncWtPosFromActiveFrame();
    ed.cachedFft = analyzeFrameFFT(curFrame());
    notifyChange("frames");
    renderAll();
  };

  $("#wte-morph-sel").onchange = (e) => {
    const mode = e.target.value;
    e.target.value = "";
    if (!mode) return;
    const o = curOsc();
    const start = o.frames[0];
    const end = o.frames.length > 1
      ? o.frames[o.frames.length - 1]
      : quadraturePartnerFrame(start);
    o.frames = morphFrameRange(start, end, 8, mode);
    o.activeFrame = 0;
    syncWtPosFromActiveFrame();
    ed.cachedFft = analyzeFrameFFT(curFrame());
    setStatus(`Morphed 8f (${mode})`);
    notifyChange("frames");
    renderAll();
  };

  $("#wte-preset").onchange = (e) => {
    const id = e.target.value;
    e.target.value = "";
    if (!id) return;
    const o = curOsc();
    o.frames = makePresetStack(id);
    o.activeFrame = 0;
    syncWtPosFromActiveFrame();
    ed.cachedFft = analyzeFrameFFT(curFrame());
    setStatus(`Loaded preset: ${id}`);
    notifyChange("frames");
    renderAll();
  };

  $("#wte-import").onclick = () => {
    const raw = window.prompt(
      "Paste a BitWave hex register (e.g. 8ADEFEDA85210125), .bitwave.json, or chime-triad/1 JSON:",
      frameToBitWaveHex(curFrame(), 16)
    );
    if (!raw || !raw.trim()) return;
    let payload = raw.trim();
    if (payload.startsWith("{") || payload.startsWith("[")) {
      try { payload = JSON.parse(payload); } catch (_) {}
    }
    const res = importTriadToFrames(payload, { smooth: false });
    if (!res.ok) {
      setStatus(`Import failed: ${res.error}`);
      return;
    }
    const o = curOsc();
    o.frames = res.frames;
    o.activeFrame = 0;
    syncWtPosFromActiveFrame();
    ed.cachedFft = analyzeFrameFFT(curFrame());
    setStatus(`Imported ${res.frames.length}f (${res.kind})`);
    notifyChange("frames");
    renderAll();
  };

  for (const btn of backdrop.querySelectorAll("[data-nudge]")) {
    btn.onclick = () => {
      const dir = btn.dataset.nudge;
      if (dir === "l") applyOp((f) => rotateFramePhase(f, 1 / 16), "Shifted L");
      else if (dir === "r") applyOp((f) => rotateFramePhase(f, -1 / 16), "Shifted R");
      else if (dir === "u") applyOp((f) => { const out = new Float32Array(f.length); for (let i = 0; i < f.length; i++) out[i] = Math.max(-1, Math.min(1, f[i] * 1.12)); return out; }, "Gain +12%");
      else if (dir === "d") applyOp((f) => { const out = new Float32Array(f.length); for (let i = 0; i < f.length; i++) out[i] = f[i] * 0.88; return out; }, "Gain -12%");
    };
  }

  // Frame navigation & CRUD
  $("#wte-prev").onclick = () => {
    const o = curOsc();
    if (o.activeFrame > 0) {
      o.activeFrame--;
      syncWtPosFromActiveFrame();
      ed.cachedFft = analyzeFrameFFT(curFrame());
      notifyChange("wtPos");
      renderAll();
    }
  };
  $("#wte-next").onclick = () => {
    const o = curOsc();
    if (o.activeFrame < o.frames.length - 1) {
      o.activeFrame++;
      syncWtPosFromActiveFrame();
      ed.cachedFft = analyzeFrameFFT(curFrame());
      notifyChange("wtPos");
      renderAll();
    }
  };
  $("#wte-copy").onclick = () => {
    ed.clipboardFrame = new Float32Array(curFrame());
    setStatus(`Copied frame ${curOsc().activeFrame + 1}`);
  };
  $("#wte-paste").onclick = () => {
    if (!ed.clipboardFrame) { setStatus("Clipboard empty"); return; }
    setCurFrame(new Float32Array(ed.clipboardFrame));
    setStatus(`Pasted into frame ${curOsc().activeFrame + 1}`);
  };
  $("#wte-dup").onclick = () => {
    const o = curOsc();
    if (o.frames.length >= MAX_FRAMES_PER_OSC) { setStatus(`Max ${MAX_FRAMES_PER_OSC} frames`); return; }
    o.frames.splice(o.activeFrame + 1, 0, new Float32Array(curFrame()));
    o.activeFrame++;
    syncWtPosFromActiveFrame();
    ed.cachedFft = analyzeFrameFFT(curFrame());
    setStatus(`Duplicated -> ${o.frames.length}f`);
    notifyChange("frames");
    renderAll();
  };
  $("#wte-remove").onclick = () => {
    const o = curOsc();
    if (o.frames.length <= 1) { setStatus("Cannot remove last frame"); return; }
    o.frames.splice(o.activeFrame, 1);
    o.activeFrame = Math.min(o.activeFrame, o.frames.length - 1);
    syncWtPosFromActiveFrame();
    ed.cachedFft = analyzeFrameFFT(curFrame());
    setStatus(`Removed frame (${o.frames.length}f left)`);
    notifyChange("frames");
    renderAll();
  };

  // Formula / Hex bar submission
  $("#wte-formula-form").onsubmit = (e) => {
    e.preventDefault();
    const o = curOsc();
    const frameNorm = o.frames.length > 1 ? o.activeFrame / (o.frames.length - 1) : 0;
    const res = evalWaveExpression(elFormula.value, { frameNorm, n: FRAME_SIZE });
    if (!res.ok) {
      setStatus(`Formula error: ${res.error}`);
      return;
    }
    elFormula.blur();
    setCurFrame(res.samples, { syncHex: res.kind === "hex" });
    setStatus(res.kind === "hex" ? `BitWave hex ${res.hex}` : `Applied formula → ${res.hex}`);
  };

  // Header actions
  elAudition.onclick = () => {
    ed.auditioning = !ed.auditioning;
    syncUiState();
    onAuditionToggle(ed.auditioning, ed.oscIdx);
  };

  $("#wte-capture").onclick = () => {
    const captured = onCaptureTimeline(ed.oscIdx);
    if (Array.isArray(captured) && captured.length) {
      const o = curOsc();
      o.frames = captured.slice(0, MAX_FRAMES_PER_OSC);
      o.activeFrame = 0;
      syncWtPosFromActiveFrame();
      ed.cachedFft = analyzeFrameFFT(curFrame());
      setStatus(`Captured ${o.frames.length}f from Timeline`);
      notifyChange("frames");
      renderAll();
    } else {
      setStatus("No timeline slots to capture");
    }
  };

  $("#wte-send-domain").onchange = (e) => {
    ed.sendDomain = e.target.value;
  };
  $("#wte-send-tl").onclick = () => {
    const o = curOsc();
    onSendTimeline(ed.oscIdx, o, { domain: ed.sendDomain });
    setStatus(`Sent ${o.frames.length}f (${ed.sendDomain}) → Timeline`);
  };

  $("#wte-exp-bw").onclick = () => {
    const o = curOsc();
    const doc = exportOscToBitWaveJson(o.frames, { name: `AllWave ${o.id}` });
    const blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `allwave_osc${ed.oscIdx + 1}.bitwave.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(`Exported ${o.frames.length}f .bitwave.json`);
  };

  $("#wte-send-chime").onclick = () => {
    const pkt = exportBankToChimeTriad(bank, ed.oscIdx);
    onBroadcastChime(pkt);
    setStatus(`Sent chime-triad/1 (${pkt.sinHex.slice(0, 8)}…)`);
  };

  function open(oscIdx = 0) {
    ed.open = true;
    ed.oscIdx = Math.max(0, Math.min(bank.length - 1, oscIdx));
    ed.cachedFft = analyzeFrameFFT(curFrame());
    backdrop.classList.remove("hidden");
    requestAnimationFrame(() => renderAll());
  }

  function close() {
    if (!ed.open) return;
    ed.open = false;
    if (ed.auditioning) {
      ed.auditioning = false;
      onAuditionToggle(false, ed.oscIdx);
    }
    backdrop.classList.add("hidden");
  }

  $("#wte-close").onclick = close;
  backdrop.addEventListener("pointerdown", (e) => {
    if (e.target === backdrop) close();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && ed.open) {
      e.preventDefault();
      close();
    }
  });
  window.addEventListener("resize", () => {
    if (ed.open) renderAll();
  });

  return {
    el: backdrop,
    open,
    close,
    isOpen: () => ed.open,
    getActiveOsc: () => ed.oscIdx,
    selectOsc,
    refresh() {
      if (!ed.open) return;
      ed.cachedFft = analyzeFrameFFT(curFrame());
      renderAll();
    },
    setAuditioning(v) {
      ed.auditioning = !!v;
      syncUiState();
    },
  };
}
