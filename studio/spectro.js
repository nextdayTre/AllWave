// AllWave Spectro — Spectrolite-grade 60fps live multi-resolution spectrogram.
//
// Optical & DSP architecture:
//   • Dual-Resolution Parallel FFT: 8192-pt (5.8 Hz/bin) silky lows + 1024-pt (21 ms) needle-sharp highs
//   • Default 30 Hz – 20 kHz Logarithmic axis (full calligraphic harmonic sweep) + 1-tap Linear 0–20 kHz
//   • GPU-shifted 60–120 fps live scroll canvas (paints only new columns; zero 2 MB/frame CPU churn)
//   • Lightweight 1/5-res additive optical bloom pass for liquid incandescent phosphor glow
//   • Scanhead positioned at ~86% width with a calm dark right-side breathing margin
//   • Time-indexed SpectrogramField + ParticleField kept in sync for tap-to-freeze & dynamic particles

import {
  SpectrogramField,
  ParticleField,
  extractSpectralPeaks,
  blendMultiResBinsToColumn,
  binsToColumn,
  normalizeDb,
} from "../src/engine/spectrofield.js";
import { buildRgba, getLut, PALETTE_NAMES } from "../src/engine/colormaps.js";
import { WorkletEngine } from "../src/engine/worklet-engine.js";
import { demoFrames, buildFromFrames } from "../src/agent/build.mjs";
import { initPwa } from "./pwa.js";

const ROWS = 512;
const CAP = 2048;
const FRAMES = 24;
const SLOT = 0.25; // 24 * 0.25s = 6.00s looping Plasma Showreel
const SCAN_FRAC = 0.86; // Luminous scanhead sits at 86% width (dark right-side breathing space)

const $ = (id) => document.getElementById(id);

const S = {
  source: "mic",                // mic | demo
  mode: "idle",                 // idle | live | demo | frozen
  medium: "hybrid",             // hybrid | particles | pixels
  multiRes: true,               // dual 8192+1024 FFT vs single 4096 FFT
  fftSize: 8192,                // low-band high-res FFT (5.86 Hz/bin)
  fastFftSize: 1024,            // high-band crisp transient FFT (21 ms)
  windowSec: 4.5,               // graceful calligraphic sweep (Spectrolite cadence)
  colormap: "allwave_emerald",  // switchable to "spectrolite" silver-white & 8 others
  bloom: true,                  // subtle optical phosphor halo on bright ridges
  gamma: 1.05,
  gateDb: -102,
  autoLevel: true,
  lowDb: -92,
  highDb: -22,
  frozenT: 0,
  frameGrid: false,
  axisLabels: true,
  band: { fMinHz: 30, fMaxHz: 20000, freqScale: "log" },
};

const field = new SpectrogramField({ rows: ROWS, capacity: CAP, ...S.band });
const particles = new ParticleField(16384);

// ---------- canvases (main + GPU scroll surface + 1/5-res bloom buffer + frozen offscreen) ----------
const canvas = $("plot");
const g = canvas.getContext("2d", { alpha: false });

const scrollCanvas = document.createElement("canvas");
scrollCanvas.width = 512;
scrollCanvas.height = ROWS;
const scrollCtx = scrollCanvas.getContext("2d", { alpha: false });
scrollCtx.fillStyle = "#000";
scrollCtx.fillRect(0, 0, scrollCanvas.width, scrollCanvas.height);

const bloomCanvas = document.createElement("canvas");
bloomCanvas.width = 160;
bloomCanvas.height = 104;
const bloomCtx = bloomCanvas.getContext("2d", { alpha: false });

const off = document.createElement("canvas");
const offCtx = off.getContext("2d", { alpha: false });

let colImg = scrollCtx.createImageData(1, ROWS);
let loBinDb = new Float32Array(S.fftSize / 2 + 1);
let hiBinDb = new Float32Array(S.fastFftSize / 2 + 1);

let dpr = 1, cw = 1, ch = 1, plotW = 1, plotH = 1, outW = 1, scanW = 1;
function resize() {
  dpr = Math.min(3, window.devicePixelRatio || 1);
  const r = canvas.getBoundingClientRect();
  cw = Math.max(1, r.width);
  ch = Math.max(1, r.height);
  plotW = Math.max(1, Math.round(cw * dpr));
  plotH = Math.max(1, Math.round(ch * dpr));
  canvas.width = plotW;
  canvas.height = plotH;

  scanW = Math.max(128, Math.round(plotW * SCAN_FRAC));
  const targetScrollW = Math.max(128, Math.min(1024, Math.round(cw * dpr * SCAN_FRAC)));
  if (Math.abs(scrollCanvas.width - targetScrollW) > 8) {
    const prev = document.createElement("canvas");
    prev.width = scrollCanvas.width;
    prev.height = scrollCanvas.height;
    prev.getContext("2d").drawImage(scrollCanvas, 0, 0);
    scrollCanvas.width = targetScrollW;
    scrollCanvas.height = ROWS;
    scrollCtx.fillStyle = "#000";
    scrollCtx.fillRect(0, 0, targetScrollW, ROWS);
    scrollCtx.drawImage(prev, 0, 0, prev.width, prev.height, targetScrollW - prev.width, 0, prev.width, ROWS);
    colImg = scrollCtx.createImageData(1, ROWS);
  }

  bloomCanvas.width = Math.max(64, Math.round(scrollCanvas.width / 5));
  bloomCanvas.height = Math.max(48, Math.round(ROWS / 5));

  outW = Math.max(128, Math.min(960, Math.round(cw * dpr * SCAN_FRAC)));
  off.width = outW;
  off.height = ROWS;
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = "high";
  lastFrozenKey = null;
}
window.addEventListener("resize", resize);
window.addEventListener("orientationchange", () => setTimeout(resize, 250));

