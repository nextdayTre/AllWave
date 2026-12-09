// AudioWorklet processor hosting AdditiveCore. Lives on the audio thread; no dependencies.
import { AdditiveCore, applySoftKnee } from "./additive-core.js";

class AdditiveEngineProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.gain = o.gain ?? 1;
    this.knee = o.kneeThreshold ?? 0.7;
    this.ceiling = o.ceiling ?? 1;
    this.loop = !!o.loop;
    this.autoStretch = !!o.autoStretch;
    this.stretchStages = Array.isArray(o.stretchStages) && o.stretchStages.length ? o.stretchStages : [1, 0.5, 0.25];
    this.stretchIdx = 0;
    // Offline contexts must start playing synchronously: a port message posted before
    // startRendering() can be delivered after the first process() call, which shows up
    // as a silent first block. Live engines leave this false and call play().
    this.playing = o.play === true;
    this.pos = 0;
    this.blocks = 0;
    this.total = 0;
    this.core = null;
    if (o.timeline) this._load(o.timeline);
    this.port.onmessage = (ev) => this._onMessage(ev.data || {});
  }

  _load(tl) {
    this.core = new AdditiveCore({
      P: tl.P, C: tl.C, sr: sampleRate, slotDur: tl.slotDur,
      freqs: tl.freqs, gain: this.gain, slotGain: tl.slotGain || null,
      cosPlanes: tl.cosPlanes || null,
      quadratureMode: tl.quadratureMode || "off",
      speed: tl.speed || 1,
    });
    this.core.setPlanes(tl.planes, tl.cosPlanes || null);
    this.total = this.core.totalSamples;
    this.pos = 0;
    this.stretchIdx = 0;
    this.port.postMessage({ type: "prepared", total: this.total, sampleRate });
  }

  _applySpeed(speed) {
    if (!this.core) return;
    const prevTotal = Math.max(1, this.total);
    const frac = Math.max(0, Math.min(1, this.pos / prevTotal));
    this.core.setSpeed(speed);
    this.total = this.core.totalSamples;
    this.pos = Math.round(frac * this.total);
    this.port.postMessage({ type: "speed", speed: this.core.speed, total: this.total, pos: this.pos });
  }

  _onMessage(m) {
    switch (m.type) {
      case "play":
        this.playing = !!m.on;
        this.port.postMessage({ type: "state", playing: this.playing, pos: this.pos });
        break;
      case "seek":
        this.pos = Math.max(0, Math.min(this.total, (m.pos | 0)));
        this.port.postMessage({ type: "tick", pos: this.pos, blocks: this.blocks });
        break;
      case "gain":
        this.gain = Number(m.value) || 0;
        if (this.core) this.core.gain = this.gain;
        break;
      case "speed":
        this._applySpeed(Number(m.value) || 1);
        break;
      case "loop":
        this.loop = !!m.on;
        break;
      case "autoStretch":
        this.autoStretch = !!m.on;
        if (Array.isArray(m.stages) && m.stages.length) this.stretchStages = m.stages;
        this.stretchIdx = 0;
        if (this.autoStretch && this.core) {
          this.core.setSpeed(this.stretchStages[0]);
          this.total = this.core.totalSamples;
          this.port.postMessage({ type: "stretched", speed: this.core.speed, passIndex: 0, total: this.total });
        }
        break;
      case "prepare":
        this._load(m.timeline);
        break;
      case "stats":
        this.port.postMessage({ type: "stats", blocks: this.blocks, pos: this.pos, total: this.total });
        break;
      default:
        break;
    }
  }

  process(_inputs, outputs) {
    const out = outputs[0] && outputs[0][0];
    if (!out) return true;
    out.fill(0);
    if (!this.core || !this.playing || this.total === 0) return true;

    if (this.pos >= this.total) {
      if (this.autoStretch) {
        this.stretchIdx = (this.stretchIdx + 1) % this.stretchStages.length;
        this.core.setSpeed(this.stretchStages[this.stretchIdx]);
        this.total = this.core.totalSamples;
        this.pos = 0;
        this.port.postMessage({
          type: "stretched",
          speed: this.core.speed,
          passIndex: this.stretchIdx,
          total: this.total,
        });
      } else if (this.loop) {
        this.pos = 0;
        this.port.postMessage({ type: "looped" });
      } else {
        this.playing = false;
        this.port.postMessage({ type: "ended", pos: this.pos });
        return true;
      }
    }

    this.core.render(out, this.pos, out.length);
    applySoftKnee(out, out.length, this.knee, this.ceiling);
    this.pos += out.length;
    this.blocks++;
    if ((this.blocks & 7) === 0) {
      this.port.postMessage({ type: "tick", pos: this.pos, blocks: this.blocks });
    }
    return true;
  }
}

registerProcessor("additive-engine", AdditiveEngineProcessor);
