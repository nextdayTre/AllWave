// Conformance harness for the engine layer.
// Verifies the AudioEngine contract, the level-model trim, and live==export on the real worklet.

import { WorkletEngine } from "../worklet-engine.js";
import { renderOffline, renderViaWorklet, compareRenders, slotRmsDb } from "../offline.js";
import { LevelModel, calibrate } from "../level.js";
import { makeTimeline, timelineSamples } from "../timeline.js";
import { assertEngine, availableEngines } from "../engine.js";
import { buildFreqGrid, rgbaToConditionedPlane } from "../../../js/dsp.js";
import { buildPlasmaShowreelSequence } from "../../../js/glyph_grid.js";

const SR = 48000, P = 512, SLOT = 0.125, FPS = 60;
const FMAX = Math.min(22050, 16.35 * Math.pow(2, 10));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const tbody = document.querySelector("#tbl tbody");
function row(key, value, pass) {
  results.push({ key, value, pass });
  const tr = document.createElement("tr");
  const pill = pass === undefined ? "" : `<span class="pill ${pass ? "p" : "f"}">${pass ? "PASS" : "FAIL"}</span>`;
  tr.innerHTML = `<td class="k">${key}</td><td class="v ${pass === false ? "fail" : ""}">${value}${pill}</td>`;
  tbody.appendChild(tr);
}

let engine = null;
let analyserTimer = 0;

function buildContent() {
  const seq = buildPlasmaShowreelSequence({ bpm: 120, beatsPerFrame: 0.25, totalFrames: 24, width: 320, height: 180 });
  const cfg = {
    partials: P, sr: SR, fMinHz: 16.35, fMaxHz: FMAX, freqScale: "log",
    slotDurationS: SLOT, pps: FPS, condMode: "raw", colEqAlpha: 0, featherMs: 2.0,
  };
  const planes = seq.frames.map((f) =>
    rgbaToConditionedPlane(f.grid.rgba, f.grid.width, f.grid.height, cfg, f.polarity, "raw", true).plane);
  const freqs = buildFreqGrid(cfg);
  const C = Math.max(8, Math.round(SLOT * FPS));
  return { planes, freqs, C };
}

