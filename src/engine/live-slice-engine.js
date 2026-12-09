// LiveSliceEngine — browser real-time streaming backend over LiveSliceProcessor.
//
// Manages an AudioContext, stereo AudioWorkletNode (`live-slice-engine`), live AnalyserNode
// (for real post-synthesis STFT verification in SpectrogramField), AdaptiveAdsrRouter,
// smooth mute/gain transitions, and rolling capture buffers for WAV + L2 export or Chime sync.

import { AdaptiveAdsrRouter, DEFAULT_VOICE_ADSR } from "./adaptive-adsr.js";
import { buildFreqGrid } from "../../js/dsp.js";

const PROCESSOR_URL = new URL("./live-slice-processor.js", import.meta.url);

export class LiveSliceEngine {
  constructor(opts = {}) {
    this.P = Math.max(16, Math.min(512, Number(opts.rows) || 128));
    this.fMinHz = Number(opts.fMinHz) || 260;
    this.fMaxHz = Number(opts.fMaxHz) || 9600;
    this.freqScale = opts.freqScale === "log" ? "log" : "linear";
    this.sr = Number(opts.sampleRate) || 48000;
    this.mode = opts.mode || "klein4";
    this.stereoIQ = !!opts.stereoIQ;
    this.phaseRad = Number(opts.phaseRad) || 0;
    this.polarity = 1;
    this.gain = Number.isFinite(opts.gain) ? opts.gain : 0.82;
    this.muted = false;
    this.voiceMute = [false, false, false, false];
    this.voiceSolo = [false, false, false, false];
    this.voiceGain = [1, 1, 1, 1];
    this.voiceAdsr = DEFAULT_VOICE_ADSR.map((v) => ({ ...v }));

    this.freqs = buildFreqGrid({
      partials: this.P,
      sr: this.sr,
      fMinHz: this.fMinHz,
      fMaxHz: this.fMaxHz,
      freqScale: this.freqScale,
    });
    this.router = new AdaptiveAdsrRouter(this.P, { mode: this.mode });

    this.ctx = null;
    this.node = null;
    this.analyser = null;
    this.masterGain = null;
    this.workletActiveRows = 0;
    this.ready = false;

    // Reusable outbound arrays to avoid per-frame allocations when posting to worklet
    this._lastRouted = null;
  }

  /** Must be called inside a user gesture on mobile/desktop browsers to unlock AudioContext. */
  async init() {
    if (this.ctx) {
      if (this.ctx.state !== "running") await this.ctx.resume().catch(() => {});
      return this;
    }
    this.ctx = new AudioContext({ sampleRate: this.sr, latencyHint: "interactive" });
    this.sr = this.ctx.sampleRate;
    this.freqs = buildFreqGrid({
      partials: this.P,
      sr: this.sr,
      fMinHz: this.fMinHz,
      fMaxHz: this.fMaxHz,
      freqScale: this.freqScale,
    });

    await this.ctx.audioWorklet.addModule(PROCESSOR_URL);

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.0; // honest, unsmoothed STFT
    this.analyser.minDecibels = -150;
    this.analyser.maxDecibels = 0;

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : 1;

    this.node = new AudioWorkletNode(this.ctx, "live-slice-engine", {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions: {
        P: this.P,
        freqs: this.freqs,
        gain: this.gain,
        stereoIQ: this.stereoIQ,
        phaseRad: this.phaseRad,
        polarity: this.polarity,
        mode: this.mode,
        voiceAdsr: this.voiceAdsr,
      },
    });

    this.node.port.onmessage = (ev) => {
      const m = ev.data || {};
      if (m.type === "stats") this.workletActiveRows = m.activeRows | 0;
      else if (m.type === "ready") this.ready = true;
    };

    // Route worklet -> analyser (always sees live synthesized audio even if speakers muted!) -> masterGain -> speakers
    this.node.connect(this.analyser);
    this.analyser.connect(this.masterGain);
    this.masterGain.connect(this.ctx.destination);

    if (this.ctx.state !== "running") await this.ctx.resume().catch(() => {});
    this.ready = true;
    return this;
  }

