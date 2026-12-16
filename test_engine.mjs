// Engine / level-model tests. Zero dependencies: `node test_engine.mjs`
import { AdditiveCore, applySoftKnee, renderTimeline, CORE_VERSION } from "./src/engine/additive-core.js";
import { LevelModel, meanColumnEnergy, effectivePartials, CREST_MAX, calibrationGain } from "./src/engine/level.js";
import { makeTimeline, validateTimeline, timelineDuration, timelineSamples } from "./src/engine/timeline.js";
import { CHANNEL_PROFILES, PROFILE_IDS, getProfile, gaborBudget } from "./src/engine/profiles.js";
import { WINDOW_NAMES, makeWindow, makeDerivativeWindow, sineReferenceScale } from "./src/engine/windows.js";
import { PALETTE_NAMES, getLut, shade, buildRgba } from "./src/engine/colormaps.js";
import { buildPeakPyramid, renderColumns } from "./src/engine/peaks.js";
import {
  computeStftViewport, fftInPlace, reassignFrame, freqAtNormY, normYForFreq,
  magnitudeToDb, dbToNorm,
} from "./src/engine/stft.js";
import {
  quantizePcm, splitCavity, encodeBitWaveHex, registerToPcm, evaluateTrackBus,
  resolveLatticePull, resolveCavityRatio,
} from "./src/engine/tracks.js";
import {
  octaveTileHex, allwaveEndomorphismWeights, applyKleinV4ToPlane, applyPFamilyRotation,
  CANONICAL_SIN_HEX, CANONICAL_COS_HEX,
} from "./src/agent/triad.mjs";
import { buildFreqGrid, rgbaToConditionedPlane, conditionFrameSequence } from "./js/dsp.js";

