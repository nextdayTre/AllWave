// Level scaling, overlap rules, and time-frequency reassignment.
//
// REFERENCE ONLY. Nothing in src/ or studio/ imports this file.
//
// Sources:
//   harmor/display/spectrogram.py           AMP_FLOOR, dB mapping, gate semantics,
//                                           hop = fft_size // overlap, sine reference
//   antigravity/loom-native/src/dsp.rs      frequency reassignment (process_reassigned),
//                                           magnitude_to_db / normalize_db
//   docs/research/spectrogram/TRD_*.md      the settings-modal vocabulary this mirrors
//                                           (fft_size, window, amp low/high, gate)
//
// STATUS OF THE REASSIGNMENT CODE: the algorithm is real and was compiled, but in the
// Loom tree it has no caller (dsp.rs is #![allow(dead_code)] and its own header says the
// live analyzer is unused). Treat it as an algorithm to evaluate, not a proven toggle.
// It is FREQUENCY-ONLY: no time reassignment, so nothing moves between columns.

/** -300 dBFS; the log guard. */
export const AMP_FLOOR = 1e-15;

export const DB_DEFAULTS = {
  // The Python viewer's defaults.
  lowDb: -120,
  highDb: 10,
  gateDb: -120,
};

/** 20·log10, floored so silence is finite. */
export function magnitudeToDb(mag, floor = AMP_FLOOR) {
  return 20 * Math.log10(Math.max(mag, floor));
}

/**
 * Map dBFS into [0,1] across [low, high].
 * Bounds may cross (the screenshot lets the user drag floor above ceiling); order them
 * rather than trusting the caller, and guard a zero-width range — this is the fix
 * loom's normalize_db carries.
 */
export function dbToNorm(db, lowDb, highDb) {
  const lo = Math.min(lowDb, highDb);
  const hi = Math.max(lowDb, highDb);
  const range = Math.max(1e-6, hi - lo);
  return Math.min(1, Math.max(0, (db - lo) / range));
}

/**
 * Magnitude -> [0,1] with the hard display gate.
 * gateDb === lowDb means "open"; above it, pixels quieter than the gate go black but
 * everything that passes keeps its normal colour mapping (no rescale).
 */
export function magnitudeToNorm(mag, { lowDb = -120, highDb = 10, gateDb = -120 } = {}) {
  const db = magnitudeToDb(mag);
  const norm = dbToNorm(db, lowDb, highDb);
  if (gateDb > lowDb && db < gateDb) return 0;
  return norm;
}

/** hop = fftSize // overlap, with the same floor-at-1 guard the Python has. */
export function hopFor(fftSize, overlap) {
  return Math.max(1, Math.floor(fftSize / Math.max(1, overlap)));
}

/** The actual COLA sum at a given hop: Σw / hop. Periodic Hann gives 1.0 at 50%, 2.0 at 75%. */
export function colaSum(win, hop) {
  let s = 0;
  for (let i = 0; i < win.length; i++) s += win[i];
  return s / Math.max(1, hop);
}

/** Closed form for periodic Hann: 0.5·N/hop. */
export function hannColaGain(n, hop) {
  return (0.5 * n) / Math.max(1, hop);
}

/**
 * The zoom heuristic from auto_zoom_params: spend a shrinking time window on a bigger
 * FFT, and keep ~4 px per frame of overlap.
 * @returns {{fftSize:number, overlap:number}}
 */
export function autoZoom(fftSize, windowSamples, plotWidth) {
  const n = Math.max(256, Math.floor(windowSamples));
  let fft = 1 << Math.floor(Math.log2(Math.max(256, Math.floor(n / 4))));
  fft = Math.min(8192, Math.max(1024, fft));
  fft = Math.min(fft, 1 << Math.floor(Math.log2(n)));
  const targetFrames = Math.max(64, Math.floor(plotWidth / 4));
  const hop = Math.max(1, Math.floor(n / targetFrames));
  const overlap = Math.min(64, Math.max(4, Math.floor(fft / hop)));
  return { fftSize: fft, overlap, previousFft: fftSize };
}

/** scale = N / 2π, where N = 2·(nbins − 1). */
export function reassignScale(nbins) {
  const n = 2 * (nbins - 1);
  return n / (2 * Math.PI);
}

/**
 * Frequency-reassigned magnitude for ONE frame.
 *
 * Transcribed from loom-native/src/dsp.rs::process_reassigned:
 *   num  = X_dwin · conj(X)
 *   δω   = Im(num) / |X|²  ·  (N / 2π)        [bins]
 *   bin  = round(k + δω);  energy scatters to `bin`
 *
 * @param {{re:ArrayLike<number>, im:ArrayLike<number>,
 *          dwRe:ArrayLike<number>, dwIm:ArrayLike<number>,
 *          nbins?:number, scale?:number}} frame
 *        `dw*` is the FFT of the input weighted by the DERIVATIVE window
 *        (dw[i] = 0.5·(w[i+1] − w[i−1]), central difference).
 * @returns {{mags: Float64Array, deltas: Float64Array}} scattered magnitudes and the
 *          per-bin fractional shift that produced them
 */
export function reassignFrame({ re, im, dwRe, dwIm, nbins, scale }) {
  const len = nbins || re.length;
  const out = new Float64Array(len);
  const deltas = new Float64Array(len);
  const s = scale || reassignScale(len);

  for (let k = 0; k < len; k++) {
    const mag = Math.hypot(re[k], im[k]);
    if (mag < 1e-9) continue;
    // (dwRe + i·dwIm)(re − i·im) → imaginary part:
    const numIm = dwIm[k] * re[k] - dwRe[k] * im[k];
    const dbin = -(numIm / (mag * mag)) * s;
    deltas[k] = dbin;
    const target = Math.round(k + dbin);
    if (target >= 0 && target < len) out[target] += mag;
  }
  return { mags: out, deltas };
}

/** Central-difference derivative of a window: 0.5·(w[i+1] − w[i−1]), edges clamped. */
export function derivativeWindow(w) {
  const n = w.length;
  const d = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const prev = i === 0 ? w[0] : w[i - 1];
    const next = i + 1 < n ? w[i + 1] : w[n - 1];
    d[i] = 0.5 * (next - prev);
  }
  return d;
}
