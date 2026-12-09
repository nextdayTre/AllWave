// Acceptance tests for the salvage reference. Zero dependencies:
//   node salvage/test_salvage.mjs
//
// These tests exist so the SALVAGED CONSTANTS cannot drift silently. Most checks are
// literal transcriptions of numbers measured off the prototypes (window coefficients,
// LUT control points, header magic floats), not round-trips of the same code.
import {
  makeWindow, WINDOW_INFO, WINDOW_NAMES, COEFFS, besselI0,
  coherentGain, energyFactor, sineReferenceScale,
} from "./windows.js";
import {
  PALETTES, PALETTE_NAMES, LUT_SIZE, buildLut, getLut, lutIndex, shade, buildRgba,
} from "./colormaps.js";
import {
  AMP_FLOOR, magnitudeToDb, dbToNorm, magnitudeToNorm, hopFor, colaSum,
  hannColaGain, autoZoom, reassignFrame, derivativeWindow, reassignScale,
} from "./spectrum.js";
import { applyMutators, defaultParams, makeBank } from "./mutators.js";
import {
  buildPeakPyramid, levelForSamplesPerPixel, levelBucketSize, columnEnvelope,
  envelopeAmplitude, envelopeToPixel, renderColumns,
} from "./peaks.js";
import {
  buildFloat32StereoWav, buildDualPlaneWav, appendWavetableChunk, readWavHeader,
  DUAL_PLANE_MAGIC, DUAL_PLANE_VERSION, CLM_FRAME_SIZE,
} from "./exporters.js";

