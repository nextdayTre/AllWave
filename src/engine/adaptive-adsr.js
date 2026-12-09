// Dynamic-Adaptive ADSR Multi-Track Klein Synthesis Core
//
// Pure, zero-dependency DSP module (runs identically in Node and AudioWorklet).
// Instead of splitting the piano roll by pitch or octave, all 4 full-range voices
// span partials p = 0..P-1 and decompose incoming visual slices by their local
// temporal/oscillatory behavior:
//
//   V0 (+cos, Cylinder) : Sustain / steady horizontal structure (slow A/R, zero sidelobes)
//   V1 (+sin, Sphere)   : Onset / impulse grain (fast Morlet/Hann A/R, 90° orthogonal to V0)
//   V2 (I/Q alternate)  : Staggered polyphonic overlap (round-robin handoff on odd/even ticks)
//   V3 (-cos, Ø Null)   : Active edge-brake (brief antipodal pulse canceling release smear)
//
// Shares the exact uint32 phase accumulator, 4096-entry SIN LUT, Schroeder minimum-crest
// phase law, QUARTER_TURN cosine shift, and memoryless soft-knee limiter as additive-core.js.

import { applySoftKnee } from "./additive-core.js";

const TABLE_BITS = 12;
const TABLE_SIZE = 1 << TABLE_BITS;
const SIN = new Float32Array(TABLE_SIZE);
for (let i = 0; i < TABLE_SIZE; i++) SIN[i] = Math.sin((2 * Math.PI * i) / TABLE_SIZE);

const U32 = 4294967296;
const QUARTER_TURN = 0x40000000; // pi/2 in uint32 phase space: cos(theta) = sin(theta + pi/2)
const ENV_EPS = 1e-5;

export const SYNTH_MODES = Object.freeze(["single", "quad", "klein4"]);
export const DIFF_MODES = Object.freeze(["off", "null", "sum", "mod"]);

export const DEFAULT_VOICE_ADSR = Object.freeze([
  // V0: Sustain (+cos, Cylinder regime) — smooth, sidelobe-free horizontal contours
  Object.freeze({ id: "sustain", label: "V1 +cos Sustain", attackMs: 26, releaseMs: 36, polarity: 1, quad: "cos" }),
  // V1: Grain (+sin, Sphere/Morlet regime) — crisp vertical edges & dots, 90° orthogonal
  Object.freeze({ id: "grain", label: "V2 +sin Grain", attackMs: 3.5, releaseMs: 7.5, polarity: 1, quad: "sin" }),
  // V2: Overlap (Alternating I/Q legato) — staggered polyphonic handoff for motion/curves
  Object.freeze({ id: "overlap", label: "V3 I/Q Overlap", attackMs: 9, releaseMs: 16, polarity: 1, quad: "alt" }),
  // V3: Edge-Brake (-cos, Ø Antipodal) — cancels sustain release tail on sharp drop-offs
  Object.freeze({ id: "brake", label: "V4 -cos Brake", attackMs: 1.5, releaseMs: 6.5, polarity: -1, quad: "cos" }),
]);

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** One-pole exponential coefficient per sample for time constant tau (ms). */
function msToCoeff(ms, sr) {
  const s = Math.max(0.0002, (Number(ms) || 1) / 1000);
  // Reach ~95% of target in `ms` (~3 time constants)
  return 1 - Math.exp(-3 / (s * sr));
}

/**
 * Apply Chime-compatible differential operator (`off | null | sum | mod`) between an incoming
 * visual column `col` and a frozen reference column `ref`.
 *
 * Mirrors `Engine.archimedesSliceSpec` in Ramanujan Sphere:
 *   - `null`: exact 0 RMS cancellation when `col === ref` (only motion/differences survive)
 *   - `sum` : constructive sum clamped to [0, 1]
 *   - `mod` : multiplicative mask / quadrature ring modulation
 */
export function applyColumnDifferential(col, ref, mode = "off", out = null) {
  const P = col.length;
  const dst = out && out.length === P ? out : new Float32Array(P);
  if (!ref || ref.length !== P || mode === "off") {
    dst.set(col);
    return dst;
  }
  if (mode === "null") {
    for (let p = 0; p < P; p++) {
      const d = col[p] - ref[p];
      dst[p] = d < 0 ? -d : d;
    }
  } else if (mode === "sum") {
    for (let p = 0; p < P; p++) {
      const s = col[p] + ref[p];
      dst[p] = s > 1 ? 1 : s;
    }
  } else if (mode === "mod") {
    for (let p = 0; p < P; p++) {
      dst[p] = col[p] * ref[p];
    }
  } else {
    dst.set(col);
  }
  return dst;
}

