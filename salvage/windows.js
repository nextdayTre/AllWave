// Window functions salvaged from the Harmor / Spectro TV / Loom prototypes.
//
// REFERENCE ONLY. Nothing in src/ or studio/ imports this file.
//
// Sources (formulas transcribed, not reinterpreted):
//   docs/research/spectrogram/TRD_RX11_Advanced_Spectrogram.md  (rect, hann, hamming,
//     blackman, blackman-harris, kaiser, cos^k, window metrics)
//   antigravity/loom-native/src/dsp.rs                          (nuttall coefficients,
//     the blackman-harris polynomial actually compiled and shipped)
//   harmor/display/spectrogram.py                               (the two the Python
//     viewer actually exposes: hann + hamming + blackman + rectangular)
//
// Flat-top was NOT in any prototype. It is included here because the shopping list
// asked for it and because it is the amplitude-accurate option (see WINDOW_INFO).
//
// CONVENTION — the single most important detail in this file:
//   symmetric  : denominator (N-1) — matches numpy.hanning / the RX11 TRD.
//   periodic   : denominator N     — matches AllWave's js/dsp.js and every STFT that
//                                    needs a COLA overlap-add to sum to unity.
// `makeWindow` defaults to PERIODIC because that is the analysis-correct choice for
// a streaming STFT. Pass { periodic: false } only when reproducing the TRD tables.

/** Published figures for the windows we have numbers for. `null` = depends on parameters. */
export const WINDOW_INFO = {
  rect:           { label: "Rectangular",      sidelobeDb: -13,    mainLobeBins: 1 },
  hann:           { label: "Hann",             sidelobeDb: -31.5,  mainLobeBins: 2 },
  hamming:        { label: "Hamming",          sidelobeDb: -42,    mainLobeBins: 2 },
  blackman:       { label: "Blackman",         sidelobeDb: -58,    mainLobeBins: 3 },
  blackmanHarris: { label: "Blackman-Harris",  sidelobeDb: -92,    mainLobeBins: 4 },
  nuttall:        { label: "Nuttall",          sidelobeDb: -93,    mainLobeBins: 4 },
  kaiser:         { label: "Kaiser",           sidelobeDb: null,   mainLobeBins: null },
  flatTop:        { label: "Flat-Top",         sidelobeDb: null,   mainLobeBins: 5 },
  cos1:           { label: "cos^1",            sidelobeDb: null,   mainLobeBins: null },
  cos2:           { label: "cos^2 (≡ Hann)",   sidelobeDb: -31.5,  mainLobeBins: 2 },
  cos3:           { label: "cos^3",            sidelobeDb: null,   mainLobeBins: null },
  cos4:           { label: "cos^4",            sidelobeDb: null,   mainLobeBins: null },
};

export const WINDOW_NAMES = Object.keys(WINDOW_INFO);

/** Coefficients, kept as named constants so the numbers are greppable and testable. */
export const COEFFS = {
  hamming:        [0.54, 0.46],
  blackman:       [0.42, 0.5, 0.08],
  blackmanHarris: [0.35875, 0.48829, 0.14128, 0.01168],
  nuttall:        [0.3635819, 0.4891775, 0.1365995, 0.0106411],
  // 5-term flat-top (the classic amplitude-calibration window).
  flatTop:        [0.21557895, 0.41663158, 0.277263158, 0.083578947, 0.006947368],
};

/** Modified Bessel function of the first kind, order 0. Series converges fast for |x| <= 20. */
export function besselI0(x) {
  let sum = 1;
  let term = 1;
  const y = (x * x) / 4;
  for (let k = 1; k < 64; k++) {
    term *= y / (k * k);
    sum += term;
    if (term < 1e-17 * sum) break;
  }
  return sum;
}

/**
 * Cosine term c_k(i) = cos(2πk i / D).
 * D = n for periodic, n-1 for symmetric.
 */
function cosTerm(k, i, n, periodic) {
  const d = periodic ? n : n - 1;
  return Math.cos((2 * Math.PI * k * i) / d);
}

/** Alternating-sign cosine series: a0 - a1·c1 + a2·c2 - a3·c3 + ... */
function cosineSeries(a, i, n, periodic) {
  let w = a[0];
  for (let k = 1; k < a.length; k++) {
    const sign = k % 2 === 1 ? -1 : 1;
    w += sign * a[k] * cosTerm(k, i, n, periodic);
  }
  return w;
}

/**
 * Build a window of length `n`.
 * @param {string} name one of WINDOW_NAMES
 * @param {number} n length (must be >= 2)
 * @param {{periodic?: boolean, beta?: number}} [opts] beta is required for "kaiser"
 * @returns {Float64Array}
 */
export function makeWindow(name, n, opts = {}) {
  if (!(n >= 2)) throw new Error(`window length must be >= 2, got ${n}`);
  const periodic = opts.periodic !== false; // default: periodic
  const w = new Float64Array(n);

  if (name === "kaiser") {
    const beta = opts.beta;
    if (typeof beta !== "number") throw new Error("kaiser requires opts.beta");
    if (!(beta >= 1 && beta <= 20)) throw new Error(`kaiser beta must be in [1, 20], got ${beta}`);
    const alpha = (n - 1) / 2;
    const denom = besselI0(beta);
    for (let i = 0; i < n; i++) {
      const t = (i - alpha) / alpha;
      w[i] = besselI0(beta * Math.sqrt(Math.max(0, 1 - t * t))) / denom;
    }
    return w;
  }

  if (name.startsWith("cos")) {
    const k = Number(name.slice(3));
    if (!(k >= 1 && k <= 4)) throw new Error(`unknown window ${name}`);
    const d = periodic ? n : n - 1;
    for (let i = 0; i < n; i++) w[i] = Math.pow(Math.sin((Math.PI * i) / d), k);
    return w;
  }

  for (let i = 0; i < n; i++) {
    switch (name) {
      case "rect":
        w[i] = 1;
        break;
      case "hann":
        w[i] = 0.5 - 0.5 * cosTerm(1, i, n, periodic);
        break;
      case "hamming":
        w[i] = 0.54 - 0.46 * cosTerm(1, i, n, periodic);
        break;
      case "blackman":
      case "blackmanHarris":
      case "nuttall":
      case "flatTop":
        w[i] = cosineSeries(COEFFS[name], i, n, periodic);
        break;
      default:
        throw new Error(`unknown window ${name}; have ${WINDOW_NAMES.join(", ")}`);
    }
  }
  return w;
}

/**
 * Coherent gain C_w = mean(w). A bin-centred sinusoid of amplitude A reads A·Σw/2,
 * so the STFT normalisation that puts a full-scale sine at 0 dBFS is 2/Σw.
 */
export function coherentGain(w) {
  let s = 0;
  for (let i = 0; i < w.length; i++) s += w[i];
  return s / w.length;
}

/** Energy factor S2/N = mean(w²) — the power retained by the window. */
export function energyFactor(w) {
  let s = 0;
  for (let i = 0; i < w.length; i++) s += w[i] * w[i];
  return s / w.length;
}

/** Magnitude scale that makes a full-scale sinusoid read 1.0 (0 dBFS after the dB step). */
export function sineReferenceScale(w) {
  let s = 0;
  for (let i = 0; i < w.length; i++) s += w[i];
  return 2 / Math.max(1e-300, s);
}