let failures = 0;
function check(name, cond, detail = "") {
  if (cond) console.log(`[PASS] ${name}${detail ? " (" + detail + ")" : ""}`);
  else {
    failures++;
    console.log(`[FAIL] ${name}${detail ? " (" + detail + ")" : ""}`);
  }
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const sum = (v) => { let s = 0; for (let i = 0; i < v.length; i++) s += v[i]; return s; };
const argmax = (v) => { let bi = 0, bv = -Infinity; for (let i = 0; i < v.length; i++) if (v[i] > bv) { bv = v[i]; bi = i; } return bi; };

// ------------------------------------------------------------------ 1. windows
{
  check("windows: 12 named windows exposed", WINDOW_NAMES.length === 12, WINDOW_NAMES.join(","));

  const h8p = makeWindow("hann", 8);            // periodic: /N
  check("windows: periodic hann w[0]=0, w[N/2]=1", near(h8p[0], 0, 1e-12) && near(h8p[4], 1, 1e-12));
  check("windows: periodic hann is exactly 0.5-0.5cos(2πi/N)",
    near(h8p[1], 0.5 - 0.5 * Math.cos((2 * Math.PI) / 8), 1e-12));

  // Symmetric windows with EVEN length have no centre sample — the peak straddles
  // N/2-1 and N/2 (0.9505 each at N=8). Use odd length to assert w[mid]=1.
  const h8s = makeWindow("hann", 8, { periodic: false }); // symmetric: /(N-1)
  check("windows: symmetric hann endpoints are 0",
    near(h8s[0], 0, 1e-12) && near(h8s[7], 0, 1e-12));
  check("windows: symmetric hann even-length peak straddles the centre",
    near(h8s[3], 0.5 - 0.5 * Math.cos((6 * Math.PI) / 7), 1e-12) && h8s[3] < 1);
  const h9s = makeWindow("hann", 9, { periodic: false });
  check("windows: symmetric hann odd-length w[mid]=1", near(h9s[4], 1, 1e-12));

  check("windows: hamming endpoint = 0.08", near(makeWindow("hamming", 64)[0], 0.08, 1e-12));
  check("windows: blackman endpoint = 0", near(makeWindow("blackman", 64)[0], 0, 1e-12));

  const bh = makeWindow("blackmanHarris", 64)[0];
  const bhWant = 0.35875 - 0.48829 + 0.14128 - 0.01168;
  check("windows: blackman-harris coefficients", near(bh, bhWant, 1e-12), `w0=${bh.toFixed(8)}`);

  const nu = makeWindow("nuttall", 64)[0];
  const nuWant = 0.3635819 - 0.4891775 + 0.1365995 - 0.0106411;
  check("windows: nuttall coefficients (loom dsp.rs)", near(nu, nuWant, 1e-12), `w0=${nu.toFixed(8)}`);

  const ft = makeWindow("flatTop", 64)[0];
  const ftWant = 0.21557895 - 0.41663158 + 0.277263158 - 0.083578947 + 0.006947368;
  check("windows: flat-top coefficients", near(ft, ftWant, 1e-12), `w0=${ft.toFixed(8)}`);
  check("windows: flat-top endpoints slightly negative (expected)", ft < 0 && ft > -0.001);

  check("windows: I0(0)=1", near(besselI0(0), 1, 1e-15));
  check("windows: I0(1)=1.2660658777520084", near(besselI0(1), 1.2660658777520084, 1e-12));

  const kz = makeWindow("kaiser", 65, { beta: 6 });
  check("windows: kaiser peak = 1 at centre", near(kz[32], 1, 1e-12));
  check("windows: kaiser endpoint = 1/I0(beta)", near(kz[0], 1 / besselI0(6), 1e-12), `w0=${kz[0].toFixed(6)}`);

  const c2 = makeWindow("cos2", 64);
  const hn = makeWindow("hann", 64);
  let same = true;
  for (let i = 0; i < 64; i++) if (Math.abs(c2[i] - hn[i]) > 1e-12) same = false;
  check("windows: cos^2 ≡ periodic hann", same);

  check("windows: coherent gain of periodic hann = 0.5", near(coherentGain(hn), 0.5, 1e-12));
  check("windows: sine reference scale = 2/Σw", near(sineReferenceScale(hn), 2 / sum(hn), 1e-15));
  check("windows: energy factor of periodic hann = 0.375", near(energyFactor(hn), 0.375, 1e-12));
  check("windows: sidelobe table carries the -92 dB figure",
    WINDOW_INFO.blackmanHarris.sidelobeDb === -92 && WINDOW_INFO.nuttall.sidelobeDb === -93);

  let threw = false;
  try { makeWindow("nope", 8); } catch { threw = true; }
  check("windows: unknown name throws", threw);

  threw = false;
  try { makeWindow("kaiser", 8); } catch { threw = true; }
  check("windows: kaiser without beta throws", threw);

  threw = false;
  try { makeWindow("kaiser", 8, { beta: 40 }); } catch { threw = true; }
  check("windows: kaiser beta out of [1,20] throws", threw);
}

// ------------------------------------------------------------------ 2. colormaps
{
  check("colormaps: 8 palettes", PALETTE_NAMES.length === 8, PALETTE_NAMES.join(","));
  check("colormaps: Companion 'color' palette present", !!PALETTES.color);

  const thermal = getLut("harmor_thermal");
  check("colormaps: LUT is 256x3", thermal.length === LUT_SIZE * 3);
  check("colormaps: harmor_thermal floor = black", thermal[0] === 0 && thermal[1] === 0 && thermal[2] === 0);
  check("colormaps: harmor_thermal top = (255,255,235)",
    thermal[765] === 255 && thermal[766] === 255 && thermal[767] === 235);

  const blue = getLut("harmor_blue");
  check("colormaps: harmor_blue floor = (0,2,10)", blue[0] === 0 && blue[1] === 2 && blue[2] === 10);
  check("colormaps: harmor_blue top = (215,248,255)",
    blue[765] === 215 && blue[766] === 248 && blue[767] === 255);

  const gw = getLut("green_and_white");
  const i115 = 115 * 3;
  check("colormaps: green_and_white at 0.45 = (0,110,30)",
    gw[i115] === 0 && gw[i115 + 1] === 110 && gw[i115 + 2] === 30,
    `${gw[i115]},${gw[i115 + 1]},${gw[i115 + 2]}`);
  check("colormaps: green_and_white top = white", gw[765] === 255 && gw[766] === 255 && gw[767] === 255);

  const gray = getLut("gray");
  let linear = true;
  for (let i = 0; i < LUT_SIZE; i++) {
    if (gray[i * 3] !== i || gray[i * 3 + 1] !== i || gray[i * 3 + 2] !== i) linear = false;
  }
  check("colormaps: gray is identity ramp (validates the 0..255 grid)", linear);

  const color = getLut("color");
  check("colormaps: color floor black, top white",
    color[0] === 0 && color[1] === 0 && color[2] === 0 &&
    color[765] === 255 && color[766] === 255 && color[767] === 255);

  const magma = getLut("magma");
  let monoLuma = true;
  let prev = -1;
  for (let i = 0; i < LUT_SIZE; i++) {
    const luma = magma[i * 3] * 0.299 + magma[i * 3 + 1] * 0.587 + magma[i * 3 + 2] * 0.114;
    if (luma < prev - 1e-9) monoLuma = false;
    prev = luma;
  }
  check("colormaps: magma luma is non-decreasing", monoLuma);

  check("colormaps: lutIndex clamps and rounds", lutIndex(-3) === 0 && lutIndex(9) === 255);
  check("colormaps: lutIndex(0.5) = 128", lutIndex(0.5) === 128, String(lutIndex(0.5)));

  check("colormaps: gate forces black",
    shade(0.1, { colormap: "gray", gate: 0.2 }).every((v) => v === 0));
  const g1 = shade(0.25, { colormap: "gray", gamma: 1 });
  const g2 = shade(0.25, { colormap: "gray", gamma: 2 });
  check("colormaps: gamma applied before LUT", g1[0] > g2[0], `${g1[0]} vs ${g2[0]}`);
  check("colormaps: gamma 2 on 0.25 lands at 0.0625 (~16)", near(g2[0], 16, 1), String(g2[0]));

  const rgba = buildRgba(Float64Array.from([0, 0.5, 1, 0.25]), 2, 2, { colormap: "gray" });
  check("colormaps: buildRgba size + alpha", rgba.length === 16 && rgba[3] === 255 && rgba[0] === 0);
}

// ------------------------------------------------------------------ 3. spectrum
{
  check("spectrum: AMP_FLOOR is -300 dBFS", near(magnitudeToDb(0), -300, 1e-9), String(AMP_FLOOR));
  check("spectrum: 1.0 -> 0 dB", near(magnitudeToDb(1), 0, 1e-12));
  check("spectrum: 0.5 -> -6.0206 dB", near(magnitudeToDb(0.5), -6.020599913, 1e-6));

  check("spectrum: norm floor", dbToNorm(-120, -120, 10) === 0);
  check("spectrum: norm ceiling", dbToNorm(10, -120, 10) === 1);
  check("spectrum: norm midpoint", near(dbToNorm(-55, -120, 10), 0.5, 1e-12));
  // Crossing the bounds must not throw or invert: 0 dB sits at 120/130 through the
  // reordered [-120, 10] range.
  check("spectrum: crossed bounds are ordered, not inverted",
    near(dbToNorm(0, 10, -120), 120 / 130, 1e-12), String(dbToNorm(0, 10, -120).toFixed(4)));

  check("spectrum: gate kills below threshold", magnitudeToNorm(1e-9, { lowDb: -120, highDb: 10, gateDb: -60 }) === 0);
  check("spectrum: above gate keeps its mapping", magnitudeToNorm(0.5, { lowDb: -120, highDb: 10, gateDb: -60 }) > 0);

  check("spectrum: hop = fft/overlap", hopFor(4096, 4) === 1024);
  check("spectrum: hop floor 1", hopFor(1024, 99) >= 1);

  const hn = makeWindow("hann", 1024);
  check("spectrum: periodic hann COLA sum = 2.0 at 75%", near(colaSum(hn, 256), 2.0, 1e-12));
  check("spectrum: periodic hann COLA sum = 1.0 at 50%", near(colaSum(hn, 512), 1.0, 1e-12));
  check("spectrum: closed form matches Σw/hop", near(hannColaGain(1024, 256), colaSum(hn, 256), 1e-12));

  const az = autoZoom(1024, 48000, 1200);
  check("spectrum: autoZoom picks 8192 / 51 overlap", az.fftSize === 8192 && az.overlap === 51,
    `${az.fftSize}/${az.overlap}`);

  const dw = derivativeWindow(Float64Array.from([0, 1, 2, 3, 4]));
  check("spectrum: derivative window of a ramp = 1", near(dw[1], 1, 1e-12) && near(dw[3], 1, 1e-12));

  // ---- reassignment, against a naive DFT of a real tone
  const N = 128;
  const nbins = N / 2 + 1;
  const w = makeWindow("hann", N);
  const dwin = derivativeWindow(w);

  function dft(x) {
    const re = new Float64Array(nbins);
    const im = new Float64Array(nbins);
    for (let k = 0; k < nbins; k++) {
      let sr = 0, si = 0;
      for (let i = 0; i < N; i++) {
        const a = (-2 * Math.PI * k * i) / N;
        sr += x[i] * Math.cos(a);
        si += x[i] * Math.sin(a);
      }
      re[k] = sr;
      im[k] = si;
    }
    return { re, im };
  }

  function tone(fBin) {
    const x = new Float64Array(N);
    for (let i = 0; i < N; i++) x[i] = Math.cos((2 * Math.PI * fBin * i) / N);
    const win = new Float64Array(N);
    const dwx = new Float64Array(N);
    for (let i = 0; i < N; i++) { win[i] = w[i] * x[i]; dwx[i] = dwin[i] * x[i]; }
    const X = dft(win);
    const D = dft(dwx);
    return { re: X.re, im: X.im, dwRe: D.re, dwIm: D.im };
  }

  check("spectrum: reassign scale = N/2π", near(reassignScale(nbins), N / (2 * Math.PI), 1e-12));

  const onBin = tone(20);
  const rOn = reassignFrame(onBin);
  check("spectrum: bin-centred tone stays on its bin", argmax(rOn.mags) === 20, `peak=${argmax(rOn.mags)}`);
  const rawSum = sum(Float64Array.from(onBin.re, (v, i) => Math.hypot(onBin.re[i], onBin.im[i])));
  check("spectrum: reassignment conserves energy", near(sum(rOn.mags), rawSum, 1e-9));

  const off = tone(20.6);
  const rOff = reassignFrame(off);
  check("spectrum: off-bin tone at 20.6 estimates δ=+0.6 at bin 20",
    near(rOff.deltas[20], 0.6, 0.12), `δ=${rOff.deltas[20].toFixed(3)}`);
  check("spectrum: off-bin energy concentrates on the true side (bin 21), not its mirror",
    argmax(rOff.mags) === 21 && rOff.mags[21] > 2 * Math.max(rOff.mags[19], rOff.mags[22]),
    `21=${rOff.mags[21].toFixed(1)} 19=${rOff.mags[19].toFixed(1)} 22=${rOff.mags[22].toFixed(1)}`);
}

// ------------------------------------------------------------------ 4. mutators
{
  const P = 8, C = 4;
  const amps = Float64Array.from({ length: P * C }, (_, i) => ((i % C) + 1) / C * 0.8);
  const freqsBase = Float64Array.from({ length: P }, (_, p) => 100 * (p + 1));
  const bank = makeBank({ amps, P, C, freqsBase, colTimes: Float64Array.from([0, 0.25, 0.5, 0.75]) });

  const before = Float64Array.from(bank.amps);
  const neutral = applyMutators(bank, defaultParams());

  let same = true;
  for (let i = 0; i < amps.length; i++) if (neutral.amps[i] !== amps[i]) same = false;
  check("mutators: neutral params are bit-exact identity", same);
  check("mutators: neutral freqs = broadcast base", neutral.freqs[0] === 100 && neutral.freqs[7 * C + 0] === 800);

  let untouched = true;
  for (let i = 0; i < amps.length; i++) if (bank.amps[i] !== before[i]) untouched = false;
  check("mutators: input bank is not mutated (stateless)", untouched);

  // denoise
  const dBank = makeBank({ amps: Float64Array.from([0.1, 0.6, 0.2, 0.9]), P: 1, C: 4 });
  const dOut = applyMutators(dBank, { denoise: 0.2 });
  check("mutators: denoise gate zeroes below threshold", dOut.amps[0] === 0);
  check("mutators: denoise rescales above threshold", near(dOut.amps[1], 0.5, 1e-12), String(dOut.amps[1]));
  check("mutators: denoise boundary is exactly 0", dOut.amps[2] === 0);

  // gain scale
  const gOut = applyMutators(dBank, { gainScale: 2 });
  check("mutators: gainScale 2 squares amplitude", near(gOut.amps[1], 0.36, 1e-12), String(gOut.amps[1]));

  // sharpen
  const sBank = makeBank({ amps: Float64Array.from([0, 0, 1, 0, 0, 0, 0, 0]), P: 8, C: 1 });
  const sOut = applyMutators(sBank, { sharpen: 1 });
  check("mutators: sharpen boosts an isolated peak", sOut.amps[2] > 1, String(sOut.amps[2].toFixed(3)));
  check("mutators: sharpen clamps at 1.5", sOut.amps[2] <= 1.5);

  // formant shift
  const rampAmps = Float64Array.from({ length: 8 }, (_, p) => p);
  const fBank = makeBank({ amps: rampAmps, P: 8, C: 1 });
  const fOut = applyMutators(fBank, { formantSemi: 12 });
  check("mutators: formant +12 halves the read index", near(fOut.amps[2], 0.5, 1e-12), String(fOut.amps[2]));
  check("mutators: formant +12 zeroes out-of-range partials", fOut.amps[0] === 0);

  // pluck
  const pBank = makeBank({
    amps: new Float64Array(P * C).fill(1), P, C,
    colTimes: Float64Array.from([0, 0.25, 0.5, 0.75]),
  });
  const pOut = applyMutators(pBank, { pluckMix: 1, pluckDecayS: 1.5 });
  check("mutators: pluck starts at 1 and decays", near(pOut.amps[0], 1, 1e-12) && pOut.amps[3] < pOut.amps[0]);
  check("mutators: pluck high partials decay faster",
    pOut.amps[7 * C + 3] < pOut.amps[0 * C + 3], `${pOut.amps[7 * C + 3].toFixed(4)} < ${pOut.amps[3].toFixed(4)}`);

  // filter
  const fltBank = makeBank({ amps: new Float64Array(P * C).fill(1), P, C, freqsBase });
  const lp = applyMutators(fltBank, { filterMode: "lp", filterCutoffHz: 200, filterSlope: 4 });
  check("mutators: lowpass attenuates highs more than lows",
    lp.amps[7 * C] < lp.amps[0 * C], `${lp.amps[7 * C].toExponential(2)} < ${lp.amps[0 * C].toExponential(2)}`);
  const hp = applyMutators(fltBank, { filterMode: "hp", filterCutoffHz: 200, filterSlope: 4 });
  check("mutators: highpass attenuates lows more than highs", hp.amps[0] < hp.amps[7 * C]);

  // phaser
  const ph = applyMutators(fltBank, { phaserMix: 1, phaserCycles: 1, phaserSpeedHz: 0 });
  let hasNull = false;
  for (let i = 0; i < ph.amps.length; i++) if (ph.amps[i] < 1e-12) hasNull = true;
  check("mutators: phaser mix=1 creates full notches", hasNull);

  // time blur
  const stepBank = makeBank({ amps: Float64Array.from([0, 0, 1, 1, 1, 1]), P: 1, C: 6 });
  const tb = applyMutators(stepBank, { blurAttack: 0.9 });
  check("mutators: time blur smooths an onset", tb.amps[2] < 1 && tb.amps[2] > 0, String(tb.amps[2].toFixed(3)));

  // determinism
  const a1 = applyMutators(bank, { sharpen: 0.5, blurHarm: 0.3, phaserMix: 0.4 });
  const a2 = applyMutators(bank, { sharpen: 0.5, blurHarm: 0.3, phaserMix: 0.4 });
  let det = true;
  for (let i = 0; i < a1.amps.length; i++) if (a1.amps[i] !== a2.amps[i]) det = false;
  check("mutators: deterministic for equal input", det);
}

// ------------------------------------------------------------------ 5. peaks
{
  const N = 1000;
  const sig = new Float64Array(N);
  for (let i = 0; i < N; i++) sig[i] = Math.sin((2 * Math.PI * i) / 37) * (0.2 + 0.8 * (i / N));

  const pk = buildPeakPyramid(sig, { bucketSize: 256 });
  check("peaks: bucket count = ceil(N/bucket)", pk.levels[0].min.length === 4, String(pk.levels[0].min.length));
  check("peaks: pyramid has multiple levels", pk.levelCount >= 3);

  let mergeOk = true;
  for (let L = 1; L < pk.levelCount; L++) {
    const lo = pk.levels[L];
    const hi = pk.levels[L - 1];
    for (let i = 0; i < lo.min.length; i++) {
      const a = 2 * i, b = a + 1;
      const expectMin = b < hi.min.length ? Math.min(hi.min[a], hi.min[b]) : hi.min[a];
      const expectMax = b < hi.max.length ? Math.max(hi.max[a], hi.max[b]) : hi.max[a];
      if (Math.abs(lo.min[i] - expectMin) > 1e-6) mergeOk = false;
      if (Math.abs(lo.max[i] - expectMax) > 1e-6) mergeOk = false;
      if (lo.rms[i] < lo.min[i] - 1e-6 || lo.rms[i] > lo.max[i] + 1e-6) mergeOk = false;
    }
  }
  check("peaks: merges preserve min/max and bound rms", mergeOk);

  // brute-force parity at level 0 on bucket-aligned ranges
  let bruteOk = true;
  for (let b = 0; b < 4; b++) {
    const s = b * 256, e = Math.min(N, s + 256);
    let lo = Infinity, hi = -Infinity;
    for (let i = s; i < e; i++) { if (sig[i] < lo) lo = sig[i]; if (sig[i] > hi) hi = sig[i]; }
    const env = columnEnvelope(pk, 0, s, e);
    if (Math.abs(env.min - lo) > 1e-6 || Math.abs(env.max - hi) > 1e-6) bruteOk = false;
  }
  check("peaks: level-0 envelope equals brute-force min/max", bruteOk);

  check("peaks: bucket size doubles per level", levelBucketSize(pk, 2) === 1024);
  check("peaks: spp <= bucket selects level 0", levelForSamplesPerPixel(pk, 100) === 0);
  check("peaks: spp 512 selects level 1", levelForSamplesPerPixel(pk, 512) === 1);
  check("peaks: huge spp clamps to last level",
    levelForSamplesPerPixel(pk, 1e9) === pk.levelCount - 1);

  const full = envelopeToPixel({ min: -1, max: 1 }, 100, "top-half");
  check("peaks: full scale fills the top half", full.top === 0 && full.bottom === 50, JSON.stringify(full));
  const quiet = envelopeToPixel({ min: 0, max: 0 }, 100, "top-half");
  check("peaks: silence draws nothing", quiet.bottom === 0);
  const centred = envelopeToPixel({ min: -1, max: 1 }, 101, "centered");
  check("peaks: centred mode is symmetric", near(centred.top + centred.bottom, 100, 1e-9), JSON.stringify(centred));

  const dc = envelopeAmplitude({ min: 0.9, max: 0.9001 });
  check("peaks: envelope uses both extremes (DC-safe)", near(dc, 0.9001, 1e-12));

  const cols = renderColumns(pk, { startSample: 0, endSample: N, width: 80, height: 60 });
  check("peaks: renderColumns is O(width)", cols.tops.length === 80 && cols.bottoms.length === 80);
  check("peaks: renderColumns picks a valid level", cols.level >= 0 && cols.level < pk.levelCount);
  check("peaks: samplesPerPixel reported", near(cols.samplesPerPixel, N / 80, 1e-12));
}

// ------------------------------------------------------------------ 6. exporters
{
  const left = Float64Array.from([0.5, -0.25, 1.0]);
  const right = Float64Array.from([0.125, 0.75, -1.0]);
  const wav = buildFloat32StereoWav({ left, right, sampleRate: 48000 });
  const hdr = readWavHeader(wav);

  check("exporters: RIFF/WAVE envelope", hdr.riff === "RIFF" && hdr.wave === "WAVE");
  check("exporters: wFormatTag = 3 (IEEE float)", hdr.formatTag === 3);
  check("exporters: stereo / 32-bit", hdr.channels === 2 && hdr.bitsPerSample === 32);
  check("exporters: sample rate preserved", hdr.sampleRate === 48000);
  check("exporters: data chunk = frames*8", hdr.dataBytes === 24 && hdr.fileBytes === 44 + 24);
  check("exporters: RIFF size = file - 8", hdr.riffSize === hdr.fileBytes - 8);

  const dv = new DataView(wav.buffer);
  check("exporters: samples round-trip as float32",
    dv.getFloat32(44, true) === 0.5 && dv.getFloat32(48, true) === 0.125 &&
    dv.getFloat32(52, true) === -0.25);

  // dual-plane header + column-major payload
  const P = 2, C = 3;
  const amps = Float64Array.from([0.1, 0.2, 0.3, 0.4, 0.5, 0.6]); // [p*C+c]
  const pitch = Float64Array.from([0, 1, 2, 3, 4, 5]).map((v) => v * 0.1);
  const dp = buildDualPlaneWav({ amps, pitchOct: pitch, P, C, duration: 3.2, f0: 65.41 });
  const dpHdr = readWavHeader(dp);

  check("exporters: dual-plane is float32 stereo", dpHdr.formatTag === 3 && dpHdr.channels === 2);
  check("exporters: dual-plane frame count = 8 + P*C",
    dpHdr.dataBytes === (8 + P * C) * 8, String(dpHdr.dataBytes));

  const ddv = new DataView(dp.buffer);
  check("exporters: magic float = 0.516125", near(ddv.getFloat32(44, true), DUAL_PLANE_MAGIC, 1e-6));
  check("exporters: version = 2.0", near(ddv.getFloat32(48, true), DUAL_PLANE_VERSION, 1e-6));
  check("exporters: P/1024 in frame 1", near(ddv.getFloat32(52, true), P / 1024, 1e-9));
  check("exporters: C/1024 in frame 1 right", near(ddv.getFloat32(56, true), C / 1024, 1e-9));
  check("exporters: duration/64 in frame 2", near(ddv.getFloat32(60, true), 3.2 / 64, 1e-6));
  check("exporters: f0/1024 in frame 2 right", near(ddv.getFloat32(64, true), 65.41 / 1024, 1e-6));

  // payload starts at frame 8, column-major: c=0 → p=0,1 ; c=1 → p=0,1 ...
  const payloadBase = 44 + 8 * 8;
  check("exporters: payload is column-major (c outer, p inner)",
    near(ddv.getFloat32(payloadBase, true), amps[0], 1e-6) &&
    near(ddv.getFloat32(payloadBase + 8, true), amps[1 * C + 0], 1e-6) &&
    near(ddv.getFloat32(payloadBase + 16, true), amps[0 * C + 1], 1e-6),
    `[0]=${ddv.getFloat32(payloadBase, true)}`);

  // wavetable chunk
  const withChunk = appendWavetableChunk(wav);
  const chunkAt = wav.length;
  const tag = String.fromCharCode(...withChunk.subarray(chunkAt, chunkAt + 4));
  check("exporters: chunk tag is 'clm '", tag === "clm ");
  const chunkLen = new DataView(withChunk.buffer).getUint32(chunkAt + 4, true);
  check("exporters: chunk length is even", chunkLen % 2 === 0);
  const body = new TextDecoder().decode(withChunk.subarray(chunkAt + 8, chunkAt + 8 + chunkLen));
  check("exporters: frame size declared as <!>2048", body.startsWith(`<!>${String(CLM_FRAME_SIZE).padStart(4, "0")}`), body.slice(0, 24));
  const newHdr = readWavHeader(withChunk);
  check("exporters: RIFF size fixed up after append", newHdr.riffSize === withChunk.length - 8);
  check("exporters: append does not mutate input", wav.length === 44 + 24);

  let threw = false;
  try { appendWavetableChunk(new Uint8Array(4)); } catch { threw = true; }
  check("exporters: rejects non-RIFF input", threw);
}

// ------------------------------------------------------------------ summary
console.log(failures === 0 ? "\nAll salvage checks passed." : `\n${failures} salvage check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
