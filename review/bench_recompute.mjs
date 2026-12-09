// Measures recomputeTimelinePlanes-equivalent work for a long flipbook sequence,
// and checks whether the per-pixel `luma` closure in rgbaToConditionedPlane costs anything.
import { rgbaToConditionedPlane, computeEventCameraSequence, computeSeamDelta, buildFreqGrid } from "../js/dsp.js";

function makeImage(w, h, seed) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  let s = seed >>> 0;
  for (let i = 0; i < w * h; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const v = (s >>> 24) & 0xff;
    rgba[i * 4] = v; rgba[i * 4 + 1] = (v * 3) & 0xff; rgba[i * 4 + 2] = (s >>> 16) & 0xff; rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

// Same config the app derives for an 8 fps / 512-osc / 60fps-stream flipbook.
const cfg = {
  partials: 512, sr: 48000, fMinHz: 16.35, fMaxHz: 16742, freqScale: "log",
  slotDurationS: 0.125, pps: 60, condMode: "raw", colEqAlpha: 0, featherMs: 2.0,
};
const hiCfg = { ...cfg, partials: 135, pps: 240 / 0.125, featherMs: 0 };

const N = 100;
const imgs = Array.from({ length: N }, (_, i) => makeImage(320, 180, i + 1));

function time(fn, label) {
  const t0 = performance.now();
  const out = fn();
  const ms = performance.now() - t0;
  console.log(`${label.padEnd(46)} ${ms.toFixed(1)} ms`);
  return { out, ms };
}

console.log(`\n${N}-frame flipbook @ 320x180, 512 partials, C=8 (8 fps / 60 fps stream)\n`);

const planes = time(() => imgs.map((rgba, i) => rgbaToConditionedPlane(rgba, 320, 180, cfg, i % 2 ? "neg" : "pos", "raw", true).plane), "1. audio-grid planes (all frames)").out;
time(() => imgs.map((rgba) => rgbaToConditionedPlane(rgba, 320, 180, hiCfg, "pos", "raw", true)), "2. Hi-Res 240x135 planes (all frames)");
const demod = planes.map((p, i) => (i % 2 ? p.map((v) => 1 - v) : p));
time(() => computeEventCameraSequence(demod, 512, 8, { threshold: 0.045, gain: 1.85, decay: 0.45 }), "3. Event-Cam + phosphor (all frames)");
const freqs = buildFreqGrid(cfg);
time(() => { for (let i = 0; i < planes.length - 1; i++) computeSeamDelta(planes[i], planes[i + 1], 512, 8, freqs, { title: "a", polarity: "pos" }, { title: "b", polarity: "neg" }, i); }, "4. Seam deltas (all seams)");

let total = 0;
const t0 = performance.now();
for (let rep = 0; rep < 1; rep++) {
  imgs.forEach((rgba, i) => rgbaToConditionedPlane(rgba, 320, 180, cfg, i % 2 ? "neg" : "pos", "raw", true));
  imgs.forEach((rgba) => rgbaToConditionedPlane(rgba, 320, 180, hiCfg, "pos", "raw", true));
  computeEventCameraSequence(demod, 512, 8, { threshold: 0.045, gain: 1.85, decay: 0.45 });
  for (let i = 0; i < planes.length - 1; i++) computeSeamDelta(planes[i], planes[i + 1], 512, 8, freqs, { title: "a", polarity: "pos" }, { title: "b", polarity: "neg" }, i);
}
total = performance.now() - t0;
console.log(`\nTOTAL synchronous work per recomputeTimelinePlanes(): ${total.toFixed(0)} ms  <- runs on every clip edit / polarity flip\n`);

// Is the per-pixel closure allocation in rgbaToConditionedPlane measurable?
const small = makeImage(320, 180, 99);
const bench = (n) => { const t = performance.now(); for (let i = 0; i < n; i++) rgbaToConditionedPlane(small, 320, 180, cfg, "pos", "raw", true); return performance.now() - t; };
bench(5);
console.log(`rgbaToConditionedPlane x200 (512x8): ${bench(200).toFixed(0)} ms`);