let failures = 0;
function check(name, cond, detail = "") {
  if (cond) console.log(`[PASS] ${name}${detail ? " (" + detail + ")" : ""}`);
  else { failures++; console.log(`[FAIL] ${name}${detail ? " (" + detail + ")" : ""}`); }
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// ------------------------------------------------------------------ fixtures
const P = 64, C = 4, SLOT = 0.05, SR = 48000;
const freqs = Float64Array.from({ length: P }, (_, i) => 100 * Math.pow(1.05, i));

function constPlane(a) { return Float32Array.from({ length: P * C }, () => a); }
function rampPlane(scale) {
  const pl = new Float32Array(P * C);
  for (let p = 0; p < P; p++) for (let c = 0; c < C; c++) pl[p * C + c] = scale * (p / P);
  return pl;
}

const planes = [constPlane(0.2), rampPlane(1), constPlane(0.8), rampPlane(0.5)];
const tl = makeTimeline({ P, C, slotDur: SLOT, freqs, planes });

// ------------------------------------------------------------------ 1. level model
{
  const e = meanColumnEnergy(constPlane(0.2), P, C);
  check("level: constant plane energy = P·a²", near(e, P * 0.04, 1e-5), `energy=${e.toFixed(4)}`);

  const model = new LevelModel({ P, C, planes: [constPlane(0.2)] });
  const rms = model.slotRms(0);
  const want = Math.sqrt(0.5 * P * 0.04);
  check("level: rms = sqrt(½·Σa²)", near(rms, want, 1e-6), `${rms.toFixed(4)} vs ${want.toFixed(4)}`);

  const scaled = new LevelModel({ P, C, planes: [constPlane(0.4)] });
  check("level: amplitude ×2 scales RMS ×2 exactly", near(scaled.slotRms(0), rms * 2, 1e-6));

  const neff = effectivePartials(constPlane(0.5), P, C);
  check("level: effective partials of a flat plane = P", near(neff, P, 1e-6), `neff=${neff.toFixed(1)}`);
}

// ------------------------------------------------------------------ 2. trim equalisation
{
  const model = new LevelModel({ P, C, planes });
  const before = model.predict().slotDb;
  const spreadBefore = Math.max(...before) - Math.min(...before);

  const trim = model.gainTrim(); // relative: equalise to the median slot
  const trimmed = new LevelModel({
    P, C,
    planes: planes.map((pl, i) => {
      const out = new Float32Array(pl.length);
      for (let k = 0; k < pl.length; k++) out[k] = pl[k] * trim[i];
      return out;
    }),
  });
  const after = trimmed.predict().slotDb;
  const spreadAfter = Math.max(...after) - Math.min(...after);

  check("trim: spread shrinks to < 0.01 dB", spreadAfter < 0.01, `${spreadBefore.toFixed(2)} dB -> ${spreadAfter.toFixed(4)} dB`);
  const target = after.reduce((a, b) => a + b, 0) / after.length;
  check("trim: every slot lands on the same level", after.every((d) => near(d, target, 0.01)), `mean=${target.toFixed(3)} dB`);
}

// ------------------------------------------------------------------ 3. calibration gain
{
  const model = new LevelModel({ P, C, planes });
  const g = calibrationGain(model, { ceiling: 0.89 });
  const peak = CREST_MAX * model.totalRms();
  check("calibration gain puts estimated peak at the ceiling", near(peak * g, 0.89, 1e-6), `gain=${g.toFixed(4)}`);
}

// ------------------------------------------------------------------ 4. timeline validation
{
  check("timeline: valid timeline has no errors", validateTimeline(tl).length === 0);
  check("timeline: duration = slots × slotDur", near(timelineDuration(tl), 4 * SLOT, 1e-12), `${timelineDuration(tl)}s`);
  check("timeline: samples = slots × round(slotDur·sr)", timelineSamples(tl, SR) === 4 * Math.round(SLOT * SR));

  const badP = validateTimeline({ ...tl, P: 0 });
  const badLen = validateTimeline({ ...tl, planes: [new Float32Array(3)] });
  const badGain = validateTimeline({ ...tl, slotGain: new Float32Array(2) });
  check("timeline: rejects P=0", badP.length > 0);
  check("timeline: rejects wrong plane length", badLen.length > 0);
  check("timeline: rejects wrong slotGain length", badGain.length > 0);
}

// ------------------------------------------------------------------ 5. determinism
{
  const cfg = { P, C, sr: SR, slotDur: SLOT, freqs, gain: 1, slotGain: Float32Array.from([1, 0.5, 2, 0.75]) };
  const a = new AdditiveCore(cfg); a.setPlanes(planes);
  const one = new Float32Array(a.totalSamples);
  a.render(one, 0, one.length);

  let allOk = true;
  for (const block of [1, 7, 128, 1000]) {
    const b = new AdditiveCore(cfg); b.setPlanes(planes);
    const buf = new Float32Array(b.totalSamples);
    for (let o = 0; o < buf.length; o += block) {
      const len = Math.min(block, buf.length - o);
      b.render(buf.subarray(o, o + len), o, len);
    }
    for (let i = 0; i < buf.length; i++) if (buf[i] !== one[i]) { allOk = false; break; }
    if (!allOk) break;
  }
  check("core: bit-identical across block sizes with slotGain", allOk);
  check("core: version is exported", CORE_VERSION === 2, `v${CORE_VERSION}`);
}

// ------------------------------------------------------------------ 6. slotGain semantics
{
  const cfg = { P, C, sr: SR, slotDur: SLOT, freqs, gain: 1, slotGain: Float32Array.from([1, 0, 1, 0]) };
  const c = new AdditiveCore(cfg); c.setPlanes(planes);
  const buf = new Float32Array(c.totalSamples);
  c.render(buf, 0, buf.length);
  const len = Math.round(SLOT * SR);
  let silent = 0, loud = 0;
  for (let i = len; i < 2 * len; i++) silent = Math.max(silent, Math.abs(buf[i]));
  for (let i = 0; i < len; i++) loud = Math.max(loud, Math.abs(buf[i]));
  check("core: slotGain 0 silences exactly that slot", silent === 0 && loud > 1e-4, `silent=${silent} loud=${loud.toFixed(4)}`);
}

// ------------------------------------------------------------------ 7. soft knee
{
  const buf = Float32Array.from([0.1, -0.5, 0.7, 2, -4, 0.0]);
  applySoftKnee(buf, buf.length, 0.7, 1);
  check("knee: unity below threshold", near(buf[0], 0.1, 1e-6) && near(buf[1], -0.5, 1e-6));
  check("knee: continuous at threshold", near(buf[2], 0.7, 1e-6), buf[2].toFixed(6));
  check("knee: bounded by ceiling", Math.abs(buf[3]) <= 1 && Math.abs(buf[4]) <= 1, `${buf[3].toFixed(3)}, ${buf[4].toFixed(3)}`);
  check("knee: preserves sign", buf[3] > 0 && buf[4] < 0);
}

// ------------------------------------------------------------------ 8. render path
{
  const buf = renderTimeline(tl, { sampleRate: SR, gain: 1, kneeThreshold: 0.7 });
  check("render: length matches timeline", buf.length === timelineSamples(tl, SR), `${buf.length}`);
  let peak = 0;
  for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]));
  check("render: never exceeds the ceiling", peak <= 1.0000001, `peak=${peak.toFixed(4)}`);
}

