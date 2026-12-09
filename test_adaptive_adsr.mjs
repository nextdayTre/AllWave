// Unit tests & objective STFT sharpness benchmark for Dynamic-Adaptive ADSR Multi-Track Klein Synthesis.
// Zero dependencies: `node test_adaptive_adsr.mjs`

import {
  AdaptiveAdsrRouter,
  AdaptiveSliceCore,
  applyColumnDifferential,
  renderAdaptiveColumns,
} from "./src/engine/adaptive-adsr.js";
import {
  rgbaToLuma,
  conditionLiveLuma,
  extractSliceColumn,
  generateCalibrationColumn,
  generateCalibrationFrame,
  packChimeSliceFrame,
} from "./src/engine/live-video.js";
import { buildFreqGrid } from "./js/dsp.js";
import { computeStftViewport } from "./src/engine/stft.js";
import { encodeLayer2, FLAG_LINEAR_AXIS, FLAG_OUTLINE, FLAG_QUADRATURE } from "./studio/payload.js";
import { renderPreambleAudio, decodeAcousticPreambleAuto } from "./src/engine/preamble.js";

let failures = 0;
function check(name, cond, detail = "") {
  if (cond) console.log(`[PASS] ${name}${detail ? " (" + detail + ")" : ""}`);
  else {
    failures++;
    console.log(`[FAIL] ${name}${detail ? " (" + detail + ")" : ""}`);
  }
}

const P = 96;
const SR = 48000;
const freqs = buildFreqGrid({ partials: P, sr: SR, fMinHz: 300, fMaxHz: 9600, freqScale: "linear" });

// ------------------------------------------------------------------ 1. Feature routing checks
{
  const router = new AdaptiveAdsrRouter(P, { mode: "klein4", autoTrim: false });
  const col = new Float32Array(P);

  // Step 1: sudden impulse on row 30 -> should primarily fire V1 (+sin Grain)
  col[30] = 1.0;
  const r1 = router.route(col);
  check("router: sudden onset excites V2 (+sin Grain)", r1.v1[30] > 0.8 && r1.v0[30] === 0,
    `sustain=${r1.v0[30].toFixed(3)} grain=${r1.v1[30].toFixed(3)}`);

  // Steps 2..12: hold row 30 steady -> should transition into V0 (+cos Sustain) with grain dropping
  let rHold = null;
  for (let i = 0; i < 12; i++) rHold = router.route(col);
  check("router: held partial migrates to V1 (+cos Sustain)", rHold.v0[30] > 0.95 && rHold.v1[30] < 0.05,
    `sustain=${rHold.v0[30].toFixed(3)} grain=${rHold.v1[30].toFixed(3)}`);

  // Step 13: abrupt drop to 0 -> should fire V3 (-cos Active Edge-Brake)
  col[30] = 0.0;
  const rDrop = router.route(col);
  check("router: abrupt stop fires V4 (-cos Active Edge-Brake)", rDrop.v3[30] > 0.45 && rDrop.v0[30] === 0,
    `brake=${rDrop.v3[30].toFixed(3)}`);
}

// ------------------------------------------------------------------ 2. Differential operators (Null -, Sum +, Mod x)
{
  const a = Float32Array.from({ length: P }, (_, i) => (i % 8 === 0 ? 0.8 : 0.1));
  const nulled = applyColumnDifferential(a, a, "null");
  let maxErr = 0;
  for (let i = 0; i < P; i++) maxErr = Math.max(maxErr, Math.abs(nulled[i]));
  check("diff: Null - on identical ref cancels to exact 0.0", maxErr === 0, `max=${maxErr}`);

  const router = new AdaptiveAdsrRouter(P, { mode: "klein4" });
  router.freezeReference(a);
  router.setDiffMode("null");
  const rNull = router.route(a);
  check("router: frozen Null - emits zero RMS on static scene", rNull.rms === 0, `rms=${rNull.rms}`);

  const summed = applyColumnDifferential(a, a, "sum");
  check("diff: Sum + doubles signal (clamped to 1)", Math.abs(summed[0] - 1.0) < 1e-6 && Math.abs(summed[1] - 0.2) < 1e-6);

  const modded = applyColumnDifferential(a, a, "mod");
  check("diff: Mod x squares matching column", Math.abs(modded[0] - 0.64) < 1e-6);
}