function clearScrollCanvas() {
  scrollCtx.fillStyle = "#000";
  scrollCtx.fillRect(0, 0, scrollCanvas.width, scrollCanvas.height);
  scrollRemPx = 0;
  lastScrollMs = 0;
}

// ---------- radial-glow sprite bank for silky additive particle highlights ----------
const SPRITE_LEVELS = 8;
const SPRITE_SZ = 26;
let spriteCmap = "";
let sprites = [];

function ensureSprites(colormap) {
  if (spriteCmap === colormap && sprites.length === SPRITE_LEVELS) return sprites;
  spriteCmap = colormap;
  const lut = getLut(colormap);
  sprites = [];
  for (let lv = 0; lv < SPRITE_LEVELS; lv++) {
    const t = 0.35 + (lv / (SPRITE_LEVELS - 1)) * 0.65;
    const idx = Math.min(255, Math.round(t * 255)) * 3;
    const r = lut[idx], gr = lut[idx + 1], b = lut[idx + 2];
    const c = document.createElement("canvas");
    c.width = SPRITE_SZ;
    c.height = SPRITE_SZ;
    const cx = c.getContext("2d");
    const half = SPRITE_SZ * 0.5;
    const grad = cx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0.0, `rgba(${Math.min(255, r + 60)},${Math.min(255, gr + 60)},${Math.min(255, b + 60)},0.95)`);
    grad.addColorStop(0.28, `rgba(${r},${gr},${b},0.55)`);
    grad.addColorStop(0.68, `rgba(${r},${gr},${b},0.12)`);
    grad.addColorStop(1.0, `rgba(${r},${gr},${b},0)`);
    cx.fillStyle = grad;
    cx.fillRect(0, 0, SPRITE_SZ, SPRITE_SZ);
    sprites.push(c);
  }
  return sprites;
}

// ---------- clocks & audio graphs ----------
let ctx = null, loAnalyser = null, hiAnalyser = null, micNode = null, mutedGain = null, stream = null;
let clockBase = 0, wallBase = 0;
function primeClock(audioCtx = ctx) {
  if (!audioCtx) return;
  clockBase = audioCtx.currentTime;
  wallBase = performance.now();
}
function smoothClock(audioCtx) {
  if (!audioCtx) return 0;
  if (!wallBase) {
    if (audioCtx.state === "running") primeClock(audioCtx);
    else return audioCtx.currentTime;
  }
  return clockBase + (performance.now() - wallBase) / 1000;
}

const DEMO = { engine: null, timeline: null, loAnalyser: null, hiAnalyser: null, built: false };

function fmtBand(b) {
  const lo = b.fMinHz >= 1000 ? `${(b.fMinHz / 1000).toFixed(1)}k` : `${b.fMinHz}`;
  const hi = b.fMaxHz >= 1000 ? `${(b.fMaxHz / 1000).toFixed(b.fMaxHz % 1000 ? 1 : 0)} kHz` : `${b.fMaxHz} Hz`;
  return `${b.freqScale} · ${lo}–${hi}`;
}

// ---------- ui ----------
function status(t) { $("status").textContent = t; }
function why(t) { $("why").textContent = t || ""; }
function chipState(t, on) {
  $("chip-state").textContent = t;
  $("chip-state").classList.toggle("green", !!on);
}
function setEmpty(on) { $("empty").classList.toggle("gone", !on); }
function setLiveChrome(active) {
  document.body.classList.toggle("is-live", !!active);
}
function setMediumUi(m) {
  S.medium = m;
  const lbl = m === "hybrid" ? "Hybrid" : (m === "particles" ? "Particles" : "Pixels");
  if ($("btn-medium")) {
    $("btn-medium").textContent = lbl;
    $("btn-medium").classList.toggle("on", m !== "pixels");
  }
  if ($("medium")) $("medium").value = m;
  lastFrozenKey = null;
}
function setSourceUi(src) {
  S.source = src;
  for (const b of document.querySelectorAll("#source-seg button")) b.classList.toggle("on", b.dataset.source === src);
  $("rail").classList.toggle("on", src === "demo" && S.mode !== "idle");
  const demo = src === "demo";
  $("chip-band").textContent = fmtBand(S.band);
  $("chip-rate").textContent = `${S.windowSec.toFixed(1)} s`;
  $("btn-freeze").disabled = S.mode === "idle";
  $("btn-primary").innerHTML = demo ? "▶ Play demo" : "● Mic";
  $("hint").textContent = demo
    ? "tap canvas to pause · dual-FFT live STFT"
    : "tap canvas to freeze · ⋯ for Silver/Emerald & Log/Linear";
}
function updatePrimary() {
  if (S.source === "demo") {
    const playing = S.mode === "demo";
    $("btn-primary").innerHTML = playing ? "■ Pause" : "▶ Play demo";
    $("btn-primary").classList.toggle("primary", !playing);
  } else {
    const on = S.mode === "live" || S.mode === "frozen";
    $("btn-primary").innerHTML = on ? "● Mic on" : "● Mic";
    $("btn-primary").classList.toggle("primary", !on);
  }
  $("btn-freeze").disabled = S.mode === "idle";
  setLiveChrome(S.mode === "live" || S.mode === "demo");
}
function setRail(on) { $("rail").classList.toggle("on", on); }

