// WorkletEngine — the default, dependency-free real-time backend.
//
// Satisfies the AudioEngine contract: init / prepare / play / pause / seek / stop / dispose,
// plus position, duration, state, analyser.
//
// prepare() runs the level model, derives the per-slot trim, and hands the trimmed timeline to the
// processor. Nothing here renders audio to answer a UI question.

import { AudioEngine, registerEngine } from "./engine.js";
import { LevelModel, CREST_MAX } from "./level.js";
import { timelineDuration, validateTimeline } from "./timeline.js";

const PROCESSOR_URL = new URL("./worklet-processor.js", import.meta.url);

export class WorkletEngine extends AudioEngine {
  static engineId = "worklet-additive";
  static capabilities = {
    realtime: true, offline: true, native: false, dependencies: 0,
    methods: ["additive"], platforms: ["any modern browser"],
  };

  constructor() {
    super();
    this.ctx = null;
    this.node = null;
    this.master = null;
    this._analyser = null;
    this._specAnalyser = null;
    this._state = "idle";
    this._liveMode = false;
    this._pitchRatio = 1;
    this._posSamples = 0;
    this._total = 0;
    this._lastTick = { pos: 0, at: 0 };
    this._pauseTimer = 0;
    this._sr = 48000;
    this.timeline = null;
    this.model = null;
    this.gain = 1;
    this.kneeThreshold = 0.7;
    this.speed = 1;
    this.autoStretch = false;
  }

  async init({ sampleRate = 48000, latencyHint = "interactive" } = {}) {
    if (this.ctx) return this;
    this.ctx = new AudioContext({ sampleRate, latencyHint });
    this._sr = this.ctx.sampleRate;
    await this.ctx.audioWorklet.addModule(PROCESSOR_URL);

    this.master = this.ctx.createGain();
    this.master.gain.value = 1;
    this.master.connect(this.ctx.destination);

    this._analyser = this.ctx.createAnalyser();
    this._analyser.fftSize = 2048;
    this._analyser.smoothingTimeConstant = 0.6;
    this._analyser.connect(this.master);

    // Zero-smoothing high-resolution STFT tap for crisp scrolling text/image waterfall
    this._specAnalyser = this.ctx.createAnalyser();
    this._specAnalyser.fftSize = 2048;
    this._specAnalyser.smoothingTimeConstant = 0.0;
    this._specAnalyser.minDecibels = -92;
    this._specAnalyser.maxDecibels = -4;
    this._setState("ready");
    return this;
  }

  /**
   * Load a timeline and derive the trim stage.
   * @param {object} timeline
   * @param {{trim?:boolean, targetDb?:number, gain?:number, kneeThreshold?:number,
   *          loop?:boolean, model?:LevelModel}} options
   * @returns {{model:LevelModel, trim:Float32Array, predicted:object}}
   */
  async prepare(timeline, options = {}) {
    if (!this.ctx) await this.init();
    const errs = validateTimeline(timeline);
    if (errs.length) throw new Error("Invalid timeline: " + errs.join("; "));

    const {
      trim = true, targetDb = -20, gain = 1, kneeThreshold = 0.7, loop = false,
      speed = timeline.speed || 1, autoStretch = false,
    } = options;

    const model = options.model || new LevelModel({
      P: timeline.P, C: timeline.C, planes: timeline.planes, cosPlanes: timeline.cosPlanes || null,
    });
    const predicted = model.predict();
    const slotGain = timeline.slotGain
      ? timeline.slotGain
      : (trim ? model.gainTrim(targetDb) : null);

    if (this.node) {
      try { this.node.disconnect(); } catch (_) {}
      this.node.port.close();
      this.node = null;
    }

    this.gain = gain;
    this.kneeThreshold = kneeThreshold;
    this.speed = Math.max(0.125, Math.min(8, Number(speed) || 1));
    this.autoStretch = !!autoStretch;
    this.timeline = { ...timeline, slotGain, speed: this.speed };
    this.model = model;

    this.node = new AudioWorkletNode(this.ctx, "additive-engine", {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1],
      processorOptions: {
        timeline: {
          P: timeline.P, C: timeline.C, slotDur: timeline.slotDur,
          freqs: timeline.freqs, planes: timeline.planes,
          cosPlanes: timeline.cosPlanes || null,
          quadratureMode: timeline.quadratureMode || "off",
          speed: this.speed,
          slotGain,
        },
        gain, kneeThreshold, loop, autoStretch: this.autoStretch,
      },
    });
    this.node.connect(this._analyser);
    if (this._specAnalyser) this.node.connect(this._specAnalyser);

