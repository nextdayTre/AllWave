// Pure Wavetable Frame Bank Engine (Serum 2 x BitWave x Ramanujan Chime).
//
// Zero DOM, zero external dependencies — deterministic in both Node and browser.
// Bridges three synchronized representations of every single-cycle frame:
//   1. Time-domain 256-sample waveform in [-1, +1]
//   2. Frequency-domain Radix-2 FFT harmonic magnitudes & phases (up to 128 partials)
//   3. BitWave 4-bit hex nibble register (0x0..0xF centered on 0x8)
//
// Reuses src/engine/stft.js (fftInPlace) and src/agent/triad.mjs (octaveTileHex,
// quadraturePartnerHex, cleanHex, parseTriadInput, CANONICAL_*_HEX) as single sources of truth.

import { fftInPlace } from "./stft.js";
import {
  CANONICAL_SIN_HEX,
  CANONICAL_COS_HEX,
  CANONICAL_NEG_COS_HEX,
  cleanHex,
  octaveTileHex,
  quadraturePartnerHex,
  parseTriadInput,
} from "../agent/triad.mjs";

export const FRAME_SIZE = 256;
export const MAX_HARMONICS = FRAME_SIZE >> 1; // 128 harmonics (bins 1..127 + Nyquist)
export const MAX_FRAMES_PER_OSC = 64;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Resample an array to `n` samples using linear interpolation. */
export function resampleFrame(src, n = FRAME_SIZE) {
  const out = new Float32Array(n);
  if (!src || !src.length) return out;
  const m = src.length;
  if (m === 1) {
    out.fill(clamp(Number(src[0]) || 0, -1, 1));
    return out;
  }
  for (let i = 0; i < n; i++) {
    const pos = (i / n) * m;
    const i0 = Math.floor(pos) % m;
    const i1 = (i0 + 1) % m;
    const frac = pos - Math.floor(pos);
    const v = (Number(src[i0]) || 0) * (1 - frac) + (Number(src[i1]) || 0) * frac;
    out[i] = clamp(v, -1, 1);
  }
  return out;
}

/**
 * Exact Radix-2 FFT analysis of a single-cycle frame (power-of-two length, default 256).
 * Returns harmonic bins k = 0..N/2 where:
 *   - `real[k]`, `imag[k]` are WebAudio PeriodicWave-ready Fourier cosine/sine coefficients
 *     such that x[n] = dc + sum_{k=1}^{N/2-1} (a_k cos(2πkn/N) + b_k sin(2πkn/N))
 *   - `mags[k]` = amplitude of harmonic k (normalized so a unit sine/cosine has mag = 1.0)
 *   - `phases[k]` = phase in [-π, π] of harmonic k (`atan2(im, re)`)
 */
export function analyzeFrameFFT(samples) {
  const n = FRAME_SIZE;
  const src = samples && samples.length === n ? samples : resampleFrame(samples, n);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = src[i];
  fftInPlace(re, im);

  const half = n >> 1;
  const mags = new Float32Array(half);
  const phases = new Float32Array(half);
  // PeriodicWave convention: x(t) = sum_k (real[k]*cos(k*w*t) + imag[k]*sin(k*w*t))
  // DFT gives X[k] = sum x[n] e^{-i 2πkn/N} = A_k - i B_k
  // so cos coeff = 2*Re(X[k])/N, sin coeff = -2*Im(X[k])/N (and DC = Re(X[0])/N).
  const real = new Float32Array(half);
  const imag = new Float32Array(half);

  const invN = 1 / n;
  const scale = 2 / n;
  real[0] = re[0] * invN;
  imag[0] = 0;
  mags[0] = Math.abs(real[0]);
  phases[0] = real[0] < 0 ? Math.PI : 0;

  for (let k = 1; k < half; k++) {
    const ck = re[k] * scale;
    const sk = -im[k] * scale;
    real[k] = ck;
    imag[k] = sk;
    mags[k] = Math.hypot(ck, sk);
    phases[k] = Math.atan2(sk, ck);
  }
  return { mags, phases, real, imag, n, half };
}

/**
 * Reconstruct a 256-sample single-cycle waveform from harmonic magnitudes and phases
 * (matching `analyzeFrameFFT`: x[n] = dc + sum_{k=1}^{half-1} mags[k] * cos(2πkn/N - phases[k])).
 */
export function synthesizeFromFFT(mags, phases, { normalize = false, keepDc = false } = {}) {
  const n = FRAME_SIZE;
  const half = n >> 1;
  const re = new Float64Array(n);
  const im = new Float64Array(n);

  if (keepDc && mags && mags.length > 0) {
    re[0] = mags[0] * (phases && Math.cos(phases[0]) < 0 ? -1 : 1) * n;
  }

  const len = Math.min(half, mags ? mags.length : 0);
  for (let k = 1; k < len; k++) {
    const m = Math.max(0, Number(mags[k]) || 0);
    if (m <= 1e-12) continue;
    const ph = phases && k < phases.length ? Number(phases[k]) || 0 : 0;
    const ck = m * Math.cos(ph);
    const sk = m * Math.sin(ph);
    // Inverse DFT via forward FFT trick: X[k] = (N/2)*(ck - i*sk), X[N-k] = conj(X[k])
    re[k] = 0.5 * n * ck;
    im[k] = -0.5 * n * sk;
    re[n - k] = re[k];
    im[n - k] = -im[k];
  }

  // Inverse DFT: x[n] = (1/N) * Re(FFT(conj(X)))
  for (let i = 0; i < n; i++) im[i] = -im[i];
  fftInPlace(re, im);

  const out = new Float32Array(n);
  const invN = 1 / n;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const v = re[i] * invN;
    out[i] = v;
    const av = Math.abs(v);
    if (av > peak) peak = av;
  }

  if (normalize && peak > 1e-6) {
    const g = 0.98 / peak;
    for (let i = 0; i < n; i++) out[i] *= g;
  } else if (peak > 1) {
    const g = 1 / peak;
    for (let i = 0; i < n; i++) out[i] *= g;
  }
  return out;
}

