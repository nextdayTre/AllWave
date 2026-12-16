// AllWave Live — microphone in, one spectrogram display out.
//
// The display has ONE projection path. "Scrolling" and "time window" differ
// only in which (t0, t1) is asked for:
//
//   live    t1 = microphone clock        -> right edge follows the room
//   replay  t1 = recorded audio clock    -> same pixels, replayed in sync
//   frozen  t1 = the instant you tapped  -> a still frame you can pan/pinch
//
// So a frozen frame and the scrolling frame that produced it are identical.

import { SpectrogramField, binsToColumn, normalizeDb, DB_FLOOR } from "../src/engine/spectrofield.js";
import { buildRgba } from "../src/engine/colormaps.js";
import { PALETTE_NAMES, getLut } from "../src/engine/colormaps.js";
import { mountSuiteNav } from "./suite-nav.js";
import { initPwa } from "./pwa.js";

const ROWS = 512;            // native vertical bins (matches 0–20 kHz high-DPI OLED)
const CAPACITY = 4096;       // ~68 s of columns at 60/s
const COL_HZ = 120;          // gate ceiling only: one column per rendered frame in practice

const S = {
  mode: "live",              // live | frozen | replay
  windowSec: 8,
  frozenT: 0,
  colormap: "allwave_emerald",
  gateDb: -90,
  gamma: 1,
  autoLevel: true,           // pick the dB window from the room, not a fixed one
  lowDb: -100,
  highDb: 0,
  fftSize: 4096,
  band: { fMinHz: 0, fMaxHz: 20000, freqScale: "linear" },   // full 0–20 kHz linear room display
  peakHold: false,          // optional left-edge max-hold strip
};

const field = new SpectrogramField({ rows: ROWS, capacity: CAPACITY, ...S.band });

// --- audio graph -------------------------------------------------------------

let ctx = null, analyser = null, stream = null, micNode = null, mutedGain = null;
let recorder = null, recorded = null;         // MediaRecorder + chunks
let recT0 = 0;                                // ctx time when the current take began
let clipT0 = 0;                               // ctx time of the decoded clip's first sample
let playSrc = null, playBuf = null, playStartClock = 0, playOffset = 0;
let lastTake = null;                          // { buf, t0 } for repeat playback
let demo = null;                              // demo sweep oscillator

let binDb = new Float32Array(S.fftSize / 2 + 1);
let lastPushT = -Infinity;
let frameCount = 0;
let lastKey = null;          // projection cache key (frozen frames cost nothing)
let projections = 0;
let lastFrameAt = 0;
let frameMs = 0;
let statsAt = 0;
let lastStats = null;

// --- element handles ---------------------------------------------------------

const $ = (id) => document.getElementById(id);
const canvas = $("plot");
const g = canvas.getContext("2d", { alpha: false });
const off = document.createElement("canvas");
const offCtx = off.getContext("2d", { alpha: false });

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
initPwa({ statusEl: $("pwa-status"), installBtn: $("btn-install-app") });

// --- microphone --------------------------------------------------------------

function status(text) { $("status").textContent = text; }

function why(text) { $("why").textContent = text || ""; }

function makeCtx() {
  // Build the context synchronously, inside the user gesture. Chrome on Android
  // will otherwise hand back a context that never leaves "suspended" when the
  // creation happens after an await.
  ctx = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
  wallBase = 0;   // re-anchor the smooth clock for the new context
  ctx.resume().catch(() => {});
  return ctx;
}

function nudgeContext() {
  if (ctx && ctx.state !== "running") ctx.resume().catch(() => {});
}