// ------------------------------------------------------------------ 9. Phase 1: unclamped partials, profiles, sparse outline
{
  const f1024 = buildFreqGrid({ partials: 1024, sr: 48000, fMinHz: 200, fMaxHz: 12000, freqScale: "linear" });
  const f2048 = buildFreqGrid({ partials: 2048, sr: 48000, fMinHz: 200, fMaxHz: 12000, freqScale: "linear" });
  check("dsp: supports 1024 and 2048 partials without 516 clamp", f1024.length === 1024 && f2048.length === 2048);
  check("dsp: linear freq grid is uniformly spaced", near(f1024[512] - f1024[511], f1024[1] - f1024[0], 1e-6));

  check("profiles: 4 canonical channel profiles exist", PROFILE_IDS.length === 4 && getProfile("radio-narrow").freqAxis === "linear");
  const radio = getProfile("radio-narrow");
  const budget = gaborBudget({ rows: radio.rows, cols: radio.cols, slotDur: radio.slotDur, bandwidthHz: radio.bandwidthHz });
  check("profiles: radio-narrow stays within Gabor bound", budget.withinLimit, `${budget.pixelRate.toFixed(0)}/${budget.bandwidthHz} Hz`);

  // Dense synthetic photo with bright geometric disc + soft background -> outline concentrates energy into ~4-8% fill
  const W = 128, H = 128;
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = x - 64, dy = y - 64;
      const dist = Math.hypot(dx, dy);
      const bg = 90 + 40 * Math.sin(x * 0.08) * Math.cos(y * 0.08);
      const lum = dist < 38 ? 225 : bg;
      const o = (y * W + x) * 4;
      rgba[o] = lum; rgba[o + 1] = lum; rgba[o + 2] = lum; rgba[o + 3] = 255;
    }
  }
  const cfg = { partials: 128, sr: 48000, fMinHz: 300, fMaxHz: 8000, freqScale: "linear", slotDurationS: 1.0, pps: 32, featherMs: 0 };
  const rawPl = rgbaToConditionedPlane(rgba, W, H, cfg, "pos", "raw", true).plane;
  const outPl = rgbaToConditionedPlane(rgba, W, H, cfg, "pos", "outline", true).plane;
  const neffRaw = effectivePartials(rawPl, 128, 32);
  const neffOut = effectivePartials(outPl, 128, 32);
  const snrGainDb = 10 * Math.log10(neffRaw / Math.max(1e-6, neffOut));
  check("outline: achieves >= +10 dB sparse contour SNR gain", snrGainDb >= 10.0, `+${snrGainDb.toFixed(2)} dB (neff ${neffRaw.toFixed(1)} -> ${neffOut.toFixed(1)})`);

  const seq = conditionFrameSequence(
    [{ width: W, height: H, rgba }, { width: W, height: H, rgba }],
    cfg, { condMode: "outline", breathing: false, pilots: true }
  );
  check("conditionFrameSequence: pilots light row 0 and row P-1", seq.planes[0][0] >= 0.7 && seq.planes[0][(128 - 1) * 32] >= 0.7);
}

