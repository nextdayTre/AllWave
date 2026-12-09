// Pure multi-track DAW bus, lossless Cavity (±r) split, Bit-Depth/Attraction quantization,
// Polarity-Inversion Null Diff, and BitWave Waveform-mode PCM synthesis.
//
// Zero dependencies — deterministic in Node and browser.
// Implements docs/SUITE-CAUSALITY.md §§1–4.

const EPS = 1e-12;

/** Clamp v to [lo, hi]. */
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Quantize a mono Float32Array to `bits` (4, 8, 12, 16, 24, or 32=float passthrough)
 * with proportional 4-bit lattice pull `latticePull` in [0, 1] (0 = dry float, 1 = full lattice snap).
 *
 * Convention note (docs/SUITE-CAUSALITY.md §2.1):
 *   In the Ramanujan Chime UI, `Attract κ = 1` pulls BitWave into the continuous Chime wave,
 *   whereas `latticePull` (`1 − κ` on the wire) pulls continuous amplitudes onto the discrete
 *   4-bit nibble grid (0x0..0xF -> -1..+1 around the 0x8/7.5 midpoint).
 */
export function quantizePcm(input, bits = 32, latticePull = 1) {
  const n = input ? input.length : 0;
  const out = new Float32Array(n);
  if (!n) return out;
  const b = Number(bits) || 32;
  const k = clamp(Number.isFinite(latticePull) ? latticePull : 1, 0, 1);
  if (b >= 32 || k <= 0) {
    out.set(input);
    return out;
  }
  const levels = Math.pow(2, clamp(Math.round(b), 2, 24));
  const maxStep = levels - 1;
  const half = maxStep * 0.5;
  const invHalf = 1 / half;
  const dry = 1 - k;

  for (let i = 0; i < n; i++) {
    const x = input[i];
    const xc = clamp(x, -1, 1);
    const q = (Math.round((xc + 1) * half) * invHalf) - 1;
    out[i] = x * dry + q * k;
  }
  return out;
}

/**
 * Resolve unambiguous 4-bit lattice pull in [0, 1] from a Chime `collapse` descriptor:
 * uses explicit `collapse.latticePull` when present, otherwise converts Chime `Attract κ` via `1 − κ`.
 */
export function resolveLatticePull(collapse) {
  if (!collapse || typeof collapse !== "object") return 1;
  if (Number.isFinite(Number(collapse.latticePull))) {
    return clamp(Number(collapse.latticePull), 0, 1);
  }
  if (Number.isFinite(Number(collapse.kappa))) {
    return clamp(1 - Number(collapse.kappa), 0, 1);
  }
  return 1;
}

/**
 * Resolve normalized cavity rail ratio η = r / R = sin ψ and radial cosine complement cos ψ = √(1 − η²)
 * from a Chime `cavity` descriptor.
 */
export function resolveCavityRatio(cavity, fallback = 0.7) {
  if (!cavity || typeof cavity !== "object") {
    const eta = clamp(Number(fallback) || 0.7, 0.02, 1.0);
    return { eta, sinPsi: eta, cosPsi: Math.sqrt(Math.max(0, 1 - eta * eta)) };
  }
  let eta = Number(cavity.eta);
  if (!Number.isFinite(eta) && Number.isFinite(Number(cavity.r)) && Number.isFinite(Number(cavity.R)) && Number(cavity.R) > 0) {
    eta = Number(cavity.r) / Number(cavity.R);
  }
  if (!Number.isFinite(eta)) eta = Number(fallback) || 0.7;
  eta = clamp(eta, 0.02, 1.0);
  const cosPsi = Number.isFinite(Number(cavity.cosPsi))
    ? clamp(Number(cavity.cosPsi), 0, 1)
    : Math.sqrt(Math.max(0, 1 - eta * eta));
  return { eta, sinPsi: eta, cosPsi };
}

/**
 * Lossless additive Cavity (±r) decomposition:
 *   cavity[i] = clamp(x, -r, +r)
 *   shell[i]  = x - cavity[i]
 *
 * Guarantees cavity[i] + shell[i] === x (within Float32 representation) and computes
 * 4-state boundary distribution (+shell, +cavity, -cavity, -shell).
 */