// Android quantises AudioContext.currentTime to the audio buffer period (~40 ms
// on the A16 here), so a display clock reading it directly scrolls in visible
// 25 Hz jumps. Keep a monotonic base anchored to the context and advance it with
// the wall clock: the same seconds, but smooth to the frame.
let clockBase = 0, wallBase = 0;
function primeClock() {
  if (!ctx) return;
  clockBase = ctx.currentTime;
  wallBase = performance.now();
}
function liveNow() {
  if (!ctx) return 0;
  // Before the context is actually running there is no smooth base to anchor to,
  // so fall back to the context clock; prime once it starts.
  if (!wallBase) {
    if (ctx.state === "running") primeClock();
    else return ctx.currentTime;
  }
  return clockBase + (performance.now() - wallBase) / 1000;
}

async function startMic({ useDemo = false } = {}) {
  if (!useDemo) {
    if (!navigator.mediaDevices?.getUserMedia) {
      why("Microphone needs a secure context. Open this over http://localhost " +
          "(adb reverse tcp:4173 tcp:4173) or https:// — a plain LAN IP is blocked.");
      return false;
    }
    const resuming = makeCtx();          // in the gesture, before any await
    try {
      // Speech processing destroys a spectrogram: AGC pumps the floor,
      // noise suppression notches the signal, echo cancellation adds a comb.
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
          sampleRate: 48000,
        },
      });
    } catch (err) {
      const map = {
        NotAllowedError: "Microphone permission was denied. Tap Start again and allow it.",
        NotFoundError: "No microphone found on this device.",
        NotReadableError: "The microphone is in use by another app.",
        OverconstrainedError: "This device cannot supply the requested mic format.",
      };
      why(map[err?.name] || `${err?.name || "Error"}: ${err?.message || "microphone unavailable"}`);
      try { await ctx.close(); } catch (_) {}
      ctx = null;
      return false;
    }
    nudgeContext();
  } else {
    makeCtx();
  }

  analyser = ctx.createAnalyser();
  analyser.fftSize = S.fftSize;
  analyser.smoothingTimeConstant = 0;     // we want every frame, not a smear
  analyser.minDecibels = -150;            // default -100 clips our floor
  analyser.maxDecibels = 0;

  if (useDemo) {
    demo = ctx.createOscillator();
    demo.type = "sawtooth";
    demo.frequency.value = 300;
    demo.connect(analyser);
    demo.start();
    // sweep 300 Hz -> 8 kHz over 12 s, so the whole axis lights up
    demo.frequency.setValueAtTime(300, ctx.currentTime);
    demo.frequency.exponentialRampToValueAtTime(8000, ctx.currentTime + 12);
  } else {
    micNode = ctx.createMediaStreamSource(stream);
    micNode.connect(analyser);
  }

  // Keep the graph pulled without making noise (no feedback path).
  mutedGain = ctx.createGain();
  mutedGain.gain.value = 0;
  analyser.connect(mutedGain);
  mutedGain.connect(ctx.destination);

  if (!useDemo) startRecording();

  $("empty").classList.add("gone");
  $("btn-mic").disabled = false;
  $("btn-play").disabled = false;
  $("btn-mic").classList.add("on");
  $("btn-mic").innerHTML = '● Mic <span class="k">on</span>';
  $("dot").className = "dot live";
  $("hint").classList.add("on");
  setTimeout(() => $("hint").classList.remove("on"), 4200);
  status("listening");
  return true;
}

function startRecording() {
  try {
    recorded = [];
    recorder = new MediaRecorder(stream, { mimeType: "audio/webm" });
    recorder.ondataavailable = (e) => { if (e.data.size) recorded.push(e.data); };
    recorder.start();
    recT0 = liveNow();
  } catch (_) {
    recorder = null;   // playback simply stays unavailable
  }
}