// ---------- mic ----------
async function startMic() {
  if (!navigator.mediaDevices?.getUserMedia) {
    why("Microphone needs a secure context — open this over http://localhost (adb reverse) or https://.");
    return false;
  }
  ctx = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
  ctx.resume().catch(() => {});
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        channelCount: 1, sampleRate: 48000,
      },
    });
  } catch (err) {
    const map = {
      NotAllowedError: "Microphone permission was denied. Tap again and allow it.",
      NotFoundError: "No microphone found on this device.",
      NotReadableError: "The microphone is in use by another app.",
      OverconstrainedError: "This device cannot supply the requested mic format.",
    };
    why(map[err?.name] || `${err?.name || "Error"}: ${err?.message || "microphone unavailable"}`);
    try { await ctx.close(); } catch (_) {}
    ctx = null;
    return false;
  }

  // Dual-resolution parallel analysers: 8192-pt silky lows + 1024-pt razor-sharp highs
  loAnalyser = ctx.createAnalyser();
  loAnalyser.fftSize = S.fftSize;
  loAnalyser.smoothingTimeConstant = 0;
  loAnalyser.minDecibels = -150;
  loAnalyser.maxDecibels = 0;

  hiAnalyser = ctx.createAnalyser();
  hiAnalyser.fftSize = S.fastFftSize;
  hiAnalyser.smoothingTimeConstant = 0;
  hiAnalyser.minDecibels = -150;
  hiAnalyser.maxDecibels = 0;

  loBinDb = new Float32Array(loAnalyser.frequencyBinCount);
  hiBinDb = new Float32Array(hiAnalyser.frequencyBinCount);

  micNode = ctx.createMediaStreamSource(stream);
  micNode.connect(loAnalyser);
  micNode.connect(hiAnalyser);

  mutedGain = ctx.createGain();
  mutedGain.gain.value = 0;
  loAnalyser.connect(mutedGain);
  hiAnalyser.connect(mutedGain);
  mutedGain.connect(ctx.destination);

  field.clear();
  particles.clear();
  clearScrollCanvas();
  field.setBand(S.band);
  noiseDb = null;
  peakEnvDb = null;
  lastPush = -Infinity;
  S.mode = "live";
  S.source = "mic";
  wallBase = 0;
  primeClock(ctx);
  setEmpty(false);
  setSourceUi("mic");
  updatePrimary();
  chipState("● live", true);
  status(fmtBand(S.band));
  $("hint").classList.add("on");
  setTimeout(() => $("hint").classList.remove("on"), 3600);
  lastFrozenKey = null;
  return true;
}

function stopMic() {
  if (micNode) { try { micNode.disconnect(); } catch (_) {} micNode = null; }
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  if (ctx) { try { ctx.close(); } catch (_) {} ctx = null; }
  loAnalyser = null;
  hiAnalyser = null;
  wallBase = 0;
}

// ---------- live streaming demo (zero pre-baked PNG!) ----------
async function startDemo() {
  if (!window.isSecureContext) {
    why("The demo's AudioWorklet needs a secure context. Open it via localhost or HTTPS.");
    status("demo needs localhost");
    return false;
  }
  if (!DEMO.engine) {
    DEMO.engine = new WorkletEngine();
    const initP = DEMO.engine.init();
    status("building live demo…");
    await new Promise((r) => setTimeout(r, 24));
    try {
      const frames = demoFrames({ totalFrames: FRAMES, width: 320, height: 180 });
      const built = buildFromFrames(frames, {
        profile: "physical-archive",
        rows: 160,
        cols: 24,
        slotDur: SLOT,
        fMinHz: 200,
        fMaxHz: 18000,
        freqAxis: S.band.freqScale === "log" ? "log" : "linear",
        condMode: "outline",
        breathing: false,
        pilots: false,
        preamble: false,
      });
      DEMO.timeline = built.timeline;
      await initP;
      await DEMO.engine.prepare(DEMO.timeline, { trim: true, loop: true });

      DEMO.loAnalyser = DEMO.engine.ctx.createAnalyser();
      DEMO.loAnalyser.fftSize = S.fftSize;
      DEMO.loAnalyser.smoothingTimeConstant = 0;
      DEMO.loAnalyser.minDecibels = -150;
      DEMO.loAnalyser.maxDecibels = 0;

      DEMO.hiAnalyser = DEMO.engine.ctx.createAnalyser();
      DEMO.hiAnalyser.fftSize = S.fastFftSize;
      DEMO.hiAnalyser.smoothingTimeConstant = 0;
      DEMO.hiAnalyser.minDecibels = -150;
      DEMO.hiAnalyser.maxDecibels = 0;

      DEMO.engine.node.connect(DEMO.loAnalyser);
      DEMO.engine.node.connect(DEMO.hiAnalyser);
      DEMO.engine.setLoop(true);
      DEMO.built = true;
    } catch (err) {
      why(`Demo failed: ${err?.message || err}`);
      status("demo error");
      return false;
    }
  }
  loBinDb = new Float32Array(DEMO.loAnalyser.frequencyBinCount);
  hiBinDb = new Float32Array(DEMO.hiAnalyser.frequencyBinCount);

  await DEMO.engine.ctx.resume();
  field.clear();
  particles.clear();
  clearScrollCanvas();
  field.setBand(S.band);
  noiseDb = null;
  peakEnvDb = null;
  lastPush = -Infinity;
  wallBase = 0;
  primeClock(DEMO.engine.ctx);

  DEMO.engine.seek(0);
  DEMO.engine.play();
  S.source = "demo";
  S.mode = "demo";
  setEmpty(false);
  setSourceUi("demo");
  setRail(true);
  updatePrimary();
  chipState("▶ live demo", true);
  status("plasma_showreel · live STFT · 24f");
  lastFrozenKey = null;
  return true;
}