/**
 * Convert a single-cycle frame to a BitWave 4-bit hex nibble string (0x0..0xF centered on 0x8).
 * Each nibble covers `n / nibbles` samples averaged cleanly.
 */
export function frameToBitWaveHex(samples, nibbles = 16) {
  const M = clamp(Math.round(Number(nibbles) || 16), 4, 64);
  const src = samples && samples.length ? samples : new Float32Array(FRAME_SIZE);
  const n = src.length;
  let hex = "";
  for (let j = 0; j < M; j++) {
    const i0 = Math.floor((j / M) * n);
    const i1 = Math.max(i0 + 1, Math.floor(((j + 1) / M) * n));
    let sum = 0;
    for (let i = i0; i < i1; i++) sum += Number(src[i % n]) || 0;
    const avg = sum / (i1 - i0);
    // Map [-1, +1] -> [0, 15] around 7.5 (canonical BitWave nibble scale matching triad.mjs)
    const nib = clamp(Math.round(avg * 7.5 + 7.5), 0, 15);
    hex += nib.toString(16).toUpperCase();
  }
  return hex;
}

/**
 * Convert a BitWave hex register string into a 256-sample waveform frame.
 * `smooth = false` produces crisp 4-bit stepped nibbles; `smooth = true` interpolates linearly.
 */
export function bitWaveHexToFrame(hex, { smooth = false, n = FRAME_SIZE } = {}) {
  const h = cleanHex(hex) || CANONICAL_SIN_HEX;
  const M = h.length;
  const vals = new Float32Array(M);
  for (let i = 0; i < M; i++) {
    const nib = parseInt(h[i], 16) || 0;
    vals[i] = (nib - 7.5) / 7.5;
  }
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (!smooth) {
      const idx = Math.min(M - 1, Math.floor((i / n) * M));
      out[i] = vals[idx];
    } else {
      const pos = (i / n) * M;
      const i0 = Math.floor(pos) % M;
      const i1 = (i0 + 1) % M;
      const f = pos - Math.floor(pos);
      out[i] = vals[i0] * (1 - f) + vals[i1] * f;
    }
  }
  return out;
}

/** Quantize a frame toward an X×Y BitWave lattice with continuous attraction κ in [0, 1]. */
export function quantizeFrameLattice(samples, { bits = 4, kappa = 1, stepsX = 16 } = {}) {
  const n = FRAME_SIZE;
  const src = samples && samples.length === n ? samples : resampleFrame(samples, n);
  const k = clamp(Number(kappa) ?? 1, 0, 1);
  const levels = Math.max(2, (1 << clamp(Math.round(bits), 1, 8)) - 1);
  const sx = clamp(Math.round(Number(stepsX) || 16), 2, n);
  const out = new Float32Array(n);

  for (let b = 0; b < sx; b++) {
    const i0 = Math.floor((b / sx) * n);
    const i1 = Math.max(i0 + 1, Math.floor(((b + 1) / sx) * n));
    let avg = 0;
    for (let i = i0; i < i1; i++) avg += src[i];
    avg /= (i1 - i0);
    const q = Math.round(((avg + 1) * 0.5) * levels) / levels * 2 - 1;
    for (let i = i0; i < i1; i++) {
      out[i] = clamp(src[i] * (1 - k) + q * k, -1, 1);
    }
  }
  return out;
}

// ---------------------------------------------------------------- Single-frame DSP & Triad ops

export function removeDC(samples) {
  const n = samples.length;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += samples[i];
  const mean = sum / Math.max(1, n);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = clamp(samples[i] - mean, -1, 1);
  return out;
}

export function normalizeFrame(samples, target = 0.98) {
  const n = samples.length;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  const out = new Float32Array(n);
  if (peak < 1e-6) return out;
  const g = target / peak;
  for (let i = 0; i < n; i++) out[i] = clamp(samples[i] * g, -1, 1);
  return out;
}

/** Fade endpoints slightly over 4 samples so the cycle meets zero cleanly. */
export function zeroCrossFrame(samples) {
  const n = samples.length;
  const out = new Float32Array(samples);
  const edge = Math.min(8, n >> 4);
  for (let i = 0; i < edge; i++) {
    const w = i / edge;
    out[i] *= w;
    out[n - 1 - i] *= w;
  }
  return out;
}

export function invertPolarity(samples) {
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = -samples[i];
  return out;
}

/** Cyclic sample shift (ROL / ROR). Positive shiftNorm rotates left (advances phase). */
export function rotateFramePhase(samples, shiftNorm = 0) {
  const n = samples.length;
  const shift = ((Math.round(shiftNorm * n) % n) + n) % n;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = samples[(i + shift) % n];
  return out;
}

/**
 * Exact +90° quadrature partner (quarter-turn cyclic rotation for periodic waveforms,
 * matching BitWave's `rol(H, M/4)` = `quadraturePartnerHex`).
 */
export function quadraturePartnerFrame(samples) {
  return rotateFramePhase(samples, 0.25);
}

/**
 * Exact Hilbert-like +90° harmonic phase shift (shifts every harmonic k by -π/2).
 * Unlike cyclic shift (which shifts harmonic k by k*π/2), this rotates every harmonic by +90°.
 */