async function loadRecording() {
  if (!recorder) return null;
  if (recorder.state !== "inactive") {
    const stopped = new Promise((res) => { recorder.onstop = res; });
    recorder.stop();
    await stopped;
  }
  if (!recorded.length) return null;
  const blob = new Blob(recorded, { type: "audio/webm" });
  let buf = null;
  try {
    buf = await ctx.decodeAudioData(await blob.arrayBuffer());
  } catch (_) {
    return null;
  }
  // A take shorter than a blink is the stub recorded since the last Play; keep
  // the previous take so pressing Play twice still replays something audible.
  const take = { buf, t0: recT0 };
  if (!lastTake || take.buf.duration >= 0.4) lastTake = take;
  clipT0 = lastTake.t0;
  // Keep capturing: this take is already decoded, so the recorder can start a
  // fresh one without disturbing playback.
  if (stream && (!recorder || recorder.state === "inactive")) startRecording();
  return lastTake.buf;
}

/** Mic off: stop capture, freeze on the last frame, keep the history and the
 *  recording so Play still works. No reload — that would throw both away. */
function stopMic() {
  if (S.mode === "live") freezeAt(field.newestTime ?? clockNow());
  if (recorder && recorder.state === "recording") { try { recorder.stop(); } catch (_) {} }
  if (micNode) { try { micNode.disconnect(); } catch (_) {} micNode = null; }
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  if (demo) { try { demo.stop(); } catch (_) {} demo = null; }
  $("btn-mic").classList.remove("on");
  $("btn-mic").disabled = false;
  $("btn-play").disabled = false;
  $("btn-mic").innerHTML = '● Mic <span class="k">off</span>';
  $("dot").className = "dot";
  status("mic off — view frozen");
}

/** Mic on again: new stream, same context, same display and history. */
async function resumeMic() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false, noiseSuppression: false,
        autoGainControl: false, channelCount: 1, sampleRate: 48000,
      },
    });
  } catch (err) {
    why(`${err?.name || "Error"}: ${err?.message || "microphone unavailable"}`);
    return false;
  }
  micNode = ctx.createMediaStreamSource(stream);
  micNode.connect(analyser);
  startRecording();
  S.mode = "live";
  lastKey = null;
  $("btn-mic").classList.add("on");
  $("btn-mic").innerHTML = '● Mic <span class="k">on</span>';
  $("dot").className = "dot live";
  status("listening");
  return true;
}

// --- clock: the only thing that distinguishes the modes ----------------------

function clockNow() {
  if (!ctx) { wallBase = 0; return 0; }
  if (S.mode === "frozen") return S.frozenT;
  if (S.mode === "replay" && playBuf) {
    const t = clipT0 + playOffset + (liveNow() - playStartClock);
    return Math.min(clipT0 + playBuf.duration, t);
  }
  return liveNow();
}

// --- the single display ------------------------------------------------------

function frame() {
  requestAnimationFrame(frame);
  if (!ctx) return;

  const nowMs = performance.now();
  frameCount++;
  if (lastFrameAt) frameMs = frameMs * 0.9 + (nowMs - lastFrameAt) * 0.1;
  lastFrameAt = nowMs;

  if (S.mode === "live") sampleMic();

  const t1 = clockNow();
  const t0 = t1 - S.windowSec;

  // Nothing changed (frozen, or idle between pushes): do not re-project.
  const key = `${t0.toFixed(4)}|${t1.toFixed(4)}|${S.gateDb}|${S.gamma}|${S.colormap}` +
              `|${outW}|${plotW}x${plotH}|${field.count}` +
              `|${S.band.fMinHz}-${S.band.fMaxHz}|${S.peakHold}`;
  if (key === lastKey) { updateStats(nowMs); return; }
  lastKey = key;
  projections++;

  const proj = field.project({ t0, t1, outW, outH: ROWS, lowDb: -300, highDb: 0, interpTime: true });
  autoLevels(proj, nowMs);
  const norm = normalizeDb(proj.db, {
    lowDb: S.lowDb, highDb: S.highDb, gateDb: S.gateDb,
  });
  const rgba = buildRgba(norm, outW, ROWS, {
    colormap: S.colormap, gamma: S.gamma, gate: 0,
  });

  offCtx.putImageData(new ImageData(rgba, outW, ROWS), 0, 0);

  g.fillStyle = "#000";
  g.fillRect(0, 0, plotW, plotH);
  g.drawImage(off, 0, 0, outW, ROWS, 0, 0, plotW, plotH);
  if (S.peakHold) drawPeaks(proj);

  drawAxis();
  updateStats(nowMs);
}

