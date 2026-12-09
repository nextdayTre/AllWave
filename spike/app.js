// Spike harness: proves that the AudioWorklet engine and the offline renderer are the
// same code path, and measures whether that path is fast enough for real time.

import { AdditiveCore } from "./core.js";
import { buildFreqGrid, renderSlotAudio, rgbaToConditionedPlane } from "../js/dsp.js";
import { buildPlasmaShowreelSequence } from "../js/glyph_grid.js";

const SR = 48000, P = 512, SLOT = 0.125, FPS = 60, BASE = 16.35, OCT = 10;
const FMAX = Math.min(22050, BASE * Math.pow(2, OCT));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const tbody = document.querySelector("#tbl tbody");

function row(key, value, pass) {
  results.push({ key, value, pass });
  const tr = document.createElement("tr");
  const pill = pass === undefined ? "" :
    `<span class="pill ${pass ? "p" : "f"}">${pass ? "PASS" : "FAIL"}</span>`;
  tr.innerHTML = `<td class="k">${key}</td><td class="v ${pass === false ? "fail" : ""}">${value}${pill}</td>`;
  tbody.appendChild(tr);
}

// ---------- minimal radix-2 FFT for the spectral comparison ----------
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let ur = 1, ui = 0;
      for (let j = 0; j < len / 2; j++) {
        const a = i + j, b = a + len / 2;
        const tr = re[b] * ur - im[b] * ui, ti = re[b] * ui + im[b] * ur;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nu = ur * wr - ui * wi; ui = ur * wi + ui * wr; ur = nu;
      }
    }
  }
}
function stftLogMag(sig, N = 1024, hop = 512) {
  const frames = Math.max(1, Math.floor((sig.length - N) / hop));
  const bins = N >> 1;
  const out = new Float32Array(frames * bins);
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < N; i++) { re[i] = sig[f * hop + i] * win[i]; im[i] = 0; }
    fft(re, im);
    for (let b = 0; b < bins; b++) out[f * bins + b] = Math.log10(Math.hypot(re[b], im[b]) + 1e-9);
  }
  return out;
}
function pearson(a, b) {
  const n = Math.min(a.length, b.length);
  let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, c = 0;
  for (let i = 0; i < n; i += 5) {
    if (a[i] < -7 && b[i] < -7) continue; // ignore silence
    sa += a[i]; sb += b[i]; saa += a[i] * a[i]; sbb += b[i] * b[i]; sab += a[i] * b[i]; c++;
  }
  return (c * sab - sa * sb) / Math.sqrt((c * saa - sa * sa) * (c * sbb - sb * sb));
}

// ---------- 1. content ----------
function buildContent() {
  const seq = buildPlasmaShowreelSequence({ bpm: 120, beatsPerFrame: 0.25, totalFrames: 24, width: 320, height: 180 });
  const condCfg = {
    partials: P, sr: SR, fMinHz: BASE, fMaxHz: FMAX, freqScale: "log",
    slotDurationS: SLOT, pps: FPS, condMode: "raw", colEqAlpha: 0, featherMs: 2.0,
  };
  const planes = seq.frames.map((f) =>
    rgbaToConditionedPlane(f.grid.rgba, f.grid.width, f.grid.height, condCfg, f.polarity, "raw", true).plane);
  const freqs = buildFreqGrid(condCfg);
  const C = Math.max(8, Math.round(SLOT * FPS));
  return { planes, freqs, C, frames: seq.frames.length };
}

let CFG = null, PLANES = null, TOTAL = 0;