function pauseDemo() {
  if (!DEMO.engine) return;
  DEMO.engine.pause();
  S.frozenT = smoothClock(DEMO.engine.ctx);
  S.mode = "frozen";
  $("frozen").textContent = "PAUSED — tap to resume";
  $("frozen").classList.add("on");
  updatePrimary();
  chipState("❚❚ paused", false);
  status(`paused · ${(DEMO.engine.position).toFixed(2)} s`);
  lastFrozenKey = null;
}

function resumeDemo() {
  if (!DEMO.engine) return;
  DEMO.engine.play();
  wallBase = 0;
  primeClock(DEMO.engine.ctx);
  lastScrollMs = performance.now();
  S.mode = "demo";
  $("frozen").classList.remove("on");
  updatePrimary();
  chipState("▶ live demo", true);
  status("plasma_showreel · live STFT · 24f");
  lastFrozenKey = null;
}

function stopDemo() {
  if (DEMO.engine) { DEMO.engine.pause(); DEMO.engine.seek(0); }
  S.mode = "idle";
  wallBase = 0;
  setRail(false);
}

async function switchSource(src) {
  if (src === S.source && (S.mode === "live" || S.mode === "demo")) return;
  if (S.mode === "live" || S.mode === "frozen") {
    if (S.source === "mic") stopMic();
    else stopDemo();
  } else if (S.source === "demo") {
    stopDemo();
  }
  S.mode = "idle";
  setEmpty(true);
  setRail(false);
  clearScrollCanvas();
  $("frozen").classList.remove("on");
  $("why").textContent = "";
  setSourceUi(src);
  updatePrimary();
  chipState("● idle", false);
  status("idle");
  if (src === "mic") await startMic();
  else await startDemo();
}

// ---------- unified live dual-FFT sampler + GPU column painter ----------
let lastPush = -Infinity;
let lastFrozenKey = null;
let frameCount = 0, lastFrameAt = 0, frameMs = 0;
let projections = 0, statsAt = 0, lastStats = null;
let noiseDb = null, peakEnvDb = null;
let lastRenderedParticles = 0;
let scrollRemPx = 0, lastScrollMs = 0;

function activeAnalysers() {
  if (S.mode === "live" && loAnalyser && ctx) {
    return { lo: loAnalyser, hi: hiAnalyser, audioCtx: ctx };
  }
  if (S.mode === "demo" && DEMO.loAnalyser && DEMO.engine?.ctx) {
    return { lo: DEMO.loAnalyser, hi: DEMO.hiAnalyser, audioCtx: DEMO.engine.ctx };
  }
  return null;
}

// Smooth adaptive room floor & incandescent highlight tracker (runs per column, zero sort lag!)
function updateLiveEnvelope(col) {
  if (!S.autoLevel) return;
  let sum = 0, n = 0, pMax = -140;
  for (let i = 0; i < col.length; i += 4) {
    const v = col[i];
    if (v > -200) {
      sum += v;
      n++;
      if (v > pMax) pMax = v;
    }
  }
  if (n < 16) return;
  const meanDb = sum / n;
  if (S.mode === "demo") {
    peakEnvDb = peakEnvDb == null ? pMax : peakEnvDb * 0.92 + Math.max(pMax, peakEnvDb - 4) * 0.08;
    S.highDb = Math.max(-44, peakEnvDb + 1);
    S.lowDb = S.highDb - 48;
  } else {
    // Track quiet room air smoothly without pumping, while letting loud harmonics hit incandescent peak
    noiseDb = noiseDb == null ? meanDb : noiseDb * 0.96 + meanDb * 0.04;
    peakEnvDb = peakEnvDb == null ? Math.max(noiseDb + 42, pMax) : Math.max(pMax, peakEnvDb * 0.985 + (noiseDb + 42) * 0.015);
    S.lowDb = Math.min(-35, noiseDb + 2);
    S.highDb = Math.min(-4, Math.max(S.lowDb + 42, peakEnvDb - 2));
  }
}

/**
 * Paint `stepPx` fresh columns onto the right edge of `scrollCanvas` (GPU shift left = ~0.2 ms!).
 * Uses a soft S-curve luminance response so quiet room texture stays velvety while vocal/musical
 * harmonics glow incandescent white — matching Spectrolite's effortless legibility.
 */
