// AllWave Live Adaptive Synth — Webcam / Screen / Calibration Pattern ->
// 4-Voice Dynamic-Adaptive ADSR Klein V4 AudioWorklet -> Real Post-Synthesis STFT Display
// + Live 3D Isometric 4-Oscillator Wavetable Rack.

import { LiveSliceEngine } from "../src/engine/live-slice-engine.js";
import { renderAdaptiveColumns } from "../src/engine/adaptive-adsr.js";
import {
  rgbaToLuma,
  conditionLiveLuma,
  extractSliceColumn,
  generateCalibrationColumn,
  generateCalibrationFrame,
  packChimeSliceFrame,
} from "../src/engine/live-video.js";
import { SpectrogramField, binsToColumn } from "../src/engine/spectrofield.js";
import { buildRgba } from "../src/engine/colormaps.js";
import { encodeWavMono } from "../js/dsp.js";
import { encodeLayer2, FLAG_LINEAR_AXIS, FLAG_OUTLINE, FLAG_QUADRATURE } from "./payload.js";
import { renderPreambleAudio } from "../src/engine/preamble.js";
import { mountSuiteNav } from "./suite-nav.js";
import { createOscRack } from "./osc-rack.js";

const ROWS = 128;
const FRAME_W = 72;
const F_MIN = 260;
const F_MAX = 9600;
const CAPTURE_COLS = 96; // ~3.2s rolling capture ring at 30 fps
const WINDOW_SEC = 5.0;

const S = {
  running: false,
  source: "pattern",      // pattern | webcam | screen
  mode: "klein4",         // single | quad | klein4
  condMode: "outline",    // outline | event | raw
  scanMode: "sweep",      // sweep | slit | mean
  diffMode: "off",        // off | null | sum | mod
  colormap: "allwave_emerald",
  mirror: false,
  facingMode: "environment",
  stereoIQ: false,
  phaseDeg: 0,
  speed: 1.0,
  scanX: 0.5,
  frozen: false,
  frozenT: 0,
  chimeSync: false,
  tick: 0,
};

const engine = new LiveSliceEngine({
  rows: ROWS,
  fMinHz: F_MIN,
  fMaxHz: F_MAX,
  freqScale: "linear",
  mode: S.mode,
});

const field = new SpectrogramField({
  rows: 256,
  capacity: 2048,
  fMinHz: F_MIN,
  fMaxHz: F_MAX,
  freqScale: "linear",
  lowDb: -86,
  highDb: -4,
  gateDb: -92,
});

// Capture ring (bottom-anchored Float32Array(ROWS) columns) for Capture WAV (L2) & Chime z=0 sync
const captureRing = [];
let lastCol = new Float32Array(ROWS);
let prevLuma = null;
let curLuma = new Float32Array(FRAME_W * ROWS);
let condFrame = new Float32Array(FRAME_W * ROWS);
let mediaStream = null;
let bc = null;
let lastRouted = null;
let hoverPt = null;

// --- DOM handles ---
const $ = (id) => document.getElementById(id);
const vid = $("vid");
const prevCanvas = $("preview");
const prevCtx = prevCanvas.getContext("2d", { alpha: false });
const ribCanvas = $("ribbon");
const ribCtx = ribCanvas.getContext("2d", { alpha: false });
const plotCanvas = $("plot");
const plotCtx = plotCanvas.getContext("2d", { alpha: false });

// Mount shared Infinite Compassion Triad + Surface Navigation
mountSuiteNav($("suite-nav-mount"), { activeSurface: "synth", showSurfaceTabs: true, collapseMd: true });