// Pick the dB window from the room. A quiet room peaks around -85 dB and a
// loud one around -25; a fixed -100..0 window leaves the quiet one black. The
// 20th percentile is the noise floor; the floor is smoothed so the image does
// not pump, and the range is a fixed 55 dB above it.
let noiseDb = null, levelAt = 0;
function autoLevels(proj, nowMs) {
  if (!S.autoLevel) return;
  if (nowMs - levelAt < 400) return;
  levelAt = nowMs;
  const db = proj.db;
  if (!db.length) return;
  const step = Math.max(1, Math.floor(db.length / 4000));
  const vals = [];
  for (let i = 0; i < db.length; i += step) {
    const v = db[i];
    if (v > -290) vals.push(v);
  }
  if (vals.length < 64) return;
  vals.sort((a, b) => a - b);
  const p20 = vals[Math.floor(vals.length * 0.2)];
  noiseDb = noiseDb == null ? p20 : noiseDb * 0.85 + p20 * 0.15;
  S.lowDb = Math.min(-25, noiseDb + 4);
  S.highDb = Math.min(0, S.lowDb + 55);
}

function updateStats(nowMs) {
  if (nowMs - statsAt < 500) return;
  statsAt = nowMs;
  const fps = frameMs > 0 ? 1000 / frameMs : 0;
  const span = field.count > 1 ? field.newestTime - field.oldestTime : 0;
  const colRate = span > 0 ? (field.count - 1) / span : 0;
  lastStats = {
    fps, frameMs, colRate, projections, columns: field.count,
    sampleRate: ctx ? ctx.sampleRate : 0, mode: S.mode,
  };
  const el = $("stats");
  if (el) {
    el.textContent =
      `${fps.toFixed(0)} fps · ${frameMs.toFixed(1)} ms/frame\n` +
      `${field.count} cols · ${colRate.toFixed(0)} col/s · ${projections} projections` +
      `\n${lastStats.sampleRate} Hz · ${S.mode}`;
  }
}

function sampleMic() {
  if (!analyser) return;
  const now = liveNow();
  const period = 1 / COL_HZ;
  if (now - lastPushT < period) return;

  // A stall (tab hidden, device suspended) must leave a visible break, not a
  // smeared hold of the last column.
  if (field.count && now - lastPushT > period * 4) {
    field.push(new Float32Array(ROWS).fill(DB_FLOOR), lastPushT + period);
  }
  lastPushT = now;

  analyser.getFloatFrequencyData(binDb);
  const col = binsToColumn(binDb, {
    sr: ctx.sampleRate, rows: ROWS,
    fMinHz: S.band.fMinHz, fMaxHz: S.band.fMaxHz, freqScale: S.band.freqScale,
  });
  // The analyser's window ENDS at `now`, so its centre — where the energy
  // actually is — sits half an FFT window earlier. Timestamp the centre so the
  // display lines up with what was heard.
  field.push(col, now - S.fftSize / (2 * ctx.sampleRate));
}

function drawPeaks(proj) {
  // Window max-hold, drawn as a narrow strip on the LEFT edge — the columns
  // there are about to scroll off, so the readout costs no live detail.
  // (A full-width bar per row would wash the whole image, which it did.)
  const { db, width, height } = proj;
  const lut = getLut(S.colormap);
  const cssW = Math.max(1, canvas.getBoundingClientRect().width);
  const stripW = Math.max(4, Math.round((13 * plotW) / cssW));
  const rowH = plotH / height;
  const low = -100, hi = 0;
  for (let y = 0; y < height; y++) {
    let best = -300;
    const base = y * width;
    for (let x = 0; x < width; x++) {
      const v = db[base + x];
      if (v > best) best = v;
    }
    g.fillStyle = "#000";
    g.fillRect(0, Math.floor(y * rowH), stripW, Math.ceil(rowH) + 1);
    if (best < low) continue;
    const v = Math.min(1, Math.max(0, (best - low) / (hi - low)));
    const i = Math.round(v * 255) * 3;
    g.fillStyle = `rgb(${lut[i]},${lut[i + 1]},${lut[i + 2]})`;
    g.fillRect(0, Math.floor(y * rowH), stripW, Math.max(1, Math.ceil(rowH)));
  }
}