  reconfigure({ rows, fMinHz, fMaxHz, freqScale } = {}) {
    if (rows != null) this.P = Math.max(16, Math.min(512, Number(rows) || 128));
    if (fMinHz != null) this.fMinHz = Number(fMinHz);
    if (fMaxHz != null) this.fMaxHz = Number(fMaxHz);
    if (freqScale != null) this.freqScale = freqScale === "log" ? "log" : "linear";

    this.freqs = buildFreqGrid({
      partials: this.P,
      sr: this.sr,
      fMinHz: this.fMinHz,
      fMaxHz: this.fMaxHz,
      freqScale: this.freqScale,
    });
    const prevMode = this.router.mode;
    const prevDiff = this.router.diffMode;
    this.router = new AdaptiveAdsrRouter(this.P, { mode: prevMode });
    this.router.setDiffMode(prevDiff);

    if (this.node) {
      this.node.port.postMessage({
        type: "config",
        P: this.P,
        freqs: this.freqs,
        gain: this.gain,
        stereoIQ: this.stereoIQ,
        phaseRad: this.phaseRad,
        polarity: this.polarity,
        mode: this.mode,
        voiceAdsr: this.voiceAdsr,
      });
    }
  }

  setMode(mode) {
    this.mode = mode;
    this.router.setMode(mode);
    if (this.node) this.node.port.postMessage({ type: "mode", value: mode });
  }

  setDiffMode(mode) {
    this.router.setDiffMode(mode);
  }

  freezeReference(col) {
    this.router.freezeReference(col);
  }

  clearReference() {
    this.router.clearReference();
  }

  setStereoIQ(on) {
    this.stereoIQ = !!on;
    if (this.node) this.node.port.postMessage({ type: "stereoIQ", on: this.stereoIQ });
  }

  setPhase(phaseRad) {
    this.phaseRad = Number(phaseRad) || 0;
    if (this.node) this.node.port.postMessage({ type: "phase", value: this.phaseRad });
  }

  setPolarity(sign) {
    this.polarity = sign === -1 ? -1 : 1;
    if (this.node) this.node.port.postMessage({ type: "polarity", value: this.polarity });
  }

  setGain(val) {
    this.gain = Math.max(0, Math.min(2, Number(val) || 0));
    if (this.node) this.node.port.postMessage({ type: "gain", value: this.gain });
  }

  /** Pure-volume speaker mute: never freezes synthesis or STFT analysis. */
  setMuted(on) {
    this.muted = !!on;
    if (this.ctx && this.masterGain) {
      const t = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(t);
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 1, t, 0.015);
    }
  }

  setVoiceMix({ mute, solo, gain } = {}) {
    if (Array.isArray(mute)) this.voiceMute = mute.map(Boolean);
    if (Array.isArray(solo)) this.voiceSolo = solo.map(Boolean);
    if (Array.isArray(gain)) this.voiceGain = gain.map((g) => Math.max(0, Math.min(2, Number(g) || 0)));
    if (this.node) {
      this.node.port.postMessage({
        type: "voiceMix",
        mute: this.voiceMute,
        solo: this.voiceSolo,
        gain: this.voiceGain,
      });
    }
  }

  setVoiceAdsr(voiceAdsr) {
    this.voiceAdsr = voiceAdsr.map((v, i) => ({ ...DEFAULT_VOICE_ADSR[i], ...v }));
    if (this.node) this.node.port.postMessage({ type: "voiceAdsr", voiceAdsr: this.voiceAdsr });
  }

  /**
   * Route one incoming bottom-anchored visual column `col` (`Float32Array(P)` in [0, 1])
   * through AdaptiveAdsrRouter and stream the 4 voice targets straight to the audio thread.
   */
  pushColumn(col) {
    if (!col || col.length !== this.P) return null;
    const routed = this.router.route(col);
    this._lastRouted = routed;
    if (this.node && this.ctx && this.ctx.state === "running") {
      this.node.port.postMessage({
        type: "targets",
        v0: routed.v0,
        v1: routed.v1,
        v2: routed.v2,
        v3: routed.v3,
        parity: routed.parity,
      });
    }
    return routed;
  }

  release() {
    this.router.reset();
    if (this.node) this.node.port.postMessage({ type: "release" });
  }

  dispose() {
    try { this.node?.disconnect(); } catch (_) {}
    try { this.node?.port.close(); } catch (_) {}
    try { this.ctx?.close(); } catch (_) {}
    this.node = null;
    this.ctx = null;
    this.analyser = null;
    this.masterGain = null;
    this.ready = false;
  }
}
