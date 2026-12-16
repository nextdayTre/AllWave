// AllWave Source — an image becomes audio, and it draws in the SAME display
// component as the microphone (`src/engine/spectrofield.js`).
//
// The whole file is analysed once; the field is filled with one column per
// display column, then playback drives the time window. Freeze/pinch work
// exactly as they do in live mode because it is the same projection.

import { SpectrogramField } from "../src/engine/spectrofield.js";
import { PALETTE_NAMES } from "../src/engine/colormaps.js";
import { computeStftViewport } from "../src/engine/stft.js";
import { renderOffline } from "../src/engine/offline.js";
import { buildFromFrames } from "../src/agent/build.mjs";
import { mountSuiteNav } from "./suite-nav.js";
import { initPwa } from "./pwa.js";

const ROWS = 256;
const SR = 48000;
const COLS = 64;          // image columns per slot
const PPS = 20;           // mobile-air: 20 px/s

const S = {
  windowSec: 8,
  colormap: "allwave_emerald",
  gateDb: -95,
  gamma: 1,
  freqScale: "linear",
  fMinHz: 300,
  fMaxHz: 8000,
  peakHold: false,
};

const $ = (id) => document.getElementById(id);
const canvas = $("plot");
const g = canvas.getContext("2d", { alpha: false });
const off = document.createElement("canvas");
const offCtx = off.getContext("2d", { alpha: false });

let field = new SpectrogramField({
  rows: ROWS, capacity: 4096,
  fMinHz: S.fMinHz, fMaxHz: S.fMaxHz, freqScale: S.freqScale,
});

let ctx = null, pcm = null, dur = 0, built = null;
let src = null, playing = false, playT0 = 0;
let frozenAt = null;      // null = follow the clock
let frameCount = 0;
let plotW = 1, plotH = 1, outW = 1;

function resize() {
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const r = canvas.getBoundingClientRect();
  plotW = Math.max(1, Math.round(r.width * dpr));
  plotH = Math.max(1, Math.round(r.height * dpr));
  canvas.width = plotW;
  canvas.height = plotH;
  outW = Math.max(64, Math.min(1024, Math.round(r.width * dpr)));
  off.width = outW;
  off.height = ROWS;
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = "high";
}
window.addEventListener("resize", resize);
window.addEventListener("orientationchange", () => setTimeout(resize, 250));
initPwa();

// --- image -> audio ----------------------------------------------------------

async function loadBitmap(url) {
  const im = new Image();
  im.decoding = "async";
  await new Promise((res, rej) => {
    im.onload = res;
    im.onerror = () => rej(new Error("could not decode that image"));
    im.src = url;
  });
  return im;
}

async function loadFromElement(img) {
  $("status").textContent = "encoding…";
  const w = Math.max(8, Math.round(img.width * Math.min(1, 512 / img.width)));
  const h = Math.max(8, Math.round((img.height * w) / img.width));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const cc = c.getContext("2d", { willReadFrequently: true });
  cc.drawImage(img, 0, 0, w, h);
  const rgba = cc.getImageData(0, 0, w, h).data;

  // The profile supplies the acoustic rules (linear axis, outline conditioning,
  // mobile-air band); we only choose the grid and the slot length.
  const slotDur = COLS / PPS;
  built = buildFromFrames([{ name: "image", rgba, width: w, height: h }], {
    profile: "mobile-air", rows: ROWS, cols: COLS, slotDur, sampleRate: SR,
  });

  $("status").textContent = "synthesising…";
  pcm = renderOffline(built.timeline, { sampleRate: SR });
  dur = pcm.length / SR;
  fillField();

  $("empty").classList.add("gone");
  $("btn-play").disabled = false;
  $("btn-again").disabled = false;
  $("btn-play").innerHTML = '▶ Play <span class="k">audio</span>';
  // Show the whole score at rest: the window's RIGHT edge sits at span/duration.
  S.windowSec = Math.min(30, Math.max(1, dur));
  frozenAt = Math.min(dur, S.windowSec);
  $("status").textContent =
    `${w}×${h} px → ${dur.toFixed(2)} s · ${built.rows}×${built.cols}`;
}

/** Analyse the rendered PCM once and store one column per display column. */
function fillField() {
  field.clear();
  field.setBand({ fMinHz: S.fMinHz, fMaxHz: S.fMaxHz, freqScale: S.freqScale });
  const n = Math.max(64, Math.min(2048, Math.round(dur * 60)));
  const res = computeStftViewport(pcm, SR, {
    startSample: 0, endSample: pcm.length,
    outW: n, outH: ROWS,
    fftSize: 2048, windowName: "hann",
    freqScale: S.freqScale, fMinHz: S.fMinHz, fMaxHz: S.fMaxHz,
    lowDb: -100, highDb: 0, gateDb: -120,
  });
  const col = new Float32Array(ROWS);
  for (let x = 0; x < res.width; x++) {
    for (let y = 0; y < ROWS; y++) col[y] = res.db[y * res.width + x];
    field.push(Float32Array.from(col), ((x + 0.5) / res.width) * dur);
  }
}

// --- playback ----------------------------------------------------------------

function ensureCtx() {
  if (!ctx) ctx = new AudioContext({ sampleRate: SR, latencyHint: "interactive" });
  return ctx;
}