// Mount shared Serum 2 x BitWave 4-Oscillator 3D Isometric Rack
const oscRack = createOscRack($("rack-host"), {
  onChange(idx, st, kind) {
    if (kind === "mute") {
      engine.voiceMute[idx] = st.muted;
      engine.setVoiceMix({ mute: engine.voiceMute, solo: engine.voiceSolo, gain: engine.voiceGain });
    } else if (kind === "solo") {
      engine.voiceSolo[idx] = st.solo;
      engine.setVoiceMix({ mute: engine.voiceMute, solo: engine.voiceSolo, gain: engine.voiceGain });
    } else if (kind === "level") {
      engine.voiceGain[idx] = st.level * 1.18;
      engine.setVoiceMix({ mute: engine.voiceMute, solo: engine.voiceSolo, gain: engine.voiceGain });
    } else if (kind === "phase") {
      S.phaseDeg = Math.round(st.phaseDeg);
      $("inp-phase").value = String(S.phaseDeg);
      $("lbl-phase").textContent = `${S.phaseDeg}°`;
      engine.setPhase((S.phaseDeg * Math.PI) / 180);
    }
  },
});

// Tiny offscreen canvas for video capture downsampling (zero DOM fan-out)
const capCanvas = document.createElement("canvas");
capCanvas.width = FRAME_W;
capCanvas.height = ROWS;
const capCtx = capCanvas.getContext("2d", { willReadFrequently: true, alpha: false });
const prevImgData = capCtx.createImageData(FRAME_W, ROWS);

// Offscreen spectrogram render buffer
const stftOff = document.createElement("canvas");
stftOff.width = 512;
stftOff.height = field.rows;
const stftOffCtx = stftOff.getContext("2d", { alpha: false });
const binDb = new Float32Array(1025);
const stftCol = new Float32Array(field.rows);

function setStatus(msg) {
  $("status").textContent = msg;
}

function resizeCanvases() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  for (const [cv, ctx] of [[prevCanvas, prevCtx], [ribCanvas, ribCtx], [plotCanvas, plotCtx]]) {
    const r = cv.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width * dpr));
    const h = Math.max(1, Math.round(r.height * dpr));
    if (cv.width !== w || cv.height !== h) {
      cv.width = w;
      cv.height = h;
      ctx.imageSmoothingEnabled = false;
    }
  }
  const plotW = Math.max(160, Math.min(820, Math.round(plotCanvas.width / 1.5)));
  if (stftOff.width !== plotW) {
    stftOff.width = plotW;
  }
}
window.addEventListener("resize", resizeCanvases);
resizeCanvases();

// --- Video / Screen acquisition ---
function stopMedia() {
  if (mediaStream) {
    for (const tr of mediaStream.getTracks()) tr.stop();
    mediaStream = null;
  }
  vid.srcObject = null;
  prevLuma = null;
}

async function selectSource(kind) {
  stopMedia();
  S.source = kind;
  if (kind === "pattern") {
    $("src-pill").textContent = "Test Pattern";
    setStatus("pattern: sustain + hard-stop + Morse + diagonal");
    return;
  }
  try {
    if (kind === "webcam") {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error("Webcam API unavailable (requires localhost or HTTPS)");
      }
      mediaStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: S.facingMode },
        audio: false,
      });
      $("src-pill").textContent = `Webcam (${S.facingMode === "user" ? "Front" : "Rear"})`;
    } else if (kind === "screen") {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
        throw new Error("Screen capture API unavailable in this browser");
      }
      mediaStream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 30, max: 60 } },
        audio: false,
      });
      $("src-pill").textContent = "Screen Live";
      const track = mediaStream.getVideoTracks()[0];
      if (track) track.addEventListener("ended", () => {
        $("sel-source").value = "pattern";
        selectSource("pattern");
      });
    }
    vid.srcObject = mediaStream;
    await vid.play();
    setStatus(`source: ${kind} active`);
  } catch (err) {
    $("sel-source").value = "pattern";
    S.source = "pattern";
    $("src-pill").textContent = "Test Pattern";
    setStatus(`fallback to test pattern (${err.message})`);
  }
}

// --- Chime BroadcastChannel sync ---
function ensureChannel() {
  if (bc || typeof BroadcastChannel === "undefined") return bc;
  try { bc = new BroadcastChannel("bitwave-feed"); } catch (_) { bc = null; }
  return bc;
}

