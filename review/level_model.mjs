// Can level be predicted analytically, without a forward render?
//  H1: RMS is exactly the L2 norm of the column  -> rms = sqrt(1/2 * sum_p a_p^2)
//  H2: peak = crest(N_eff) * rms, where N_eff is the participation ratio of the column
//  H3: the breathing (+/- polarity) contrast is visible in the per-slot RMS, and is
//      therefore correctable per slot with no render at all.
import { AdditiveCore } from "../spike/core.js";
import { buildFreqGrid, rgbaToConditionedPlane } from "../js/dsp.js";
import { buildPlasmaShowreelSequence } from "../js/glyph_grid.js";

const SR = 48000, P = 512, SLOT = 0.125, FPS = 60;
const FMAX = 16.35 * Math.pow(2, 10);
const db = (x) => 20 * Math.log10(Math.max(x, 1e-12));
const freqs = buildFreqGrid({ partials: P, sr: SR, fMinHz: 16.35, fMaxHz: FMAX, freqScale: "log" });
const C = Math.round(SLOT * FPS);
const slotLen = Math.round(SLOT * SR);

/** Render a list of planes at gain 1 and measure per-slot RMS + peak. */
function measure(planes) {
  const core = new AdditiveCore({ P, C, sr: SR, slotDur: SLOT, freqs: Array.from(freqs), gain: 1, fadeMs: 4 });
  core.setPlanes(planes);
  const out = new Float32Array(planes.length * slotLen);
  core.render(out, 0, out.length);

  const slotRms = [];
  for (let s = 0; s < planes.length; s++) {
    let ss = 0;
    for (let i = s * slotLen; i < (s + 1) * slotLen; i++) ss += out[i] * out[i];
    slotRms.push(Math.sqrt(ss / slotLen));
  }
  let peak = 0, ss = 0;
  for (let i = 0; i < out.length; i++) { const a = Math.abs(out[i]); if (a > peak) peak = a; ss += out[i] * out[i]; }
  return { out, peak, rms: Math.sqrt(ss / out.length), slotRms };
}

/** Analytic predictions from the plane alone (O(P*C), no synthesis). */
function predict(planes) {
  let sumSqAcc = 0, nCols = 0, neffAcc = 0;
  const slotPred = [];
  for (const pl of planes) {
    let slotSumSq = 0;
    for (let c = 0; c < C; c++) {
      let s2 = 0, s4 = 0;
      for (let p = 0; p < P; p++) { const a = pl[p * C + c]; const a2 = a * a; s2 += a2; s4 += a2 * a2; }
      sumSqAcc += s2; nCols++;
      slotSumSq += s2;
      neffAcc += s4 > 1e-20 ? (s2 * s2) / s4 : 0;
    }
    slotPred.push(Math.sqrt(0.5 * (slotSumSq / C)));
  }
  return {
    rms: Math.sqrt(0.5 * (sumSqAcc / nCols)),
    neff: neffAcc / nCols,
    slotPred,
  };
}

function report(label, planes) {
  const m = measure(planes);
  const p = predict(planes);
  const rmsErrDb = db(m.rms) - db(p.rms);
  const crest = m.peak / m.rms;
  const slotErr = m.slotRms.map((v, i) => db(v) - db(p.slotPred[i]));
  const worstSlot = Math.max(...slotErr.map(Math.abs));
  return { label, rms: m.rms, rmsPred: p.rms, rmsErrDb, peak: m.peak, crest, neff: p.neff, worstSlot, slotRms: m.slotRms, slotPred: p.slotPred };
}

// ---------------------------------------------------------------- content
const condCfg = { partials: P, sr: SR, fMinHz: 16.35, fMaxHz: FMAX, freqScale: "log",
  slotDurationS: SLOT, pps: FPS, condMode: "raw", colEqAlpha: 0, featherMs: 2.0 };

const seq = buildPlasmaShowreelSequence({ bpm: 120, beatsPerFrame: 0.25, totalFrames: 24, width: 320, height: 180 });
const plasma = seq.frames.map((f) => rgbaToConditionedPlane(f.grid.rgba, f.grid.width, f.grid.height, condCfg, f.polarity, "raw", true).plane);
const plasmaPos = seq.frames.map((f) => rgbaToConditionedPlane(f.grid.rgba, f.grid.width, f.grid.height, condCfg, "pos", "raw", true).plane);