function paintScrollColumns(col, stepPx) {
  const W = scrollCanvas.width;
  const H = ROWS;
  const step = Math.max(1, Math.min(12, stepPx | 0));

  scrollCtx.globalCompositeOperation = "copy";
  scrollCtx.drawImage(scrollCanvas, step, 0, W - step, H, 0, 0, W - step, H);
  scrollCtx.globalCompositeOperation = "source-over";

  const lut = getLut(S.colormap);
  const lo = S.lowDb;
  const invSpan = 1 / Math.max(1e-6, S.highDb - lo);
  const gate = S.gateDb;
  const gamma = S.gamma;
  const data = colImg.data;

  for (let y = 0; y < H; y++) {
    const dbVal = col[y];
    let v = (gate > lo && dbVal < gate) ? 0 : (dbVal - lo) * invSpan;
    if (v <= 0) v = 0;
    else if (v >= 1) v = 1;
    else {
      if (gamma !== 1) v = Math.pow(v, gamma);
      // Gentle S-curve boost on upper harmonics for crisp ridge separation against dark floor
      v = v * v * (3 - 2 * v) * 0.35 + v * 0.65;
    }
    const idx = Math.min(255, Math.round(v * 255)) * 3;
    const o = y * 4;
    data[o] = lut[idx];
    data[o + 1] = lut[idx + 1];
    data[o + 2] = lut[idx + 2];
    data[o + 3] = 255;
  }

  for (let dx = 0; dx < step; dx++) {
    scrollCtx.putImageData(colImg, W - step + dx, 0);
  }
}

function stepLive(nowMs) {
  const src = activeAnalysers();
  if (!src) return false;
  const now = smoothClock(src.audioCtx);

  const dtMs = lastScrollMs ? Math.min(120, Math.max(0, nowMs - lastScrollMs)) : 16.67;
  lastScrollMs = nowMs;
  const pxExact = (dtMs / (S.windowSec * 1000)) * scrollCanvas.width + scrollRemPx;
  const stepPx = Math.floor(pxExact);
  scrollRemPx = pxExact - stepPx;
  if (stepPx < 1) return false;

  if (loBinDb.length !== src.lo.frequencyBinCount) loBinDb = new Float32Array(src.lo.frequencyBinCount);
  src.lo.getFloatFrequencyData(loBinDb);

  let col;
  if (S.multiRes && src.hi) {
    if (hiBinDb.length !== src.hi.frequencyBinCount) hiBinDb = new Float32Array(src.hi.frequencyBinCount);
    src.hi.getFloatFrequencyData(hiBinDb);
    col = blendMultiResBinsToColumn(loBinDb, hiBinDb, {
      sr: src.audioCtx.sampleRate,
      rows: ROWS,
      fMinHz: S.band.fMinHz,
      fMaxHz: S.band.fMaxHz,
      freqScale: S.band.freqScale,
      crossLoHz: 700,
      crossHiHz: 2200,
    });
  } else {
    col = binsToColumn(loBinDb, {
      sr: src.audioCtx.sampleRate,
      rows: ROWS,
      fMinHz: S.band.fMinHz,
      fMaxHz: S.band.fMaxHz,
      freqScale: S.band.freqScale,
    });
  }

  updateLiveEnvelope(col);
  paintScrollColumns(col, stepPx);

  // Also record into SpectrogramField + ParticleField for freeze/pan and dynamic particle highlights
  const tCenter = now - S.fastFftSize / (2 * src.audioCtx.sampleRate);
  if (now - lastPush >= 1 / 75) {
    lastPush = now;
    field.push(col, tCenter);
    const pks = extractSpectralPeaks(loBinDb, {
      sr: src.audioCtx.sampleRate,
      fMinHz: Math.max(20, S.band.fMinHz),
      fMaxHz: S.band.fMaxHz,
      minDb: Math.max(S.gateDb, S.lowDb + 8),
      maxPeaks: 36,
    });
    particles.pushPeaks(pks, tCenter);
  }
  return true;
}

function t1Now() {
  if (S.mode === "frozen") return S.frozenT;
  if (S.mode === "demo" && DEMO.engine?.ctx) return smoothClock(DEMO.engine.ctx);
  if (S.mode === "live" && ctx) return smoothClock(ctx);
  return S.windowSec;
}

// ---------- frequency axis mapping (Log & Linear) ----------
function yNormForHz(hz) {
  if (S.band.freqScale === "log") {
    const fMin = Math.max(10, S.band.fMinHz);
    const fMax = Math.max(fMin + 10, S.band.fMaxHz);
    const clamped = Math.max(fMin, Math.min(fMax, hz));
    return 1 - Math.log(clamped / fMin) / Math.log(fMax / fMin);
  }
  const span = Math.max(1, S.band.fMaxHz - S.band.fMinHz);
  return 1 - Math.max(0, Math.min(1, (hz - S.band.fMinHz) / span));
}

function renderParticles(t0, t1, nowMs) {
  const bank = ensureSprites(S.colormap);
  const spanT = Math.max(1e-6, t1 - t0);
  const lo = S.lowDb + 6;
  const invDb = 1 / Math.max(1e-6, S.highDb - lo);
  const isPure = S.medium === "particles";
  const animated = S.mode === "live" || S.mode === "demo";
  const shimmerT = animated ? nowMs * 0.004 : 0;

  g.save();
  g.globalCompositeOperation = "lighter";
  let drawn = 0;
  const maxDraw = 2400;
  particles.forEachInWindow(t0, t1, (t, hz, dbVal, phase) => {
    if (drawn >= maxDraw) return;
    if (hz < S.band.fMinHz || hz > S.band.fMaxHz) return;
    const raw = (dbVal - lo) * invDb;
    if (raw <= 0.12) return;
    const n = S.gamma !== 1 ? Math.pow(Math.min(1, raw), S.gamma) : Math.min(1, raw);
    if (n <= 0.08) return;
    const x = ((t - t0) / spanT) * scanW;
    if (x < 0 || x > scanW) return;
    const microY = animated ? Math.sin(shimmerT + phase * 6.283) * 0.35 * dpr : 0;
    const y = yNormForHz(hz) * plotH + microY;
    const lv = Math.min(SPRITE_LEVELS - 1, Math.floor(n * SPRITE_LEVELS));
    const sz = (isPure ? (4.2 + n * 8.4) : (2.4 + n * 5.2)) * dpr;
    g.globalAlpha = isPure ? (0.4 + n * 0.6) : (0.18 + n * 0.44);
    g.drawImage(bank[lv], x - sz * 0.5, y - sz * 0.5, sz, sz);
    drawn++;
  });
  g.restore();
  lastRenderedParticles = drawn;
}