function drawAxis() {
  const freqs = field.rowFreqs;
  const rect = canvas.getBoundingClientRect();
  const dpr = plotW / Math.max(1, rect.width);
  g.font = `${Math.round(11 * dpr)}px ui-monospace, monospace`;
  g.textBaseline = "middle";
  const span = S.band.fMaxHz - S.band.fMinHz;
  const ticks = span > 14000
    ? [2000, 4000, 6000, 8000, 10000, 12000, 14000, 16000, 18000]
    : span > 6000
      ? [1000, 2000, 4000, 6000, 8000, 10000, 12000]
      : [200, 500, 1000, 2000, 3000, 5000, 8000];
  for (const hz of ticks) {
    if (hz < S.band.fMinHz || hz > S.band.fMaxHz) continue;
    let row = -1;
    for (let y = 0; y < ROWS; y++) {
      if (freqs[y] <= hz) { row = y; break; }
    }
    if (row < 0) continue;
    const y = (row / ROWS) * plotH;
    g.fillStyle = "rgba(255,255,255,.08)";
    g.fillRect(0, Math.round(y), plotW, Math.max(1, Math.round(dpr * 0.5)));
    const label = hz >= 1000 ? `${hz / 1000}k` : `${hz}`;
    const x = Math.round(5 * dpr);
    const ty = Math.max(9 * dpr, Math.min(plotH - 9 * dpr, y));
    g.fillStyle = "rgba(0,0,0,.55)";
    g.fillText(label, x + 1, ty + 1);
    g.fillStyle = "rgba(230,237,246,.72)";
    g.fillText(label, x, ty);
  }
}

// --- transport ---------------------------------------------------------------

async function play() {
  if (!ctx) return;
  if (S.mode === "replay" && playSrc) { stopPlay(); toLive(); return; }

  // Play what you are looking at: a frozen view starts at its left edge, so
  // the sound matches the pixels instead of jumping back to the take's start.
  const want = S.mode === "frozen" ? S.frozenT - S.windowSec : null;

  const buf = await loadRecording();
  if (!buf) { status("nothing recorded yet"); return; }
  playBuf = buf;
  stopPlay();
  playSrc = ctx.createBufferSource();
  playSrc.buffer = buf;
  playSrc.connect(ctx.destination);

  playOffset = want == null
    ? 0
    : Math.max(0, Math.min(buf.duration - 0.05, want - clipT0));
  playStartClock = liveNow();
  S.mode = "replay";
  $("btn-freeze").textContent = "⟲ Live";
  $("frozen").classList.remove("on");
  $("dot").className = "dot play";
  $("btn-play").innerHTML = "■ Stop <span class=\"k\">replay</span>";
  status(`replay from ${(clipT0 + playOffset).toFixed(2)}s`);
  playSrc.onended = () => { if (S.mode === "replay") toLive(); };
  playSrc.start(0, playOffset);
}

function stopPlay() {
  if (playSrc) {
    // Detach first: stop() fires onended, whose handler returns to live and
    // would undo the freeze that asked us to stop.
    playSrc.onended = null;
    try { playSrc.stop(); } catch (_) {}
    playSrc.disconnect();
    playSrc = null;
  }
}