/**
 * AdaptiveAdsrRouter — feature-driven visual column decomposer.
 *
 * Routes each frequency row p = 0..P-1 across the 4 full-range Klein voices based on
 * local temporal dynamics (persistence, rising edge, motion/curvature, sharp drop-off)
 * and computes O(P) Parseval auto-trim so brightness swings stay level without pumping.
 */
export class AdaptiveAdsrRouter {
  /**
   * @param {number} P Number of partials (rows)
   * @param {{mode?:"single"|"quad"|"klein4", targetRms?:number, emaAlpha?:number,
   *          onsetGain?:number, brakeGain?:number, overlapGain?:number,
   *          brakeThreshold?:number, autoTrim?:boolean}} [opts]
   */
  constructor(P, opts = {}) {
    this.P = Math.max(4, P | 0);
    this.mode = SYNTH_MODES.includes(opts.mode) ? opts.mode : "klein4";
    this.targetRms = Number.isFinite(opts.targetRms) ? clamp(opts.targetRms, 0.05, 0.6) : 0.24;
    this.emaAlpha = Number.isFinite(opts.emaAlpha) ? clamp(opts.emaAlpha, 0.05, 0.85) : 0.30;
    this.onsetGain = Number.isFinite(opts.onsetGain) ? clamp(opts.onsetGain, 0, 2) : 1.15;
    this.brakeGain = Number.isFinite(opts.brakeGain) ? clamp(opts.brakeGain, 0, 1.2) : 0.62;
    this.overlapGain = Number.isFinite(opts.overlapGain) ? clamp(opts.overlapGain, 0, 1.5) : 0.72;
    this.brakeThreshold = Number.isFinite(opts.brakeThreshold) ? clamp(opts.brakeThreshold, 0.01, 0.8) : 0.14;
    this.autoTrim = opts.autoTrim !== false;

    this.prev = new Float32Array(this.P);
    this.ema = new Float32Array(this.P);
    this.ref = null;
    this.diffMode = "off";
    this.tick = 0;
    this._smoothGain = 1;

    // Scratch buffers (zero per-frame heap churn)
    this._diff = new Float32Array(this.P);
    this._v = [
      new Float32Array(this.P), // V0: sustain (+cos)
      new Float32Array(this.P), // V1: grain (+sin)
      new Float32Array(this.P), // V2: overlap (alt I/Q)
      new Float32Array(this.P), // V3: brake (-cos)
    ];
  }

  reset() {
    this.prev.fill(0);
    this.ema.fill(0);
    this.tick = 0;
    this._smoothGain = 1;
  }

  setMode(mode) {
    if (SYNTH_MODES.includes(mode)) this.mode = mode;
  }

  setDiffMode(mode) {
    if (DIFF_MODES.includes(mode)) this.diffMode = mode;
  }

  freezeReference(col) {
    if (!col || col.length !== this.P) {
      this.ref = null;
      return;
    }
    this.ref = Float32Array.from(col);
  }

  clearReference() {
    this.ref = null;
  }