// --- Capture WAV with 64-byte L2 Slot-0 preamble ---
function captureWavL2() {
  if (captureRing.length < 8) {
    setStatus("need at least 8 frames before capturing WAV");
    return;
  }
  const cols = captureRing.map((c) => Float32Array.from(c));
  const sr = 48000;
  const colDurS = 1 / 30;
  const rendered = renderAdaptiveColumns(cols, {
    P: ROWS,
    sr,
    colDurS,
    freqs: engine.freqs,
    mode: S.mode,
    gain: engine.gain,
    stereoIQ: false,
    phaseRad: (S.phaseDeg * Math.PI) / 180,
    diffMode: S.diffMode,
    refCol: engine.router.ref,
  });

  let flags = FLAG_LINEAR_AXIS;
  if (S.condMode === "outline") flags |= FLAG_OUTLINE;
  if (S.mode !== "single") flags |= FLAG_QUADRATURE;
  const l2 = encodeLayer2({
    rows: ROWS,
    cols: cols.length,
    slotDurS: cols.length * colDurS,
    numSlots: 1,
    gain: engine.gain,
    knee: 0.72,
    fMinHz: F_MIN,
    fMaxHz: F_MAX,
    flags,
    profileIdx: 3, // physical-archive
  });
  const preRes = renderPreambleAudio(l2, {
    sr,
    fMinHz: 200,
    fMaxHz: 12000,
    freqAxis: "linear",
    rows: 256,
    cols: 64,
    durationS: 1.0,
    gain: 0.08,
  });
  const prePcm = preRes.audio;

  const combined = new Float32Array(prePcm.length + rendered.outL.length);
  combined.set(prePcm, 0);
  combined.set(rendered.outL, prePcm.length);

  const wavBytes = encodeWavMono(combined, sr, 24);
  const blob = new Blob([wavBytes], { type: "audio/wav" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `allwave-live-${S.mode}-${cols.length}f-L2.wav`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  setStatus(`captured ${a.download} (${(combined.length / sr).toFixed(2)}s · L2 CRC16)`);
}

// --- Frame processing & drawing ---
let previewBox = { x: 0, y: 0, w: 1, h: 1 };

function drawPreview(frameBuf, scanX) {
  const data = prevImgData.data;
  const n = FRAME_W * ROWS;
  for (let i = 0; i < n; i++) {
    const v = frameBuf[i];
    const o = i << 2;
    data[o]     = Math.round(v * 38);
    data[o + 1] = Math.round(v * 238);
    data[o + 2] = Math.round(v * 150);
    data[o + 3] = 255;
  }
  capCtx.putImageData(prevImgData, 0, 0);

  const pw = prevCanvas.width;
  const ph = prevCanvas.height;
  prevCtx.fillStyle = "#03060a";
  prevCtx.fillRect(0, 0, pw, ph);

  // Preserve natural video aspect ratio (or crisp 4:3 for pattern) instead of squishing
  let srcAspect = 4 / 3;
  if (S.source !== "pattern" && vid.videoWidth > 0 && vid.videoHeight > 0) {
    srcAspect = vid.videoWidth / vid.videoHeight;
  }
  const paneAspect = pw / Math.max(1, ph);
  let dw = pw, dh = ph, dx = 0, dy = 0;
  if (paneAspect > srcAspect) {
    dh = ph;
    dw = Math.round(ph * srcAspect);
    dx = Math.round((pw - dw) * 0.5);
  } else {
    dw = pw;
    dh = Math.round(pw / srcAspect);
    dy = Math.round((ph - dh) * 0.5);
  }
  previewBox = { x: dx, y: dy, w: Math.max(1, dw), h: Math.max(1, dh) };

  prevCtx.save();
  prevCtx.imageSmoothingEnabled = false;
  if (S.mirror) {
    prevCtx.translate(dx + dw, dy);
    prevCtx.scale(-1, 1);
    prevCtx.drawImage(capCanvas, 0, 0, dw, dh);
  } else {
    prevCtx.drawImage(capCanvas, dx, dy, dw, dh);
  }
  prevCtx.restore();

  // Subtle frame border around active visual viewport
  prevCtx.strokeStyle = "rgba(164, 198, 214, 0.14)";
  prevCtx.lineWidth = 1;
  prevCtx.strokeRect(dx + 0.5, dy + 0.5, dw - 1, dh - 1);

  // Draw active vertical Fragment-style scanline cursor
  if (S.scanMode !== "mean") {
    const drawFrac = S.mirror ? (1 - scanX) : scanX;
    const x = Math.round(dx + drawFrac * (dw - 1));
    const color = S.mode === "klein4" ? "#34de86" : (S.mode === "quad" ? "#42d4eb" : "#f5a623");
    prevCtx.save();
    prevCtx.strokeStyle = color;
    prevCtx.shadowColor = color;
    prevCtx.shadowBlur = 8;
    prevCtx.lineWidth = Math.max(1.5, Math.round(pw / 220));
    prevCtx.beginPath();
    prevCtx.moveTo(x + 0.5, dy);
    prevCtx.lineTo(x + 0.5, dy + dh);
    prevCtx.stroke();
    prevCtx.restore();
  }
}

// Causal 4-Voice vertical energy bridge ribbon between Preview slit and STFT waterfall
function drawVoiceRibbon(routed) {
  const W = ribCanvas.width;
  const H = ribCanvas.height;
  ribCtx.fillStyle = "#04070c";
  ribCtx.fillRect(0, 0, W, H);
  if (!routed) return;

  const { v0, v1, v2, v3 } = routed;
  const laneW = W / 4;
  const colors = [
    [52, 222, 134],   // V1 +cos Sustain (emerald)
    [66, 212, 235],   // V2 +sin Grain (cyan)
    [245, 166, 35],   // V3 I/Q Overlap (amber)
    [242, 100, 125],  // V4 -cos Brake (rose)
  ];
  const vecs = [v0, v1, v2, v3];
  const rowH = H / ROWS;

  for (let v = 0; v < 4; v++) {
    const vec = vecs[v];
    if (!vec) continue;
    const [r, g, b] = colors[v];
    const x0 = Math.floor(v * laneW);
    const xw = Math.max(2, Math.ceil(laneW) - 1);
    for (let p = 0; p < ROWS; p++) {
      const a = vec[p];
      if (a <= 0.015) continue;
      const intensity = Math.min(1, a * 2.2);
      const y = Math.floor((1 - (p + 1) / ROWS) * H);
      ribCtx.fillStyle = `rgba(${r},${g},${b},${(0.18 + 0.82 * intensity).toFixed(3)})`;
      ribCtx.fillRect(x0, y, xw, Math.max(1, Math.ceil(rowH)));
    }
  }
}

function drawSpectrogram(nowSec) {
  const t1 = S.frozen ? S.frozenT : nowSec;
  const t0 = t1 - WINDOW_SEC;

  // Fixed SpectrogramField.project signature: outW / outH (not width)
  const proj = field.project({
    t0,
    t1,
    outW: stftOff.width,
    outH: field.rows,
    lowDb: -86,
    highDb: -4,
    gateDb: -92,
  });

  // Fixed buildRgba signature: returns Uint8ClampedArray(w * h * 4)
  const rgba = buildRgba(proj.norm, proj.width, proj.height, {
    colormap: S.colormap,
    gamma: 1.0,
    gate: 0,
  });
  stftOffCtx.putImageData(new ImageData(rgba, proj.width, proj.height), 0, 0);

  const W = plotCanvas.width;
  const H = plotCanvas.height;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const rulerR = Math.round(52 * dpr);
  const rulerB = Math.round(18 * dpr);
  const plotW = Math.max(1, W - rulerR);
  const plotH = Math.max(1, H - rulerB);

  plotCtx.fillStyle = "#03060a";
  plotCtx.fillRect(0, 0, W, H);
  plotCtx.imageSmoothingEnabled = true;
  plotCtx.drawImage(stftOff, 0, 0, proj.width, proj.height, 0, 0, plotW, plotH);

  // Subtle horizontal Hz gridlines + crisp right-hand Hz ruler
  const hzTicks = [500, 1000, 2000, 4000, 6000, 8000];
  plotCtx.fillStyle = "rgba(5, 8, 13, 0.92)";
  plotCtx.fillRect(plotW, 0, rulerR, H);
  plotCtx.fillRect(0, plotH, W, rulerB);
  plotCtx.strokeStyle = "rgba(164, 198, 214, 0.14)";
  plotCtx.lineWidth = 1;
  plotCtx.beginPath();
  plotCtx.moveTo(plotW + 0.5, 0);
  plotCtx.lineTo(plotW + 0.5, plotH);
  plotCtx.moveTo(0, plotH + 0.5);
  plotCtx.lineTo(W, plotH + 0.5);
  plotCtx.stroke();

  plotCtx.font = `${Math.round(9.5 * dpr)}px "JetBrains Mono", monospace`;
  plotCtx.textBaseline = "middle";
  for (const hz of hzTicks) {
    if (hz < F_MIN || hz > F_MAX) continue;
    const u = (hz - F_MIN) / (F_MAX - F_MIN);
    const y = Math.round((1 - u) * plotH) + 0.5;
    plotCtx.strokeStyle = "rgba(164, 198, 214, 0.10)";
    plotCtx.beginPath();
    plotCtx.moveTo(0, y);
    plotCtx.lineTo(plotW, y);
    plotCtx.stroke();

    // Prevent label collision with top/bottom band endpoints
    if (y < 16 * dpr || y > plotH - 16 * dpr) continue;
    plotCtx.fillStyle = "rgba(156, 176, 197, 0.85)";
    const lbl = hz >= 1000 ? `${(hz / 1000).toFixed(0)} kHz` : `${hz} Hz`;
    plotCtx.fillText(lbl, plotW + Math.round(6 * dpr), y);
  }

  // Top & bottom band labels
  plotCtx.fillStyle = "rgba(110, 242, 176, 0.72)";
  plotCtx.textBaseline = "top";
  plotCtx.fillText(`${(F_MAX / 1000).toFixed(1)}k`, plotW + Math.round(6 * dpr), Math.round(4 * dpr));
  plotCtx.textBaseline = "bottom";
  plotCtx.fillText(`${F_MIN} Hz`, plotW + Math.round(6 * dpr), plotH - Math.round(3 * dpr));

  // Bottom time scale (-5s .. Now)
  plotCtx.fillStyle = "rgba(132, 149, 170, 0.80)";
  plotCtx.textBaseline = "middle";
  for (let s = 0; s <= 5; s++) {
    const x = Math.round((s / 5) * plotW);
    const label = s === 5 ? (S.frozen ? "Frozen" : "Now") : `−${5 - s}s`;
    const tx = s === 5 ? Math.max(4, x - Math.round(32 * dpr)) : x + Math.round(4 * dpr);
    plotCtx.fillText(label, tx, plotH + rulerB * 0.54);
  }

  // Hover crosshair + live Hz readout
  if (hoverPt && hoverPt.x >= 0 && hoverPt.x <= plotW && hoverPt.y >= 0 && hoverPt.y <= plotH) {
    plotCtx.save();
    plotCtx.strokeStyle = "rgba(220, 230, 242, 0.25)";
    plotCtx.setLineDash([3 * dpr, 3 * dpr]);
    plotCtx.beginPath();
    plotCtx.moveTo(Math.round(hoverPt.x) + 0.5, 0);
    plotCtx.lineTo(Math.round(hoverPt.x) + 0.5, plotH);
    plotCtx.moveTo(0, Math.round(hoverPt.y) + 0.5);
    plotCtx.lineTo(plotW, Math.round(hoverPt.y) + 0.5);
    plotCtx.stroke();
    plotCtx.restore();

    const uY = 1 - hoverPt.y / plotH;
    const hz = F_MIN + uY * (F_MAX - F_MIN);
    const relSec = -WINDOW_SEC * (1 - hoverPt.x / plotW);
    const pill = $("hover-pill");
    pill.textContent = `${hz >= 1000 ? (hz / 1000).toFixed(2) + " kHz" : Math.round(hz) + " Hz"} · ${relSec.toFixed(2)}s`;
    pill.classList.add("on");
  }
}

let lastStepMs = 0;
let lastBroadcastMs = 0;

function tickLoop(nowMs) {
  requestAnimationFrame(tickLoop);

  const stepInterval = 1000 / (30 * S.speed);
  const due = nowMs - lastStepMs >= stepInterval;

  if (due) {
    lastStepMs = nowMs;
    S.tick++;

    if (S.scanMode === "sweep") {
      S.scanX = (S.tick % FRAME_W) / (FRAME_W - 1);
    }

    let fillRatio = 0;
    if (S.source === "pattern" || !mediaStream || vid.readyState < 2) {
      generateCalibrationFrame(FRAME_W, ROWS, 0, condFrame);
      if (S.scanMode === "sweep") {
        generateCalibrationColumn(ROWS, S.tick, FRAME_W, lastCol);
      } else {
        extractSliceColumn(condFrame, FRAME_W, ROWS, { scanX: S.scanX, scanMode: S.scanMode, out: lastCol });
      }
      let act = 0;
      for (let p = 0; p < ROWS; p++) if (lastCol[p] > 0.04) act++;
      fillRatio = act / ROWS;
    } else {
      capCtx.drawImage(vid, 0, 0, FRAME_W, ROWS);
      const rgba = capCtx.getImageData(0, 0, FRAME_W, ROWS).data;
      rgbaToLuma(rgba, FRAME_W, ROWS, curLuma);
      const res = conditionLiveLuma(curLuma, FRAME_W, ROWS, {
        mode: S.condMode,
        prevLuma,
        targetFill: 0.075,
        out: condFrame,
      });
      if (!prevLuma) prevLuma = new Float32Array(FRAME_W * ROWS);
      prevLuma.set(curLuma);
      fillRatio = res.fillRatio;
      extractSliceColumn(condFrame, FRAME_W, ROWS, { scanX: S.scanX, scanMode: S.scanMode, out: lastCol });
    }

    drawPreview(condFrame, S.scanX);
    $("fill-pill").textContent = `fill ${(fillRatio * 100).toFixed(1)}%`;

    captureRing.push(Float32Array.from(lastCol));
    if (captureRing.length > CAPTURE_COLS) captureRing.shift();

    // Stream into live 4-Voice Dynamic-Adaptive ADSR AudioWorklet
    const routed = S.running ? engine.pushColumn(lastCol) : engine.router.route(lastCol);
    lastRouted = routed;
    if (routed) {
      drawVoiceRibbon(routed);
      // Feed the 4 live 3D isometric wavetable stacks every other visual step (~15 Hz) for buttery CPU efficiency
      if ((S.tick & 1) === 0) {
        oscRack.pushLiveSlice(0, routed.v0, routed.voiceRms[0], { bipolar: false, quad: "cos", polarity: 1 });
        oscRack.pushLiveSlice(1, routed.v1, routed.voiceRms[1], { bipolar: false, quad: "sin", polarity: 1 });
        oscRack.pushLiveSlice(2, routed.v2, routed.voiceRms[2], { bipolar: false, quad: routed.parity ? "sin" : "cos", polarity: 1 });
        oscRack.pushLiveSlice(3, routed.v3, routed.voiceRms[3], { bipolar: false, quad: "cos", polarity: -1 });
      }
      if (S.running) {
        const db = (20 * Math.log10(Math.max(routed.rms, 1e-4))).toFixed(1);
        setStatus(`${S.mode} · ${engine.workletActiveRows}/${ROWS} rows · ${db} dBFS`);
      }
    }

    // Optional Chime z=0 BroadcastChannel stream (~10 Hz)
    if (S.chimeSync && nowMs - lastBroadcastMs > 100 && captureRing.length >= 16) {
      lastBroadcastMs = nowMs;
      const ch = ensureChannel();
      if (ch) {
        const slice = captureRing.slice(-48);
        ch.postMessage(packChimeSliceFrame(slice, ROWS, S.mode));
      }
    }
  }

  // Pull real post-synthesis STFT column from WebAudio AnalyserNode (or model preview before audio starts)
  const nowSec = nowMs * 0.001;
  if (!S.frozen) {
    if (S.running && engine.analyser && engine.ctx && engine.ctx.state === "running") {
      engine.analyser.getFloatFrequencyData(binDb);
      const col = binsToColumn(binDb, {
        sr: engine.ctx.sampleRate,
        rows: field.rows,
        fMinHz: F_MIN,
        fMaxHz: F_MAX,
        freqScale: "linear",
      });
      field.push(col, nowSec);
      $("stft-src-pill").textContent = "Live Audio STFT";
    } else if (due) {
      // Honest pre-audio model preview column (cloned per push so history stays immutable!)
      for (let y = 0; y < field.rows; y++) {
        const p = Math.min(ROWS - 1, Math.floor(((field.rows - 1 - y) / field.rows) * ROWS));
        const a = lastCol[p];
        stftCol[y] = a > 1e-4 ? 20 * Math.log10(a) - 6 : -120;
      }
      field.push(Float32Array.from(stftCol), nowSec);
      $("stft-src-pill").textContent = "Preview Model";
    }
  }

  drawSpectrogram(nowSec);
}

// --- Event bindings ---
$("btn-start").addEventListener("click", async () => {
  if (!S.running) {
    await engine.init();
    S.running = true;
    $("btn-start").textContent = "⏸ Stop Audio";
    $("btn-start").classList.add("on");
    $("dot").classList.add("live");
    setStatus(`live · ${S.mode} · ${engine.sr} Hz`);
  } else {
    S.running = false;
    engine.release();
    $("btn-start").textContent = "▶ Start Audio";
    $("btn-start").classList.remove("on");
    $("dot").classList.remove("live");
    setStatus("stopped · 48 kHz");
  }
});

$("btn-mute").addEventListener("click", () => {
  const next = !engine.muted;
  engine.setMuted(next);
  $("btn-mute").classList.toggle("on", next);
  $("btn-mute").textContent = next ? "Muted" : "Mute";
});

$("sel-source").addEventListener("change", (e) => selectSource(e.target.value));
$("sel-cond").addEventListener("change", (e) => {
  S.condMode = e.target.value;
  prevLuma = null;
});
$("sel-scan").addEventListener("change", (e) => { S.scanMode = e.target.value; });
$("sel-cmap").addEventListener("change", (e) => { S.colormap = e.target.value; });

$("btn-mirror").addEventListener("click", () => {
  S.mirror = !S.mirror;
  $("btn-mirror").classList.toggle("on", S.mirror);
});

$("btn-facing").addEventListener("click", () => {
  S.facingMode = S.facingMode === "environment" ? "user" : "environment";
  $("btn-facing").textContent = S.facingMode === "user" ? "Cam: Front" : "Cam: Rear";
  if (S.source === "webcam") selectSource("webcam");
});

$("sel-diff").addEventListener("change", (e) => {
  S.diffMode = e.target.value;
  engine.setDiffMode(S.diffMode);
  if (S.diffMode !== "off" && !engine.router.ref) {
    engine.freezeReference(lastCol);
  }
  const labels = { off: "Diff: Off", null: "Diff: Null −", sum: "Diff: Sum +", mod: "Diff: Mod ×" };
  $("diff-pill").textContent = labels[S.diffMode] || "Diff: Off";
  $("diff-pill").classList.toggle("amber", S.diffMode !== "off");
});

$("btn-ref").addEventListener("click", () => {
  engine.freezeReference(lastCol);
  if (S.diffMode === "off") {
    S.diffMode = "null";
    $("sel-diff").value = "null";
    engine.setDiffMode("null");
    $("diff-pill").textContent = "Diff: Null −";
    $("diff-pill").classList.add("amber");
  }
  setStatus("reference slice frozen (exact 0 RMS Null on static scene)");
});

$("btn-stereo").addEventListener("click", () => {
  S.stereoIQ = !S.stereoIQ;
  engine.setStereoIQ(S.stereoIQ);
  $("btn-stereo").classList.toggle("on", S.stereoIQ);
  $("stft-pill").textContent = S.stereoIQ
    ? "STFT · Stereo I/Q (L=cos R=sin)"
    : `STFT — ${F_MIN}..${F_MAX} Hz`;
});

$("inp-phase").addEventListener("input", (e) => {
  S.phaseDeg = Number(e.target.value) || 0;
  $("lbl-phase").textContent = `${S.phaseDeg}°`;
  engine.setPhase((S.phaseDeg * Math.PI) / 180);
});

$("inp-speed").addEventListener("input", (e) => {
  S.speed = Number(e.target.value) || 1;
  $("lbl-speed").textContent = `${S.speed.toFixed(1)}x`;
});

$("btn-chime").addEventListener("click", () => {
  S.chimeSync = !S.chimeSync;
  $("btn-chime").classList.toggle("on", S.chimeSync);
  setStatus(S.chimeSync ? "broadcasting itwave-slice/1 on BroadcastChannel('bitwave-feed')" : "Chime sync paused");
});

$("btn-capture").addEventListener("click", captureWavL2);

// Synth A/B Mode segmented toggle
document.querySelectorAll(".seg button[data-mode]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const m = btn.dataset.mode;
    S.mode = m;
    engine.setMode(m);
    document.querySelectorAll(".seg button[data-mode]").forEach((b) => b.classList.toggle("on", b.dataset.mode === m));
    const names = { single: "Single Track", quad: "2-Voice I/Q", klein4: "4-Voice Klein" };
    $("mode-pill").textContent = names[m] || m;
  });
});

