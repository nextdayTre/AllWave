// Deterministic verification for src/engine/mastering.js
// Tests DC offset removal, 24-bit Bit Meter ladder, TPDF dither, Visual-Band (>fMax)
// Noise Shaping in-band noise reduction, and sample-accurate MP3 Codec lag alignment + Solo Artifacts.
//
//   node test_mastering.mjs

import {
  measureDcOffset,
  removeDcOffset,
  analyzeBitActivity,
  noiseShapingCurveDb,
  applyDitherAndShape,
  alignAndDiffCodec,
} from "./src/engine/mastering.js";
import { computeStftViewport } from "./src/engine/stft.js";

let pass = 0;
let fail = 0;
function check(name, ok, detail = "") {
  if (ok) { pass++; console.log(`[PASS] ${name}${detail ? ` (${detail})` : ""}`); }
  else { fail++; console.log(`[FAIL] ${name}${detail ? ` (${detail})` : ""}`); }
}

const SR = 48000;
const N = 8192;
const sine = new Float32Array(N);
for (let i = 0; i < N; i++) sine[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / SR);

// 1. DC Offset measurement & DC blocker
{
  const biased = new Float32Array(N);
  for (let i = 0; i < N; i++) biased[i] = sine[i] + 0.25;
  const m0 = measureDcOffset(biased);
  check("dc: detects exact +25% DC offset", Math.abs(m0.dc - 0.25) < 0.002, `dc=${m0.dc.toFixed(4)}`);

  const clean = removeDcOffset(biased, SR, 18);
  // Check steady-state second half after filter settles
  const tail = clean.subarray(N >> 1);
  const m1 = measureDcOffset(tail);
  check("dc: blocker removes DC while preserving 1 kHz AC",
    Math.abs(m1.dc) < 0.005 && Math.abs(m1.rms - 0.3535) < 0.02,
    `dc=${m1.dc.toFixed(5)} rms=${m1.rms.toFixed(4)}`);
}

// 2. 24-bit Bit Meter detects exact active bit depth across 24b / 16b / 8b / 4b
{
  const b24 = analyzeBitActivity(sine);
  check("bitmeter: continuous float/24b sine populates all 24 bits",
    b24.maxActiveBit === 24, `maxBit=${b24.maxActiveBit}`);

  const q16 = applyDitherAndShape(sine, { bitDepth: 16, dither: "off", shaping: "none" }).output;
  const b16 = analyzeBitActivity(q16);
  check("bitmeter: 16-bit signal extinguishes bits 17..24",
    b16.maxActiveBit <= 16 && b16.maxActiveBit >= 14, `maxBit=${b16.maxActiveBit}`);

  const q8 = applyDitherAndShape(sine, { bitDepth: 8, dither: "off", shaping: "none" }).output;
  const b8 = analyzeBitActivity(q8);
  check("bitmeter: 8-bit signal extinguishes bits 9..24",
    b8.maxActiveBit <= 8 && b8.maxActiveBit >= 6, `maxBit=${b8.maxActiveBit}`);

  const q4 = applyDitherAndShape(sine, { bitDepth: 4, dither: "off", shaping: "none" }).output;
  const b4 = analyzeBitActivity(q4);
  check("bitmeter: 4-bit signal (BitWave nibble scale) extinguishes bits 5..24",
    b4.maxActiveBit <= 4 && b4.maxActiveBit >= 2, `maxBit=${b4.maxActiveBit}`);
}