  /**
   * Decompose one incoming visual column [0..1]^P into 4 full-range voice target vectors.
   * Returns reusable views + live telemetry (activePartials, fillRatio, rms, voiceEnergy).
   */
  route(rawCol) {
    const P = this.P;
    const col = applyColumnDifferential(rawCol, this.ref, this.diffMode, this._diff);
    const v0 = this._v[0];
    const v1 = this._v[1];
    const v2 = this._v[2];
    const v3 = this._v[3];
    const prev = this.prev;
    const ema = this.ema;
    const a = this.emaAlpha;
    const oneMinusA = 1 - a;

    const parity = this.tick & 1;
    this.tick++;

    let active = 0;
    let e0 = 0, e1 = 0, e2 = 0, e3 = 0;
    let sumCosSq = 0, sumSinSq = 0;

    if (this.mode === "single") {
      // Baseline single-track monolithic sine voice (V1 carries everything uniformly)
      for (let p = 0; p < P; p++) {
        const x = clamp(col[p] || 0, 0, 1);
        v0[p] = 0;
        v1[p] = x;
        v2[p] = 0;
        v3[p] = 0;
        prev[p] = x;
        ema[p] = ema[p] * oneMinusA + x * a;
        if (x > 0.015) active++;
        e1 += x * x;
        sumSinSq += x * x;
      }
    } else if (this.mode === "quad") {
      // 2-Voice Quadrature: V0 (+cos Sustain) + V1 (+sin Onset/Grain)
      for (let p = 0; p < P; p++) {
        const x = clamp(col[p] || 0, 0, 1);
        const held = ema[p];
        const sustain = x < held ? x : held;
        const onset = Math.max(0, x - sustain) * this.onsetGain;

        v0[p] = sustain;
        v1[p] = clamp(onset, 0, 1.5);
        v2[p] = 0;
        v3[p] = 0;

        prev[p] = x;
        ema[p] = held * oneMinusA + x * a;

        if (x > 0.015) active++;
        e0 += v0[p] * v0[p];
        e1 += v1[p] * v1[p];
        sumCosSq += v0[p] * v0[p];
        sumSinSq += v1[p] * v1[p];
      }
    } else {
      // Full 4-Voice Dynamic-Adaptive ADSR Klein V4 Bank
      const bThresh = this.brakeThreshold;
      for (let p = 0; p < P; p++) {
        const x = clamp(col[p] || 0, 0, 1);
        const xp = prev[p];
        const held = ema[p];
        const dx = x - xp;

        // 1. Sustain (+cos): steady persistent portion shared with recent EMA
        const sustain = x < held ? x : held;

        // 2. Transient / Onset Grain (+sin): sudden rise above steady bed
        const rise = Math.max(0, x - sustain);
        const fastKick = dx > 0.08 ? dx * 0.45 : 0;
        const grain = clamp((rise + fastKick) * this.onsetGain, 0, 1.5);

        // 3. Staggered Polyphonic Overlap (alternating I/Q): moving/curving strokes
        //    where amplitude is actively changing across consecutive ticks
        const absDx = dx < 0 ? -dx : dx;
        const motionAmt = x > 0.02 && absDx > 0.04 ? Math.min(x, absDx) * this.overlapGain : 0;

        // 4. Active Edge-Brake (-cos / Ø polarity): sharp drop-off from sustained level
        //    fires a brief antipodal cancellation pulse to cut release smear cleanly
        const drop = xp - x;
        let brake = 0;
        if (drop > bThresh && held > 0.08) {
          brake = clamp(Math.min(held, drop) * this.brakeGain, 0, 1.0);
        }

        v0[p] = sustain;
        v1[p] = grain;
        v2[p] = motionAmt;
        v3[p] = brake;

        prev[p] = x;
        ema[p] = held * oneMinusA + x * a;

        if (x > 0.015 || brake > 0.015) active++;
        e0 += sustain * sustain;
        e1 += grain * grain;
        e2 += motionAmt * motionAmt;
        e3 += brake * brake;

        // Combine effective cosine (I) and sine (Q) amplitudes for Parseval RMS prediction
        const effCos = sustain - brake + (parity === 0 ? motionAmt : 0);
        const effSin = grain + (parity === 1 ? motionAmt : 0);
        sumCosSq += effCos * effCos;
        sumSinSq += effSin * effSin;
      }
    }

    // Parseval exact RMS for orthogonal cos/sin partial bank: RMS = sqrt(0.5 * Σ(I_p² + Q_p²))
    const rawRms = Math.sqrt(0.5 * (sumCosSq + sumSinSq));
    let trimGain = 1;
    if (this.autoTrim) {
      const desired = rawRms > 1e-4 ? clamp(this.targetRms / rawRms, 0.08, 3.0) : 1.0;
      // Smooth gain slightly so fast silence-to-sound edges keep punch while white flashes settle cleanly
      this._smoothGain = desired < this._smoothGain
        ? this._smoothGain * 0.45 + desired * 0.55 // fast downward protection
        : this._smoothGain * 0.88 + desired * 0.12; // gentle upward recovery
      trimGain = this._smoothGain;
    }

    if (trimGain !== 1) {
      for (let p = 0; p < P; p++) {
        v0[p] *= trimGain;
        v1[p] *= trimGain;
        v2[p] *= trimGain;
        v3[p] *= trimGain;
      }
    }

    const totalE = Math.max(1e-9, e0 + e1 + e2 + e3);
    return {
      v0,
      v1,
      v2,
      v3,
      parity,
      mode: this.mode,
      diffMode: this.diffMode,
      activePartials: active,
      fillRatio: active / P,
      rawRms,
      rms: rawRms * trimGain,
      trimGain,
      voiceShare: [e0 / totalE, e1 / totalE, e2 / totalE, e3 / totalE],
      voiceRms: [
        Math.sqrt(0.5 * e0) * trimGain,
        Math.sqrt(0.5 * e1) * trimGain,
        Math.sqrt(0.5 * e2) * trimGain,
        Math.sqrt(0.5 * e3) * trimGain,
      ],
    };
  }
}