// ------------------------------------------------------------------ 10. Phase 2: quadrature core & pitch-invariant live speed
{
  const freqsSingle = Float64Array.from([1000]);
  const onePlane = Float32Array.from({ length: 4 }, () => 1);
  const zeroPlane = Float32Array.from({ length: 4 }, () => 0);

  // Cosine vs Sine orthogonality
  const coreSin = new AdditiveCore({ P: 1, C: 4, sr: SR, slotDur: 0.05, freqs: freqsSingle, gain: 1, fadeMs: 0, quadratureMode: "iq" });
  coreSin.setPlanes([onePlane], [zeroPlane]);
  const bufSin = new Float32Array(coreSin.totalSamples);
  coreSin.render(bufSin, 0, bufSin.length);

  const coreCos = new AdditiveCore({ P: 1, C: 4, sr: SR, slotDur: 0.05, freqs: freqsSingle, gain: 1, fadeMs: 0, quadratureMode: "iq" });
  coreCos.setPlanes([zeroPlane], [onePlane]);
  const bufCos = new Float32Array(coreCos.totalSamples);
  coreCos.render(bufCos, 0, bufCos.length);

  let dot = 0, eSin = 0, eCos = 0;
  for (let i = 0; i < bufSin.length; i++) {
    dot += bufSin[i] * bufCos[i];
    eSin += bufSin[i] * bufSin[i];
    eCos += bufCos[i] * bufCos[i];
  }
  const corr = Math.abs(dot) / Math.sqrt(eSin * eCos);
  check("quadrature: cos and sin carriers are orthogonal", corr < 1e-3, `|corr|=${corr.toExponential(2)}`);

  // Parseval energy for combined I/Q
  const iqModel = new LevelModel({ P: 1, C: 4, planes: [onePlane], cosPlanes: [onePlane] });
  const coreIQ = new AdditiveCore({ P: 1, C: 4, sr: SR, slotDur: 0.05, freqs: freqsSingle, gain: 1, fadeMs: 0, quadratureMode: "iq" });
  coreIQ.setPlanes([onePlane], [onePlane]);
  const bufIQ = new Float32Array(coreIQ.totalSamples);
  coreIQ.render(bufIQ, 0, bufIQ.length);
  let ss = 0;
  for (let i = 0; i < bufIQ.length; i++) ss += bufIQ[i] * bufIQ[i];
  const measRms = Math.sqrt(ss / bufIQ.length);
  check("quadrature: Parseval RMS matches sqrt(0.5*(x^2+y^2))", near(measRms, iqModel.slotRms(0), 0.01), `${measRms.toFixed(4)} vs ${iqModel.slotRms(0).toFixed(4)}`);

  // Pulse mode: slot 1 is shifted by pi/2 from slot 0 (orthogonal to slot 0)
  const corePulse = new AdditiveCore({ P: 1, C: 4, sr: SR, slotDur: 0.05, freqs: freqsSingle, gain: 1, fadeMs: 0, quadratureMode: "pulse" });
  corePulse.setPlanes([onePlane, onePlane]);
  const bufPulse = new Float32Array(corePulse.totalSamples);
  corePulse.render(bufPulse, 0, bufPulse.length);
  const sLen = corePulse.slotLen;
  let pDot = 0, pE0 = 0, pE1 = 0;
  for (let i = 0; i < sLen; i++) {
    pDot += bufPulse[i] * bufPulse[sLen + i];
    pE0 += bufPulse[i] * bufPulse[i];
    pE1 += bufPulse[sLen + i] * bufPulse[sLen + i];
  }
  check("quadrature pulse: slot 0 and slot 1 are pi/2 orthogonal", Math.abs(pDot) / Math.sqrt(pE0 * pE1) < 1e-3);

  // Stereo analytic signal: L = cos, R = sin
  const outL = new Float32Array(sLen), outR = new Float32Array(sLen);
  coreIQ.renderStereo(outL, outR, 0, sLen);
  let stereoDiff = 0;
  for (let i = 0; i < sLen; i++) stereoDiff = Math.max(stereoDiff, Math.abs(outL[i] - bufCos[i]), Math.abs(outR[i] - bufSin[i]));
  check("quadrature stereo: L=cos and R=sin match mono components", stereoDiff < 1e-6, `maxDiff=${stereoDiff}`);

  // Pitch-invariant speed stretch: speed=0.5 doubles duration without changing frequency
  const coreSlow = new AdditiveCore({ P: 1, C: 4, sr: SR, slotDur: 0.05, freqs: freqsSingle, gain: 1, fadeMs: 0, speed: 0.5 });
  coreSlow.setPlanes([onePlane]);
  check("speed: 0.5x doubles totalSamples", coreSlow.totalSamples === sLen * 2, `${coreSlow.totalSamples} vs ${sLen * 2}`);
  const bufSlow = new Float32Array(coreSlow.totalSamples);
  coreSlow.render(bufSlow, 0, bufSlow.length);
  let pitchDiff = 0;
  for (let i = 0; i < sLen; i++) pitchDiff = Math.max(pitchDiff, Math.abs(bufSlow[i] - bufSin[i]));
  check("speed: pitch is invariant under 0.5x time stretch", pitchDiff === 0, `maxDiff=${pitchDiff}`);
}