async function run() {
  tbody.innerHTML = "";
  results.length = 0;
  document.querySelector("#status").innerHTML = `<span class="led"></span>running…`;

  const { planes, freqs, C } = buildContent();
  CFG = {
    P, C, sr: SR, slotDur: SLOT, freqs: Array.from(freqs),
    gain: 1, fadeMs: 4,
  };
  PLANES = planes;
  TOTAL = planes.length * Math.round(SLOT * SR);

  row("content", `${planes.length} frames · ${(TOTAL / SR).toFixed(2)} s · ${P}×${C} plane · 48 kHz`);
  row("engine", "AdditiveCore v1 (integer-phase, table sine)");
  row("dependencies", "0 external · no native process · no WebSocket");

  // ---------- 2. calibrate gain once from the content (live and export share it) ----------
  const calCore = new AdditiveCore({ ...CFG, gain: 1 });
  calCore.setPlanes(PLANES);
  const cal = new Float32Array(TOTAL);
  calCore.render(cal, 0, TOTAL);
  let peak = 0;
  for (let i = 0; i < cal.length; i++) { const a = Math.abs(cal[i]); if (a > peak) peak = a; }
  const GAIN = peak > 1e-9 ? 0.89 / peak : 1;
  CFG.gain = GAIN;
  row("peak / calibration gain", `${peak.toFixed(3)} → ${GAIN.toFixed(4)}`, true);

  // ---------- 3. reference render (single call) ----------
  const refCore = new AdditiveCore(CFG);
  refCore.setPlanes(PLANES);
  const ref = new Float32Array(TOTAL);
  refCore.render(ref, 0, TOTAL);

  // ---------- 4. block-size independence ----------
  for (const blockSize of [128, 4096]) {
    const buf = new Float32Array(TOTAL);
    const c = new AdditiveCore(CFG);
    c.setPlanes(PLANES);
    for (let o = 0; o < TOTAL; o += blockSize) {
      const len = Math.min(blockSize, TOTAL - o);
      c.render(buf.subarray(o, o + len), o, len);
    }
    let max = 0;
    for (let i = 0; i < TOTAL; i++) max = Math.max(max, Math.abs(buf[i] - ref[i]));
    row(`block-size independence (${blockSize}-sample blocks)`, `max |Δ| = ${max.toExponential(1)}`, max < 1e-6);
  }

  // ---------- 5. the real test: AudioWorklet inside OfflineAudioContext ----------
  const octx = new OfflineAudioContext(1, TOTAL, SR);
  await octx.audioWorklet.addModule("./worklet.js");
  const onode = new AudioWorkletNode(octx, "additive-core", {
    numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1],
    processorOptions: { cfg: CFG, planes: PLANES, play: true },
  });
  onode.connect(octx.destination);
  const rendered = await octx.startRendering();
  const wout = rendered.getChannelData(0);

  let maxDiff = 0, sumDiff = 0, sumRef = 0;
  for (let i = 0; i < TOTAL; i++) {
    const d = wout[i] - ref[i];
    maxDiff = Math.max(maxDiff, Math.abs(d));
    sumDiff += d * d; sumRef += ref[i] * ref[i];
  }
  const rmsErr = 10 * Math.log10((sumDiff / TOTAL) / (sumRef / TOTAL) + 1e-30);
  row("worklet vs offline renderer (sample-exact)", `max |Δ| = ${maxDiff.toExponential(1)}`, maxDiff < 1e-6);
  row("worklet vs offline renderer (RMS error)", `${rmsErr.toFixed(1)} dBFS`, rmsErr < -100);

  // ---------- 6. does it still sound like the current engine? ----------
  const legacyCfg = { sr: SR, slotDurationS: SLOT, slotGapMs: 4.0, phaseMode: "schroeder" };
  const legacy = new Float32Array(TOTAL);
  let o = 0;
  for (const pl of PLANES) {
    const seg = renderSlotAudio(pl, P, C, freqs, legacyCfg);
    legacy.set(seg.subarray(0, Math.min(seg.length, TOTAL - o)), o);
    o += seg.length;
  }
  const corr = pearson(stftLogMag(ref), stftLogMag(legacy));
  row("spectral match vs legacy dsp.js engine", `r = ${corr.toFixed(4)}`, corr > 0.9);

  // ---------- 7. real-time headroom ----------
  const rtCore = new AdditiveCore(CFG);
  rtCore.setPlanes(PLANES);
  const scratch = new Float32Array(TOTAL);
  const reps = 3;
  const t0 = performance.now();
  for (let i = 0; i < reps; i++) { scratch.fill(0); rtCore.render(scratch, 0, TOTAL); }
  const blockMs = (performance.now() - t0) / reps;
  const audioSec = TOTAL / SR;
  const xReal = audioSec / (blockMs / 1000);
  row("render cost (512 partials, main thread)", `${blockMs.toFixed(0)} ms per ${audioSec.toFixed(2)} s → ${xReal.toFixed(1)}× real-time`);
  row("CPU for one real-time stream", `${(100 / xReal).toFixed(1)} % of one core`, xReal > 3);

  // ---------- 8. live AudioContext ----------
  let liveOk = false, liveInfo = "AudioContext unavailable";
  try {
    const ctx = new AudioContext({ sampleRate: SR, latencyHint: "interactive" });
    await ctx.audioWorklet.addModule("./worklet.js");
    const node = new AudioWorkletNode(ctx, "additive-core", {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1],
      processorOptions: { cfg: CFG, planes: PLANES, play: true },
    });
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    node.connect(analyser);
    analyser.connect(ctx.destination);
    if (ctx.state !== "running") await ctx.resume();

    const t1 = ctx.currentTime;
    await sleep(1500);
    const t2 = ctx.currentTime;

    const td = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(td);
    let ss = 0;
    for (let i = 0; i < td.length; i++) ss += td[i] * td[i];
    const rms = Math.sqrt(ss / td.length);

    const advanced = t2 - t1 > 1.2;
    liveOk = advanced && rms > 1e-4;
    row("live AudioContext advances", `${(t2 - t1).toFixed(3)} s of audio in 1.5 s wall`, advanced);
    row("live output is audible (analyser RMS)", `${rms.toFixed(4)}`, rms > 1e-4);
    row("reported latency", `base ${(ctx.baseLatency * 1000).toFixed(1)} ms · output ${((ctx.outputLatency || 0) * 1000).toFixed(1)} ms`);

    liveInfo = `AudioContext: ${ctx.state} · ${ctx.sampleRate} Hz · baseLatency ${(ctx.baseLatency * 1000).toFixed(1)} ms`;
    document.querySelector("#liveinfo").textContent = liveInfo;
    drawLoop(analyser);
  } catch (err) {
    row("live AudioContext", String(err.message || err), false);
  }

  const failures = results.filter((r) => r.pass === false).length;
  document.querySelector("#status").innerHTML =
    `<span class="led ${failures ? "" : "on"}"></span>${failures ? failures + " failure(s)" : "all checks passed"}`;
  document.querySelector("#note").innerHTML =
    `Same kernel in both paths: <b>core.js</b> is imported by the AudioWorklet (<b>worklet.js</b>) and by the page. ` +
    `Live output and exported WAV therefore cannot drift apart.<br>` +
    `Content: 24-frame plasma showreel, 512 partials, 8 columns/frame, 3.00 s @ 48 kHz.`;

  window.__SPIKE = { done: true, failures, results, liveOk, xReal, maxDiff, corr };
}

