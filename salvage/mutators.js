// Harmor pre-synthesis plane mutators.
//
// REFERENCE ONLY. Nothing in src/ or studio/ imports this file.
//
// Source: workbench/mutators.py (227 lines, transcribed operation by operation).
// Every mutator is STATELESS: `applyMutators(bank, params)` returns a new bank and
// never touches the input. That is what makes these portable — they are 2-D array
// transforms on (amps[P,C], freqs[P,C]), not synth state.
//
// LAYOUT (deliberately matches the Python's bottom-anchored convention):
//   amps[p*C + c]   p = 0 is PARTIAL 1 (the bottom image row), c = time column
//   P = rows/partials, C = columns/time
//
// WHY THESE EXIST AT ALL: in Harmor the sound-shaping modules mutate the partial
// planes *before* oscillator summation, so there is no time-domain phase distortion
// from IIR filters or all-pass phasers, and the display can render the exact mutated
// partials without synthesizing audio first.

/** Defaults mirror MutatorParams in workbench/mutators.py. */
export function defaultParams() {
  return {
    // IMG plane shapers
    gainScale: 1.0,
    sharpen: 0.0,
    denoise: 0.0,
    formantSemi: 0.0,
    freqScale: 1.0,
    // harmonizer
    harmAmount: 0.0,
    harmClones: 3,
    harmShift: 1,
    // blur
    blurAttack: 0.0,
    blurDecay: 0.0,
    blurHarm: 0.0,
    // pluck
    pluckMix: 0.0,
    pluckDecayS: 1.5,
    // filter
    filterMode: "off",
    filterCutoffHz: 3500.0,
    filterSlope: 4.0,
    filterRes: 0.0,
    filterEnvOct: 0.0,
    // phaser
    phaserMix: 0.0,
    phaserCycles: 3.5,
    phaserSpeedHz: 0.8,
    phaserOffset: 0.0,
    // prism
    prismAmount: 0.0,
    prismMode: "fromVol",
  };
}

/**
 * Minimal bank shape this module understands.
 * @param {{amps: ArrayLike<number>, P: number, C: number,
 *          freqsBase?: ArrayLike<number>, pitchOct?: ArrayLike<number>|null,
 *          colTimes?: ArrayLike<number>|null}} spec
 */
export function makeBank({ amps, P, C, freqsBase, pitchOct = null, colTimes = null }) {
  if (amps.length !== P * C) throw new Error(`amps length ${amps.length} != P*C ${P * C}`);
  const fb = freqsBase || Float64Array.from({ length: P }, (_, p) => 100 * (p + 1));
  const ct = colTimes || Float64Array.from({ length: C }, (_, c) => c / Math.max(1, C - 1));
  return { amps: Float64Array.from(amps), P, C, freqsBase: Float64Array.from(fb), pitchOct, colTimes: Float64Array.from(ct) };
}

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

/** reflect padding index, numpy mode="reflect" (no edge repeat). */
function reflectIdx(i, n) {
  if (n <= 1) return 0;
  let x = i;
  while (x < 0 || x >= n) {
    if (x < 0) x = -x;
    if (x >= n) x = 2 * (n - 1) - x;
  }
  return x;
}

/**
 * Apply the mutator chain. Order and formulas are the Python's, in the same sequence.
 * @returns {{amps: Float64Array, freqs: Float64Array, P: number, C: number}}
 */