/**
 * AdaptiveSliceCore — real-time & deterministic 4-voice Klein adaptive-ADSR additive synth.
 *
 * Renders stereo (outL, outR) directly from streaming 4-voice column targets with:
 *   - independent per-voice Attack/Release exponential envelopes
 *   - uint32 Schroeder-phased oscillators + exact QUARTER_TURN cosine shift
 *   - unitary pFamily Phase φ I/Q rotation (`[[cos φ, -sin φ], [sin φ, cos φ]]`)
 *   - sparse-row skipping (skips rows where all 4 envelopes and targets are inactive)
 *   - stereo I/Q separation OR mono-coherent summed output + memoryless soft-knee limiter
 */
export class AdaptiveSliceCore {
  /**
   * @param {{P:number, sr?:number, freqs:ArrayLike<number>, gain?:number,
   *          kneeThreshold?:number, ceiling?:number, stereoIQ?:boolean,
   *          phaseRad?:number, polarity?:1|-1, voiceAdsr?:Array<{attackMs:number, releaseMs:number}>}} cfg
   */
  constructor(cfg) {
    this.P = Math.max(4, cfg.P | 0);
    this.sr = Number(cfg.sr) || 48000;
    this.gain = Number.isFinite(cfg.gain) ? cfg.gain : 0.85;
    this.kneeThreshold = Number.isFinite(cfg.kneeThreshold) ? cfg.kneeThreshold : 0.72;
    this.ceiling = Number.isFinite(cfg.ceiling) ? cfg.ceiling : 1.0;
    this.stereoIQ = !!cfg.stereoIQ;
    this.polarity = cfg.polarity === -1 ? -1 : 1;
    this.limiter = cfg.limiter !== false;
    this.mode = SYNTH_MODES.includes(cfg.mode) ? cfg.mode : "klein4";
    this.overlapParity = 0;

    // Unitary pFamily Phase φ rotation matrix
    this.phaseRad = 0;
    this.cosPhi = 1;
    this.sinPhi = 0;
    this.setPhase(cfg.phaseRad || 0);

    // Per-voice Mute/Solo (4 voices)
    this.voiceMute = [false, false, false, false];
    this.voiceSolo = [false, false, false, false];
    this.voiceGain = new Float32Array([1, 1, 1, 1]);

    // Oscillator phase tables (exact same Schroeder law as additive-core.js)
    const P = this.P;
    this.dphase = new Uint32Array(P);
    this.phase = new Uint32Array(P);
    for (let p = 0; p < P; p++) {
      const f = Number(cfg.freqs[p]) || 0;
      this.dphase[p] = Math.round((f / this.sr) * U32) >>> 0;
      const phi = (Math.PI * p * (p - 1)) / Math.max(1, P);
      this.phase[p] = Math.round((phi / (2 * Math.PI)) * U32) >>> 0;
    }

    // Per-voice ADSR coefficients & envelope/target arrays
    this.atkCoeff = new Float32Array(4);
    this.relCoeff = new Float32Array(4);
    this.singleCoeff = msToCoeff(10, this.sr); // baseline uniform smoothing in "single" mode
    this.setVoiceAdsr(cfg.voiceAdsr || DEFAULT_VOICE_ADSR);

    this.env = [
      new Float32Array(P),
      new Float32Array(P),
      new Float32Array(P),
      new Float32Array(P),
    ];
    this.tgt = [
      new Float32Array(P),
      new Float32Array(P),
      new Float32Array(P),
      new Float32Array(P),
    ];

    // Sparse active-row index table (rebuilt lazily when targets arrive)
    this._activeRows = new Int32Array(P);
    this._activeCount = 0;
    this._dirtyActive = true;
  }

  setPhase(phaseRad) {
    const phi = Number.isFinite(phaseRad) ? phaseRad : 0;
    this.phaseRad = phi;
    this.cosPhi = Math.cos(phi);
    this.sinPhi = Math.sin(phi);
  }