export function hilbertQuadratureFrame(samples) {
  const { mags, phases } = analyzeFrameFFT(samples);
  const shifted = new Float32Array(phases.length);
  for (let k = 1; k < phases.length; k++) shifted[k] = phases[k] - Math.PI * 0.5;
  return synthesizeFromFFT(mags, shifted, { normalize: false });
}

/**
 * Octave-tile a frame up by `octaveK` octaves (2^k cycles per frame).
 *   - mode "continuous" (default): exact 256-sample periodic compression f -> 2^k f
 *   - mode "bitwise": exact BigInt repunit octave-tiling via `octaveTileHex` (triad.mjs Law 2)
 */
export function octaveTileFrame(samples, octaveK = 1, { mode = "continuous", nibbles = 16 } = {}) {
  const n = samples.length;
  const k = clamp(Math.round(Number(octaveK) || 0), 0, 4);
  if (mode === "bitwise") {
    const srcHex = frameToBitWaveHex(samples, nibbles);
    const tiled = octaveTileHex(srcHex, k, nibbles * 4);
    return bitWaveHexToFrame(tiled.tiledHex, { smooth: false, n });
  }
  const cycles = 1 << k;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = samples[(i * cycles) % n];
  }
  return out;
}

/** Mirror / symmetry transform: "flipX" (reverse time), "odd" (anti-symmetric), "even" (symmetric). */
export function mirrorSymmetry(samples, mode = "odd") {
  const n = samples.length;
  const out = new Float32Array(n);
  if (mode === "flipX") {
    for (let i = 0; i < n; i++) out[i] = samples[n - 1 - i];
    return out;
  }
  const half = n >> 1;
  for (let i = 0; i < half; i++) {
    const v = samples[i];
    out[i] = v;
    out[n - 1 - i] = mode === "even" ? v : -v;
  }
  return out;
}

/** Cylinder (unwindowed steady loop) vs. Sphere (smooth Hann/Morlet pinch to zero at edges). */
export function applyGeometryEnvelope(samples, geometry = "sphere") {
  const n = samples.length;
  if (geometry === "cylinder") return new Float32Array(samples);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const u = i / Math.max(1, n - 1);
    const win = 0.5 - 0.5 * Math.cos(2 * Math.PI * u);
    out[i] = samples[i] * win;
  }
  return out;
}

/** Apply phase preset to a frame's harmonics: "zero" | "schroeder" | "quad" | "random_det". */
export function applyHarmonicPhasePreset(samples, preset = "zero") {
  const { mags, phases } = analyzeFrameFFT(samples);
  const nextPh = new Float32Array(phases.length);
  const activeCount = Math.max(2, mags.reduce((c, v, idx) => c + (idx > 0 && v > 0.005 ? 1 : 0), 0));
  let rank = 0;
  for (let k = 1; k < phases.length; k++) {
    if (preset === "zero") {
      nextPh[k] = 0;
    } else if (preset === "quad") {
      nextPh[k] = Math.PI * 0.5;
    } else if (preset === "schroeder") {
      if (mags[k] > 0.005) {
        nextPh[k] = (Math.PI * rank * (rank - 1)) / activeCount;
        rank++;
      } else {
        nextPh[k] = 0;
      }
    } else {
      nextPh[k] = phases[k];
    }
  }
  return synthesizeFromFFT(mags, nextPh, { normalize: false });
}

// ---------------------------------------------------------------- Morphing & Cross-Osc Derivation

/**
 * Interpolate a single intermediate frame between `frameA` and `frameB` at `t` in [0, 1].
 * Modes:
 *   - "linear": time-domain crossfade (1 - t)*A + t*B
 *   - "quadrature": constant-power Quadrature Endomorphism cos(πt/2)*A + sin(πt/2)*B
 *   - "spectral": Serum 2-style FFT magnitude + shortest-arc phase interpolation
 */
export function interpolateFrames(frameA, frameB, t, mode = "spectral") {
  const u = clamp(Number(t) || 0, 0, 1);
  if (u <= 0) return new Float32Array(frameA);
  if (u >= 1) return new Float32Array(frameB);

  const n = FRAME_SIZE;
  if (mode === "linear" || mode === "quadrature") {
    const wa = mode === "quadrature" ? Math.cos(0.5 * Math.PI * u) : (1 - u);
    const wb = mode === "quadrature" ? Math.sin(0.5 * Math.PI * u) : u;
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      out[i] = clamp(frameA[i] * wa + frameB[i] * wb, -1, 1);
    }
    return out;
  }

  // Spectral FFT morph (magnitude linear + phase shortest-arc unwrap)
  const fa = analyzeFrameFFT(frameA);
  const fb = analyzeFrameFFT(frameB);
  const half = fa.half;
  const mags = new Float32Array(half);
  const phases = new Float32Array(half);
  for (let k = 1; k < half; k++) {
    mags[k] = fa.mags[k] * (1 - u) + fb.mags[k] * u;
    let dph = fb.phases[k] - fa.phases[k];
    while (dph > Math.PI) dph -= 2 * Math.PI;
    while (dph < -Math.PI) dph += 2 * Math.PI;
    phases[k] = fa.phases[k] + dph * u;
  }
  return synthesizeFromFFT(mags, phases, { normalize: false });
}