    this._total = timeline.planes.length * Math.round((timeline.slotDur / this.speed) * this._sr);
    this._posSamples = 0;
    this._lastTick = { pos: 0, at: this.ctx.currentTime };

    this.node.port.onmessage = (ev) => {
      const m = ev.data || {};
      if (m.type === "tick") {
        this._posSamples = m.pos | 0;
        this._lastTick = { pos: m.pos | 0, at: this.ctx.currentTime };
        if (typeof m.pitch === "number") this._pitchRatio = m.pitch;
        this.emit("position", this.position);
      } else if (m.type === "noteEnded") {
        this._posSamples = m.pos | 0;
        this._liveMode = false;
        this._setState("paused");
        this.emit("noteEnded", this.position);
      } else if (m.type === "ended") {
        this._posSamples = this._total;
        this._setState("paused");
        this.emit("ended", this.duration);
      } else if (m.type === "looped") {
        this._posSamples = 0;
        this._lastTick = { pos: 0, at: this.ctx.currentTime };
        this.emit("looped");
      } else if (m.type === "speed") {
        this.speed = m.speed;
        this._total = m.total | 0;
        this._posSamples = m.pos | 0;
        this._lastTick = { pos: m.pos | 0, at: this.ctx.currentTime };
        this.emit("speed", { speed: m.speed, duration: this.duration });
      } else if (m.type === "stretched") {
        this.speed = m.speed;
        this._total = m.total | 0;
        this._posSamples = 0;
        this._lastTick = { pos: 0, at: this.ctx.currentTime };
        this.emit("stretched", { speed: m.speed, passIndex: m.passIndex, duration: this.duration });
      } else if (m.type === "state") {
        this._posSamples = m.pos | 0;
      }
    };