// ------------------------------------------------------------------ 9. Slice A analysis core (windows, palettes, peaks, dBFS STFT)
{
  check("windows: 12 named analysis windows exposed", WINDOW_NAMES.length === 12, WINDOW_NAMES.join(","));
  const wHann = makeWindow("hann", 1024);
  const wBH = makeWindow("blackmanHarris", 1024);
  check("windows: periodic hann endpoints & peak", wHann[0] === 0 && near(wHann[512], 1, 1e-12));
  check("windows: sineReferenceScale normalizes Hann to 4/N", near(sineReferenceScale(wHann), 4 / 1024, 1e-12));
  check("windows: blackmanHarris has ~0.35875 mean", near(2 / (1024 * sineReferenceScale(wBH)), 0.35875, 1e-5));

  check("colormaps: 10 palettes (allwave_emerald + spectrolite + 8 salvaged)", PALETTE_NAMES.length === 10, PALETTE_NAMES.join(","));
  const gray = getLut("gray");
  check("colormaps: gray LUT is exact 0..255 identity ramp", gray[0] === 0 && gray[128 * 3] === 128 && gray[255 * 3] === 255);
  const gated = shade(0.2, { colormap: "gray", gate: 0.25 });
  check("colormaps: gate forces black below threshold", gated[0] === 0 && gated[1] === 0 && gated[2] === 0);
  const gam = shade(0.25, { colormap: "gray", gamma: 2 });
  check("colormaps: gamma applied before LUT", Math.abs(gam[0] - 16) <= 1, `r=${gam[0]}`);
  const rgba = buildRgba(new Float32Array([0, 0.5, 1, 0.25]), 2, 2, { colormap: "harmor_thermal", gamma: 0.85 });
  check("colormaps: buildRgba produces w*h*4 RGBA", rgba.length === 16 && rgba[3] === 255 && rgba[11] === 255);

  // Full-scale 1500 Hz bin-centred sine at 48 kHz (bin = 1500 / (48000/1024) = 32 exact)
  const N = 4096;
  const sine = new Float32Array(N);
  const fTone = 1500;
  for (let i = 0; i < N; i++) sine[i] = Math.sin((2 * Math.PI * fTone * i) / SR);

  const stftLin = computeStftViewport(sine, SR, {
    fftSize: 1024, windowName: "hann", freqScale: "linear",
    fMinHz: 0, fMaxHz: 6000, lowDb: -80, highDb: 0, outW: 16, outH: 129,
  });
  // Row for 1500 Hz in [0..6000] linear: u = 1500/6000 = 0.25 => y = (1 - 0.25) * 128 = 96
  const midX = 8;
  const toneDb = stftLin.db[96 * 16 + midX];
  check("stft: full-scale bin-centred sine reads ~0.0 dBFS", near(toneDb, 0, 0.15), `${toneDb.toFixed(3)} dBFS`);

  // Blackman-Harris suppresses distant sidelobes below -85 dBFS
  const stftBH = computeStftViewport(sine, SR, {
    fftSize: 1024, windowName: "blackmanHarris", freqScale: "linear",
    fMinHz: 0, fMaxHz: 6000, lowDb: -100, highDb: 0, outW: 16, outH: 129,
  });
  const farDb = stftBH.db[20 * 16 + midX]; // ~5062 Hz, far from 1500 Hz
  check("stft: Blackman-Harris sidelobe floor < -85 dBFS", farDb < -85, `${farDb.toFixed(1)} dBFS`);

  // Frequency reassignment sign test: off-bin tone at 20.6 bins -> concentrates at bin 21
  const rn = 256;
  const rWin = makeWindow("hann", rn);
  const rDwin = makeDerivativeWindow(rWin);
  const re = new Float64Array(rn), im = new Float64Array(rn);
  const dwRe = new Float64Array(rn), dwIm = new Float64Array(rn);
  for (let i = 0; i < rn; i++) {
    const s = Math.sin((2 * Math.PI * 20.6 * i) / rn);
    re[i] = s * rWin[i];
    dwRe[i] = s * rDwin[i];
  }
  fftInPlace(re, im);
  fftInPlace(dwRe, dwIm);
  const reas = reassignFrame({ re, im, dwRe, dwIm, nbins: rn / 2 + 1 });
  check("stft: reassignment shifts 20.6-bin tone onto bin 21 (not 19)", reas.mags[21] > reas.mags[20] * 10 && reas.mags[19] < reas.mags[21] * 1e-3, `b21=${reas.mags[21].toFixed(1)} b19=${reas.mags[19].toFixed(2)}`);

  // Axis mapping round-trip
  for (const scale of ["linear", "log"]) {
    const hz = freqAtNormY(0.42, 40, 16000, scale);
    const uBack = normYForFreq(hz, 40, 16000, scale);
    check(`stft: ${scale} freq axis round-trips`, near(uBack, 0.42, 1e-9), `${hz.toFixed(1)} Hz -> ${uBack.toFixed(6)}`);
  }

  // Peak pyramid: overview vs sub-bucket exact zoom
  const pyr = buildPeakPyramid(sine, { bucketSize: 256 });
  const colsFull = renderColumns(pyr, { startSample: 0, endSample: N, width: 32, samples: sine });
  check("peaks: pyramid captures full-scale ±1 sine envelope", colsFull.max[16] > 0.99 && colsFull.min[16] < -0.99);
  const colsZoom = renderColumns(pyr, { startSample: 100, endSample: 120, width: 40, samples: sine });
  check("peaks: sub-pixel zoom reports spp < 1 (sample-floor regime)", colsZoom.samplesPerPixel < 1, `spp=${colsZoom.samplesPerPixel.toFixed(2)}`);
  check("dBFS helpers: -6.02 dB at 0.5 and bounds ordering", near(magnitudeToDb(0.5), -6.0206, 1e-3) && near(dbToNorm(-40, 0, -80), 0.5, 1e-6));
}