/** Generate `totalFrames` smoothly morphed frames from `startFrame` to `endFrame` (inclusive). */
export function morphFrameRange(startFrame, endFrame, totalFrames = 8, mode = "spectral") {
  const count = clamp(Math.round(totalFrames), 2, MAX_FRAMES_PER_OSC);
  const frames = [];
  for (let i = 0; i < count; i++) {
    const t = count > 1 ? i / (count - 1) : 0;
    frames.push(interpolateFrames(startFrame, endFrame, t, mode));
  }
  return frames;
}

/**
 * Derive a new frame stack from one or two source oscillator stacks using zero-compute Triad ops:
 *   - "quad": +90° cyclic quadrature partner of stackA
 *   - "sub": Null-Diff (A - B) residual
 *   - "add": Sum (A + B) * 0.5
 *   - "xor": BitWave 4-bit nibble XOR between stackA and stackB
 *   - "quant4": 4-bit BitWave lattice skeleton of stackA
 */
export function deriveFrameStack(stackA, stackB, op = "quad") {
  const len = Math.max(1, stackA ? stackA.length : 0);
  const out = [];
  for (let i = 0; i < len; i++) {
    const a = stackA[i];
    const b = stackB && stackB.length ? stackB[Math.min(stackB.length - 1, i)] : a;
    if (op === "quad") {
      out.push(quadraturePartnerFrame(a));
    } else if (op === "quant4") {
      out.push(quantizeFrameLattice(a, { bits: 4, kappa: 1, stepsX: 16 }));
    } else if (op === "sub") {
      const f = new Float32Array(FRAME_SIZE);
      for (let j = 0; j < FRAME_SIZE; j++) f[j] = clamp(a[j] - b[j], -1, 1);
      out.push(f);
    } else if (op === "add") {
      const f = new Float32Array(FRAME_SIZE);
      for (let j = 0; j < FRAME_SIZE; j++) f[j] = clamp(0.5 * (a[j] + b[j]), -1, 1);
      out.push(f);
    } else if (op === "xor") {
      const ha = frameToBitWaveHex(a, 16);
      const hb = frameToBitWaveHex(b, 16);
      let hz = "";
      for (let c = 0; c < 16; c++) {
        hz += ((parseInt(ha[c], 16) ^ parseInt(hb[c], 16)) & 0xf).toString(16).toUpperCase();
      }
      out.push(bitWaveHexToFrame(hz, { smooth: false }));
    } else {
      out.push(new Float32Array(a));
    }
  }
  return out;
}

// ---------------------------------------------------------------- Interactive Brush Painting

/**
 * Paint a segment between normalized canvas coordinates (u0, v0) and (u1, v1),
 * where u in [0, 1] and v in [-1, 1], with optional grid snap (`gridX`, `gridY`).
 */
export function applyBrushSegment(samples, u0, v0, u1, v1, {
  brush = "line",
  gridX = 0,
  gridY = 0,
  mirror = false,
} = {}) {
  const n = samples.length;
  const out = new Float32Array(samples);

  const snapY = (val) => {
    const c = clamp(val, -1, 1);
    if (!gridY || gridY <= 1) return c;
    return clamp(Math.round(((c + 1) * 0.5) * (gridY - 1)) / (gridY - 1) * 2 - 1, -1, 1);
  };

  let aU = clamp(u0, 0, 1);
  let bU = clamp(u1, 0, 1);
  let aV = snapY(v0);
  let bV = snapY(v1);

  if (brush === "step" || (gridX && gridX >= 2 && brush !== "smooth")) {
    const cells = gridX >= 2 ? gridX : 16;
    const c0 = clamp(Math.floor(Math.min(aU, bU) * cells), 0, cells - 1);
    const c1 = clamp(Math.floor(Math.max(aU, bU) * cells), 0, cells - 1);
    for (let c = c0; c <= c1; c++) {
      const frac = c1 === c0 ? 1 : (c - c0) / (c1 - c0);
      const cellVal = snapY(aU <= bU ? aV * (1 - frac) + bV * frac : bV * (1 - frac) + aV * frac);
      const iStart = Math.floor((c / cells) * n);
      const iEnd = Math.max(iStart + 1, Math.floor(((c + 1) / cells) * n));
      for (let i = iStart; i < iEnd; i++) {
        if (brush === "sine") {
          const t = (i - iStart) / Math.max(1, iEnd - iStart - 1);
          out[i] = snapY(cellVal * Math.sin(Math.PI * t));
        } else if (brush === "arch") {
          const t = (i - iStart) / Math.max(1, iEnd - iStart - 1);
          out[i] = snapY(cellVal * (1 - 4 * (t - 0.5) * (t - 0.5)));
        } else if (brush === "noise") {
          // Deterministic hash noise per sample index
          const h = Math.sin((i + 1) * 12.9898 + cellVal * 78.233) * 43758.5453;
          const r = (h - Math.floor(h)) * 2 - 1;
          out[i] = snapY(r * Math.max(0.25, Math.abs(cellVal)));
        } else {
          out[i] = cellVal;
        }
        if (mirror) out[n - 1 - i] = -out[i];
      }
    }
    return out;
  }

  let i0 = clamp(Math.round(aU * (n - 1)), 0, n - 1);
  let i1 = clamp(Math.round(bU * (n - 1)), 0, n - 1);
  if (i0 > i1) {
    [i0, i1] = [i1, i0];
    [aV, bV] = [bV, aV];
  }

  if (brush === "smooth") {
    const pad = Math.max(2, Math.round(n / 32));
    const s0 = Math.max(0, i0 - pad);
    const s1 = Math.min(n - 1, i1 + pad);
    for (let i = s0; i <= s1; i++) {
      const prev = samples[(i - 1 + n) % n];
      const cur = samples[i];
      const next = samples[(i + 1) % n];
      out[i] = 0.25 * prev + 0.5 * cur + 0.25 * next;
      if (mirror) out[n - 1 - i] = -out[i];
    }
    return out;
  }

  const span = Math.max(1, i1 - i0);
  for (let i = i0; i <= i1; i++) {
    const t = (i - i0) / span;
    let val;
    if (brush === "sine") {
      // Smooth S-curve transition between aV and bV
      const s = 0.5 - 0.5 * Math.cos(Math.PI * t);
      val = aV + (bV - aV) * s;
    } else if (brush === "arch") {
      const mid = 0.5 * (aV + bV);
      const lift = Math.sin(Math.PI * t) * (0.35 * (bV >= 0 ? 1 : -1));
      val = clamp(mid + (bV - aV) * (t - 0.5) + lift, -1, 1);
    } else if (brush === "noise") {
      const h = Math.sin((i + 1) * 12.9898 + (aV + bV) * 78.233) * 43758.5453;
      const r = (h - Math.floor(h)) * 2 - 1;
      val = r * Math.max(0.2, Math.abs(bV));
    } else {
      val = aV + (bV - aV) * t;
    }
    out[i] = snapY(val);
    if (mirror) out[n - 1 - i] = -out[i];
  }
  return out;
}