    this._setState("ready");
    return { model, trim: slotGain, predicted };
  }

  play() {
    if (!this.node) return;
    clearTimeout(this._pauseTimer);
    if (this.ctx.state !== "running") this.ctx.resume();
    this._liveMode = false;
    this._pitchRatio = 1;
    const t = this.ctx.currentTime;
    const g = this.master.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(Math.max(g.value, 0.0001), t);
    g.linearRampToValueAtTime(1, t + 0.012);
    this.node.port.postMessage({ type: "play", on: true });
    this._setState("playing");
  }

  /** Play the current timeline/slot live from a musical key with optional legato portamento glide. */
  noteOn(midi, { rootMidi = 60, glideMs = 65, legato = false, loop = true, slotIndex = -1, attackMs = 8 } = {}) {
    if (!this.node || !this.ctx) return 1;
    clearTimeout(this._pauseTimer);
    if (this.ctx.state !== "running") this.ctx.resume();
    const pitchRatio = Math.pow(2, (Number(midi) - Number(rootMidi)) / 12);
    this._pitchRatio = pitchRatio;
    this._liveMode = true;
    const t = this.ctx.currentTime;
    const g = this.master.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(Math.max(g.value, 0.0001), t);
    g.linearRampToValueAtTime(1, t + 0.008);
    this.node.port.postMessage({
      type: "noteOn",
      pitchRatio,
      glideMs,
      legato: !!legato,
      loop: loop !== false,
      slotIndex,
      attackMs,
    });
    this._setState("playing");
    return pitchRatio;
  }

  /** Smoothly bend pitch while a key is already held. */
  noteGlide(midi, { rootMidi = 60, glideMs = 65 } = {}) {
    if (!this.node || !this._liveMode) return this._pitchRatio;
    const pitchRatio = Math.pow(2, (Number(midi) - Number(rootMidi)) / 12);
    this._pitchRatio = pitchRatio;
    this.node.port.postMessage({ type: "noteGlide", pitchRatio, glideMs });
    return pitchRatio;
  }

  /** Smooth click-free key release fade. */
  noteOff({ releaseMs = 35 } = {}) {
    if (!this.node || !this._liveMode) return;
    this.node.port.postMessage({ type: "noteOff", releaseMs });
  }

  setLiveSlot(slotIndex = -1) {
    if (this.node) this.node.port.postMessage({ type: "liveSlot", slotIndex });
  }

  pause() {
    if (!this.node || this._state !== "playing") return;
    const t = this.ctx.currentTime;
    const g = this.master.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(0, t + 0.012);
    this._pauseTimer = setTimeout(() => {
      if (!this.node) return;
      this.node.port.postMessage({ type: "play", on: false });
      this._setState("paused");
    }, 20);
  }

  seek(seconds) {
    if (!this.node) return;
    const pos = Math.max(0, Math.min(this._total, Math.round(seconds * this._sr)));
    this._posSamples = pos;
    this._lastTick = { pos, at: this.ctx.currentTime };
    this.node.port.postMessage({ type: "seek", pos });
    this.emit("position", this.position);
  }

  stop() {
    if (!this.node) return;
    this.node.port.postMessage({ type: "play", on: false });
    this.seek(0);
    this._setState("ready");
  }

  setGain(value) {
    this.gain = Number(value) || 0;
    if (this.node) this.node.port.postMessage({ type: "gain", value: this.gain });
  }

  /** Pitch-invariant live speed / stretch control (FOURIER-SPEC.md §5.2). */
  setSpeed(value) {
    const s = Math.max(0.125, Math.min(8, Number(value) || 1));
    this.speed = s;
    if (this.timeline) {
      this.timeline = { ...this.timeline, speed: s };
      this._total = this.timeline.planes.length * Math.round((this.timeline.slotDur / s) * this._sr);
    }
    if (this.node) this.node.port.postMessage({ type: "speed", value: s });
  }

  setLoop(on) {
    if (this.node) this.node.port.postMessage({ type: "loop", on: !!on });
  }

  /** Enable/disable collaborative Walkie-Talkie auto-stretch loop (1x -> 2x -> 4x). */
  setAutoStretch(on, stages = [1, 0.5, 0.25]) {
    this.autoStretch = !!on;
    if (this.node) this.node.port.postMessage({ type: "autoStretch", on: this.autoStretch, stages });
  }

  /** Swap the trim array without rebuilding the graph (e.g. after a level edit). */
  setTrim(slotGain) {
    if (!this.timeline) return;
    this.timeline = { ...this.timeline, slotGain };
    if (this.node) {
      this.node.port.postMessage({
        type: "prepare",
        timeline: {
          P: this.timeline.P, C: this.timeline.C, slotDur: this.timeline.slotDur,
          freqs: this.timeline.freqs, planes: this.timeline.planes,
          cosPlanes: this.timeline.cosPlanes || null,
          quadratureMode: this.timeline.quadratureMode || "off",
          speed: this.speed,
          slotGain,
        },
      });
    }
  }

  get position() {
    if (!this.ctx) return 0;
    if (this._state === "playing") {
      const dt = Math.max(0, this.ctx.currentTime - this._lastTick.at);
      return Math.min(this.duration, this._lastTick.pos / this._sr + dt);
    }
    return this._posSamples / this._sr;
  }

  get duration() { return this._total / this._sr; }
  get state() { return this._state; }
  get analyser() { return this._analyser; }
  get specAnalyser() { return this._specAnalyser; }
  get liveMode() { return this._liveMode; }
  get pitchRatio() { return this._pitchRatio; }
  get sampleRate() { return this._sr; }
  /** Conservative peak estimate for the current timeline (no render). */
  get peakEstimate() { return this.model ? CREST_MAX * this.model.totalRms() : 0; }

  _setState(s) {
    if (this._state === s) return;
    this._state = s;
    this.emit("state", s);
  }

  dispose() {
    clearTimeout(this._pauseTimer);
    if (this.node) {
      try { this.node.port.postMessage({ type: "play", on: false }); this.node.disconnect(); this.node.port.close(); } catch (_) {}
      this.node = null;
    }
    if (this.ctx) {
      try { this.ctx.close(); } catch (_) {}
      this.ctx = null;
    }
  }
}

registerEngine(WorkletEngine.engineId, WorkletEngine);