// ------------------------------------------------------------------ 3. Sparse-row skipping === Dense reference
{
  const coreSparse = new AdaptiveSliceCore({ P, sr: SR, freqs, gain: 0.8, stereoIQ: true, limiter: false });
  const coreDense = new AdaptiveSliceCore({ P, sr: SR, freqs, gain: 0.8, stereoIQ: true, limiter: false });
  const v0 = new Float32Array(P), v1 = new Float32Array(P), v2 = new Float32Array(P), v3 = new Float32Array(P);
  // 5% sparse rows active
  v0[10] = 0.7; v1[25] = 0.9; v2[48] = 0.5; v3[70] = 0.4;
  coreSparse.setTargets(v0, v1, v2, v3, 0);
  coreDense.setTargets(v0, v1, v2, v3, 0);

  const n = 512;
  const sL = new Float32Array(n), sR = new Float32Array(n);
  const dL = new Float32Array(n), dR = new Float32Array(n);
  coreSparse.renderBlock(sL, sR, n, true);
  coreDense.renderBlock(dL, dR, n, false);

  let maxDelta = 0;
  for (let i = 0; i < n; i++) {
    maxDelta = Math.max(maxDelta, Math.abs(sL[i] - dL[i]), Math.abs(sR[i] - dR[i]));
  }
  check("core: sparse-row fast path matches dense path bit-for-bit", maxDelta === 0, `max|Δ|=${maxDelta}`);
  check("core: sparse active count tracks only active rows", coreSparse._activeCount === 4, `active=${coreSparse._activeCount}/${P}`);
}

// ------------------------------------------------------------------ 4. Stereo I/Q orthogonality & unitary Phase φ
{
  const coreA = new AdaptiveSliceCore({ P, sr: SR, freqs, gain: 0.8, stereoIQ: true, phaseRad: 0, limiter: false });
  const coreB = new AdaptiveSliceCore({ P, sr: SR, freqs, gain: 0.8, stereoIQ: true, phaseRad: Math.PI / 3, limiter: false });
  const v0 = new Float32Array(P), v1 = new Float32Array(P), z = new Float32Array(P);
  v0[20] = 0.6;
  v1[20] = 0.4;
  coreA.setTargets(v0, v1, z, z, 0);
  coreB.setTargets(v0, v1, z, z, 0);

  const n = 2048;
  const aL = new Float32Array(n), aR = new Float32Array(n);
  const bL = new Float32Array(n), bR = new Float32Array(n);
  coreA.renderBlock(aL, aR, n, true);
  coreB.renderBlock(bL, bR, n, true);

  let eA = 0, eB = 0;
  for (let i = 512; i < n; i++) {
    eA += aL[i] * aL[i] + aR[i] * aR[i];
    eB += bL[i] * bL[i] + bR[i] * bR[i];
  }
  const relErr = Math.abs(eA - eB) / Math.max(eA, 1e-9);
  check("core: unitary pFamily Phase φ rotation conserves stereo I/Q energy", relErr < 0.02, `relErr=${relErr.toFixed(5)}`);
}

// ------------------------------------------------------------------ 5. Objective Edge-Brake & Sharpness A/B Benchmark
{
  // Build a crisp hard-stop test sequence on partial p = 44 (mid-band):
  //   columns 0..17 : ON (1.0)
  //   columns 18..35: OFF (0.0)
  // Measure post-stop release tail energy right after the cut in BOTH:
  //   A) Sustain voice WITHOUT active edge-brake (V4 muted)
  //   B) Sustain voice WITH active edge-brake (V4 active)
  // Also measure crisp impulse response of Single vs Klein4 on a 1-tick Morse dot!
  const cols = [];
  const pBar = 44;
  for (let c = 0; c < 36; c++) {
    const col = new Float32Array(P);
    if (c < 18) col[pBar] = 1.0;
    cols.push(col);
  }

  const colDurS = 1 / 40; // 25 ms per column
  const noBrake = renderAdaptiveColumns(cols, {
    P, sr: SR, colDurS, freqs, mode: "klein4", brakeGain: 0, autoTrim: false, gain: 0.6, limiter: false,
  });
  const withBrake = renderAdaptiveColumns(cols, {
    P, sr: SR, colDurS, freqs, mode: "klein4", brakeGain: 0.75, autoTrim: false, gain: 0.6, limiter: false,
  });

  // Measure energy in the immediate post-stop smear window (2 ms .. 20 ms after column 18 starts)
  const cutSample = 18 * noBrake.samplesPerCol;
  const w0 = cutSample + Math.round(0.002 * SR);
  const w1 = cutSample + Math.round(0.020 * SR);
  let tailNoBrake = 0, tailWithBrake = 0;
  for (let i = w0; i < w1; i++) {
    tailNoBrake += noBrake.outL[i] * noBrake.outL[i];
    tailWithBrake += withBrake.outL[i] * withBrake.outL[i];
  }
  const reductionDb = 10 * Math.log10(Math.max(tailWithBrake, 1e-12) / Math.max(tailNoBrake, 1e-12));
  check("sharpness: V4 (-cos Active Edge-Brake) measurably reduces post-stop release smear",
    tailWithBrake < tailNoBrake * 0.65,
    `tail delta=${reductionDb.toFixed(2)} dB`);

  // Calibration sequence full STFT sanity check comparing Single vs Klein4
  const calCols = Array.from({ length: 72 }, (_, i) => generateCalibrationColumn(P, i, 72));
  const outSingle = renderAdaptiveColumns(calCols, { P, sr: SR, colDurS: 1 / 30, freqs, mode: "single" });
  const outKlein4 = renderAdaptiveColumns(calCols, { P, sr: SR, colDurS: 1 / 30, freqs, mode: "klein4" });

  const stftS = computeStftViewport(outSingle.outL, SR, {
    fftSize: 1024, outW: 144, outH: 64, fMinHz: 300, fMaxHz: 9600, freqScale: "linear",
  });
  const stftK = computeStftViewport(outKlein4.outL, SR, {
    fftSize: 1024, outW: 144, outH: 64, fMinHz: 300, fMaxHz: 9600, freqScale: "linear",
  });
  const peakOf = (arr) => {
    let m = -Infinity;
    for (let i = 0; i < arr.length; i++) if (arr[i] > m) m = arr[i];
    return m;
  };
  const sMax = peakOf(stftS.db);
  const kMax = peakOf(stftK.db);
  check("benchmark: Single & Klein4 both produce valid finite STFT matrices",
    stftS.db.length === 144 * 64 && stftK.db.length === 144 * 64 && Number.isFinite(sMax) && Number.isFinite(kMax) && kMax > -40,
    `singleMax=${sMax.toFixed(1)} dB, klein4Max=${kMax.toFixed(1)} dB`);
}