  setMode(mode) {
    if (SYNTH_MODES.includes(mode)) this.mode = mode;
  }

  setVoiceAdsr(adsrList) {
    for (let v = 0; v < 4; v++) {
      const a = (adsrList && adsrList[v]) || DEFAULT_VOICE_ADSR[v];
      this.atkCoeff[v] = msToCoeff(a.attackMs, this.sr);
      this.relCoeff[v] = msToCoeff(a.releaseMs, this.sr);
    }
  }

  setVoiceMix({ mute, solo, gain } = {}) {
    if (Array.isArray(mute)) for (let v = 0; v < 4; v++) this.voiceMute[v] = !!mute[v];
    if (Array.isArray(solo)) for (let v = 0; v < 4; v++) this.voiceSolo[v] = !!solo[v];
    if (Array.isArray(gain)) for (let v = 0; v < 4; v++) this.voiceGain[v] = clamp(Number(gain[v]) || 0, 0, 2);
  }

  /** Push new 4-voice target vectors (from AdaptiveAdsrRouter.route). */
  setTargets(v0, v1, v2, v3, parity = 0) {
    const P = this.P;
    if (v0 && v0.length === P) this.tgt[0].set(v0); else this.tgt[0].fill(0);
    if (v1 && v1.length === P) this.tgt[1].set(v1); else this.tgt[1].fill(0);
    if (v2 && v2.length === P) this.tgt[2].set(v2); else this.tgt[2].fill(0);
    if (v3 && v3.length === P) this.tgt[3].set(v3); else this.tgt[3].fill(0);
    this.overlapParity = parity & 1;
    this._dirtyActive = true;
  }

  /** Silence all targets smoothly (voices release according to their ADSR). */
  releaseAll() {
    for (let v = 0; v < 4; v++) this.tgt[v].fill(0);
    this._dirtyActive = true;
  }

  _rebuildActiveRows() {
    const P = this.P;
    const e0 = this.env[0], e1 = this.env[1], e2 = this.env[2], e3 = this.env[3];
    const t0 = this.tgt[0], t1 = this.tgt[1], t2 = this.tgt[2], t3 = this.tgt[3];
    const list = this._activeRows;
    let count = 0;
    for (let p = 0; p < P; p++) {
      if (
        t0[p] > ENV_EPS || t1[p] > ENV_EPS || t2[p] > ENV_EPS || t3[p] > ENV_EPS ||
        e0[p] > ENV_EPS || e1[p] > ENV_EPS || e2[p] > ENV_EPS || e3[p] > ENV_EPS
      ) {
        list[count++] = p;
      } else {
        e0[p] = 0; e1[p] = 0; e2[p] = 0; e3[p] = 0;
      }
    }
    this._activeCount = count;
    this._dirtyActive = false;
  }

  _effectiveVoiceGains() {
    const anySolo = this.voiceSolo[0] || this.voiceSolo[1] || this.voiceSolo[2] || this.voiceSolo[3];
    const g0 = (anySolo ? this.voiceSolo[0] : !this.voiceMute[0]) ? this.voiceGain[0] : 0;
    const g1 = (anySolo ? this.voiceSolo[1] : !this.voiceMute[1]) ? this.voiceGain[1] : 0;
    const g2 = (anySolo ? this.voiceSolo[2] : !this.voiceMute[2]) ? this.voiceGain[2] : 0;
    const g3 = (anySolo ? this.voiceSolo[3] : !this.voiceMute[3]) ? this.voiceGain[3] : 0;
    return [g0, g1, g2, g3];
  }