export function splitCavity(input, r = 0.7) {
  const n = input ? input.length : 0;
  const rad = clamp(Number.isFinite(r) ? r : 0.7, 0.02, 1.0);
  const cavity = new Float32Array(n);
  const shell = new Float32Array(n);
  let posShell = 0, posCavity = 0, negCavity = 0, negShell = 0;

  for (let i = 0; i < n; i++) {
    const x = input[i];
    let c = x;
    if (x > rad) {
      c = rad;
      posShell++;
    } else if (x < -rad) {
      c = -rad;
      negShell++;
    } else if (x >= 0) {
      posCavity++;
    } else {
      negCavity++;
    }
    cavity[i] = c;
    shell[i] = x - c;
  }

  const inv = n > 0 ? 1 / n : 0;
  return {
    r: rad,
    cavity,
    shell,
    stats: {
      posShell: posShell * inv,
      posCavity: posCavity * inv,
      negCavity: negCavity * inv,
      negShell: negShell * inv,
      shellRatio: (posShell + negShell) * inv,
    },
  };
}

/**
 * Encode a mono signal into a compact 4-bit BitWave hex register (`nibbles` hex chars).
 * Mode "quant" quantizes window means to 0x0..0xF; mode "cavity" emits the 4-state
 * cavity comparator frame (+shell=F, +cavity=B, -cavity=4, -shell=0).
 */
export function encodeBitWaveHex(samples, { nibbles = 16, mode = "quant", r = 0.7 } = {}) {
  const m = Math.max(4, Math.min(128, Math.floor(nibbles)));
  if (!samples || !samples.length) return "8".repeat(m);
  const rad = clamp(r, 0.02, 1.0);
  const n = samples.length;
  const out = new Array(m);

  for (let j = 0; j < m; j++) {
    const s0 = Math.floor((j / m) * n);
    const s1 = Math.max(s0 + 1, Math.floor(((j + 1) / m) * n));
    // Pick peak-signed value in each bucket so transients survive downsampling
    let pick = 0;
    let maxAbs = -1;
    for (let i = s0; i < s1 && i < n; i++) {
      const v = samples[i];
      const a = v < 0 ? -v : v;
      if (a > maxAbs) { maxAbs = a; pick = v; }
    }
    let nib;
    if (mode === "cavity") {
      if (pick > rad) nib = 0xF;
      else if (pick >= 0) nib = 0xB;
      else if (pick >= -rad) nib = 0x4;
      else nib = 0x0;
    } else {
      nib = Math.round(clamp((pick + 1) * 0.5, 0, 1) * 15);
    }
    out[j] = nib.toString(16).toUpperCase();
  }
  return out.join("");
}

/**
 * Fourier Duality Mode 1 ("Waveform — every nibble is a sample"):
 * Synthesize a BitWave hex register directly into time-domain PCM across `totalSamples`.
 *
 * geometry:
 *   "cylinder" — unwindowed steady-state periodic loop (constant amplitude)
 *   "sphere"   — Hann-tapered grain envelope per slot/measure
 */
export function registerToPcm(hex, totalSamples, sr = 48000, opts = {}) {
  const clean = String(hex || "").replace(/^0x/i, "").replace(/[^0-9a-fA-F]/g, "");
  const n = Math.max(0, Math.floor(totalSamples));
  const out = new Float32Array(n);
  if (!n || !clean.length) return out;

  const m = clean.length;
  const table = new Float32Array(m);
  for (let i = 0; i < m; i++) {
    table[i] = (parseInt(clean[i], 16) - 7.5) / 7.5;
  }

  const freqHz = Number(opts.freqHz) > 0 ? Number(opts.freqHz) : 110;
  const geometry = opts.geometry === "sphere" ? "sphere" : "cylinder";
  const slotSamples = Math.max(1, Math.floor(opts.slotSamples || n));
  const interpolate = opts.interpolate !== false;
  const gain = Number.isFinite(opts.gain) ? opts.gain : 0.85;
  const phaseStep = (freqHz * m) / sr;

  for (let i = 0; i < n; i++) {
    const pos = (i * phaseStep) % m;
    let s;
    if (interpolate) {
      const i0 = Math.floor(pos);
      const i1 = (i0 + 1) % m;
      const f = pos - i0;
      s = table[i0] * (1 - f) + table[i1] * f;
    } else {
      s = table[Math.floor(pos) % m];
    }
    if (geometry === "sphere") {
      const u = (i % slotSamples) / slotSamples;
      const env = 0.5 - 0.5 * Math.cos(2 * Math.PI * u);
      s *= env;
    }
    out[i] = s * gain;
  }
  return out;
}

