// Analytic level model.
//
// The engine emits  s(n) = Σ_p a_p(n)·sin(θ_p(n)).  For partials that are distinct and complete
// enough cycles in the window, cross terms average out and
//
//     RMS² = ½ · Σ_p a_p²
//
// so level is the L2 norm of a column — O(P) per column, no synthesis. Because it is a norm,
// edits compose by proportion: amplitude ×k scales RMS by k, a per-partial weight w_p scales that
// partial's energy by w_p², adding a partial adds ½a_p².
//
// Accuracy (measured, see review/LEVEL-AND-HEADROOM.md): ±1.5 dB for mid-band content; it degrades
// when energy concentrates in the bottom octave, where partials complete too few cycles per slot to
// behave as incoherent sinusoids.
//
// Peak is NOT derivable from RMS: crest factor runs 1.9–5.4 by content, because the Schroeder phase
// law deliberately produces an impulse-like attack. Use CREST_MAX as a conservative estimate and
// let the soft-knee limiter absorb the rest.

export const LEVEL_MODEL_VERSION = 1;
export const CREST_MAX = 6.0;

/** Mean over columns of Σ_p (a_p² + b_p²) for one plane (or quadrature pair). O(P·C). */
export function meanColumnEnergy(plane, P, C, cosPlane = null) {
  let acc = 0;
  if (cosPlane) {
    for (let c = 0; c < C; c++) {
      let s = 0;
      for (let p = 0; p < P; p++) {
        const a = plane[p * C + c];
        const b = cosPlane[p * C + c];
        s += a * a + b * b;
      }
      acc += s;
    }
  } else {
    for (let c = 0; c < C; c++) {
      let s = 0;
      for (let p = 0; p < P; p++) {
        const a = plane[p * C + c];
        s += a * a;
      }
      acc += s;
    }
  }
  return acc / Math.max(1, C);
}

/** Effective partial count (participation ratio) for one plane (or quadrature pair). */
export function effectivePartials(plane, P, C, cosPlane = null) {
  let neff = 0;
  for (let c = 0; c < C; c++) {
    let s2 = 0, s4 = 0;
    for (let p = 0; p < P; p++) {
      const a = plane[p * C + c];
      const b = cosPlane ? cosPlane[p * C + c] : 0;
      const a2 = a * a + b * b;
      s2 += a2; s4 += a2 * a2;
    }
    neff += s4 > 1e-20 ? (s2 * s2) / s4 : 0;
  }
  return neff / Math.max(1, C);
}

export const rmsFromEnergy = (energy) => Math.sqrt(0.5 * Math.max(0, energy));

/**
 * Incremental level model for an editable timeline.
 * setPlane() is O(P·C); everything else is O(1) per slot.
 */
export class LevelModel {
  constructor({ P, C, planes = [], cosPlanes = null }) {
    this.P = P | 0;
    this.C = C | 0;
    this.energy = new Float64Array(planes.length);
    this.neff = new Float64Array(planes.length);
    planes.forEach((pl, i) => this.setPlane(i, pl, cosPlanes && cosPlanes[i] ? cosPlanes[i] : null));
  }

  get length() { return this.energy.length; }

  setPlane(slot, plane, cosPlane = null) {
    if (this.energy.length <= slot) {
      const n = slot + 1;
      this.energy = grow(this.energy, n);
      this.neff = grow(this.neff, n);
    }
    this.energy[slot] = meanColumnEnergy(plane, this.P, this.C, cosPlane);
    this.neff[slot] = effectivePartials(plane, this.P, this.C, cosPlane);
  }

  slotRms(slot) { return rmsFromEnergy(this.energy[slot]); }

  /** Whole-timeline RMS (energy-weighted by slot length; slots are equal length). */
  totalRms() {
    if (!this.energy.length) return 0;
    let acc = 0;
    for (let i = 0; i < this.energy.length; i++) acc += this.energy[i];
    return rmsFromEnergy(acc / this.energy.length);
  }

  /** Conservative peak estimate for metering. */
  peakEstimate() { return CREST_MAX * this.totalRms(); }

  /**
   * Per-slot gain trim that equalises every slot, computed without rendering.
   * This is the breathing / brightness / density compensation.
   *
   * @param {number|null} targetDb absolute dBFS target, or null (default) to equalise to the
   *        median slot level — the relative form, which never clamps on hot content.
   * @param {{min?:number, max?:number}} limits clamp range in linear gain.
   */
  gainTrim(targetDb = null, { min = 0.25, max = 4 } = {}) {
    const rms = new Array(this.energy.length);
    for (let i = 0; i < rms.length; i++) rms[i] = this.slotRms(i);

    let target;
    if (targetDb == null) {
      const sorted = rms.slice().sort((a, b) => a - b);
      target = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 1;
    } else {
      target = Math.pow(10, targetDb / 20);
    }

    const out = new Float32Array(this.energy.length);
    for (let i = 0; i < out.length; i++) {
      out[i] = rms[i] > 1e-9 ? Math.max(min, Math.min(max, target / rms[i])) : 1;
    }
    return out;
  }

  predict() {
    const slotDb = new Float64Array(this.energy.length);
    for (let i = 0; i < slotDb.length; i++) slotDb[i] = 20 * Math.log10(Math.max(this.slotRms(i), 1e-12));
    return {
      slotDb,
      rms: this.totalRms(),
      rmsDb: 20 * Math.log10(Math.max(this.totalRms(), 1e-12)),
      peakEstimate: this.peakEstimate(),
      neffMean: this.neff.length ? this.neff.reduce((a, b) => a + b, 0) / this.neff.length : 0,
    };
  }
}

function grow(arr, n) {
  const next = new Float64Array(n);
  next.set(arr.subarray(0, Math.min(arr.length, n)));
  return next;
}

/**
 * One-shot calibration: render once, and derive the offset between the analytic model and reality,
 * plus the true peak. Intended to run on content change only — never per edit.
 */
export function calibrate(timeline, renderFn, { sampleRate = 48000 } = {}) {
  const model = new LevelModel({ P: timeline.P, C: timeline.C, planes: timeline.planes });
  const predicted = model.totalRms();
  // Limiter off: we are measuring the raw peak, not the mastered one.
  const buf = renderFn(timeline, { sampleRate, gain: 1, limiter: false });
  let peak = 0, ss = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i]);
    if (a > peak) peak = a;
    ss += buf[i] * buf[i];
  }
  const measured = Math.sqrt(ss / Math.max(1, buf.length));
  return {
    predictedRms: predicted,
    measuredRms: measured,
    offsetDb: 20 * Math.log10(Math.max(measured, 1e-12) / Math.max(predicted, 1e-12)),
    peak,
    crest: measured > 1e-9 ? peak / measured : 0,
  };
}

/**
 * Choose the fixed calibration gain: put the estimated (or measured) peak just under the ceiling.
 * `measuredPeak` comes from calibrate(); without it the conservative crest estimate is used.
 */
export function calibrationGain(model, { ceiling = 0.89, measuredPeak = null, crest = CREST_MAX } = {}) {
  const peak = measuredPeak != null ? measuredPeak : crest * Math.max(model.totalRms(), 1e-9);
  return peak > 1e-9 ? ceiling / peak : 1;
}