function drawBloomPass(srcCanvas) {
  if (!S.bloom) return;
  const bw = bloomCanvas.width, bh = bloomCanvas.height;
  bloomCtx.imageSmoothingEnabled = true;
  bloomCtx.imageSmoothingQuality = "medium";
  bloomCtx.fillStyle = "#000";
  bloomCtx.fillRect(0, 0, bw, bh);
  bloomCtx.drawImage(srcCanvas, 0, 0, srcCanvas.width, srcCanvas.height, 0, 0, bw, bh);

  g.save();
  g.globalCompositeOperation = "lighter";
  g.globalAlpha = 0.36;
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = "high";
  g.drawImage(bloomCanvas, 0, 0, bw, bh, 0, 0, scanW, plotH);
  g.restore();
}

function hzTicksForBand() {
  if (S.band.freqScale === "log") {
    return [50, 100, 200, 400, 800, 1500, 3000, 6000, 12000, 18000].filter(
      (f) => f > S.band.fMinHz * 1.1 && f < S.band.fMaxHz * 0.96
    );
  }
  const span = S.band.fMaxHz - S.band.fMinHz;
  const step = span > 14000 ? 2000 : (span > 6000 ? 1000 : 500);
  const ticks = [];
  for (let f = Math.ceil(S.band.fMinHz / step) * step; f <= S.band.fMaxHz; f += step) ticks.push(f);
  return ticks;
}

function drawOverlay(t0, t1) {
  const scanXCss = cw * SCAN_FRAC;
  g.save();
  g.scale(dpr, dpr);

  // Subtle right-margin Hz ticks (kept ultra-quiet so the spectrogram stays hero)
  if (S.axisLabels) {
    g.font = `9px "JetBrains Mono", ui-monospace, monospace`;
    g.textBaseline = "middle";
    g.textAlign = "right";
    for (const f of hzTicksForBand()) {
      const y = yNormForHz(f) * ch;
      if (y < 24 || y > ch - 24) continue;
      g.strokeStyle = "rgba(220,235,248,0.055)";
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(0, y + 0.5); g.lineTo(scanXCss, y + 0.5); g.stroke();
      g.fillStyle = "rgba(214,228,240,0.42)";
      const label = f >= 1000 ? `${(f / 1000).toFixed(f % 1000 ? 1 : 0)}k` : String(f);
      g.fillText(label, cw - 7, y);
    }
  }

  // Optional demo frame ticks
  if (S.source === "demo" && S.frameGrid) {
    const span = Math.max(1e-6, t1 - t0);
    const first = Math.ceil(t0 / SLOT) * SLOT;
    for (let t = first; t <= t1 + 1e-9; t += SLOT) {
      const x = ((t - t0) / span) * scanXCss;
      if (x < 0 || x > scanXCss) continue;
      g.strokeStyle = "rgba(66,212,235,0.14)";
      g.setLineDash([2, 4]);
      g.beginPath(); g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, ch); g.stroke();
      g.setLineDash([]);
    }
  }

  // Signature whisper-thin incandescent scanhead at 86% width (Spectrolite leading edge!)
  const isMono = S.colormap === "spectrolite";
  g.strokeStyle = isMono ? "rgba(255,255,255,0.46)" : "rgba(180,255,220,0.42)";
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(scanXCss + 0.5, 0);
  g.lineTo(scanXCss + 0.5, ch);
  g.stroke();

  g.restore();
}

