// Pure dBFS STFT analysis engine with configurable windows and frequency reassignment.
// Zero dependencies — runs identically in Node and browser.

import { makeWindow, makeDerivativeWindow, sineReferenceScale } from "./windows.js";

/** -300 dBFS log guard. */
export const AMP_FLOOR = 1e-15;

export const DB_DEFAULTS = {
  lowDb: -80,
  highDb: 0,
  gateDb: -120,
};

export function magnitudeToDb(mag, floor = AMP_FLOOR) {
  return 20 * Math.log10(Math.max(mag, floor));
}

export function dbToNorm(db, lowDb, highDb) {
  const lo = Math.min(lowDb, highDb);
  const hi = Math.max(lowDb, highDb);
  const range = Math.max(1e-6, hi - lo);
  return Math.min(1, Math.max(0, (db - lo) / range));
}

export function magnitudeToNorm(mag, { lowDb = -80, highDb = 0, gateDb = -120 } = {}) {
  const db = magnitudeToDb(mag);
  const norm = dbToNorm(db, lowDb, highDb);
  if (gateDb > lowDb && db < gateDb) return 0;
  return norm;
}

export function hopFor(fftSize, overlap) {
  return Math.max(1, Math.floor(fftSize / Math.max(1, overlap)));
}

export function colaSum(win, hop) {
  let s = 0;
  for (let i = 0; i < win.length; i++) s += win[i];
  return s / Math.max(1, hop);
}

export function hannColaGain(n, hop) {
  return (0.5 * n) / Math.max(1, hop);
}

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

export function reassignScale(nbins) {
  const n = 2 * (nbins - 1);
  return n / (2 * Math.PI);
}

/**
 * Frequency-reassigned magnitude for one FFT frame.
 *   num  = X_dwin * conj(X)
 *   dw   = Im(num) / |X|^2 * (N / 2pi)   [bins]
 *   bin  = round(k + dw)
 */
export function reassignFrame({ re, im, dwRe, dwIm, nbins, scale }) {
  const len = nbins || re.length;
  const out = new Float64Array(len);
  const deltas = new Float64Array(len);
  const s = scale || reassignScale(len);

  for (let k = 0; k < len; k++) {
    const mag = Math.hypot(re[k], im[k]);
    const mag2 = re[k] * re[k] + im[k] * im[k];
    if (mag2 <= 1e-24) continue;
    const numIm = dwIm[k] * re[k] - dwRe[k] * im[k];
    const delta = -(numIm / mag2) * s;
    deltas[k] = delta;
    const target = Math.round(k + delta);
    if (target >= 0 && target < len) out[target] += mag;
  }
  return { mags: out, deltas };
}

// --- Cached Radix-2 Cooley-Tukey FFT ---
const twiddleCache = new Map();

function getTwiddles(n) {
  let entry = twiddleCache.get(n);
  if (entry) return entry;
  const rev = new Uint32Array(n);
  const bits = Math.log2(n) | 0;
  for (let i = 0; i < n; i++) {
    let x = i, y = 0;
    for (let b = 0; b < bits; b++) {
      y = (y << 1) | (x & 1);
      x >>>= 1;
    }
    rev[i] = y;
  }
  const cos = new Float64Array(n >> 1);
  const sin = new Float64Array(n >> 1);
  for (let k = 0; k < (n >> 1); k++) {
    const ang = (-2 * Math.PI * k) / n;
    cos[k] = Math.cos(ang);
    sin[k] = Math.sin(ang);
  }
  entry = { rev, cos, sin };
  twiddleCache.set(n, entry);
  return entry;
}

/** In-place iterative Radix-2 Cooley-Tukey FFT (length must be power of two). */
export function fftInPlace(re, im) {
  const n = re.length;
  if (n <= 1) return;
  const { rev, cos, sin } = getTwiddles(n);
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = 0, tw = 0; j < half; j++, tw += step) {
        const u = i + j;
        const v = u + half;
        const wr = cos[tw];
        const wi = sin[tw];
        const vr = re[v] * wr - im[v] * wi;
        const vi = re[v] * wi + im[v] * wr;
        re[v] = re[u] - vr;
        im[v] = im[u] - vi;
        re[u] += vr;
        im[u] += vi;
      }
    }
  }
}

/** Frequency (Hz) at normalized bottom-to-top coordinate u in [0, 1]. */
export function freqAtNormY(u, fMinHz, fMaxHz, freqScale = "log") {
  const clamped = Math.max(0, Math.min(1, u));
  if (freqScale === "linear") {
    return fMinHz + clamped * (fMaxHz - fMinHz);
  }
  const lo = Math.max(1e-3, fMinHz);
  const hi = Math.max(lo * 1.0001, fMaxHz);
  return lo * Math.pow(hi / lo, clamped);
}

/** Normalized bottom-to-top coordinate u in [0, 1] for a given frequency (Hz). */
export function normYForFreq(hz, fMinHz, fMaxHz, freqScale = "log") {
  if (freqScale === "linear") {
    return (hz - fMinHz) / Math.max(1e-9, fMaxHz - fMinHz);
  }
  const lo = Math.max(1e-3, fMinHz);
  const hi = Math.max(lo * 1.0001, fMaxHz);
  return Math.log(Math.max(lo, hz) / lo) / Math.log(hi / lo);
}