  /**
   * Render `n` stereo samples into `outL` and `outR` (overwriting `outL[0..n-1]`, `outR[0..n-1]`).
   * `sparse = true` skips silent rows for ~10-18x speedup on outline/event streams while
   * advancing phases for inactive rows analytically in O(1) per block.
   */
  renderBlock(outL, outR, n, sparse = true) {
    outL.fill(0, 0, n);
    if (outR && outR !== outL) outR.fill(0, 0, n);

    if (this._dirtyActive) this._rebuildActiveRows();

    const P = this.P;
    const phase = this.phase;
    const dphase = this.dphase;
    const e0 = this.env[0], e1 = this.env[1], e2 = this.env[2], e3 = this.env[3];
    const t0 = this.tgt[0], t1 = this.tgt[1], t2 = this.tgt[2], t3 = this.tgt[3];

    const isSingle = this.mode === "single";
    const a0 = this.atkCoeff[0], r0 = this.relCoeff[0];
    const a1 = isSingle ? this.singleCoeff : this.atkCoeff[1];
    const r1 = isSingle ? this.singleCoeff : this.relCoeff[1];
    const a2 = this.atkCoeff[2], r2 = this.relCoeff[2];
    const a3 = this.atkCoeff[3], r3 = this.relCoeff[3];

    const [g0, g1, g2, g3] = this._effectiveVoiceGains();
    const masterGain = this.gain * this.polarity;
    const cosPhi = this.cosPhi;
    const sinPhi = this.sinPhi;
    const stereoIQ = this.stereoIQ && outR && outR !== outL;
    const overlapCos = this.overlapParity === 0 ? 1 : 0;
    const overlapSin = this.overlapParity === 1 ? 1 : 0;

    // If sparse mode is active, keep oscillator phases for ALL rows strictly phase-coherent
    // by advancing inactive rows by n * dphase in one O(P) pass.
    if (sparse) {
      const count = this._activeCount;
      const list = this._activeRows;
      let idx = 0;
      for (let p = 0; p < P; p++) {
        if (idx < count && list[idx] === p) {
          idx++;
        } else {
          phase[p] = (phase[p] + Math.imul(n, dphase[p])) >>> 0;
        }
      }

      if (count === 0) return;

      for (let k = 0; k < n; k++) {
        let accI = 0;
        let accQ = 0;
        for (let m = 0; m < count; m++) {
          const p = list[m];
          // Update 4 adaptive ADSR envelopes
          let c0 = e0[p]; const d0 = t0[p] - c0; c0 += d0 * (d0 >= 0 ? a0 : r0); e0[p] = c0;
          let c1 = e1[p]; const d1 = t1[p] - c1; c1 += d1 * (d1 >= 0 ? a1 : r1); e1[p] = c1;
          let c2 = e2[p]; const d2 = t2[p] - c2; c2 += d2 * (d2 >= 0 ? a2 : r2); e2[p] = c2;
          let c3 = e3[p]; const d3 = t3[p] - c3; c3 += d3 * (d3 >= 0 ? a3 : r3); e3[p] = c3;

          // Klein V4 quadrature voice combination:
          //   I_raw = +V0(sustain) - V3(active edge-brake) + V2(overlap on even parity)
          //   Q_raw = +V1(grain)   + V2(overlap on odd parity)
          const iRaw = c0 * g0 - c3 * g3 + c2 * g2 * overlapCos;
          const qRaw = c1 * g1 + c2 * g2 * overlapSin;

          // Unitary pFamily Phase φ rotation: [[cos φ, -sin φ], [sin φ, cos φ]]
          const ampI = iRaw * cosPhi - qRaw * sinPhi;
          const ampQ = iRaw * sinPhi + qRaw * cosPhi;

          const ph = phase[p];
          accI += ampI * SIN[((ph + QUARTER_TURN) >>> 0) >>> 20];
          accQ += ampQ * SIN[ph >>> 20];
          phase[p] = (ph + dphase[p]) >>> 0;
        }

        if (stereoIQ) {
          outL[k] = accI * masterGain;
          outR[k] = accQ * masterGain;
        } else {
          const s = (accI + accQ) * masterGain;
          outL[k] = s;
          if (outR && outR !== outL) outR[k] = s;
        }
      }

      // Periodically prune rows whose envelopes have decayed below ENV_EPS
      let needsPrune = false;
      for (let m = 0; m < count; m++) {
        const p = list[m];
        if (t0[p] <= ENV_EPS && t1[p] <= ENV_EPS && t2[p] <= ENV_EPS && t3[p] <= ENV_EPS &&
            e0[p] <= ENV_EPS && e1[p] <= ENV_EPS && e2[p] <= ENV_EPS && e3[p] <= ENV_EPS) {
          needsPrune = true;
          break;
        }
      }
      if (needsPrune) this._dirtyActive = true;
    } else {
      // Dense reference path (iterates all P rows; used in tests to prove sparse === dense)
      for (let k = 0; k < n; k++) {
        let accI = 0;
        let accQ = 0;
        for (let p = 0; p < P; p++) {
          let c0 = e0[p]; const d0 = t0[p] - c0; c0 += d0 * (d0 >= 0 ? a0 : r0); e0[p] = c0;
          let c1 = e1[p]; const d1 = t1[p] - c1; c1 += d1 * (d1 >= 0 ? a1 : r1); e1[p] = c1;
          let c2 = e2[p]; const d2 = t2[p] - c2; c2 += d2 * (d2 >= 0 ? a2 : r2); e2[p] = c2;
          let c3 = e3[p]; const d3 = t3[p] - c3; c3 += d3 * (d3 >= 0 ? a3 : r3); e3[p] = c3;

          const iRaw = c0 * g0 - c3 * g3 + c2 * g2 * overlapCos;
          const qRaw = c1 * g1 + c2 * g2 * overlapSin;

          const ampI = iRaw * cosPhi - qRaw * sinPhi;
          const ampQ = iRaw * sinPhi + qRaw * cosPhi;

          const ph = phase[p];
          accI += ampI * SIN[((ph + QUARTER_TURN) >>> 0) >>> 20];
          accQ += ampQ * SIN[ph >>> 20];
          phase[p] = (ph + dphase[p]) >>> 0;
        }

        if (stereoIQ) {
          outL[k] = accI * masterGain;
          outR[k] = accQ * masterGain;
        } else {
          const s = (accI + accQ) * masterGain;
          outL[k] = s;
          if (outR && outR !== outL) outR[k] = s;
        }
      }
    }

    if (this.limiter) {
      applySoftKnee(outL, n, this.kneeThreshold, this.ceiling);
      if (outR && outR !== outL) {
        if (stereoIQ) applySoftKnee(outR, n, this.kneeThreshold, this.ceiling);
        else outR.set(outL.subarray(0, n));
      }
    }
  }
}

