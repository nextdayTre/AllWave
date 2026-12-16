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
    // Live tactile keyboard mode (continuous phase + smooth portamento glide + click-free gate)
    this.liveMode = false;
    this.liveLoop = true;
    this.liveSlotIndex = -1; // >= 0 loops/plays only that single slot when playing keyboard
    this.liveState = {
      pitch: 1,
      targetPitch: 1,
      glideAlpha: 1,
      env: 0,
      targetEnv: 0,
      envAlpha: 0.005,
      loop: true,
    };
    if (o.timeline) this._load(o.timeline);
    this.port.onmessage = (ev) => this._onMessage(ev.data || {});
  }

  _tauToAlpha(ms) {
    const s = Math.max(0, Number(ms) || 0) * 0.001;
    if (s <= 0.0002) return 1;
    return 1 - Math.exp(-1 / (s * sampleRate));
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
        this.liveMode = false;
        this.playing = !!m.on;
        this.port.postMessage({ type: "state", playing: this.playing, pos: this.pos });
        break;
      case "noteOn": {
        if (!this.core || !this.total) break;
        const ratio = Math.max(0.0625, Math.min(16, Number(m.pitchRatio) || 1));
        const legato = !!m.legato && this.liveMode && this.playing && this.liveState.env > 0.02;
        const glideMs = Number.isFinite(Number(m.glideMs)) ? Number(m.glideMs) : 65;
        const attackMs = Number.isFinite(Number(m.attackMs)) ? Number(m.attackMs) : 8;
        this.liveLoop = m.loop !== false;
        this.liveSlotIndex = Number.isInteger(m.slotIndex) ? m.slotIndex : -1;
        this.liveState.loop = this.liveLoop;
        this.liveState.targetPitch = ratio;
        this.liveState.glideAlpha = legato ? this._tauToAlpha(glideMs) : 1;
        if (!legato) {
          this.liveState.pitch = ratio;
          this.core.resetLivePhase();
          if (this.liveSlotIndex >= 0 && this.liveSlotIndex < this.core.planes.length) {
            this.pos = this.liveSlotIndex * this.core.slotLen;
          } else if (Number.isFinite(Number(m.startPos))) {
            this.pos = Math.max(0, Math.min(this.total - 1, Math.round(Number(m.startPos))));
          } else {
            this.pos = 0;
          }
        }
        this.liveState.targetEnv = 1;
        this.liveState.envAlpha = this._tauToAlpha(attackMs);
        this.liveMode = true;
        this.playing = true;
        this.port.postMessage({ type: "state", playing: true, pos: this.pos, liveMode: true, pitchRatio: ratio });
        break;
      }
      case "noteGlide": {
        if (!this.core || !this.liveMode) break;
        const ratio = Math.max(0.0625, Math.min(16, Number(m.pitchRatio) || 1));
        const glideMs = Number.isFinite(Number(m.glideMs)) ? Number(m.glideMs) : 65;
        this.liveState.targetPitch = ratio;
        this.liveState.glideAlpha = this._tauToAlpha(glideMs);
        break;
      }
      case "noteOff": {
        if (!this.liveMode) break;
        const releaseMs = Number.isFinite(Number(m.releaseMs)) ? Number(m.releaseMs) : 35;
        this.liveState.targetEnv = 0;
        this.liveState.envAlpha = this._tauToAlpha(releaseMs);
        break;
      }
      case "liveSlot": {
        this.liveSlotIndex = Number.isInteger(m.slotIndex) ? m.slotIndex : -1;
        break;
      }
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

    if (this.liveMode) {
      const slotLen = this.core.slotLen;
      let startPos = this.pos;
      let rangeStart = 0;
      let rangeEnd = this.total;
      if (this.liveSlotIndex >= 0 && this.liveSlotIndex < this.core.planes.length) {
        rangeStart = this.liveSlotIndex * slotLen;
        rangeEnd = rangeStart + slotLen;
        if (startPos < rangeStart || startPos >= rangeEnd) startPos = rangeStart;
      }
      const rangeLen = Math.max(1, rangeEnd - rangeStart);

      // Render in sub-chunks if wrapping inside a single locked slot
      let written = 0;
      while (written < out.length) {
        const rem = rangeEnd - startPos;
        const chunk = Math.min(out.length - written, Math.max(1, rem));
        const view = written === 0 && chunk === out.length ? out : out.subarray(written, written + chunk);
        this.core.renderLive(view, startPos, chunk, this.liveState);
        startPos += chunk;
        written += chunk;
        if (startPos >= rangeEnd) {
          if (this.liveLoop) {
            startPos = rangeStart + ((startPos - rangeStart) % rangeLen);
          } else {
            this.liveState.targetEnv = 0;
            this.liveState.envAlpha = this._tauToAlpha(12);
            break;
          }
        }
      }
      applySoftKnee(out, out.length, this.knee, this.ceiling);
      this.pos = startPos;
      this.blocks++;
      if ((this.blocks & 3) === 0) {
        this.port.postMessage({
          type: "tick",
          pos: this.pos,
          blocks: this.blocks,
          pitch: this.liveState.pitch,
          env: this.liveState.env,
          liveMode: true,
        });
      }
      if (this.liveState.targetEnv === 0 && this.liveState.env < 0.0008) {
        this.liveState.env = 0;
        this.playing = false;
        this.liveMode = false;
        this.port.postMessage({ type: "noteEnded", pos: this.pos });
      }
      return true;
    }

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