/** Measure RMS and peak in dBFS for any mono buffer. */
export function measureBuffer(buf) {
  const n = buf ? buf.length : 0;
  if (!n) return { rms: 0, peak: 0, rmsDb: -120, peakDb: -120 };
  let ss = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const v = buf[i];
    const a = v < 0 ? -v : v;
    if (a > peak) peak = a;
    ss += v * v;
  }
  const rms = Math.sqrt(ss / n);
  return {
    rms,
    peak,
    rmsDb: 20 * Math.log10(Math.max(rms, 1e-6)),
    peakDb: 20 * Math.log10(Math.max(peak, 1e-6)),
  };
}

/**
 * Evaluate the parallel DAW Tracklist & Derived Bus:
 *   Track A : Primary signal (dry / source)
 *   Track B : Reference / Collapsed K / Secondary lane
 *   Track Z : Derived Bus ("mix" | "null" | "cavity" | "shell" | "collapse")
 *
 * Honors Mute, Solo, and Polarity Inversion (Ø) on every track without mutating inputs.
 */
export function evaluateTrackBus({
  trackA,
  trackB,
  busMode = "mix",
  cavityR = 0.7,
  collapseWet = 0.5,
  zState = { mute: false, solo: false, invert: false },
} = {}) {
  const aBuf = trackA && trackA.samples ? trackA.samples : new Float32Array(0);
  const bBuf = trackB && trackB.samples ? trackB.samples : new Float32Array(aBuf.length);
  const n = Math.max(aBuf.length, bBuf.length);

  const aSign = trackA && trackA.invert ? -1 : 1;
  const bSign = trackB && trackB.invert ? -1 : 1;
  const aGain = (trackA && Number.isFinite(trackA.gain) ? trackA.gain : 1) * aSign;
  const bGain = (trackB && Number.isFinite(trackB.gain) ? trackB.gain : 1) * bSign;

  const effA = new Float32Array(n);
  const effB = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    effA[i] = (i < aBuf.length ? aBuf[i] : 0) * aGain;
    effB[i] = (i < bBuf.length ? bBuf[i] : 0) * bGain;
  }

  // Derive Track Z according to busMode
  const zRaw = new Float32Array(n);
  let cavityStats = null;
  const rad = clamp(cavityR, 0.02, 1.0);

  if (busMode === "null") {
    for (let i = 0; i < n; i++) zRaw[i] = effA[i] - effB[i];
  } else if (busMode === "cavity" || busMode === "shell") {
    const split = splitCavity(effA, rad);
    cavityStats = split.stats;
    zRaw.set(busMode === "cavity" ? split.cavity : split.shell);
  } else if (busMode === "collapse") {
    const w = clamp(collapseWet, 0, 1);
    const dry = 1 - w;
    for (let i = 0; i < n; i++) zRaw[i] = effA[i] * dry + effB[i] * w;
  } else {
    // "mix": sum active (unmuted) A and B; if both active, average-safe sum without hiding null cancellation!
    const aOn = !(trackA && trackA.mute);
    const bOn = !(trackB && trackB.mute);
    for (let i = 0; i < n; i++) {
      zRaw[i] = (aOn ? effA[i] : 0) + (bOn ? effB[i] : 0);
    }
  }

  if (zState && zState.invert) {
    for (let i = 0; i < n; i++) zRaw[i] = -zRaw[i];
  }

  // Determine monitored master output honoring Solo / Mute across A, B, Z
  const soloA = !!(trackA && trackA.solo);
  const soloB = !!(trackB && trackB.solo);
  const soloZ = !!(zState && zState.solo);
  const anySolo = soloA || soloB || soloZ;

  const output = new Float32Array(n);
  if (anySolo) {
    for (let i = 0; i < n; i++) {
      output[i] = (soloA ? effA[i] : 0) + (soloB ? effB[i] : 0) + (soloZ ? zRaw[i] : 0);
    }
  } else if (zState && zState.mute) {
    // Bus Z muted -> fall back to unmuted A / B directly
    const aOn = !(trackA && trackA.mute);
    const bOn = !(trackB && trackB.mute);
    for (let i = 0; i < n; i++) {
      output[i] = (aOn ? effA[i] : 0) + (bOn ? effB[i] : 0);
    }
  } else {
    output.set(zRaw);
  }

  const mA = measureBuffer(effA);
  const mB = measureBuffer(effB);
  const mZ = measureBuffer(zRaw);
  const mOut = measureBuffer(output);

  return {
    effA,
    effB,
    trackZ: zRaw,
    output,
    cavityStats: cavityStats || splitCavity(effA, rad).stats,
    meters: { A: mA, B: mB, Z: mZ, out: mOut },
    soloActive: anySolo,
  };
}