// Interactive vertical playhead scrubbing on preview canvas (respects aspect box + mirror)
let draggingSlit = false;
function scrubFromPointer(ev) {
  const r = prevCanvas.getBoundingClientRect();
  const dpr = prevCanvas.width / Math.max(1, r.width);
  const cx = (ev.clientX - r.left) * dpr;
  let frac = (cx - previewBox.x) / Math.max(1, previewBox.w);
  frac = Math.max(0, Math.min(1, frac));
  S.scanX = S.mirror ? (1 - frac) : frac;
  if (S.scanMode === "sweep") {
    S.scanMode = "slit";
    $("sel-scan").value = "slit";
  }
}
prevCanvas.addEventListener("pointerdown", (ev) => {
  draggingSlit = true;
  prevCanvas.setPointerCapture(ev.pointerId);
  scrubFromPointer(ev);
});
prevCanvas.addEventListener("pointermove", (ev) => { if (draggingSlit) scrubFromPointer(ev); });
prevCanvas.addEventListener("pointerup", () => { draggingSlit = false; });

// Hover Hz readout + tap spectrogram to freeze/unfreeze
plotCanvas.addEventListener("pointermove", (ev) => {
  const r = plotCanvas.getBoundingClientRect();
  const dpr = plotCanvas.width / Math.max(1, r.width);
  hoverPt = { x: (ev.clientX - r.left) * dpr, y: (ev.clientY - r.top) * dpr };
});
plotCanvas.addEventListener("pointerleave", () => {
  hoverPt = null;
  $("hover-pill").classList.remove("on");
});
plotCanvas.addEventListener("click", () => {
  S.frozen = !S.frozen;
  if (S.frozen) S.frozenT = performance.now() * 0.001;
  $("frozen").classList.toggle("on", S.frozen);
});

// Expose lightweight debug/verification hook (additive, read-friendly)
window.__allwaveSynth = {
  get state() {
    return {
      ...S,
      running: S.running,
      rows: ROWS,
      captureLen: captureRing.length,
      workletActiveRows: engine.workletActiveRows,
      fieldCount: field.count,
      oscCount: oscRack.oscs.length,
    };
  },
  setMode(m) {
    const btn = document.querySelector(`.seg button[data-mode="${m}"]`);
    if (btn) btn.click();
  },
  engine,
  field,
  oscRack,
};
window.__itwaveSynth = window.__allwaveSynth;

document.body.dataset.synthReady = "true";
requestAnimationFrame(tickLoop);