/**
 * Offline deterministic renderer for a sequence of columns [col_0, col_1, ...] through
 * AdaptiveAdsrRouter + AdaptiveSliceCore. Enables bit-exact WAV export and Node STFT
 * sharpness benchmarking between `single`, `quad`, and `klein4` modes.
 */
export function renderAdaptiveColumns(columns, cfg = {}) {
  const P = cfg.P || (columns[0] ? columns[0].length : 64);
  const sr = Number(cfg.sr) || 48000;
  const colDurS = Number(cfg.colDurS) > 0 ? Number(cfg.colDurS) : 1 / 30;
  const samplesPerCol = Math.max(16, Math.round(colDurS * sr));
  const total = columns.length * samplesPerCol;
  const outL = new Float32Array(total);
  const outR = new Float32Array(total);

  const router = new AdaptiveAdsrRouter(P, {
    mode: cfg.mode || "klein4",
    targetRms: cfg.targetRms,
    emaAlpha: cfg.emaAlpha,
    onsetGain: cfg.onsetGain,
    brakeGain: cfg.brakeGain,
    overlapGain: cfg.overlapGain,
    brakeThreshold: cfg.brakeThreshold,
    autoTrim: cfg.autoTrim,
  });
  if (cfg.refCol) router.freezeReference(cfg.refCol);
  if (cfg.diffMode) router.setDiffMode(cfg.diffMode);

  const core = new AdaptiveSliceCore({
    P,
    sr,
    freqs: cfg.freqs,
    gain: cfg.gain ?? 0.85,
    kneeThreshold: cfg.kneeThreshold ?? 0.72,
    ceiling: cfg.ceiling ?? 1.0,
    stereoIQ: !!cfg.stereoIQ,
    phaseRad: cfg.phaseRad || 0,
    polarity: cfg.polarity || 1,
    limiter: cfg.limiter !== false,
    mode: cfg.mode || "klein4",
    voiceAdsr: cfg.voiceAdsr,
  });

  const block = 128;
  const tmpL = new Float32Array(block);
  const tmpR = new Float32Array(block);

  for (let c = 0; c < columns.length; c++) {
    const routed = router.route(columns[c]);
    core.setTargets(routed.v0, routed.v1, routed.v2, routed.v3, routed.parity);
    let written = 0;
    const base = c * samplesPerCol;
    while (written < samplesPerCol) {
      const n = Math.min(block, samplesPerCol - written);
      core.renderBlock(tmpL, tmpR, n, true);
      outL.set(tmpL.subarray(0, n), base + written);
      outR.set(tmpR.subarray(0, n), base + written);
      written += n;
    }
  }

  return { outL, outR, sr, samplesPerCol, totalSamples: total };
}
