// AdditiveCore — the single, deterministic synthesis kernel.
//
// One implementation is used by:
//   • the AudioWorklet (real-time, browser audio thread)
//   • the offline renderer (export, and the reference for conformance tests)
//
// Determinism rules, which is what makes "live == export" true rather than aspirational:
//   1. every output sample is a pure function of its absolute sample index;
//   2. phase is an unsigned 32-bit integer accumulator (exact, so block-splitting cannot drift);
//   3. segments never straddle a slot boundary, and a segment's starting phase is recomputed
//      exactly from its offset inside the slot;
//   4. accumulation order per output sample is always p = 0..P-1.
//
// Consequence: rendering N samples in one call, in 128-sample blocks, or in any other split
// produces bit-identical Float32 output.
//
// v2 adds per-slot gain (the level-model trim stage) and a shared soft-knee output limiter.

const TABLE_BITS = 12;
const TABLE_SIZE = 1 << TABLE_BITS;
const SIN = new Float32Array(TABLE_SIZE);
for (let i = 0; i < TABLE_SIZE; i++) SIN[i] = Math.sin((2 * Math.PI * i) / TABLE_SIZE);

const U32 = 4294967296;
const QUARTER_TURN = 0x40000000; // pi/2 in uint32 phase space (cos(theta) = sin(theta + pi/2))

export const CORE_VERSION = 2;

export class AdditiveCore {
  /**
   * @param {{P:number, C:number, sr:number, slotDur:number, freqs:ArrayLike<number>,
   *          gain?:number, fadeMs?:number, slotGain?:Float32Array|null,
   *          quadratureMode?:"off"|"pulse"|"iq", cosPlanes?:Array<Float32Array>|null,
   *          speed?:number}} cfg
   */
  constructor(cfg) {
    this.P = cfg.P | 0;
    this.C = cfg.C | 0;
    this.sr = cfg.sr || 48000;
    this.slotDur = cfg.slotDur;
    this.speed = Math.max(0.125, Math.min(8, Number(cfg.speed) || 1));
    this.gain = cfg.gain ?? 0.25;
    this.fadeMs = cfg.fadeMs ?? 4;
    this.slotGain = cfg.slotGain || null;
    this.quadratureMode = cfg.quadratureMode === "pulse" || cfg.quadratureMode === "iq"
      ? cfg.quadratureMode
      : "off";
    this.cosPlanes = cfg.cosPlanes || null;

    this._updateTiming();

    const P = this.P;
    this.dphase = new Uint32Array(P);
    this.phase0 = new Uint32Array(P);
    this.phase = new Uint32Array(P);
    this.livePhase = new Uint32Array(P);
    this.baseFreqs = new Float32Array(P);
    for (let p = 0; p < P; p++) {
      const f = Number(cfg.freqs[p]) || 0;
      this.baseFreqs[p] = f;
      this.dphase[p] = Math.round((f / this.sr) * U32) >>> 0;
      // Schroeder minimum-crest phase law, same as the existing offline path.
      const phi = (Math.PI * p * (p - 1)) / Math.max(1, P);
      this.phase0[p] = Math.round((phi / (2 * Math.PI)) * U32) >>> 0;
      this.livePhase[p] = this.phase0[p];
    }
    this.planes = [];
  }

  /** Reset continuous live-play oscillator phases back to Schroeder minimum-crest start. */
  resetLivePhase() {
    this.livePhase.set(this.phase0);
  }

  _updateTiming() {
    const effDur = this.slotDur / this.speed;
    this.slotLen = Math.max(1, Math.round(effDur * this.sr));
    this.fadeN = Math.max(0, Math.floor((this.sr * this.fadeMs) / 1000));
    if (this.fadeN * 2 >= this.slotLen) this.fadeN = 0;
    this._colScale = this.C / this.slotLen;
  }