// ---------- main 60-120fps render loop ----------
function frame() {
  requestAnimationFrame(frame);
  const nowMs = performance.now();
  frameCount++;
  if (lastFrameAt) frameMs = frameMs * 0.9 + (nowMs - lastFrameAt) * 0.1;
  lastFrameAt = nowMs;

  const isLive = S.mode === "live" || S.mode === "demo";
  if (isLive) {
    stepLive(nowMs);
    const t1 = t1Now();
    const t0 = t1 - S.windowSec;
    projections++;

    g.fillStyle = "#000";
    g.fillRect(0, 0, plotW, plotH);

    if (S.medium === "pixels" || S.medium === "hybrid") {
      g.save();
      g.globalAlpha = S.medium === "hybrid" ? 0.92 : 1.0;
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = "high";
      g.drawImage(scrollCanvas, 0, 0, scrollCanvas.width, ROWS, 0, 0, scanW, plotH);
      g.restore();
      drawBloomPass(scrollCanvas);
    }

    if (S.medium === "particles" || S.medium === "hybrid") {
      renderParticles(t0, t1, nowMs);
    } else {
      lastRenderedParticles = 0;
    }

    drawOverlay(t0, t1);
    if (S.source === "demo" && DEMO.engine) updateRail(DEMO.engine.position);
    updateStats(nowMs);
    return;
  }

  // Frozen or idle view: project non-destructively from SpectrogramField
  const t1 = t1Now();
  const t0 = t1 - S.windowSec;
  const key = `${S.mode}|${S.medium}|${S.bloom}|${t0.toFixed(3)}|${t1.toFixed(3)}|${S.colormap}|${S.gamma}|${S.frameGrid}|${S.band.freqScale}|${S.band.fMinHz}-${S.band.fMaxHz}|${outW}|${plotW}x${plotH}|${field.count}`;
  if (key === lastFrozenKey) { updateStats(nowMs); return; }
  lastFrozenKey = key;
  projections++;

  g.fillStyle = "#000";
  g.fillRect(0, 0, plotW, plotH);

  if (field.count > 0) {
    const proj = field.project({ t0, t1, outW, outH: ROWS, lowDb: -300, highDb: 0, interpTime: true });
    if (S.medium === "pixels" || S.medium === "hybrid") {
      const norm = normalizeDb(proj.db, { lowDb: S.lowDb, highDb: S.highDb, gateDb: S.gateDb });
      const rgba = buildRgba(norm, outW, ROWS, { colormap: S.colormap, gamma: S.gamma, gate: 0 });
      offCtx.putImageData(new ImageData(rgba, outW, ROWS), 0, 0);
      g.drawImage(off, 0, 0, outW, ROWS, 0, 0, scanW, plotH);
      drawBloomPass(off);
    }
    if (S.medium === "particles" || S.medium === "hybrid") {
      renderParticles(t0, t1, nowMs);
    }
  }
  drawOverlay(t0, t1);
  if (S.source === "demo" && DEMO.engine) updateRail(DEMO.engine.position);
  updateStats(nowMs);
}

function updateRail(demoPos) {
  if (S.source !== "demo" || (S.mode !== "demo" && S.mode !== "frozen")) return;
  const k = Math.max(0, Math.min(FRAMES - 1, Math.floor((demoPos + 1e-6) / SLOT)));
  const blocks = $("rail").children;
  for (let i = 0; i < blocks.length; i++) blocks[i].classList.toggle("on", i === k);
}

function updateStats(nowMs) {
  if (nowMs - statsAt < 450) return;
  statsAt = nowMs;
  const fps = frameMs > 0 ? 1000 / frameMs : 0;
  const span = field.count > 1 ? field.newestTime - field.oldestTime : 0;
  const colRate = span > 0 ? (field.count - 1) / span : 0;
  lastStats = {
    fps, frameMs, colRate, columns: field.count, particles: lastRenderedParticles,
    projections, mode: S.mode, medium: S.medium, multiRes: S.multiRes,
    source: S.source, position: S.source === "demo" && DEMO.engine ? DEMO.engine.position : t1Now(),
    low: S.lowDb, high: S.highDb, band: S.band,
    engine: DEMO.engine ? { state: DEMO.engine.state, duration: DEMO.engine.duration } : null,
  };
  const el = $("stats");
  if (el && $("sheet").classList.contains("on")) {
    el.textContent =
      `${fps.toFixed(0)} fps · ${frameMs.toFixed(1)} ms/frame · ${S.medium}${S.bloom ? " + bloom" : ""}\n` +
      `${S.multiRes ? `dual-FFT ${S.fftSize}+${S.fastFftSize}` : `FFT ${S.fftSize}`} · ${fmtBand(S.band)}\n` +
      `${field.count} cols (${colRate.toFixed(0)}/s) · ${lastRenderedParticles} peaks · ${scrollCanvas.width}×${ROWS}\n` +
      `dB ${S.lowDb.toFixed(0)}..${S.highDb.toFixed(0)} · dpr ${dpr.toFixed(2)}`;
  }
  $("chip-rate").textContent = S.source === "demo" && DEMO.engine
    ? `${DEMO.engine.position.toFixed(2)} / ${(FRAMES * SLOT).toFixed(2)} s`
    : `${S.windowSec.toFixed(1)} s`;
}

// ---------- gestures ----------
let tapAt = 0, tapX = 0, tapY = 0;
canvas.addEventListener("pointerdown", (e) => {
  tapAt = performance.now(); tapX = e.clientX; tapY = e.clientY;
  try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
});
canvas.addEventListener("pointerup", (e) => {
  const dt = performance.now() - tapAt;
  const moved = Math.hypot(e.clientX - tapX, e.clientY - tapY);
  if (dt > 550 || moved > 12) return;
  if (S.source === "demo") {
    if (S.mode === "demo") pauseDemo();
    else if (S.mode === "frozen") resumeDemo();
  } else if (S.mode === "live") {
    S.frozenT = smoothClock(ctx);
    S.mode = "frozen";
    $("frozen").textContent = "FROZEN — tap to resume";
    $("frozen").classList.add("on");
    updatePrimary();
    chipState("❄ frozen", false);
    status("frozen");
    lastFrozenKey = null;
  } else if (S.mode === "frozen") {
    S.mode = "live";
    wallBase = 0;
    primeClock(ctx);
    lastScrollMs = performance.now();
    $("frozen").classList.remove("on");
    updatePrimary();
    chipState("● live", true);
    status(fmtBand(S.band));
    lastFrozenKey = null;
  }
});

// ---------- controls ----------
for (const b of document.querySelectorAll("#source-seg button")) {
  b.addEventListener("click", () => switchSource(b.dataset.source));
}
$("btn-start-mic").addEventListener("click", () => switchSource("mic"));
$("btn-start-demo").addEventListener("click", () => switchSource("demo"));