// 3. Deterministic TPDF Dither + Visual-Band Noise Shaping (>fMax)
{
  const a = applyDitherAndShape(sine, { bitDepth: 8, dither: "tpdf", shaping: "visual", sr: SR });
  const b = applyDitherAndShape(sine, { bitDepth: 8, dither: "tpdf", shaping: "visual", sr: SR });
  let diff = 0;
  for (let i = 0; i < N; i++) if (a.output[i] !== b.output[i]) diff++;
  check("dither: deterministic output (same seed -> bit-identical)", diff === 0);

  // Measure actual noise-floor reduction inside 300..5000 Hz image band vs unshaped TPDF
  const flat = applyDitherAndShape(sine, { bitDepth: 8, dither: "tpdf", shaping: "none", sr: SR });
  const vis  = applyDitherAndShape(sine, { bitDepth: 8, dither: "tpdf", shaping: "visual", sr: SR });

  const bandEnergyDb = (errBuf, fMinHz, fMaxHz) => {
    const res = computeStftViewport(errBuf, SR, {
      startSample: 512, endSample: N - 512, outW: 12, outH: 64,
      fftSize: 1024, windowName: "hann", freqScale: "linear", fMinHz, fMaxHz,
    });
    let sum = 0;
    for (let i = 0; i < res.db.length; i++) sum += res.db[i];
    return sum / res.db.length;
  };

  const inBandFlat = bandEnergyDb(flat.error, 300, 4500);
  const inBandVis  = bandEnergyDb(vis.error, 300, 4500);
  const hiBandVis  = bandEnergyDb(vis.error, 14000, 22000);
  const gainDb = inBandFlat - inBandVis;

  check("shaping: Visual > fMax measurably lowers 300..4500 Hz image-band noise floor",
    gainDb > 6.0 && hiBandVis > inBandVis + 10,
    `inBand ${inBandFlat.toFixed(1)} -> ${inBandVis.toFixed(1)} dB (-${gainDb.toFixed(1)} dB), highBand=${hiBandVis.toFixed(1)} dB`);

  const curve = noiseShapingCurveDb("visual", [500, 2000, 18000], SR);
  check("shaping: analytical curve dips in low/mid band and rises near Nyquist",
    curve[0] < -10 && curve[2] > 6,
    `500Hz=${curve[0].toFixed(1)}dB 2kHz=${curve[1].toFixed(1)}dB 18kHz=${curve[2].toFixed(1)}dB`);
}

// 4. Sample-accurate Codec Priming Lag Alignment + Solo Artifacts
{
  const LAG = 1105; // realistic LAME MP3 encoder+decoder priming lag
  const dry = new Float32Array(12000);
  for (let i = 0; i < dry.length; i++) {
    dry[i] = 0.4 * Math.sin((2 * Math.PI * 440 * i) / SR)
           + 0.3 * Math.sin((2 * Math.PI * 1730 * i) / SR)
           + 0.15 * Math.sin((2 * Math.PI * 6200 * i) / SR);
  }

  // Exact delayed copy -> lag must lock to exact 1105 samples and null cleanly
  const delayedClean = new Float32Array(dry.length + LAG + 128);
  delayedClean.set(dry, LAG);
  const resClean = alignAndDiffCodec(dry, delayedClean);
  check("codec: finds exact 1105-sample MP3 priming lag & nulls identical copy",
    resClean.lagSamples === LAG && resClean.snrDb > 80,
    `lag=${resClean.lagSamples} snr=${resClean.snrDb.toFixed(1)} dB`);

  // Simulated lossy MP3 that attenuated the 6200 Hz component -> Solo Artifacts isolates it
  const lossy = new Float32Array(dry.length + LAG + 128);
  for (let i = 0; i < dry.length; i++) {
    lossy[i + LAG] = 0.4 * Math.sin((2 * Math.PI * 440 * i) / SR)
                   + 0.3 * Math.sin((2 * Math.PI * 1730 * i) / SR);
  }
  const resLossy = alignAndDiffCodec(dry, lossy);
  check("codec: Solo Artifacts isolates dropped high-frequency content cleanly",
    resLossy.lagSamples === LAG && resLossy.snrDb > 8 && resLossy.snrDb < 14 && resLossy.artifactRmsDb > -25,
    `lag=${resLossy.lagSamples} snr=${resLossy.snrDb.toFixed(1)} dB artRms=${resLossy.artifactRmsDb.toFixed(1)} dB`);
}

console.log(`\nMastering DSP summary: ${fail === 0 ? "ALL PASSED" : `${fail} FAILED`} (${pass}/${pass + fail})`);
process.exit(fail === 0 ? 0 : 1);
