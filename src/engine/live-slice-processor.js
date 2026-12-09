// AudioWorklet processor hosting AdaptiveSliceCore for real-time webcam/screen synthesis.
// Lives on the audio thread; zero DOM dependencies.

import { AdaptiveSliceCore } from "./adaptive-adsr.js";

class LiveSliceProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.core = null;
    this.running = true;
    this.blocks = 0;

    if (o.P && o.freqs) {
      this._initCore(o);
    }

    this.port.onmessage = (ev) => this._onMessage(ev.data || {});
  }

  _initCore(o) {
    this.core = new AdaptiveSliceCore({
      P: o.P,
      sr: sampleRate,
      freqs: o.freqs,
      gain: o.gain ?? 0.85,
      kneeThreshold: o.kneeThreshold ?? 0.72,
      ceiling: o.ceiling ?? 1.0,
      stereoIQ: !!o.stereoIQ,
      phaseRad: o.phaseRad || 0,
      polarity: o.polarity === -1 ? -1 : 1,
      mode: o.mode || "klein4",
      voiceAdsr: o.voiceAdsr,
    });
    this.port.postMessage({ type: "ready", P: this.core.P, sampleRate });
  }

  _onMessage(m) {
    switch (m.type) {
      case "config":
        this._initCore(m);
        break;
      case "targets":
        if (this.core) {
          this.core.setTargets(m.v0, m.v1, m.v2, m.v3, m.parity || 0);
        }
        break;
      case "release":
        if (this.core) this.core.releaseAll();
        break;
      case "mode":
        if (this.core) this.core.setMode(m.value);
        break;
      case "gain":
        if (this.core) this.core.gain = Number(m.value) || 0;
        break;
      case "stereoIQ":
        if (this.core) this.core.stereoIQ = !!m.on;
        break;
      case "phase":
        if (this.core) this.core.setPhase(Number(m.value) || 0);
        break;
      case "polarity":
        if (this.core) this.core.polarity = m.value === -1 ? -1 : 1;
        break;
      case "voiceMix":
        if (this.core) this.core.setVoiceMix(m);
        break;
      case "voiceAdsr":
        if (this.core && m.voiceAdsr) this.core.setVoiceAdsr(m.voiceAdsr);
        break;
      case "run":
        this.running = !!m.on;
        if (!this.running && this.core) this.core.releaseAll();
        break;
      default:
        break;
    }
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || !out[0]) return true;
    const outL = out[0];
    const outR = out[1] || outL;
    const n = outL.length;

    if (!this.core || !this.running) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      return true;
    }

    this.core.renderBlock(outL, outR, n, true);
    this.blocks++;
    if ((this.blocks & 31) === 0) {
      this.port.postMessage({
        type: "stats",
        blocks: this.blocks,
        activeRows: this.core._activeCount,
      });
    }
    return true;
  }
}

registerProcessor("live-slice-engine", LiveSliceProcessor);
