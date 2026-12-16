// Pure, zero-DOM Mastering Pre-Flight DSP Module for AllWave.
// Runs identically in Node tests and browser studio:
//   - DC offset measurement & 1-pole DC blocker
//   - 24-bit live Bit Meter (Ozone-style per-bit activity ladder)
//   - Deterministic TPDF / Rect dither + stable 2nd-order error-feedback Noise Shaping
//     (including "Visual > fMax" shaping that sweeps low-bit quantization noise out of
//      the spectrogram image band!)
//   - Sample-accurate cross-correlation alignment + "Solo Artifacts" (Dry - Codec) residual

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Deterministic xorshift32 PRNG in [0, 1). No Math.random() anywhere. */
function makeRng(seed = 0x51a7c0de) {
  let s = (seed >>> 0) || 0x51a7c0de;
  return () => {
    s ^= (s << 13) >>> 0;
    s ^= (s >>> 17) >>> 0;
    s ^= (s << 5) >>> 0;
    return (s >>> 0) / 4294967296;
  };
}

/** Measure DC offset, peak, and RMS dBFS of a mono buffer. */
export function measureDcOffset(samples) {
  if (!samples || !samples.length) {
    return { dc: 0, dcPct: 0, peak: 0, rms: 0, rmsDb: -144 };
  }
  const n = samples.length;
  let sum = 0;
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const v = samples[i];
    sum += v;
    sumSq += v * v;
    const a = v < 0 ? -v : v;
    if (a > peak) peak = a;
  }
  const dc = sum / n;
  const rms = Math.sqrt(sumSq / n);
  const rmsDb = rms > 1e-9 ? 20 * Math.log10(rms) : -144;
  return { dc, dcPct: dc * 100, peak, rms, rmsDb };
}

/** 1-pole high-pass DC blocker (zero phase drift in audio band, default 18 Hz). */
export function removeDcOffset(samples, sr = 48000, cutoffHz = 18) {
  const n = samples ? samples.length : 0;
  const out = new Float32Array(n);
  if (!n) return out;
  const r = Math.exp((-2 * Math.PI * Math.max(1, cutoffHz)) / Math.max(1000, sr));
  let prevX = samples[0];
  let prevY = 0;
  for (let i = 0; i < n; i++) {
    const x = samples[i];
    const y = x - prevX + r * prevY;
    out[i] = y;
    prevX = x;
    prevY = y;
  }
  return out;
}

/**
 * Ozone-style 24-bit Bit Meter analyzer.
 * Measures per-bit activity (MSB bit 1 .. LSB bit 24) in 24-bit signed two's-complement space.
 * Returns normalized activity [0..1] per bit + detected effective bit depth.
 */
export function analyzeBitActivity(samples) {
  const activity = new Float32Array(24);
  if (!samples || !samples.length) {
    return { activity, maxActiveBit: 0, effectiveBits: 0, dcOffset: 0, peak: 0, rmsDb: -144 };
  }
  const n = samples.length;
  const stride = Math.max(1, Math.floor(n / 16384));
  const counts = new Uint32Array(24);
  const scale = 8388608; // exact 2^23 so 16b/12b/8b/4b power-of-2 grids leave lower bits strictly 0
  let checked = 0;
  let sum = 0;
  let sumSq = 0;
  let peak = 0;

  for (let i = 0; i < n; i += stride) {
    const x = clamp(samples[i], -1, 1);
    sum += x;
    sumSq += x * x;
    const ax = x < 0 ? -x : x;
    if (ax > peak) peak = ax;

    const q = Math.min(8388607, Math.round(ax * scale)) >>> 0;
    // Bit 0 in activity[] = MSB (sign/headroom >= 0.5), bit 1..23 = bits 22..0 of 24-bit integer
    for (let b = 0; b < 24; b++) {
      if (b === 0) {
        if (q >= (1 << 22)) counts[0]++;
      } else {
        const shift = 23 - b;
        if ((q >>> shift) & 1) counts[b]++;
      }
    }
    checked++;
  }

  let maxActiveBit = 0;
  for (let b = 0; b < 24; b++) {
    const frac = checked > 0 ? counts[b] / checked : 0;
    activity[b] = frac;
    if (counts[b] > 0) maxActiveBit = b + 1;
  }

  const dcOffset = checked > 0 ? sum / checked : 0;
  const rms = checked > 0 ? Math.sqrt(sumSq / checked) : 0;
  const rmsDb = rms > 1e-9 ? 20 * Math.log10(rms) : -144;

  return {
    activity,
    maxActiveBit,
    effectiveBits: maxActiveBit,
    dcOffset,
    peak,
    rmsDb,
  };
}

