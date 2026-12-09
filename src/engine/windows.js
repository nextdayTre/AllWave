// Pure window functions for STFT analysis (zero dependencies, browser + Node).
//
// Convention: defaults to PERIODIC (denominator N) for COLA-correct STFT analysis.
// Pass { periodic: false } for symmetric (denominator N-1) window tables.

export const WINDOW_INFO = {
  hann:           { label: "Hann",             sidelobeDb: -31.5, mainLobeBins: 2 },
  hamming:        { label: "Hamming",          sidelobeDb: -42,   mainLobeBins: 2 },
  blackman:       { label: "Blackman",         sidelobeDb: -58,   mainLobeBins: 3 },
  blackmanHarris: { label: "Blackman-Harris",  sidelobeDb: -92,   mainLobeBins: 4 },
  nuttall:        { label: "Nuttall",          sidelobeDb: -93,   mainLobeBins: 4 },
  kaiser:         { label: "Kaiser",           sidelobeDb: null,  mainLobeBins: null },
  flatTop:        { label: "Flat-Top",         sidelobeDb: null,  mainLobeBins: 5 },
  rect:           { label: "Rectangular",      sidelobeDb: -13,   mainLobeBins: 1 },
  cos1:           { label: "cos^1",            sidelobeDb: null,  mainLobeBins: null },
  cos2:           { label: "cos^2 (≡ Hann)",   sidelobeDb: -31.5, mainLobeBins: 2 },
  cos3:           { label: "cos^3",            sidelobeDb: null,  mainLobeBins: null },
  cos4:           { label: "cos^4",            sidelobeDb: null,  mainLobeBins: null },
};

export const WINDOW_NAMES = Object.keys(WINDOW_INFO);

export const COEFFS = {
  hamming:        [0.54, 0.46],
  blackman:       [0.42, 0.5, 0.08],
  blackmanHarris: [0.35875, 0.48829, 0.14128, 0.01168],
  nuttall:        [0.3635819, 0.4891775, 0.1365995, 0.0106411],
  flatTop:        [0.21557895, 0.41663158, 0.277263158, 0.083578947, 0.006947368],
};

/** Modified Bessel function of the first kind, order 0. */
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

function cosTerm(k, i, n, periodic) {
  const d = periodic ? n : n - 1;
  return Math.cos((2 * Math.PI * k * i) / d);
}

function cosineSeries(a, i, n, periodic) {
  let w = a[0];
  for (let k = 1; k < a.length; k++) {
    const sign = k % 2 === 1 ? -1 : 1;
    w += sign * a[k] * cosTerm(k, i, n, periodic);
  }
  return w;
}

/**
 * Build an analysis window of length `n`.
 * @param {string} name one of WINDOW_NAMES
 * @param {number} n length (>= 2)
 * @param {{periodic?: boolean, beta?: number}} [opts]
 * @returns {Float64Array}
 */
export function makeWindow(name, n, opts = {}) {
  if (!(n >= 2)) throw new Error(`window length must be >= 2, got ${n}`);
  const periodic = opts.periodic !== false;
  const w = new Float64Array(n);

  if (name === "kaiser") {
    const beta = opts.beta ?? 8;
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

/** Central-difference derivative window dw[i] = 0.5 * (w[i+1] - w[i-1]), edges clamped. */
export function makeDerivativeWindow(w) {
  const n = w.length;
  const dw = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const prev = i === 0 ? w[0] : w[i - 1];
    const next = i + 1 < n ? w[i + 1] : w[n - 1];
    dw[i] = 0.5 * (next - prev);
  }
  return dw;
}

/** Coherent gain C_w = mean(w). */
export function coherentGain(w) {
  let s = 0;
  for (let i = 0; i < w.length; i++) s += w[i];
  return s / w.length;
}

/** Energy factor mean(w^2). */
export function energyFactor(w) {
  let s = 0;
  for (let i = 0; i < w.length; i++) s += w[i] * w[i];
  return s / w.length;
}

/** Magnitude scale that puts a full-scale bin-centred sinusoid at 1.0 (0 dBFS). */
export function sineReferenceScale(w) {
  let s = 0;
  for (let i = 0; i < w.length; i++) s += w[i];
  return 2 / Math.max(1e-300, s);
}