  /** Pitch-invariant scan speed change: scales horizontal column dwell without changing freqs. */
  setSpeed(speed) {
    this.speed = Math.max(0.125, Math.min(8, Number(speed) || 1));
    this._updateTiming();
  }

  setPlanes(planes, cosPlanes = undefined) {
    this.planes = planes;
    if (cosPlanes !== undefined) this.cosPlanes = cosPlanes;
    this._colScale = this.C / this.slotLen;
  }

  get totalSamples() {
    return this.planes.length * this.slotLen;
  }

  /**
   * Accumulate `n` samples into `out` starting at absolute sample `startSample`.
   * `out` is added to, not zeroed (so callers can mix). `out` must be at least `n` long.
   */
  render(out, startSample, n) {
    const {
      P, C, phase, phase0, dphase, planes, cosPlanes, quadratureMode,
      slotLen, fadeN, gain, slotGain, _colScale: colScale,
    } = this;
    let i = 0;
    while (i < n) {
      const g = startSample + i;
      const slot = Math.floor(g / slotLen);
      if (slot >= planes.length) return; // past the end: leave the tail silent
      const slotStart = slot * slotLen;
      const off = g - slotStart;
      const segLen = Math.min(n - i, slotLen - off);
      const plane = planes[slot];
      const cosPlane = cosPlanes && cosPlanes[slot] ? cosPlanes[slot] : null;
      const sg = slotGain ? slotGain[slot] : 1;

      // Exact starting phase for this segment: phase0 + slotPhaseShift + off*dphase (mod 2^32).
      // In "pulse" mode, step phase by +pi/2 per slot (sin -> cos -> -sin -> -cos).
      const pulseShift = quadratureMode === "pulse" ? (((slot & 3) * QUARTER_TURN) >>> 0) : 0;
      for (let p = 0; p < P; p++) {
        phase[p] = (phase0[p] + pulseShift + (off * dphase[p]) % U32) >>> 0;
      }

      const useIQ = cosPlane !== null;

      for (let k = 0; k < segLen; k++) {
        const pos = off + k;
        const cf = pos * colScale;
        let c0 = cf | 0;
        if (c0 > C - 1) c0 = C - 1;
        const c1 = c0 < C - 1 ? c0 + 1 : C - 1;
        const frac = cf - c0;
        const w0 = 1 - frac;
        const w1 = frac;

        let acc = 0;
        if (useIQ) {
          for (let p = 0; p < P; p++) {
            const row = p * C;
            const ampSin = plane[row + c0] * w0 + plane[row + c1] * w1;
            const ampCos = cosPlane[row + c0] * w0 + cosPlane[row + c1] * w1;
            const ph = phase[p];
            acc += ampCos * SIN[((ph + QUARTER_TURN) >>> 0) >>> 20] + ampSin * SIN[ph >>> 20];
            phase[p] = (ph + dphase[p]) >>> 0;
          }
        } else {
          for (let p = 0; p < P; p++) {
            const row = p * C;
            const amp = plane[row + c0] * w0 + plane[row + c1] * w1;
            acc += amp * SIN[phase[p] >>> 20];
            phase[p] = (phase[p] + dphase[p]) >>> 0;
          }
        }

        // Raised-cosine boundary fade (anti-click, clean slot divider in the spectrum).
        let f = 1;
        if (fadeN > 0) {
          if (pos < fadeN) f = 0.5 * (1 - Math.cos((Math.PI * pos) / fadeN));
          else if (pos >= slotLen - fadeN) {
            const j = slotLen - 1 - pos;
            f = 0.5 * (1 - Math.cos((Math.PI * j) / fadeN));
          }
        }
        out[i + k] += acc * f * gain * sg;
      }
      i += segLen;
    }
  }