// ---------------------------------------------------------------- Safe Hex + Formula Evaluator

const MATH_FUNCS = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  abs: Math.abs,
  tanh: Math.tanh,
  sqrt: (x) => Math.sqrt(Math.max(0, x)),
  sign: Math.sign,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
  exp: Math.exp,
  saw: (x) => 2 * (x / (2 * Math.PI) - Math.floor(0.5 + x / (2 * Math.PI))),
  tri: (x) => (2 / Math.PI) * Math.asin(Math.sin(x)),
  sqr: (x) => (Math.sin(x) >= 0 ? 1 : -1),
};

function tokenizeExpr(str) {
  const tokens = [];
  let i = 0;
  const s = str.trim();
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      let num = "";
      while (i < s.length && /[0-9.]/.test(s[i])) num += s[i++];
      const v = Number(num);
      if (!Number.isFinite(v)) throw new Error(`Invalid number: ${num}`);
      tokens.push({ type: "num", val: v });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let id = "";
      while (i < s.length && /[a-zA-Z0-9_]/.test(s[i])) id += s[i++];
      tokens.push({ type: "id", val: id.toLowerCase() });
      continue;
    }
    if ("+-*/^(),".includes(ch)) {
      tokens.push({ type: "op", val: ch });
      i++;
      continue;
    }
    throw new Error(`Unexpected character '${ch}'`);
  }
  return tokens;
}

/**
 * Evaluate either a BitWave hex register (e.g. "8ADEFEDA85210125" or "0x8ADE...")
 * OR a safe mathematical waveform formula (e.g. "sin(pi*x) + 0.35*sin(3*pi*x)", "x", "saw(2*pi*t)").
 * Variables:
 *   x in [-1, +1] (Serum 2 convention), t in [0, 1), w = 2*pi*t, pi = Math.PI, z = frameNorm
 */