if ($("btn-medium")) {
  const order = ["hybrid", "particles", "pixels"];
  $("btn-medium").addEventListener("click", () => {
    const next = order[(order.indexOf(S.medium) + 1) % order.length];
    setMediumUi(next);
  });
}

$("btn-primary").addEventListener("click", async () => {
  if (S.source === "demo") {
    if (S.mode === "demo") pauseDemo();
    else if (S.mode === "frozen") resumeDemo();
    else await startDemo();
  } else {
    if (S.mode === "live" || S.mode === "frozen") {
      stopMic();
      S.mode = "idle";
      setEmpty(true);
      clearScrollCanvas();
      updatePrimary();
      chipState("● idle", false);
      status("mic off");
      $("frozen").classList.remove("on");
    } else {
      await startMic();
    }
  }
});

$("btn-freeze").addEventListener("click", () => {
  if (S.source === "demo") {
    if (S.mode === "demo") pauseDemo();
    else if (S.mode === "frozen") resumeDemo();
    return;
  }
  if (S.mode === "live") {
    S.frozenT = smoothClock(ctx);
    S.mode = "frozen";
    $("frozen").textContent = "FROZEN — tap to resume";
    $("frozen").classList.add("on");
    chipState("❄ frozen", false);
    status("frozen");
  } else if (S.mode === "frozen") {
    S.mode = "live";
    wallBase = 0;
    primeClock(ctx);
    lastScrollMs = performance.now();
    $("frozen").classList.remove("on");
    chipState("● live", true);
    status(fmtBand(S.band));
  }
  updatePrimary();
  lastFrozenKey = null;
});

// ---------- sheet ----------
const sheet = $("sheet");
function openSheet(on) { sheet.classList.toggle("on", on); }
$("more").addEventListener("click", () => openSheet(!sheet.classList.contains("on")));
$("sheet-close").addEventListener("click", () => openSheet(false));
$("sheet-done").addEventListener("click", () => openSheet(false));

const sel = $("colormap");
for (const name of PALETTE_NAMES) {
  const o = document.createElement("option");
  o.value = name; o.textContent = name.replace(/_/g, " ");
  sel.appendChild(o);
}
sel.value = S.colormap;
sel.addEventListener("change", () => {
  S.colormap = sel.value;
  lastFrozenKey = null;
});

if ($("medium")) {
  $("medium").value = S.medium;
  $("medium").addEventListener("change", (e) => setMediumUi(e.target.value));
}

$("window").addEventListener("input", (e) => {
  S.windowSec = Number(e.target.value) || 4.5;
  $("window-o").textContent = `${S.windowSec.toFixed(1)} s`;
  lastFrozenKey = null;
});
$("gamma").addEventListener("input", (e) => {
  S.gamma = Number(e.target.value) || 1;
  $("gamma-o").textContent = S.gamma.toFixed(2);
  lastFrozenKey = null;
});

function applyBand(fMinHz, fMaxHz, freqScale) {
  S.band = { fMinHz, fMaxHz, freqScale };
  field.setBand(S.band);
  field.clear();
  clearScrollCanvas();
  $("chip-band").textContent = fmtBand(S.band);
  if (S.mode === "live") status(fmtBand(S.band));
  lastFrozenKey = null;
}

$("band").addEventListener("change", (e) => {
  const parts = e.target.value.split(",");
  const a = Number(parts[0]), b = Number(parts[1]);
  const sc = parts[2] || S.band.freqScale;
  applyBand(a, b, sc);
  if ($("scale")) $("scale").value = sc;
});
if ($("scale")) {
  $("scale").value = S.band.freqScale;
  $("scale").addEventListener("change", (e) => {
    const sc = e.target.value === "linear" ? "linear" : "log";
    const lo = sc === "log" ? Math.max(30, S.band.fMinHz) : (S.band.fMinHz <= 30 ? 0 : S.band.fMinHz);
    applyBand(lo, S.band.fMaxHz, sc);
  });
}
if ($("bloom")) {
  $("bloom").checked = S.bloom;
  $("bloom").addEventListener("change", (e) => {
    S.bloom = e.target.checked;
    lastFrozenKey = null;
  });
}
if ($("multires")) {
  $("multires").checked = S.multiRes;
  $("multires").addEventListener("change", (e) => {
    S.multiRes = e.target.checked;
  });
}
$("frame-grid").addEventListener("change", (e) => {
  S.frameGrid = e.target.checked;
  lastFrozenKey = null;
});

// ---------- boot ----------
function buildRail() {
  const rail = $("rail");
  rail.innerHTML = "";
  for (let i = 0; i < FRAMES; i++) {
    const d = document.createElement("div");
    d.className = "blk";
    d.innerHTML = `<span>${String(i + 1).padStart(2, "0")}</span>`;
    rail.appendChild(d);
  }
}

buildRail();
setMediumUi(S.medium);
setSourceUi("mic");
updatePrimary();
resize();
requestAnimationFrame(frame);
status("idle");

const pwa = initPwa({
  statusEl: $("pwa-status"),
  installBtns: [$("btn-install-app"), $("btn-install-hero")],
  onState(info) {
    if (info.lastMsg) why(info.lastMsg);
  },
});

window.__SPECTRO = {
  state: S, field, particles, demo: DEMO, pwa,
  startMic, startDemo, stopDemo, switchSource, setMedium: setMediumUi,
  position: () => (S.source === "demo" && DEMO.engine ? DEMO.engine.position : t1Now()),
  setSource: switchSource,
};