  /**
   * Continuous-phase real-time keyboard renderer with smooth portamento pitch glide,
   * click-free attack/release envelope, and automatic Nyquist anti-aliasing.
   * Leaves deterministic offline `render()` 100% untouched.
   *
   * @param {Float32Array} out
   * @param {number} startSample
   * @param {number} n
   * @param {{pitch:number, targetPitch:number, glideAlpha:number, env:number, targetEnv:number, envAlpha:number, loop?:boolean}} live
   */
  renderLive(out, startSample, n, live) {
    const {
      P, C, sr, livePhase, dphase, baseFreqs, planes, cosPlanes,
      slotLen, fadeN, gain, slotGain, _colScale: colScale,
    } = this;
    const total = this.totalSamples;
    if (!total || !planes.length) return;
    const nyqLimit = sr * 0.485;
    const doLoop = live.loop !== false;
    let pitch = live.pitch || 1;
    const targetPitch = live.targetPitch || 1;
    const glideAlpha = live.glideAlpha ?? 1;
    let env = live.env ?? 1;
    const targetEnv = live.targetEnv ?? 1;
    const envAlpha = live.envAlpha ?? 1;

    for (let k = 0; k < n; k++) {
      // Smooth 1-pole pitch portamento & click-free envelope per sample
      pitch += (targetPitch - pitch) * glideAlpha;
      env += (targetEnv - env) * envAlpha;

      let g = startSample + k;
      if (doLoop) {
        g = g % total;
        if (g < 0) g += total;
      } else if (g >= total) {
        break;
      }

      const slot = Math.floor(g / slotLen);
      if (slot >= planes.length) break;
      const off = g - slot * slotLen;
      const plane = planes[slot];
      const cosPlane = cosPlanes && cosPlanes[slot] ? cosPlanes[slot] : null;
      const sg = slotGain ? slotGain[slot] : 1;

      const cf = off * colScale;
      let c0 = cf | 0;
      if (c0 > C - 1) c0 = C - 1;
      const c1 = c0 < C - 1 ? c0 + 1 : C - 1;
      const frac = cf - c0;
      const w0 = 1 - frac;
      const w1 = frac;

      let acc = 0;
      if (cosPlane) {
        for (let p = 0; p < P; p++) {
          const fScaled = baseFreqs[p] * pitch;
          if (fScaled <= 0 || fScaled >= nyqLimit) continue;
          const row = p * C;
          const ampSin = plane[row + c0] * w0 + plane[row + c1] * w1;
          const ampCos = cosPlane[row + c0] * w0 + cosPlane[row + c1] * w1;
          const ph = livePhase[p];
          if (ampSin !== 0 || ampCos !== 0) {
            acc += ampCos * SIN[((ph + QUARTER_TURN) >>> 0) >>> 20] + ampSin * SIN[ph >>> 20];
          }
          livePhase[p] = (ph + ((dphase[p] * pitch) >>> 0)) >>> 0;
        }
      } else {
        for (let p = 0; p < P; p++) {
          const fScaled = baseFreqs[p] * pitch;
          if (fScaled <= 0 || fScaled >= nyqLimit) continue;
          const row = p * C;
          const amp = plane[row + c0] * w0 + plane[row + c1] * w1;
          const ph = livePhase[p];
          if (amp !== 0) {
            acc += amp * SIN[ph >>> 20];
          }
          livePhase[p] = (ph + ((dphase[p] * pitch) >>> 0)) >>> 0;
        }
      }

      let f = 1;
      if (fadeN > 0) {
        if (off < fadeN) f = 0.5 * (1 - Math.cos((Math.PI * off) / fadeN));
        else if (off >= slotLen - fadeN) {
          const j = slotLen - 1 - off;
          f = 0.5 * (1 - Math.cos((Math.PI * j) / fadeN));
        }
      }
      out[k] += acc * f * gain * sg * env;
    }

    live.pitch = pitch;
    live.env = env;
  }