export function applyMutators(bank, paramsInput = {}) {
  const mp = { ...defaultParams(), ...paramsInput };
  const { P, C, freqsBase, pitchOct, colTimes } = bank;
  let amps = Float64Array.from(bank.amps); // copy: stateless
  const idx = (p, c) => p * C + c;

  // --- 1A. denoise gate (before scaling, so the noise floor isn't crushed upward)
  if (mp.denoise > 1e-5) {
    const thr = clamp(mp.denoise, 0, 0.999);
    const inv = 1 / Math.max(1e-6, 1 - thr);
    for (let i = 0; i < amps.length; i++) {
      amps[i] = amps[i] < thr ? 0 : (amps[i] - thr) * inv;
    }
  }

  // --- 1B. gain SCALE (g<1 crushes toward uniform 1.0; g>1 expands)
  if (Math.abs(mp.gainScale - 1) > 1e-4) {
    const g = Math.max(0, mp.gainScale);
    if (g < 1) {
      const ge = Math.max(0.05, g);
      for (let i = 0; i < amps.length; i++) {
        amps[i] = amps[i] > 1e-4 ? Math.pow(clamp(amps[i], 0, 1), ge) : 0;
      }
    } else {
      for (let i = 0; i < amps.length; i++) amps[i] = Math.pow(clamp(amps[i], 0, 1), g);
    }
  }

  // --- 1C. sharpen: 5-tap vertical unsharp mask (.1/.2/.4/.2/.1), x2.5
  if (mp.sharpen > 1e-4 && P >= 5) {
    const out = new Float64Array(amps.length);
    for (let p = 0; p < P; p++) {
      for (let c = 0; c < C; c++) {
        const a = amps[idx(p, c)];
        const mean =
          0.1 * amps[idx(reflectIdx(p - 2, P), c)] +
          0.2 * amps[idx(reflectIdx(p - 1, P), c)] +
          0.4 * a +
          0.2 * amps[idx(reflectIdx(p + 1, P), c)] +
          0.1 * amps[idx(reflectIdx(p + 2, P), c)];
        out[idx(p, c)] = clamp(a + mp.sharpen * 2.5 * (a - mean), 0, 1.5);
      }
    }
    amps = out;
  }

  // --- 1D. formant shift: partial k reads the envelope that lived at f_k·2^(-S/12)
  if (Math.abs(mp.formantSemi) > 1e-3 && P > 1) {
    const scale = Math.pow(2, -mp.formantSemi / 12);
    const out = new Float64Array(amps.length);
    for (let p = 0; p < P; p++) {
      const src = (p + 1) * scale - 1;
      const valid = src >= 0 && src <= P - 1;
      const sc = clamp(src, 0, P - 1);
      const lo = Math.floor(sc);
      const hi = Math.min(lo + 1, P - 1);
      const frac = sc - lo;
      for (let c = 0; c < C; c++) {
        out[idx(p, c)] = valid ? amps[idx(lo, c)] * (1 - frac) + amps[idx(hi, c)] * frac : 0;
      }
    }
    amps = out;
  }

  // --- 2. harmonizer: clone the spectrum at k·(1 + c·step), weight 1/(c+0.5)
  if (mp.harmAmount > 1e-4 && mp.harmClones >= 1) {
    const clones = Math.min(Math.max(1, Math.trunc(mp.harmClones)), 8);
    const step = Math.max(1, Math.trunc(mp.harmShift));
    const cloneBuf = new Float64Array(amps.length);
    for (let c = 1; c <= clones; c++) {
      const mult = 1 + c * step;
      const weight = 1 / (c + 0.5);
      for (let p = 0; p < P; p++) {
        const target = (p + 1) * mult;
        if (target > P) continue;
        const tp = target - 1;
        for (let cc = 0; cc < C; cc++) cloneBuf[idx(tp, cc)] += amps[idx(p, cc)] * weight;
      }
    }
    const a = mp.harmAmount;
    for (let i = 0; i < amps.length; i++) {
      amps[i] = (1 - a) * amps[i] + a * clamp(cloneBuf[i], 0, 1.5);
    }
  }

  // --- 3A. time blur: one-pole follower across columns, asymmetric attack/decay
  if ((mp.blurAttack > 1e-4 || mp.blurDecay > 1e-4) && C > 1) {
    const aAtt = Math.pow(clamp(mp.blurAttack, 0, 0.995), 0.35) * 0.96;
    const aDec = Math.pow(clamp(mp.blurDecay, 0, 0.995), 0.35) * 0.985;
    for (let c = 1; c < C; c++) {
      for (let p = 0; p < P; p++) {
        const prev = amps[idx(p, c - 1)];
        const cur = amps[idx(p, c)];
        amps[idx(p, c)] = cur >= prev ? aAtt * prev + (1 - aAtt) * cur : Math.max(cur, aDec * prev);
      }
    }
  }

  // --- 3B. harmonic blur: vertical Gaussian across partials, sigma = knob·8
  if (mp.blurHarm > 1e-4 && P >= 3) {
    const sigma = mp.blurHarm * 8;
    if (sigma >= 0.25) {
      const rad = Math.min(Math.floor(P / 2), Math.max(2, Math.round(sigma * 3)));
      const kernel = new Float64Array(2 * rad + 1);
      let ksum = 0;
      for (let i = -rad; i <= rad; i++) {
        const v = Math.exp(-0.5 * (i / sigma) ** 2);
        kernel[i + rad] = v;
        ksum += v;
      }
      for (let i = 0; i < kernel.length; i++) kernel[i] /= ksum;
      const out = new Float64Array(amps.length);
      for (let p = 0; p < P; p++) {
        for (let c = 0; c < C; c++) {
          let acc = 0;
          for (let i = -rad; i <= rad; i++) {
            acc += kernel[i + rad] * amps[idx(reflectIdx(p + i, P), c)];
          }
          out[idx(p, c)] = acc;
        }
      }
      amps = out;
    }
  }

  // --- 4. pluck: per-partial exponential decay, high partials 10x faster
  if (mp.pluckMix > 1e-4 && C > 1) {
    const m = clamp(mp.pluckMix, 0, 1);
    const t0 = colTimes[0];
    for (let p = 0; p < P; p++) {
      const shape = P > 1 ? 0.25 + (2.25 * p) / (P - 1) : 1; // linspace(0.25, 2.5, P)
      const tau = Math.max(0.02, mp.pluckDecayS) / shape;
      for (let c = 0; c < C; c++) {
        const env = Math.exp(-(colTimes[c] - t0) / tau);
        amps[idx(p, c)] *= (1 - m) + m * env;
      }
    }
  }

  // --- 5. effective partial frequencies: pitch plane, then prism
  const freqs = new Float64Array(amps.length);
  let anyPitch = false;
  if (pitchOct) {
    for (let i = 0; i < pitchOct.length; i++) {
      if (pitchOct[i] !== 0) { anyPitch = true; break; }
    }
  }
  const pitchOn = Math.abs(mp.freqScale) > 1e-4 && anyPitch;
  for (let p = 0; p < P; p++) {
    for (let c = 0; c < C; c++) {
      freqs[idx(p, c)] = pitchOn
        ? freqsBase[p] * Math.pow(2, pitchOct[idx(p, c)] * mp.freqScale)
        : freqsBase[p];
    }
  }

  if (Math.abs(mp.prismAmount) > 1e-4) {
    const amt = mp.prismAmount;
    let peak = 0;
    for (let i = 0; i < amps.length; i++) if (amps[i] > peak) peak = amps[i];
    peak = Math.max(1e-6, peak);
    for (let p = 0; p < P; p++) {
      const kNorm = P > 1 ? p / (P - 1) : 0;
      const shape = Math.sin(Math.PI * kNorm * 4) * kNorm;
      for (let c = 0; c < C; c++) {
        const i = idx(p, c);
        if (mp.prismMode === "mult") {
          freqs[i] *= Math.max(0.1, 1 + amt * 0.35 * shape);
        } else if (mp.prismMode === "add") {
          freqs[i] += amt * 180 * shape;
        } else {
          freqs[i] += amt * 180 * shape * (amps[i] / peak);
        }
        freqs[i] = Math.max(1, freqs[i]);
      }
    }
  }

  // --- 6. spectral filter (analytic magnitude response, zero phase by construction)
  if (mp.filterMode !== "off") {
    const n = Math.max(1, mp.filterSlope);
    for (let c = 0; c < C; c++) {
      const tFrac = C > 1 ? c / (C - 1) : 0;
      const fc = clamp(
        mp.filterCutoffHz * Math.pow(2, mp.filterEnvOct * Math.sin(Math.PI * tFrac)),
        20,
        20000,
      );
      for (let p = 0; p < P; p++) {
        const i = idx(p, c);
        const x = freqs[i] / fc;
        let gain;
        if (mp.filterMode === "lp") {
          gain = 1 / Math.sqrt(1 + Math.pow(Math.max(1e-6, x), 2 * n));
        } else if (mp.filterMode === "hp") {
          const xn = Math.pow(Math.max(1e-6, x), n);
          gain = xn / Math.sqrt(1 + xn * xn);
        } else {
          const q = Math.max(0.5, n * 0.8);
          const bp = (x / q) / Math.sqrt(1 + (x * x - 1) ** 2 * (q * q));
          gain = mp.filterMode === "bp" ? bp : 1 - bp;
        }
        if (mp.filterRes > 1e-4) {
          const octDist = Math.log2(Math.max(1e-6, x));
          gain += mp.filterRes * 1.15 * Math.exp(-0.5 * (octDist / 0.08) ** 2);
        }
        amps[i] *= gain;
      }
    }
  }

  // --- 7. spectral phaser: moving comb notches on the partial axis
  if (mp.phaserMix > 1e-4) {
    const mix = clamp(mp.phaserMix, 0, 1);
    for (let p = 0; p < P; p++) {
      const pAxis = P > 1 ? p / (P - 1) : 0;
      for (let c = 0; c < C; c++) {
        const arg =
          mp.phaserCycles * pAxis - mp.phaserSpeedHz * colTimes[c] + mp.phaserOffset;
        const notch = 0.5 + 0.5 * Math.cos(2 * Math.PI * arg);
        amps[idx(p, c)] *= 1 - mix * notch;
      }
    }
  }

  for (let i = 0; i < amps.length; i++) amps[i] = clamp(amps[i], 0, 1.5);

  return { amps, freqs, P, C };
}