async function play() {
  if (!pcm) return;
  const c = ensureCtx();
  await c.resume();
  stop();
  const buf = c.createBuffer(1, pcm.length, SR);
  buf.copyToChannel(pcm, 0);
  src = c.createBufferSource();
  src.buffer = buf;
  src.connect(c.destination);
  src.onended = () => { playing = false; src = null; $("btn-play").innerHTML = '▶ Play <span class="k">audio</span>'; };
  frozenAt = null;
  playing = true;
  playT0 = c.currentTime;
  src.start();
  $("btn-play").innerHTML = '■ Stop <span class="k">playing</span>';
  $("hint").classList.add("on");
  setTimeout(() => $("hint").classList.remove("on"), 3600);
}

function stop() {
  if (src) { try { src.stop(); } catch (_) {} src.disconnect(); src = null; }
  playing = false;
}

function playhead() {
  if (!ctx || !playing) return null;
  return Math.min(dur, ctx.currentTime - playT0);
}

// --- the display (identical projection to live mode) -------------------------

function frame() {
  requestAnimationFrame(frame);
  frameCount++;
  if (!field.count) return;

  const t1 = frozenAt != null ? frozenAt : (playhead() ?? dur);
  const span = Math.min(S.windowSec, Math.max(0.5, dur));
  const t0 = Math.max(0, t1 - span);

  const proj = field.project({
    t0, t1, outW, outH: ROWS, lowDb: -100, highDb: 0, gateDb: S.gateDb,
  });
  const rgba = field.toRgba(proj, { colormap: S.colormap, gamma: S.gamma, gate: 0 });
  offCtx.putImageData(new ImageData(rgba, outW, ROWS), 0, 0);

  g.fillStyle = "#000";
  g.fillRect(0, 0, plotW, plotH);
  g.drawImage(off, 0, 0, outW, ROWS, 0, 0, plotW, plotH);
  drawAxis();
}

function drawAxis() {
  const freqs = field.rowFreqs;
  const dpr = plotW / Math.max(1, canvas.getBoundingClientRect().width);
  g.font = `${Math.round(11 * dpr)}px ui-monospace, monospace`;
  g.textBaseline = "middle";
  for (const hz of [500, 1000, 2000, 5000, 8000]) {
    if (hz < S.fMinHz || hz > S.fMaxHz) continue;
    let row = -1;
    for (let y = 0; y < ROWS; y++) if (freqs[y] <= hz) { row = y; break; }
    if (row < 0) continue;
    const y = (row / ROWS) * plotH;
    g.fillStyle = "rgba(255,255,255,.07)";
    g.fillRect(0, Math.round(y), plotW, Math.max(1, Math.round(dpr * 0.5)));
    const label = hz >= 1000 ? `${hz / 1000}k` : `${hz}`;
    g.fillStyle = "rgba(0,0,0,.55)";
    g.fillText(label, 5 * dpr + 1, y + 1);
    g.fillStyle = "rgba(230,237,246,.72)";
    g.fillText(label, 5 * dpr, y);
  }
}

// --- gestures ----------------------------------------------------------------

let gesture = null;
canvas.addEventListener("pointerdown", (e) => {
  if (!field.count) return;
  gesture = { x0: e.clientX, moved: false, t1: frozenAt ?? (playhead() ?? dur) };
  try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
});
canvas.addEventListener("pointermove", (e) => {
  if (!gesture) return;
  const r = canvas.getBoundingClientRect();
  if (Math.abs(e.clientX - gesture.x0) > 6) gesture.moved = true;
  if (gesture.moved) {
    const shift = ((e.clientX - gesture.x0) / r.width) * S.windowSec;
    frozenAt = Math.max(S.windowSec * 0.5, Math.min(dur, gesture.t1 - shift));
  }
});
canvas.addEventListener("pointerup", (e) => {
  if (!gesture) return;
  const moved = gesture.moved;
  gesture = null;
  if (moved) return;
  const r = canvas.getBoundingClientRect();
  const span = Math.min(S.windowSec, dur);
  const t = (frozenAt ?? dur) - span + ((e.clientX - r.left) / r.width) * span;
  frozenAt = Math.max(0, Math.min(dur, t));
});
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  S.windowSec = Math.max(0.5, Math.min(30, S.windowSec * (e.deltaY > 0 ? 1.12 : 1 / 1.12)));
}, { passive: false });

// --- wiring ------------------------------------------------------------------

$("pick").onclick = () => $("file").click();
$("file").onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  const url = URL.createObjectURL(f);
  const img = await loadBitmap(url);
  $("preview").src = url;
  $("preview").classList.add("on");
  await loadFromElement(img);
};
$("btn-play").onclick = () => {
  if (playing) { stop(); frozenAt = playhead() ?? dur; $("btn-play").innerHTML = '▶ Play <span class="k">audio</span>'; return; }
  play();
};
$("btn-again").onclick = () => { stop(); frozenAt = 0; play(); };

resize();
mountSuiteNav($("suite-nav-mount"), { activeSurface: "source", showSurfaceTabs: true, collapseMd: true });
requestAnimationFrame(frame);

// Test hook — the headless check drives an image in without a file dialog.
window.__source = {
  S, get field() { return field; }, get built() { return built; },
  get pcm() { return pcm; }, get dur() { return dur; },
  get frames() { return frameCount; },
  get playing() { return playing; },
  play, stop,
  async loadFromDataURL(url) { await loadFromElement(await loadBitmap(url)); },
  async loadFromCanvas(c) { await loadFromElement(c); },
  projectAt(t0, t1) {
    return field.project({ t0, t1, outW, outH: ROWS, lowDb: -100, highDb: 0, gateDb: S.gateDb });
  },
};