export function evalWaveExpression(raw, { frameNorm = 0, n = FRAME_SIZE } = {}) {
  const str = String(raw || "").trim();
  if (!str) return { ok: false, error: "Empty expression" };

  // 1. Check if input is a pure BitWave hex register (4..64 hex chars, optional 0x prefix)
  const hexMatch = /^(?:0x)?([0-9a-fA-F]{4,64})$/.exec(str);
  if (hexMatch && /[0-9a-fA-F]/.test(hexMatch[1]) && !/^(sin|cos|tan|abs|saw|tri|sqr|exp)$/i.test(str)) {
    const hex = hexMatch[1].toUpperCase();
    return { ok: true, kind: "hex", hex, samples: bitWaveHexToFrame(hex, { smooth: false, n }) };
  }

  // 2. Parse safe recursive-descent math expression
  let tokens;
  try {
    tokens = tokenizeExpr(str);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  if (!tokens.length) return { ok: false, error: "Empty expression" };

  let pos = 0;
  const peek = () => tokens[pos];
  const eat = () => tokens[pos++];

  function parseAdd() {
    let left = parseMul();
    while (peek() && peek().type === "op" && (peek().val === "+" || peek().val === "-")) {
      const op = eat().val;
      const right = parseMul();
      const l = left, r = right;
      left = op === "+" ? (env) => l(env) + r(env) : (env) => l(env) - r(env);
    }
    return left;
  }

  function parseMul() {
    let left = parsePow();
    while (peek() && peek().type === "op" && (peek().val === "*" || peek().val === "/")) {
      const op = eat().val;
      const right = parsePow();
      const l = left, r = right;
      left = op === "*" ? (env) => l(env) * r(env) : (env) => {
        const d = r(env);
        return Math.abs(d) < 1e-9 ? 0 : l(env) / d;
      };
    }
    return left;
  }

  function parsePow() {
    let base = parseUnary();
    if (peek() && peek().type === "op" && peek().val === "^") {
      eat();
      const exp = parsePow();
      const b = base, e = exp;
      return (env) => Math.pow(b(env), e(env));
    }
    return base;
  }

  function parseUnary() {
    if (peek() && peek().type === "op" && (peek().val === "+" || peek().val === "-")) {
      const op = eat().val;
      const sub = parseUnary();
      return op === "-" ? (env) => -sub(env) : sub;
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const tok = peek();
    if (!tok) throw new Error("Unexpected end of expression");
    if (tok.type === "num") {
      eat();
      const v = tok.val;
      return () => v;
    }
    if (tok.type === "op" && tok.val === "(") {
      eat();
      const inner = parseAdd();
      if (!peek() || peek().val !== ")") throw new Error("Missing ')'");
      eat();
      return inner;
    }
    if (tok.type === "id") {
      eat();
      const name = tok.val;
      if (peek() && peek().type === "op" && peek().val === "(") {
        eat();
        const args = [];
        if (!peek() || peek().val !== ")") {
          args.push(parseAdd());
          while (peek() && peek().type === "op" && peek().val === ",") {
            eat();
            args.push(parseAdd());
          }
        }
        if (!peek() || peek().val !== ")") throw new Error(`Missing ')' after ${name}(`);
        eat();
        if (name === "pow" && args.length >= 2) {
          return (env) => Math.pow(args[0](env), args[1](env));
        }
        if (name === "min" && args.length >= 2) {
          return (env) => Math.min(args[0](env), args[1](env));
        }
        if (name === "max" && args.length >= 2) {
          return (env) => Math.max(args[0](env), args[1](env));
        }
        const fn = MATH_FUNCS[name];
        if (!fn) throw new Error(`Unknown function '${name}'`);
        const a0 = args[0] || (() => 0);
        return (env) => fn(a0(env));
      }
      if (name === "pi") return () => Math.PI;
      if (name === "tau") return () => 2 * Math.PI;
      if (name === "x") return (env) => env.x;
      if (name === "t") return (env) => env.t;
      if (name === "w") return (env) => env.w;
      if (name === "z") return (env) => env.z;
      throw new Error(`Unknown variable '${name}'`);
    }
    throw new Error(`Unexpected token '${tok.val}'`);
  }

  let fn;
  try {
    fn = parseAdd();
    if (pos < tokens.length) throw new Error(`Unexpected token '${tokens[pos].val}'`);
  } catch (err) {
    return { ok: false, error: err.message };
  }

  const out = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const x = t * 2 - 1;
    const w = t * 2 * Math.PI;
    const v = fn({ x, t, w, z: frameNorm });
    const safe = Number.isFinite(v) ? v : 0;
    out[i] = safe;
    const av = Math.abs(safe);
    if (av > peak) peak = av;
  }
  if (peak > 1) {
    const g = 1 / peak;
    for (let i = 0; i < n; i++) out[i] *= g;
  }
  return { ok: true, kind: "formula", hex: frameToBitWaveHex(out, 16), samples: out };
}

// ---------------------------------------------------------------- Built-in Presets & Default 4-Osc Bank

export function makePresetStack(presetId = "saw") {
  const mk = (fn) => {
    const f = new Float32Array(FRAME_SIZE);
    for (let i = 0; i < FRAME_SIZE; i++) {
      const t = i / FRAME_SIZE;
      const x = t * 2 - 1;
      f[i] = clamp(fn(t, x, 2 * Math.PI * t), -1, 1);
    }
    return f;
  };

  switch (presetId) {
    case "saw":
      return [mk((t) => (t < 0.5 ? t * 2 : (t - 1) * 2))];
    case "sine":
      return [mk((_t, _x, w) => Math.sin(w))];
    case "cos":
      return [mk((_t, _x, w) => Math.cos(w))];
    case "tri":
      return [mk((_t, _x, w) => (2 / Math.PI) * Math.asin(Math.sin(w)))];
    case "square":
      return [mk((t) => (t < 0.5 ? 0.92 : -0.92))];
    case "bitwave-f1":
      return [bitWaveHexToFrame(CANONICAL_SIN_HEX, { smooth: false })];
    case "bitwave-cos":
      return [bitWaveHexToFrame(CANONICAL_COS_HEX, { smooth: false })];
    case "chime-morlet": {
      const frames = [];
      for (let s = 0; s < 8; s++) {
        const z = s / 7;
        const cycles = 1 + z * 3;
        frames.push(mk((t) => {
          const env = 0.5 - 0.5 * Math.cos(2 * Math.PI * t);
          return Math.sin(2 * Math.PI * cycles * t) * (0.25 + 0.75 * env);
        }));
      }
      return frames;
    }
    case "triad-ladder": {
      // 4-step Z_4 quadrature ladder from canonical BitWave F1
      const f0 = bitWaveHexToFrame(CANONICAL_SIN_HEX, { smooth: false });
      const f1 = bitWaveHexToFrame(CANONICAL_COS_HEX, { smooth: false });
      const f2 = invertPolarity(f0);
      const f3 = bitWaveHexToFrame(CANONICAL_NEG_COS_HEX, { smooth: false });
      return morphFrameRange(f0, f1, 4, "spectral")
        .concat(morphFrameRange(f1, f2, 4, "spectral").slice(1))
        .concat(morphFrameRange(f2, f3, 4, "spectral").slice(1));
    }
    case "harmonic-sweep": {
      const f0 = mk((_t, _x, w) => Math.sin(w));
      const f1 = mk((t) => (t < 0.5 ? t * 2 : (t - 1) * 2));
      return morphFrameRange(f0, f1, 8, "spectral");
    }
    case "octave-tiling": {
      const base = bitWaveHexToFrame(CANONICAL_SIN_HEX, { smooth: false });
      return [
        base,
        octaveTileFrame(base, 1, { mode: "bitwise" }),
        octaveTileFrame(base, 2, { mode: "bitwise" }),
        octaveTileFrame(base, 3, { mode: "bitwise" }),
      ];
    }
    default:
      return [mk((_t, _x, w) => Math.sin(w))];
  }
}

export const WAVETABLE_PRESETS = [
  { id: "saw", label: "Init Saw (Serum)" },
  { id: "sine", label: "Pure Sine (+sin)" },
  { id: "cos", label: "Pure Cosine (+cos)" },
  { id: "bitwave-f1", label: "BitWave F1 Hex (8ADE…)" },
  { id: "bitwave-cos", label: "BitWave +cos (FEDA…)" },
  { id: "triad-ladder", label: "Triad Z4 Quadrature (10f)" },
  { id: "harmonic-sweep", label: "Sine → Saw Morph (8f)" },
  { id: "chime-morlet", label: "Chime Morlet Sphere (8f)" },
  { id: "octave-tiling", label: "Bitwise Octave Tile 2^k (4f)" },
  { id: "tri", label: "Triangle" },
  { id: "square", label: "Square / Pulse" },
];

/**
 * Create a clean default 4-Oscillator Wavetable Bank aligned to AllWave's Klein V4 roles:
 *   OSC 1 (+cos Sustain): Harmonic sweep (Sine/Cos -> Saw, 8 frames)
 *   OSC 2 (+sin Grain):   Chime Morlet Sphere grain stack (8 frames)
 *   OSC 3 (I/Q Overlap):  BitWave F1 Hex Z4 quadrature ladder (8 frames)
 *   OSC 4 (-cos Brake):   Derived polarity-inverted harmonic brake (8 frames)
 */
export function createDefaultBank() {
  const osc0 = makePresetStack("harmonic-sweep");
  const osc1 = makePresetStack("chime-morlet");
  const osc2 = morphFrameRange(
    bitWaveHexToFrame(CANONICAL_SIN_HEX, { smooth: false }),
    bitWaveHexToFrame(CANONICAL_COS_HEX, { smooth: false }),
    8,
    "linear"
  );
  const osc3 = deriveFrameStack(osc0, osc2, "sub").map((f) => normalizeFrame(f, 0.88));
  return [
    { id: "OSC 1", sub: "+cos Sustain", frames: osc0, activeFrame: 0, wtPos: 0.0, level: 0.85, phaseDeg: 0, muted: false, solo: false, sync: true },
    { id: "OSC 2", sub: "+sin Grain", frames: osc1, activeFrame: 0, wtPos: 0.25, level: 0.65, phaseDeg: 90, muted: false, solo: false, sync: true },
    { id: "OSC 3", sub: "I/Q BitWave", frames: osc2, activeFrame: 0, wtPos: 0.50, level: 0.55, phaseDeg: 180, muted: false, solo: false, sync: true },
    { id: "OSC 4", sub: "−cos Brake", frames: osc3, activeFrame: 0, wtPos: 0.75, level: 0.35, phaseDeg: 270, muted: true, solo: false, sync: true },
  ];
}

// ---------------------------------------------------------------- Triad / BitWave / Timeline Codecs

/** Export an oscillator's frame bank to a native `.bitwave.json` (schema 5) register file. */
export function exportOscToBitWaveJson(frames, { name = "AllWave Osc Bank", nibbles = 16 } = {}) {
  const list = Array.isArray(frames) && frames.length ? frames : [new Float32Array(FRAME_SIZE)];
  const lanes = {};
  list.forEach((f, idx) => {
    const aHex = frameToBitWaveHex(f, nibbles);
    const bHex = quadraturePartnerHex(aHex);
    lanes[String(idx)] = {
      a: aHex,
      b: bHex,
      op: "SUB",
      showB: true,
      bSync: true,
    };
  });
  return {
    schema: 5,
    N: nibbles * 4,
    source: "allwave-wavetable-editor",
    name,
    lanes,
  };
}

/** Export the 4-oscillator bank's active frames as a `chime-triad/1` wire packet for Chime/BitWave. */
export function exportBankToChimeTriad(bank, activeOscIdx = 0, { nibbles = 16 } = {}) {
  const osc = bank[clamp(activeOscIdx, 0, bank.length - 1)] || bank[0];
  const fIdx = clamp(osc.activeFrame || 0, 0, Math.max(0, osc.frames.length - 1));
  const activeSamples = osc.frames[fIdx] || new Float32Array(FRAME_SIZE);
  const sinHex = frameToBitWaveHex(activeSamples, nibbles);
  const cosHex = quadraturePartnerHex(sinHex);
  const tiled = octaveTileHex(sinHex, 0, nibbles * 4);

  const lanes = bank.map((o, idx) => {
    const fi = clamp(o.activeFrame || 0, 0, Math.max(0, o.frames.length - 1));
    const a = frameToBitWaveHex(o.frames[fi] || new Float32Array(FRAME_SIZE), nibbles);
    const b = quadraturePartnerHex(a);
    return {
      id: `OSC${idx + 1}`,
      label: `${o.id} ${o.sub || ""}`.trim(),
      a,
      b,
      op: idx === 3 ? "SUB" : "ADD",
      muted: !!o.muted,
      level: Number(o.level) || 0,
      phaseDeg: Number(o.phaseDeg) || 0,
      frameIndex: fi,
      frameCount: o.frames.length,
    };
  });

  const phiRad = ((Number(osc.phaseDeg) || 0) * Math.PI) / 180;
  return {
    schema: "chime-triad/1",
    source: "allwave-studio",
    name: `AllWave ${osc.id} F${fIdx + 1}/${osc.frames.length}`,
    widthBits: tiled.widthBits,
    nibbles: tiled.nibbles,
    domain: "waveform",
    sinHex,
    cosHex,
    hex: sinHex,
    lanes,
    pFamily: {
      phaseRad: Number(phiRad.toFixed(6)),
      phiDeg: Number((osc.phaseDeg || 0).toFixed(2)),
      cosPhi: Number(Math.cos(phiRad).toFixed(6)),
      sinPhi: Number(Math.sin(phiRad).toFixed(6)),
    },
    frames: osc.frames.map((f, i) => ({
      idx: i,
      hex: frameToBitWaveHex(f, nibbles),
    })),
  };
}

/**
 * Import `.bitwave.json`, `chime-triad/1`, `stpg-vec/1`, or bare hex into an array of 256-sample frames.
 * Uses `parseTriadInput` from `src/agent/triad.mjs` as the single source of truth.
 */
export function importTriadToFrames(raw, { smooth = false } = {}) {
  const parsed = parseTriadInput(raw);
  if (!parsed.ok) return { ok: false, error: parsed.reason || "Unsupported Triad input" };
  const frames = [];
  for (const fr of parsed.frames || []) {
    if (fr.hex && cleanHex(fr.hex)) {
      frames.push(bitWaveHexToFrame(fr.hex, { smooth }));
    } else if (fr.values && fr.values.length) {
      // Normalize [0..1] vector values to [-1..1]
      const arr = new Float32Array(fr.values.length);
      for (let i = 0; i < fr.values.length; i++) arr[i] = clamp(fr.values[i] * 2 - 1, -1, 1);
      frames.push(resampleFrame(arr, FRAME_SIZE));
    }
    if (frames.length >= MAX_FRAMES_PER_OSC) break;
  }
  if (!frames.length) return { ok: false, error: "No frames found in input" };
  return { ok: true, frames, kind: parsed.format || "triad", label: parsed.label || "Imported Triad" };
}

/**
 * Bake an oscillator's frame stack into AllWave RGBA frames ready to load onto the Studio timeline
 * (via `loadPlayableVisualSlot` / `state.slots`).
 *   - `domain === "spectrum"`: renders each frame's FFT harmonic spectrum vertically (bright horizontal partial lines!)
 *   - `domain === "waveform"`: renders the luminous 2D waveform trace directly so STFT/PCM displays the wave shape
 */
export function framesToTimelineRGBA(frames, {
  w = 240,
  h = 160,
  domain = "spectrum",
  accentRgb = [52, 222, 134],
} = {}) {
  const list = Array.isArray(frames) && frames.length ? frames : [new Float32Array(FRAME_SIZE)];
  const [cr, cg, cb] = accentRgb;
  return list.map((samples, idx) => {
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;

    if (domain === "spectrum") {
      const { mags } = analyzeFrameFFT(samples);
      // Map harmonics k = 1..64 cleanly across vertical height (fundamental at bottom, overtones up)
      const maxK = Math.min(64, mags.length - 1);
      let maxMag = 1e-6;
      for (let k = 1; k <= maxK; k++) if (mags[k] > maxMag) maxMag = mags[k];

      for (let k = 1; k <= maxK; k++) {
        const amp = Math.pow(clamp(mags[k] / maxMag, 0, 1), 0.7);
        if (amp < 0.015) continue;
        // Bottom-to-top harmonic placement (k=1 near bottom 12%, k=maxK near top 92%)
        const u = 0.08 + ((k - 1) / Math.max(1, maxK - 1)) * 0.84;
        const yc = Math.round((1 - u) * (h - 1));
        for (let dy = -1; dy <= 1; dy++) {
          const y = yc + dy;
          if (y < 0 || y >= h) continue;
          const falloff = dy === 0 ? 1 : 0.42;
          const bright = amp * falloff;
          const r = Math.min(255, Math.round(cr * bright + 90 * bright * bright));
          const g = Math.min(255, Math.round(cg * bright + 75 * bright * bright));
          const b = Math.min(255, Math.round(cb * bright + 70 * bright * bright));
          const rowOff = y * w * 4;
          for (let x = 0; x < w; x++) {
            // Subtle smooth fade at horizontal edges to prevent inter-slot click
            const edge = x < 6 ? x / 6 : (x > w - 7 ? (w - 1 - x) / 6 : 1);
            const o = rowOff + x * 4;
            rgba[o] = Math.min(255, rgba[o] + Math.round(r * edge));
            rgba[o + 1] = Math.min(255, rgba[o + 1] + Math.round(g * edge));
            rgba[o + 2] = Math.min(255, rgba[o + 2] + Math.round(b * edge));
          }
        }
      }
    } else {
      // Waveform domain: draw crisp glowing waveform ribbon into RGBA
      const n = samples.length;
      for (let x = 0; x < w; x++) {
        const sIdx = Math.min(n - 1, Math.floor((x / w) * n));
        const v = clamp(samples[sIdx], -1, 1);
        const yc = Math.round((0.5 - v * 0.42) * (h - 1));
        for (let dy = -2; dy <= 2; dy++) {
          const y = yc + dy;
          if (y < 0 || y >= h) continue;
          const falloff = dy === 0 ? 1 : (Math.abs(dy) === 1 ? 0.65 : 0.25);
          const o = (y * w + x) * 4;
          rgba[o] = Math.min(255, Math.round(cr * falloff + 70 * (dy === 0 ? 1 : 0)));
          rgba[o + 1] = Math.min(255, Math.round(cg * falloff + 55 * (dy === 0 ? 1 : 0)));
          rgba[o + 2] = Math.min(255, Math.round(cb * falloff + 55 * (dy === 0 ? 1 : 0)));
        }
      }
    }

    return {
      name: `wt_f${String(idx + 1).padStart(2, "0")}.png`,
      rgba,
      w,
      h,
      hex: frameToBitWaveHex(samples, 16),
    };
  });
}