function toLive() {
  stopPlay();
  S.mode = "live";
  $("dot").className = ctx ? "dot live" : "dot";
  $("btn-play").innerHTML = '▶ Play <span class="k">last</span>';
  $("btn-freeze").textContent = "⟲ Live";
  $("frozen").classList.remove("on");
  if (ctx) status("listening");
}

function freezeAt(t) {
  stopPlay();
  S.mode = "frozen";
  S.frozenT = t;
  $("dot").className = "dot";
  $("btn-freeze").textContent = "⟲ Live";
  $("frozen").classList.add("on");
  $("btn-play").innerHTML = '▶ Play <span class="k">here</span>';
  status(`frozen @ ${t.toFixed(2)}s`);
}

// --- gestures: tap = freeze/resume, drag = pan, pinch = time zoom ------------

let gesture = null;

canvas.addEventListener("pointerdown", (e) => {
  if (!ctx) return;
  gesture = {
    id: e.pointerId, x0: e.clientX, moved: false,
    t0: clockNow() - S.windowSec,
  };
  try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
});

canvas.addEventListener("pointermove", (e) => {
  if (!gesture || e.pointerId !== gesture.id) return;
  const r = canvas.getBoundingClientRect();
  const dx = e.clientX - gesture.x0;
  if (Math.abs(dx) > 6) gesture.moved = true;
  if (gesture.moved && S.mode === "frozen") {
    // drag right = look further back in time
    const span = S.windowSec;
    const shift = (dx / r.width) * span;
    S.frozenT = gesture.t0 + span - shift;
    gesture.moved = true;
  }
});

const endGesture = (e) => {
  if (!gesture || e.pointerId !== gesture.id) return;
  const wasMoved = gesture.moved;
  const x0 = gesture.x0;
  gesture = null;
  if (wasMoved) return;
  const r = canvas.getBoundingClientRect();
  if (S.mode === "frozen") { toLive(); return; }
  const t0 = clockNow() - S.windowSec;
  const t = t0 + ((x0 - r.left) / r.width) * S.windowSec;
  freezeAt(Math.min(clockNow(), Math.max(t0, t)));
};
canvas.addEventListener("pointerup", endGesture);
canvas.addEventListener("pointercancel", endGesture);

let pinch = null;
canvas.addEventListener("touchstart", (e) => {
  if (e.touches.length === 2) {
    pinch = { d: Math.hypot(
      e.touches[0].clientX - e.touches[1].clientX,
      e.touches[0].clientY - e.touches[1].clientY), span: S.windowSec };
    gesture = null;
  }
}, { passive: true });

canvas.addEventListener("touchmove", (e) => {
  if (!pinch || e.touches.length !== 2) return;
  e.preventDefault();
  const d = Math.hypot(
    e.touches[0].clientX - e.touches[1].clientX,
    e.touches[0].clientY - e.touches[1].clientY);
  const scale = pinch.d / Math.max(1, d);
  S.windowSec = Math.max(1, Math.min(30, pinch.span * scale));
  $("window").value = S.windowSec;
  $("window-o").textContent = `${S.windowSec.toFixed(1)}s`;
}, { passive: false });

canvas.addEventListener("touchend", () => { if (pinch) pinch = null; }, { passive: true });

// Desktop convenience: wheel zooms time, space toggles mic.
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  const f = e.deltaY > 0 ? 1.12 : 1 / 1.12;
  S.windowSec = Math.max(1, Math.min(30, S.windowSec * f));
  $("window").value = S.windowSec;
  $("window-o").textContent = `${S.windowSec.toFixed(1)}s`;
}, { passive: false });

// --- wiring ------------------------------------------------------------------

$("start").onclick = () => startMic();
$("btn-mic").onclick = () => {
  if (!ctx) return startMic();
  if (stream || demo) return stopMic();
  return resumeMic();
};
$("btn-freeze").onclick = () => (S.mode === "frozen" ? toLive() : freezeAt(clockNow()));
$("btn-play").onclick = () => play();
$("more").onclick = () => $("sheet").classList.add("on");
$("sheet-close").onclick = () => $("sheet").classList.remove("on");