// ------------------------------------------------------------------ 6. Video conditioning, calibration & Chime slice + L2 preamble round-trip
{
  const w = 48, h = 64;
  // Synthetic RGBA with bright vertical bar in center
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 20; x <= 28; x++) {
      const o = (y * w + x) * 4;
      rgba[o] = 255; rgba[o + 1] = 255; rgba[o + 2] = 255; rgba[o + 3] = 255;
    }
  }
  const luma = rgbaToLuma(rgba, w, h);
  const outlined = conditionLiveLuma(luma, w, h, { mode: "outline", targetFill: 0.08 });
  check("video: outline mode holds sparse active fill <= 15%", outlined.fillRatio > 0 && outlined.fillRatio <= 0.15,
    `fill=${(outlined.fillRatio * 100).toFixed(1)}%`);

  const evStatic = conditionLiveLuma(luma, w, h, { mode: "event", prevLuma: luma });
  check("video: event mode drops static scene to 0% fill", evStatic.fillRatio === 0);

  const col = extractSliceColumn(outlined.frame, w, h, { scanX: 0.5, scanMode: "slit" });
  check("video: extractSliceColumn returns bottom-anchored length h", col.length === h);

  const frame = generateCalibrationFrame(w, h, 0);
  check("video: calibration frame dimensions exact", frame.length === w * h);

  const pkt = packChimeSliceFrame([col, col, col], h, "klein4");
  check("chime: packChimeSliceFrame matches archimedesSliceSpec contract",
    pkt.schema === "itwave-slice/1" && pkt.rows === h && pkt.cols === 3 && pkt.plane.length === h * 3);

  // L2 Slot-0 acoustic preamble blind auto-decode round-trip (matches synth.js Capture WAV L2 path)
  const l2 = encodeLayer2({
    rows: 128, cols: 96, slotDurS: 3.2, numSlots: 1, gain: 0.82, knee: 0.72,
    fMinHz: 260, fMaxHz: 9600,
    flags: FLAG_LINEAR_AXIS | FLAG_OUTLINE | FLAG_QUADRATURE,
    profileIdx: 3,
  });
  const preRes = renderPreambleAudio(l2, {
    sr: 48000, fMinHz: 200, fMaxHz: 12000, freqAxis: "linear", rows: 256, cols: 64, durationS: 1.0, gain: 0.08,
  });
  const dec = decodeAcousticPreambleAuto(preRes.audio, { sr: 48000 });
  check("capture: L2 Slot-0 acoustic preamble blind auto-decodes with valid CRC16",
    dec.ok && dec.fields && dec.fields.rows === 128 && dec.fields.cols === 96,
    dec.ok ? `profile=${dec.profile} rows=${dec.fields.rows} cols=${dec.fields.cols} crc=OK` : dec.reason);
}

console.log(`\nAdaptive ADSR summary: ${failures === 0 ? "ALL PASSED" : failures + " FAILED"}`);
process.exit(failures === 0 ? 0 : 1);