/**
 * Error-feedback filter coefficients for noise shaping:
 *   v[n] = x[n] + d[n] - c1 * e[n-1] - c2 * e[n-2]
 *   H_noise(z) = 1 + c1 * z^-1 + c2 * z^-2
 * All roots lie strictly inside |z| < 1 so the shaper is unconditionally stable.
 */
export function getShapingCoeffs(shaping = "none") {
  if (shaping === "high") {
    // Classic 2nd-order mastering high-pass shaper: dips 0..10 kHz, rises steeply > 14 kHz
    return { c1: -1.35, c2: 0.48 };
  }
  if (shaping === "visual") {
    // Aggressive Visual-Band Clear shaper: pushes low-bit quantization noise out of 0..8 kHz
    // spectrogram image band up toward Nyquist (> 13 kHz)
    return { c1: -1.62, c2: 0.72 };
  }
  return { c1: 0, c2: 0 };
}

/**
 * Evaluate exact analytical noise-shaping transfer magnitude |H_noise(e^{jw})| in dB
 * at an array of frequencies `freqsHz` (for drawing the Ozone-style curve on canvas).
 */
export function noiseShapingCurveDb(shaping, freqsHz, sr = 48000) {
  const { c1, c2 } = getShapingCoeffs(shaping);
  const out = new Float32Array(freqsHz.length);
  for (let i = 0; i < freqsHz.length; i++) {
    const w = (2 * Math.PI * freqsHz[i]) / Math.max(1000, sr);
    const re = 1 + c1 * Math.cos(w) + c2 * Math.cos(2 * w);
    const im = -c1 * Math.sin(w) - c2 * Math.sin(2 * w);
    const mag = Math.hypot(re, im);
    out[i] = 20 * Math.log10(Math.max(1e-4, mag));
  }
  return out;
}

/**
 * Apply optional DC blocking, bit-depth requantization, TPDF/Rect dither, and
 * 2nd-order error-feedback noise shaping.
 *
 * Returns `{ output, error, bitDepth, step, errorRmsDb }`.
 */
export function applyDitherAndShape(samples, opts = {}) {
  const bitDepth = Math.max(4, Math.min(24, Math.round(Number(opts.bitDepth) || 16)));
  const dither = opts.dither === "off" || opts.dither === "rect" ? opts.dither : "tpdf";
  const shaping = opts.shaping === "high" || opts.shaping === "visual" ? opts.shaping : "none";
  const sr = Number(opts.sr) || 48000;
  const dcBlock = !!opts.dcBlock;
  const rng = makeRng(opts.seed ?? 0x51a7c0de);

  const src = dcBlock ? removeDcOffset(samples, sr, 18) : samples;
  const n = src ? src.length : 0;
  const output = new Float32Array(n);
  const error = new Float32Array(n);
  if (!n) return { output, error, bitDepth, step: 0, errorRmsDb: -144 };

  // Signed symmetric step size matching exact PCM bit depths:
  // 24b -> 2^23, 16b -> 2^15, 12b -> 2^11, 8b -> 2^7, 4b -> 2^3 (= 8 per side -> 16 BitWave levels)
  const halfLevels = Math.pow(2, bitDepth - 1);
  const maxInt = halfLevels - 1;
  const step = 1 / halfLevels;
  const { c1, c2 } = getShapingCoeffs(shaping);
  const useShape = (c1 !== 0 || c2 !== 0) && bitDepth < 24;

  // Guard error-feedback ceiling at ultra-low bit depths (e.g. 4-bit) so loop stays clean
  const errClamp = step * 2.5;
  let e1 = 0;
  let e2 = 0;
  let errSq = 0;

  for (let i = 0; i < n; i++) {
    const x = clamp(src[i], -1, 1);
    let d = 0;
    if (dither === "tpdf" && bitDepth < 24) {
      d = (rng() - rng()) * step; // 2-LSB peak-to-peak triangular PDF
    } else if (dither === "rect" && bitDepth < 24) {
      d = (rng() - 0.5) * step;   // 1-LSB rectangular PDF
    }

    // Error-feedback noise shaping:
    //   v[n] = x[n] + c1*e[n-1] + c2*e[n-2]
    //   q[n] = Q(v[n] + d[n])
    //   e[n] = q[n] - v[n]   =>  Q(z) = X(z) + (1 + c1*z^-1 + c2*z^-2) * E(z)
    const v = useShape ? (x + c1 * e1 + c2 * e2) : x;
    const qInt = clamp(Math.round((v + d) * halfLevels), -maxInt, maxInt);
    const q = qInt / halfLevels;
    output[i] = q;

    const qe = clamp(q - v, -errClamp, errClamp);
    e2 = e1;
    e1 = qe;

    const totalErr = q - x;
    error[i] = totalErr;
    errSq += totalErr * totalErr;
  }

  const errRms = Math.sqrt(errSq / n);
  const errorRmsDb = errRms > 1e-9 ? 20 * Math.log10(errRms) : -144;
  return { output, error, bitDepth, step, errorRmsDb };
}