// ------------------------------------------------------------------ 10. Slice B track bus, cavity split, quantization & duality
{
  const N = 2048;
  const sig = new Float32Array(N);
  for (let i = 0; i < N; i++) sig[i] = Math.sin((2 * Math.PI * 12 * i) / N);

  // Lossless Cavity (±r) conservation: cavity + shell === sig identically
  const sp = splitCavity(sig, 0.7);
  let maxErr = 0, maxCav = 0;
  for (let i = 0; i < N; i++) {
    maxErr = Math.max(maxErr, Math.abs((sp.cavity[i] + sp.shell[i]) - sig[i]));
    maxCav = Math.max(maxCav, Math.abs(sp.cavity[i]));
  }
  check("cavity: cavity + shell === original (bit-exact lossless split)", maxErr < 1e-6, `maxErr=${maxErr}`);
  check("cavity: cavity is strictly bounded by ±r", maxCav <= 0.700001 && sp.stats.shellRatio > 0.2, `shellRatio=${(sp.stats.shellRatio * 100).toFixed(1)}%`);

  // 4-bit BitWave quantization + proportional Attraction kappa
  const q4 = quantizePcm(sig, 4, 1);
  const distinct = new Set(Array.from(q4, (v) => v.toFixed(4)));
  check("quantize: 4-bit snaps to <= 16 BitWave hex levels", distinct.size <= 16 && distinct.size >= 8, `levels=${distinct.size}`);
  const qHalf = quantizePcm(sig, 4, 0.5);
  check("quantize: kappa=0.5 is exact midpoint blend between dry and 4-bit", near(qHalf[10], 0.5 * (sig[10] + q4[10]), 1e-6));

  // Polarity-inversion Null Test (A + (-A) === 0, and busMode='null' on identical A,B === 0)
  const nullMix = evaluateTrackBus({
    trackA: { samples: sig, mute: false, solo: false, invert: false, gain: 1 },
    trackB: { samples: sig, mute: false, solo: false, invert: true, gain: 1 },
    busMode: "mix",
  });
  check("tracks: polarity inversion Ø on Track B achieves exact null", nullMix.meters.out.peak === 0, `peak=${nullMix.meters.out.peak}`);

  const nullDiff = evaluateTrackBus({
    trackA: { samples: sig },
    trackB: { samples: q4 },
    busMode: "null",
  });
  check("tracks: null bus (32f - 4-bit) isolates quantization residual", nullDiff.meters.Z.peak > 0.01 && nullDiff.meters.Z.peak < 0.15, `resPeak=${nullDiff.meters.Z.peak.toFixed(4)}`);

  // Solo routing
  const soloB = evaluateTrackBus({
    trackA: { samples: sig, solo: false },
    trackB: { samples: q4, solo: true },
    busMode: "null",
  });
  check("tracks: Solo B monitors Track B directly", soloB.soloActive && near(soloB.output[7], q4[7], 1e-6));

  // BitWave Waveform Duality (Cylinder vs Sphere envelope) + 4-state cavity hex encoding
  const cyl = registerToPcm("8ADEFEDA85210125", 2048, SR, { freqHz: 220, geometry: "cylinder" });
  const sph = registerToPcm("8ADEFEDA85210125", 2048, SR, { freqHz: 220, geometry: "sphere", slotSamples: 2048 });
  check("duality: cylinder stays steady at edges while sphere tapers to 0", Math.abs(sph[0]) < 1e-6 && Math.abs(sph[1024]) > 0.1 && Math.abs(cyl[5]) > 0.01);
  const hexCav = encodeBitWaveHex(sig, { nibbles: 16, mode: "cavity", r: 0.7 });
  check("cavity: 4-state hex comparator produces 16-nibble string from {0,4,B,F}", hexCav.length === 16 && /^[04BF]+$/.test(hexCav), hexCav);

  // Chime cross-pollination laws: Attract κ vs latticePull, radial cosine, octave tiling, endomorphism, Klein V4
  check("triad: resolveLatticePull prefers explicit latticePull & inverts Chime kappa",
    near(resolveLatticePull({ kappa: 0.9, latticePull: 0.2 }), 0.2, 1e-6)
    && near(resolveLatticePull({ kappa: 0.8 }), 0.2, 1e-6));
  const cavR = resolveCavityRatio({ r: 0.75, R: 1.25 });
  check("triad: resolveCavityRatio satisfies sin²ψ + cos²ψ = 1",
    near(cavR.sinPsi, 0.6, 1e-6) && near(cavR.cosPsi, 0.8, 1e-6) && near(cavR.sinPsi ** 2 + cavR.cosPsi ** 2, 1, 1e-6));

  const oct64 = octaveTileHex(CANONICAL_SIN_HEX, 2, 256);
  check("triad: octaveTileHex 256b k=2 tiles canonical 64b sin/cos 4x via repunit",
    oct64.atomHex === CANONICAL_SIN_HEX && oct64.cosAtomHex === CANONICAL_COS_HEX
    && oct64.tiledHex === CANONICAL_SIN_HEX.repeat(4) && oct64.cosTiledHex === CANONICAL_COS_HEX.repeat(4));
  const octE7 = octaveTileHex("E7", 5, 256);
  check("triad: octaveTileHex 256b k=5 tiles 8b E7 via 01..01 repunit",
    octE7.atomHex === "E7" && octE7.repunitHex === "01".repeat(32) && octE7.tiledHex === "E7".repeat(32));

  const endoHalf = allwaveEndomorphismWeights(1.0, 0.5);
  const endoFlat = allwaveEndomorphismWeights(1.0, 1.0);
  const endo3D = allwaveEndomorphismWeights(0.0, 1.0);
  check("triad: Quadrature Endomorphism cos²(πμ/2)+sin²(πμ/2)=1 & 3D unwind",
    near(endoHalf.quadratureSum, 1.0, 1e-6) && near(endoHalf.waveGain, Math.SQRT1_2, 1e-5)
    && endoFlat.waveGain === 0 && endoFlat.sliceGain === 1 && endo3D.waveGain === 1);

  const tinyPlane = new Float32Array([1, 0, 0, 0]);
  const kv4 = applyKleinV4ToPlane(tinyPlane, 2, 2, { twinMode: "both", phaseRad: 0 });
  check("triad: Klein V4 reflects conjugate Y & antipodal XY with real trace E_+",
    kv4.conj[2] === 1 && kv4.anti[3] === 1 && near(kv4.realTrace[0], 0.5, 1e-6) && near(kv4.realTrace[2], 0.5, 1e-6));

  const rot90 = applyPFamilyRotation(1, 0, [[0, -1], [1, 0]]);
  check("triad: P-Family unitary iqMatrix rotates (1,0) -> (0,1)",
    near(rot90.cos, 0, 1e-6) && near(rot90.sin, 1, 1e-6));
}