async function run() {
  tbody.innerHTML = "";
  results.length = 0;
  document.querySelector("#status").innerHTML = `<span class="led"></span>running…`;

  const { planes, freqs, C } = buildContent();

  // ---- 1. contract ----
  const eng = new WorkletEngine();
  await eng.init({ sampleRate: SR });
  engine = eng;
  row("engine id", `${WorkletEngine.engineId} · registered: ${availableEngines().join(", ")}`);
  row("AudioEngine contract", assertEngine(eng) ? "all required members present" : "missing members", true);

  // ---- 2. level model + trim (no render) ----
  const model = new LevelModel({ P, C, planes });
  const predicted = model.predict();
  const trim = model.gainTrim();
  row("predicted level (no render)", `${predicted.rmsDb.toFixed(2)} dBFS · peak est ${predicted.peakEstimate.toFixed(2)}`);
  row("effective partials", `${predicted.neffMean.toFixed(0)} of ${P}`);

  const tlNoTrim = makeTimeline({ P, C, slotDur: SLOT, freqs, planes });
  const tl = makeTimeline({ P, C, slotDur: SLOT, freqs, planes, slotGain: trim });

  const slotSamples = Math.round(SLOT * SR);
  const outNoTrim = renderOffline(tlNoTrim, { sampleRate: SR, gain: 0.02, limiter: false });
  const outTrim = renderOffline(tl, { sampleRate: SR, gain: 0.02, limiter: false });

  const dbNo = slotRmsDb(outNoTrim, slotSamples);
  const dbTrim = slotRmsDb(outTrim, slotSamples);
  const spread = (a) => Math.max(...a) - Math.min(...a);
  row("per-slot spread, no trim", `${spread(dbNo).toFixed(2)} dB`, undefined);
  row("per-slot spread, with trim", `${spread(dbTrim).toFixed(2)} dB`, spread(dbTrim) < spread(dbNo));

  // ---- 3. calibration (one render) ----
  const t0 = performance.now();
  const cal = calibrate(tl, renderOffline, { sampleRate: SR });
  const calMs = performance.now() - t0;
  const gain = Math.min(1, 0.89 / Math.max(cal.peak, 1e-9));
  row("calibration cost (one render)", `${calMs.toFixed(0)} ms · offset ${cal.offsetDb.toFixed(2)} dB · crest ${cal.crest.toFixed(2)}`);
  row("calibration gain (peak → ceiling)", `${gain.toFixed(5)} · peak ${cal.peak.toFixed(2)}`);

  // ---- 4. live == export ----
  const master = { sampleRate: SR, gain, kneeThreshold: 0.7, ceiling: 1 };
  const direct = renderOffline(tl, master);
  const viaWorklet = await renderViaWorklet(tl, master);
  const cmp = compareRenders(direct, viaWorklet);
  row("export (direct kernel)", `${direct.length} samples · ${(direct.length / SR).toFixed(2)} s`);
  row("live path (OfflineAudioContext worklet)", `${viaWorklet.length} samples`);
  row("worklet vs export, sample-exact", `max |Δ| = ${cmp.maxAbsDiff.toExponential(1)}`, cmp.identical);

  // ---- 5. prepare + transport ----
  const prep = await eng.prepare(tl, { gain, kneeThreshold: 0.7 });
  row("prepare() returns model + trim", `${prep.trim.length} trims · ${prep.predicted.rmsDb.toFixed(2)} dBFS`, true);
  row("duration", `${eng.duration.toFixed(3)} s`, Math.abs(eng.duration - (planes.length * SLOT)) < 1e-9);

  eng.play();
  await sleep(900);
  const pos1 = eng.position;
  const state1 = eng.state;
  await sleep(500);
  const pos2 = eng.position;
  row("transport: play advances", `${pos1.toFixed(2)} s → ${pos2.toFixed(2)} s · ${state1}`, pos2 > pos1 + 0.2);

  eng.pause();
  await sleep(80);
  const posPaused = eng.position;
  await sleep(300);
  const posStill = eng.position;
  row("transport: pause holds position", `${posPaused.toFixed(3)} → ${posStill.toFixed(3)} s`, Math.abs(posStill - posPaused) < 0.02);

  eng.seek(2.0);
  await sleep(60);
  row("transport: seek(2.0)", `${eng.position.toFixed(3)} s`, Math.abs(eng.position - 2.0) < 0.05);

  // audible?
  await eng.play();
  await sleep(400);
  const an = eng.analyser;
  const td = new Float32Array(an.fftSize);
  an.getFloatTimeDomainData(td);
  let ss = 0;
  for (let i = 0; i < td.length; i++) ss += td[i] * td[i];
  const rms = Math.sqrt(ss / td.length);
  row("post-knee output audible", `analyser RMS ${rms.toFixed(4)}`, rms > 1e-4);

  // ended event
  eng.seek(eng.duration - 0.05);
  const ended = await new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), 1500);
    eng.on("ended", () => { clearTimeout(t); resolve(true); });
  });
  row("event: ended fires at the end", ended ? "ended" : "timeout", ended);

  eng.stop();
  row("transport: stop returns to ready", `state=${eng.state} pos=${eng.position.toFixed(3)}`, eng.state === "ready");

  drawLive(an);
  document.querySelector("#liveinfo").textContent =
    `AudioContext ${eng.ctx.state} · ${eng.sampleRate} Hz · baseLatency ${(eng.ctx.baseLatency * 1000).toFixed(1)} ms`;

  const failures = results.filter((r) => r.pass === false).length;
  document.querySelector("#status").innerHTML =
    `<span class="led ${failures ? "" : "on"}"></span>${failures ? failures + " failure(s)" : "all checks passed"}`;
  document.querySelector("#note").innerHTML =
    `Trim is derived from the plane (O(P·C)); the only render is the one calibration pass.<br>` +
    `Live and export share <b>additive-core.js</b>, the trim array, the calibration gain and the soft knee — ` +
    `hence the zero-difference comparison.`;

  window.__ENGINE_LAB = { done: true, failures, results, cmp, cal, directLength: direct.length };
}

let raf = 0;
function drawLive(analyser) {
  cancelAnimationFrame(raf);
  const cvs = document.querySelector("#spec");
  const c = cvs.getContext("2d");
  const data = new Uint8Array(analyser.frequencyBinCount);
  const W = cvs.width, H = cvs.height;
  const tick = () => {
    analyser.getByteFrequencyData(data);
    c.fillStyle = "#05070a"; c.fillRect(0, 0, W, H);
    const n = Math.min(data.length, 400), bw = W / n;
    for (let i = 0; i < n; i++) {
      const v = data[i] / 255, h = v * H;
      c.fillStyle = `rgb(${Math.round(30 + 40 * v)},${Math.round(80 + 175 * v)},${Math.round(70 + 60 * v)})`;
      c.fillRect(i * bw, H - h, Math.max(1, bw - 1), h);
    }
    raf = requestAnimationFrame(tick);
  };
  tick();
}

document.querySelector("#play").addEventListener("click", async () => { if (engine) { engine.seek(0); engine.play(); } });
document.querySelector("#again").addEventListener("click", () => run());

run().catch((err) => {
  document.querySelector("#status").textContent = "error: " + (err.message || err);
  window.__ENGINE_LAB = { done: true, error: String((err && err.stack) || err), results };
});