/**
 * Sample-accurate codec latency alignment + Ozone-style "Solo Artifacts" residual (`dry - aligned`).
 *
 * MP3 encoders/decoders (like LAME + browser decodeAudioData) introduce ~576..2304 samples of
 * priming delay. This finds the exact lag via coarse-to-fine normalized cross-correlation
 * and computes the true psychoacoustic residual `artifacts = dry - aligned`.
 */
export function alignAndDiffCodec(dry, decoded, { maxShift = 2800, windowLen = 8192 } = {}) {
  const n = dry ? dry.length : 0;
  const aligned = new Float32Array(n);
  const artifacts = new Float32Array(n);
  if (!n || !decoded || !decoded.length) {
    return { aligned, artifacts, lagSamples: 0, correlation: 0, snrDb: 0, artifactRmsDb: -144 };
  }

  // Include the true onset (start = 0) when possible so MP3 priming silence nails exact lag
  const segLen = Math.min(windowLen, Math.max(512, Math.floor(n * 0.6)));
  const maxLag = Math.min(maxShift, Math.max(0, decoded.length - 64));
  const minLag = -Math.min(Math.floor(maxShift * 0.25), segLen >> 2);

  // Minimize squared error across [0..segLen] — locks simultaneously to onset + waveform phase!
  const mseAtLag = (lag, stride) => {
    let err = 0;
    let count = 0;
    for (let i = 0; i < segLen; i += stride) {
      const a = dry[i];
      const bi = i + lag;
      const b = (bi >= 0 && bi < decoded.length) ? decoded[bi] : 0;
      const d = a - b;
      err += d * d;
      count++;
    }
    return count > 0 ? err / count : Infinity;
  };

  // Evaluate EVERY integer lag (never skip odd lags like 1105!) at fast stride, then refine exact
  const coarseStride = Math.max(1, Math.floor(segLen / 512));
  let bestLag = 0;
  let bestMse = Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const m = mseAtLag(lag, coarseStride);
    if (m < bestMse) { bestMse = m; bestLag = lag; }
  }
  const fLo = Math.max(minLag, bestLag - 4);
  const fHi = Math.min(maxLag, bestLag + 4);
  for (let lag = fLo; lag <= fHi; lag++) {
    const m = mseAtLag(lag, 1);
    if (m < bestMse) { bestMse = m; bestLag = lag; }
  }

  let drySq = 0;
  let decSq = 0;
  let dot = 0;
  let artSq = 0;
  for (let i = 0; i < n; i++) {
    const a = dry[i];
    const bi = i + bestLag;
    const dec = (bi >= 0 && bi < decoded.length) ? decoded[bi] : 0;
    aligned[i] = dec;
    const diff = a - dec;
    artifacts[i] = diff;
    drySq += a * a;
    decSq += dec * dec;
    dot += a * dec;
    artSq += diff * diff;
  }

  const bestCorr = Math.sqrt(drySq * decSq) > 1e-12 ? dot / Math.sqrt(drySq * decSq) : 0;

  const artRms = Math.sqrt(artSq / n);
  const artifactRmsDb = artRms > 1e-9 ? 20 * Math.log10(artRms) : -144;
  const snrDb = artSq > 1e-12 && drySq > 1e-12
    ? 10 * Math.log10(drySq / artSq)
    : (drySq > 1e-12 ? 120 : 0);

  return {
    aligned,
    artifacts,
    lagSamples: bestLag,
    correlation: bestCorr,
    snrDb,
    artifactRmsDb,
  };
}