/** Synthetic planes with a controlled active fraction / tilt. */
function synth(kind, param, nSlots = 24) {
  const planes = [];
  let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let s = 0; s < nSlots; s++) {
    const pl = new Float32Array(P * C);
    for (let p = 0; p < P; p++) {
      let base;
      if (kind === "density") base = rnd() < param ? 1 : 0;
      else if (kind === "tilt") base = Math.exp(-p / param);
      else base = 1;
      for (let c = 0; c < C; c++) pl[p * C + c] = base * (0.55 + 0.45 * rnd());
    }
    planes.push(pl);
  }
  return planes;
}

const rows = [];
rows.push(report("plasma (breathing +/-)", plasma));
rows.push(report("plasma (all +)", plasmaPos));
for (const f of [0.02, 0.05, 0.1, 0.25, 0.5, 1.0]) rows.push(report(`density ${(f * 100).toFixed(0)}%`, synth("density", f)));
for (const t of [8, 20, 60, 200]) rows.push(report(`tilt tau=${t}`, synth("tilt", t)));

console.log("\n=== RMS prediction (analytic) vs measured ===");
console.log("case                       rms(dB)   pred(dB)   err(dB)   worst slot err");
for (const r of rows) {
  console.log(`${r.label.padEnd(26)} ${db(r.rms).toFixed(2).padStart(7)} ${db(r.rmsPred).toFixed(2).padStart(9)} ${r.rmsErrDb.toFixed(2).padStart(9)} ${r.worstSlot.toFixed(2).padStart(9)} dB`);
}

console.log("\n=== peak model: crest = peak / rms  vs  effective partial count ===");
console.log("case                       N_eff      crest");
for (const r of rows) {
  console.log(`${r.label.padEnd(26)} ${r.neff.toFixed(1).padStart(8)} ${r.crest.toFixed(3).padStart(10)}`);
}

// Does crest follow sqrt(2 ln N_eff) (Gaussian) or something flatter?
console.log("\n=== crest model fit ===");
let bestA = 0, bestB = 0, bestErr = 1e9;
for (let a = 0.5; a <= 4.01; a += 0.02) {
  for (let b = 0; b <= 2.01; b += 0.05) {
    let e = 0;
    for (const r of rows) { const pred = a * Math.sqrt(2 * Math.log(b + r.neff)); e += (pred - r.crest) ** 2; }
    if (e < bestErr) { bestErr = e; bestA = a; bestB = b; }
  }
}
const rmse = Math.sqrt(bestErr / rows.length);
console.log(`crest ≈ ${bestA.toFixed(2)} * sqrt(2 * ln(${bestB.toFixed(2)} + N_eff))   rmse ${rmse.toFixed(3)}`);
for (const r of rows) {
  const pred = bestA * Math.sqrt(2 * Math.log(bestB + r.neff));
  console.log(`  ${r.label.padEnd(24)} crest ${r.crest.toFixed(2)}  pred ${pred.toFixed(2)}  (${((pred / r.crest - 1) * 100).toFixed(0)}%)`);
}

// ---------------------------------------------------------------- breathing contrast
console.log("\n=== breathing (+/-) level contrast, per slot, analytic ===");
const pAll = predict(plasma);
const predDb = pAll.slotPred.map(db);
const minDb = Math.min(...predDb), maxDb = Math.max(...predDb);
console.log(`predicted per-slot RMS spans ${minDb.toFixed(1)} .. ${maxDb.toFixed(1)} dB  (spread ${(maxDb - minDb).toFixed(1)} dB)`);
const posDb = plasma.map((_, i) => (i % 2 === 0 ? predDb[i] : null)).filter((v) => v !== null);
const negDb = plasma.map((_, i) => (i % 2 === 1 ? predDb[i] : null)).filter((v) => v !== null);
const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
console.log(`  + POS slots mean ${avg(posDb).toFixed(1)} dB   - NEG slots mean ${avg(negDb).toFixed(1)} dB   -> contrast ${(avg(negDb) - avg(posDb)).toFixed(1)} dB`);

// ---------------------------------------------------------------- headroom
console.log("\n=== partials vs CPU (linear) and vs the information bound ===");
for (const n of [512, 1024, 2048]) {
  const cpu = 6.3 * (n / 512);
  const maxCols = 16000 / n;
  console.log(`  ${String(n).padStart(4)} partials  ~${cpu.toFixed(0).padStart(3)}% of one core   max column rate ${maxCols.toFixed(1)} cols/s (rows x cols/s <= 16 kHz)`);
}