// ---------------------------------------------------------------- live keyboard renderLive (pitch, glide, Nyquist, env)
{
  const sr = 48000;
  const P = 4, C = 8, slotDur = 0.25;
  const freqs = new Float32Array([440, 880, 1760, 16000]);
  const plane = new Float32Array(P * C);
  for (let c = 0; c < C; c++) plane[0 * C + c] = 1; // single 440 Hz tone on row 0
  const core = new AdditiveCore({ P, C, sr, slotDur, freqs, gain: 1, fadeMs: 0 });
  core.setPlanes([plane]);

  // 1. Octave up (pitch = 2.0) -> 880 Hz zero-crossings should be ~2x 440 Hz
  const n = 4800; // 100 ms
  const out1x = new Float32Array(n);
  core.resetLivePhase();
  core.renderLive(out1x, 0, n, { pitch: 1, targetPitch: 1, glideAlpha: 1, env: 1, targetEnv: 1, envAlpha: 1, loop: true });
  const out2x = new Float32Array(n);
  core.resetLivePhase();
  core.renderLive(out2x, 0, n, { pitch: 2, targetPitch: 2, glideAlpha: 1, env: 1, targetEnv: 1, envAlpha: 1, loop: true });
  const countUpCrossings = (buf) => {
    let z = 0;
    for (let i = 1; i < buf.length; i++) if (buf[i - 1] <= 0 && buf[i] > 0) z++;
    return z;
  };
  const z1 = countUpCrossings(out1x); // ~44
  const z2 = countUpCrossings(out2x); // ~88
  check("live: pitch=2.0 transposes 440Hz -> 880Hz cleanly", Math.abs(z1 - 44) <= 1 && Math.abs(z2 - 88) <= 1, `z1=${z1} z2=${z2}`);

  // 2. Smooth portamento glide moves pitch continuously without discontinuity
  const glideState = { pitch: 2.0, targetPitch: 1.0, glideAlpha: 0.001, env: 1, targetEnv: 1, envAlpha: 1, loop: true };
  const outGlide = new Float32Array(n);
  core.resetLivePhase();
  core.renderLive(outGlide, 0, n, glideState);
  let maxStep = 0;
  for (let i = 1; i < n; i++) maxStep = Math.max(maxStep, Math.abs(outGlide[i] - outGlide[i - 1]));
  check("live: portamento glide converges smoothly with no clicks",
    glideState.pitch < 1.05 && glideState.pitch > 0.99 && maxStep < 0.2,
    `endPitch=${glideState.pitch.toFixed(4)} maxStep=${maxStep.toFixed(4)}`);

  // 3. Nyquist guard mutes row 3 (16 kHz * 2 = 32 kHz > 23.28 kHz) cleanly
  const hiPlane = new Float32Array(P * C);
  for (let c = 0; c < C; c++) hiPlane[3 * C + c] = 1;
  core.setPlanes([hiPlane]);
  const outHi = new Float32Array(1024);
  core.resetLivePhase();
  core.renderLive(outHi, 0, 1024, { pitch: 2.0, targetPitch: 2.0, glideAlpha: 1, env: 1, targetEnv: 1, envAlpha: 1, loop: true });
  let hiMax = 0;
  for (let i = 0; i < outHi.length; i++) hiMax = Math.max(hiMax, Math.abs(outHi[i]));
  check("live: Nyquist anti-alias guard mutes partials above 0.485*sr", hiMax === 0, `max=${hiMax}`);
}

console.log(failures === 0 ? "\nALL ENGINE TESTS PASSED." : `\n${failures} ENGINE TEST(S) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