$("window").oninput = (e) => {
  S.windowSec = Number(e.target.value);
  $("window-o").textContent = `${S.windowSec.toFixed(1)}s`;
};
$("gate").oninput = (e) => {
  S.gateDb = Number(e.target.value);
  $("gate-o").textContent = `${S.gateDb}`;
};
$("gamma").oninput = (e) => {
  S.gamma = Number(e.target.value);
  $("gamma-o").textContent = S.gamma.toFixed(2);
};
$("band").onchange = (e) => {
  const [lo, hi] = e.target.value.split(",").map(Number);
  S.band = { fMinHz: lo, fMaxHz: hi, freqScale: "linear" };
  field.setBand(S.band);
  // Columns store dB per ROW, so changing the axis invalidates their frequency
  // mapping. Starting the history over is the honest option.
  field.clear();
  lastKey = null;
};
$("fft").onchange = (e) => {
  S.fftSize = Number(e.target.value);
  binDb = new Float32Array(S.fftSize / 2 + 1);
  if (analyser) analyser.fftSize = S.fftSize;
};
$("colormap").onchange = (e) => { S.colormap = e.target.value; };
$("peaks").onchange = (e) => { S.peakHold = e.target.value === "1"; };

for (const name of PALETTE_NAMES) {
  const o = document.createElement("option");
  o.value = name; o.textContent = name;
  if (name === S.colormap) o.selected = true;
  $("colormap").appendChild(o);
}

document.addEventListener("keydown", (e) => {
  if (e.key === " ") { e.preventDefault(); if (!ctx) startMic(); else $("btn-play").click(); }
  if (e.key === "f") $("btn-freeze").click();
});

// Android will not start an AudioContext until a real gesture; every tap is a
// chance to nudge it, so a suspended context heals itself.
document.addEventListener("pointerdown", nudgeContext, { passive: true });

// --- boot --------------------------------------------------------------------

resize();
mountSuiteNav($("suite-nav-mount"), { activeSurface: "live", showSurfaceTabs: true, collapseMd: true });
$("window-o").textContent = `${S.windowSec.toFixed(1)}s`;
$("gate-o").textContent = `${S.gateDb}`;
$("gamma-o").textContent = S.gamma.toFixed(2);
requestAnimationFrame(frame);

// ?demo=1 drives a sweep so the display can be verified with no mic and no
// permission prompt (used to check the adb-reverse rig before granting mic).
const params = new URLSearchParams(location.search);
if (params.get("demo") === "1") startMic({ useDemo: true });

// Test hook: lets a headless check assert that the frozen frame and the live
// frame are the same pixels, because they are the same projection.
window.__live = {
  S,
  field,
  get frames() { return frameCount; },
  projectAt(t0, t1) {
    return field.project({
      t0, t1, outW, outH: ROWS, lowDb: -100, highDb: 0, gateDb: S.gateDb,
    });
  },
  setMode(mode, t) {
    S.mode = mode;
    if (t != null) S.frozenT = t;
    return true;
  },
  freezeAt,
  toLive,
  play,
  get mode() { return S.mode; },
  get status() { return $("status").textContent; },
  get frozenBadge() { return $("frozen").classList.contains("on"); },
  get recording() { return !!(recorder && recorder.state === "recording"); },
  get recordedSeconds() { return recorder && ctx ? ctx.currentTime - recT0 : 0; },
  get replaying() { return !!playSrc; },
  get hasRecording() { return !!(lastTake || (recorded && recorded.length)); },
  get replayFrom() { return playSrc ? clipT0 + playOffset : null; },
  get clipStart() { return clipT0; },
  get frozenAt() { return S.mode === "frozen" ? S.frozenT : null; },
  get sampleRate() { return ctx ? ctx.sampleRate : 0; },
  get projections() { return projections; },
  get stats() { return lastStats; },
  get streaming() { return !!(stream || demo); },
};