// ---------- visual ----------
let rafId = 0;
function drawLoop(analyser) {
  cancelAnimationFrame(rafId);
  const cvs = document.querySelector("#spec");
  const ctx2 = cvs.getContext("2d");
  const data = new Uint8Array(analyser.frequencyBinCount);
  const W = cvs.width, H = cvs.height;
  const tick = () => {
    analyser.getByteFrequencyData(data);
    ctx2.fillStyle = "#05070a";
    ctx2.fillRect(0, 0, W, H);
    const n = Math.min(data.length, 420);
    const bw = W / n;
    for (let i = 0; i < n; i++) {
      const v = data[i] / 255;
      const h = v * H;
      const g = Math.round(80 + 175 * v);
      ctx2.fillStyle = `rgb(${Math.round(30 + 40 * v)},${g},${Math.round(70 + 60 * v)})`;
      ctx2.fillRect(i * bw, H - h, Math.max(1, bw - 1), h);
    }
    ctx2.fillStyle = "rgba(255,255,255,.10)";
    ctx2.fillRect(0, 0, W, 1);
    rafId = requestAnimationFrame(tick);
  };
  tick();
}

document.querySelector("#play").addEventListener("click", () => run());
document.querySelector("#again").addEventListener("click", () => run());

run().catch((err) => {
  document.querySelector("#status").textContent = "error: " + (err.message || err);
  window.__SPIKE = { done: true, error: String(err && err.stack || err) };
});