/**
 * Compute an absolute-dBFS STFT matrix for an arbitrary time/frequency viewport.
 *
 * Output arrays are row-major (outW * outH), with row 0 at the TOP (fMaxHz)
 * and row outH-1 at the BOTTOM (fMinHz), ready for canvas ImageData shading.
 */
export function computeStftViewport(samples, sr, opts = {}) {
  const nTotal = samples ? samples.length : 0;
  const fftSize = Number(opts.fftSize) || 2048;
  const windowName = opts.windowName || "hann";
  const kaiserBeta = opts.kaiserBeta ?? 8;
  const reassign = !!opts.reassign;
  const freqScale = opts.freqScale === "linear" ? "linear" : "log";
  const nyquist = sr * 0.5;
  const fMinHz = Math.max(freqScale === "linear" ? 0 : 1, Math.min(nyquist - 1, opts.fMinHz ?? 16.35));
  const fMaxHz = Math.max(fMinHz + 1, Math.min(nyquist, opts.fMaxHz ?? nyquist));
  const lowDb = opts.lowDb ?? DB_DEFAULTS.lowDb;
  const highDb = opts.highDb ?? DB_DEFAULTS.highDb;
  const gateDb = opts.gateDb ?? DB_DEFAULTS.gateDb;
  const outW = Math.max(1, Math.floor(opts.outW || 512));
  const outH = Math.max(1, Math.floor(opts.outH || 256));
  const startSample = Math.max(0, Math.min(nTotal, opts.startSample ?? 0));
  const endSample = Math.max(startSample, Math.min(nTotal, opts.endSample ?? nTotal));

  const norm = new Float32Array(outW * outH);
  const dbGrid = new Float32Array(outW * outH);
  dbGrid.fill(-300);

  if (!nTotal || endSample <= startSample) {
    return {
      width: outW, height: outH, norm, db: dbGrid,
      fftSize, windowName, reassign, freqScale, fMinHz, fMaxHz,
      startSample, endSample,
    };
  }

  const win = makeWindow(windowName, fftSize, { periodic: true, beta: kaiserBeta });
  const dwin = reassign ? makeDerivativeWindow(win) : null;
  const magScale = sineReferenceScale(win);
  const nBins = (fftSize >> 1) + 1;
  const rScale = reassign ? reassignScale(nBins) : 0;

  // Precompute vertical row -> fractional FFT bin mapping
  const rowBinF = new Float64Array(outH);
  for (let y = 0; y < outH; y++) {
    const u = outH > 1 ? 1 - y / (outH - 1) : 0;
    const hz = freqAtNormY(u, fMinHz, fMaxHz, freqScale);
    rowBinF[y] = Math.max(0, Math.min(nBins - 1, (hz / nyquist) * (nBins - 1)));
  }

  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const dwRe = reassign ? new Float64Array(fftSize) : null;
  const dwIm = reassign ? new Float64Array(fftSize) : null;
  const mags = new Float64Array(nBins);

  const half = fftSize >> 1;
  const span = endSample - startSample;

  for (let x = 0; x < outW; x++) {
    const tFrac = outW > 1 ? x / (outW - 1) : 0.5;
    const center = startSample + tFrac * span;
    const base = Math.round(center) - half;

    for (let i = 0; i < fftSize; i++) {
      const idx = base + i;
      const s = (idx >= 0 && idx < nTotal) ? samples[idx] : 0;
      re[i] = s * win[i];
      im[i] = 0;
      if (reassign) {
        dwRe[i] = s * dwin[i];
        dwIm[i] = 0;
      }
    }

    fftInPlace(re, im);

    let binMags = mags;
    if (reassign) {
      fftInPlace(dwRe, dwIm);
      const r = reassignFrame({ re, im, dwRe, dwIm, nbins: nBins, scale: rScale });
      for (let k = 0; k < nBins; k++) mags[k] = r.mags[k] * magScale;
    } else {
      for (let k = 0; k < nBins; k++) {
        mags[k] = Math.hypot(re[k], im[k]) * magScale;
      }
    }

    for (let y = 0; y < outH; y++) {
      const bf = rowBinF[y];
      const b0 = Math.floor(bf);
      const b1 = Math.min(nBins - 1, b0 + 1);
      const frac = bf - b0;
      // For reassigned spectra, max-pooling across adjacent bins preserves thin sharpened ridges.
      const m = reassign
        ? Math.max(binMags[b0], binMags[b1])
        : (binMags[b0] * (1 - frac) + binMags[b1] * frac);
      const dbVal = magnitudeToDb(m);
      const idx = y * outW + x;
      dbGrid[idx] = dbVal;
      let nVal = dbToNorm(dbVal, lowDb, highDb);
      if (gateDb > lowDb && dbVal < gateDb) nVal = 0;
      norm[idx] = nVal;
    }
  }

  return {
    width: outW,
    height: outH,
    norm,
    db: dbGrid,
    fftSize,
    windowName,
    reassign,
    freqScale,
    fMinHz,
    fMaxHz,
    startSample,
    endSample,
  };
}
