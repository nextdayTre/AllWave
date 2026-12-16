// Real-time 4-Oscillator Band-Limited Wavetable Bank Synth (WebAudio PeriodicWave).
//
// Shares WorkletEngine's AudioContext and routes through its analysers + master bus so
// playing the 4-oscillator bank on the Keyboard Dock immediately renders on Studio's
// live scrolling STFT waterfall and meters with zero aliasing and minimal CPU overhead.

import { analyzeFrameFFT, interpolateFrames, FRAME_SIZE } from "./wavetable.js";

export function midiToHz(midi) {
  return 440 * Math.pow(2, (Number(midi) - 69) / 12);
}

/**
 * Build a WebAudio PeriodicWave from a single-cycle frame + phase rotation in degrees.
 * Uses `disableNormalization: true` so harmonic edits preserve truthful relative levels.
 */
function buildPeriodicWave(ctx, samples, phaseDeg = 0) {
  const { mags, phases, half } = analyzeFrameFFT(samples);
  const real = new Float32Array(half);
  const imag = new Float32Array(half);
  const shiftRad = ((Number(phaseDeg) || 0) * Math.PI) / 180;

  // Compute gentle peak-safe scale from time-domain RMS/peak without boosting silence
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  const headroom = peak > 1 ? 1 / peak : 1;

  real[0] = 0; // Strip DC on live oscillator
  imag[0] = 0;
  for (let k = 1; k < half; k++) {
    const m = mags[k] * headroom;
    if (m <= 1e-6) continue;
    const ph = phases[k] - k * shiftRad;
    real[k] = m * Math.cos(ph);
    imag[k] = m * Math.sin(ph);
  }
  return ctx.createPeriodicWave(real, imag, { disableNormalization: true });
}

/** Sample the continuous interpolated frame at `wtPos` in [0, 1] for one oscillator. */
export function sampleOscFrame(osc) {
  const frames = osc && Array.isArray(osc.frames) && osc.frames.length
    ? osc.frames
    : [new Float32Array(FRAME_SIZE)];
  if (frames.length === 1) return frames[0];
  const pos = Math.max(0, Math.min(1, Number(osc.wtPos) || 0)) * (frames.length - 1);
  const i0 = Math.floor(pos);
  const i1 = Math.min(frames.length - 1, i0 + 1);
  const frac = pos - i0;
  if (frac <= 0.001) return frames[i0];
  if (frac >= 0.999) return frames[i1];
  return interpolateFrames(frames[i0], frames[i1], frac, "linear");
}

export class WavetableBankSynth {
  constructor() {
    this.ctx = null;
    this.outGain = null;
    this.voices = []; // 4 { oscNode, gainNode }
    this.bank = [];
    this.activeMidi = null;
    this.isSounding = false;
    this.masterGain = 0.28; // Safe headroom for 4 simultaneous oscillators
    this._releaseTimer = null;
    this._connectedTaps = [];
  }

  /** Attach to an existing AudioContext (e.g. state.engine.ctx) and destination/analyser taps. */
  attach(ctx, taps = []) {
    if (!ctx) return;
    if (this.ctx === ctx && this.outGain) return;
    this.dispose();
    this.ctx = ctx;
    this.outGain = ctx.createGain();
    this.outGain.gain.value = 0;

    this._connectedTaps = [];
    const targets = Array.isArray(taps) && taps.length ? taps : [ctx.destination];
    for (const node of targets) {
      if (!node) continue;
      try {
        this.outGain.connect(node);
        this._connectedTaps.push(node);
      } catch (_) {}
    }
  }

  /** Update the full 4-oscillator bank reference and refresh live waves/gains if sounding. */
  setBank(bank) {
    this.bank = Array.isArray(bank) ? bank : [];
    if (this.voices.length) {
      for (let i = 0; i < this.voices.length; i++) {
        this.refreshOsc(i);
      }
    }
  }

  /** Refresh a single oscillator's PeriodicWave and gain immediately (zero clicks). */
  refreshOsc(idx) {
    if (!this.ctx || !this.voices.length || idx < 0 || idx >= this.bank.length) return;
    const anySolo = this.bank.some((o) => o && o.solo);
    const now = this.ctx.currentTime;

    for (let i = 0; i < this.voices.length; i++) {
      const v = this.voices[i];
      const o = this.bank[i];
      if (!v || !o) continue;
      const silent = !!o.muted || (anySolo && !o.solo);
      const lvl = silent ? 0 : Math.max(0, Math.min(1, Number(o.level) || 0));
      v.gainNode.gain.setTargetAtTime(lvl, now, 0.012);

      if (i === idx) {
        try {
          const frame = sampleOscFrame(o);
          const pw = buildPeriodicWave(this.ctx, frame, o.phaseDeg || 0);
          v.oscNode.setPeriodicWave(pw);
        } catch (_) {}
      }
    }
  }