  /**
   * Stereo analytic signal renderer (FOURIER-SPEC.md §3.3):
   *   L = I_cos (cosine sum), R = Q_sin (sine sum).
   * If `cosPlanes` is absent, routes the plane to both cosine (L) and sine (R) as a 90° analytic pair.
   */
  renderStereo(outL, outR, startSample, n) {
    const {
      P, C, phase, phase0, dphase, planes, cosPlanes,
      slotLen, fadeN, gain, slotGain, _colScale: colScale,
    } = this;
    let i = 0;
    while (i < n) {
      const g = startSample + i;
      const slot = Math.floor(g / slotLen);
      if (slot >= planes.length) return;
      const slotStart = slot * slotLen;
      const off = g - slotStart;
      const segLen = Math.min(n - i, slotLen - off);
      const sinPlane = planes[slot];
      const cosPlane = cosPlanes && cosPlanes[slot] ? cosPlanes[slot] : sinPlane;
      const sg = slotGain ? slotGain[slot] : 1;

      for (let p = 0; p < P; p++) {
        phase[p] = (phase0[p] + (off * dphase[p]) % U32) >>> 0;
      }

      for (let k = 0; k < segLen; k++) {
        const pos = off + k;
        const cf = pos * colScale;
        let c0 = cf | 0;
        if (c0 > C - 1) c0 = C - 1;
        const c1 = c0 < C - 1 ? c0 + 1 : C - 1;
        const frac = cf - c0;
        const w0 = 1 - frac;
        const w1 = frac;

        let accL = 0, accR = 0;
        for (let p = 0; p < P; p++) {
          const row = p * C;
          const ampCos = cosPlane[row + c0] * w0 + cosPlane[row + c1] * w1;
          const ampSin = sinPlane[row + c0] * w0 + sinPlane[row + c1] * w1;
          const ph = phase[p];
          accL += ampCos * SIN[((ph + QUARTER_TURN) >>> 0) >>> 20];
          accR += ampSin * SIN[ph >>> 20];
          phase[p] = (ph + dphase[p]) >>> 0;
        }

        let f = 1;
        if (fadeN > 0) {
          if (pos < fadeN) f = 0.5 * (1 - Math.cos((Math.PI * pos) / fadeN));
          else if (pos >= slotLen - fadeN) {
            const j = slotLen - 1 - pos;
            f = 0.5 * (1 - Math.cos((Math.PI * j) / fadeN));
          }
        }
        const scale = f * gain * sg;
        outL[i + k] += accL * scale;
        outR[i + k] += accR * scale;
      }
      i += segLen;
    }
  }
}

/**
 * Memoryless soft-knee limiter, shared by every engine so live and export stay identical.
 * Unity slope up to `threshold`, then a tanh shoulder approaching `ceiling`.
 */
export function applySoftKnee(buf, n, threshold = 0.7, ceiling = 1.0) {
  const t = Math.max(0.05, Math.min(0.999, threshold)) * ceiling;
  const range = Math.max(1e-6, ceiling - t);
  for (let i = 0; i < n; i++) {
    const x = buf[i];
    const a = x < 0 ? -x : x;
    if (a <= t) continue;
    const y = t + range * Math.tanh((a - t) / range);
    buf[i] = x < 0 ? -y : y;
  }
}

/** Render a whole timeline through the exact same path as the live engine. */
export function renderTimeline(timeline, opts = {}) {
  const { sampleRate = 48000, gain = 1, kneeThreshold = 0.7, ceiling = 1, limiter = true } = opts;
  const core = new AdditiveCore({
    ...timeline,
    sr: sampleRate,
    gain,
    slotGain: timeline.slotGain || null,
    cosPlanes: timeline.cosPlanes || null,
    quadratureMode: timeline.quadratureMode || "off",
    speed: opts.speed ?? timeline.speed ?? 1,
  });
  core.setPlanes(timeline.planes, timeline.cosPlanes || null);
  const total = core.totalSamples;
  const out = new Float32Array(total);
  core.render(out, 0, total);
  if (limiter) applySoftKnee(out, total, kneeThreshold, ceiling);
  return out;
}