  /** Refresh all 4 oscillators' waves and gains. */
  refreshAll() {
    if (!this.ctx || !this.voices.length) return;
    for (let i = 0; i < this.voices.length; i++) {
      this.refreshOsc(i);
    }
  }

  _ensureVoices(freqHz) {
    if (this.voices.length === 4 || !this.ctx || !this.outGain) return;
    const now = this.ctx.currentTime;
    const anySolo = this.bank.some((o) => o && o.solo);
    this.voices = [];
    for (let i = 0; i < 4; i++) {
      const o = this.bank[i] || { frames: [new Float32Array(FRAME_SIZE)], wtPos: 0, level: 0, phaseDeg: 0, muted: true };
      const oscNode = this.ctx.createOscillator();
      oscNode.frequency.setValueAtTime(freqHz, now);
      try {
        oscNode.setPeriodicWave(buildPeriodicWave(this.ctx, sampleOscFrame(o), o.phaseDeg || 0));
      } catch (_) {}

      const gainNode = this.ctx.createGain();
      const silent = !!o.muted || (anySolo && !o.solo);
      gainNode.gain.setValueAtTime(silent ? 0 : Math.max(0, Math.min(1, Number(o.level) || 0)), now);

      oscNode.connect(gainNode);
      gainNode.connect(this.outGain);
      oscNode.start(now);
      this.voices.push({ oscNode, gainNode });
    }
  }

  async noteOn(midi = 60, { glideMs = 40, legato = false } = {}) {
    if (!this.ctx || !this.outGain) return;
    if (this.ctx.state === "suspended") {
      try { await this.ctx.resume(); } catch (_) {}
    }
    if (this._releaseTimer) {
      clearTimeout(this._releaseTimer);
      this._releaseTimer = null;
    }

    const hz = Math.max(24, Math.min(8000, midiToHz(midi)));
    const now = this.ctx.currentTime;
    const wasSounding = this.isSounding && this.voices.length === 4;

    this._ensureVoices(hz);
    this.activeMidi = midi;
    this.isSounding = true;

    const tau = legato && wasSounding ? Math.max(0.004, (Number(glideMs) || 0) / 1000 / 3) : 0.003;
    for (const v of this.voices) {
      v.oscNode.frequency.cancelScheduledValues(now);
      if (legato && wasSounding && glideMs > 2) {
        v.oscNode.frequency.setTargetAtTime(hz, now, tau);
      } else {
        v.oscNode.frequency.setValueAtTime(hz, now);
      }
    }

    this.outGain.gain.cancelScheduledValues(now);
    this.outGain.gain.setTargetAtTime(this.masterGain, now, 0.008);
  }

  noteOff({ releaseMs = 45 } = {}) {
    if (!this.ctx || !this.outGain) return;
    const now = this.ctx.currentTime;
    const tau = Math.max(0.008, (Number(releaseMs) || 45) / 1000 / 3);
    this.outGain.gain.cancelScheduledValues(now);
    this.outGain.gain.setTargetAtTime(0.0001, now, tau);
    this.isSounding = false;
    this.activeMidi = null;

    if (this._releaseTimer) clearTimeout(this._releaseTimer);
    this._releaseTimer = setTimeout(() => {
      if (!this.isSounding) this.stopImmediate();
    }, Math.max(90, (Number(releaseMs) || 45) * 3));
  }

  stopImmediate() {
    if (this._releaseTimer) {
      clearTimeout(this._releaseTimer);
      this._releaseTimer = null;
    }
    this.isSounding = false;
    this.activeMidi = null;
    if (this.ctx && this.outGain) {
      try {
        this.outGain.gain.cancelScheduledValues(this.ctx.currentTime);
        this.outGain.gain.setValueAtTime(0, this.ctx.currentTime);
      } catch (_) {}
    }
    for (const v of this.voices) {
      try { v.oscNode.stop(); } catch (_) {}
      try { v.oscNode.disconnect(); } catch (_) {}
      try { v.gainNode.disconnect(); } catch (_) {}
    }
    this.voices = [];
  }

  dispose() {
    this.stopImmediate();
    if (this.outGain) {
      try { this.outGain.disconnect(); } catch (_) {}
      this.outGain = null;
    }
    this._connectedTaps = [];
    this.ctx = null;
  }
}
