// AudioWorklet host for AdditiveCore. No dependencies, no native process, no localhost.
import { AdditiveCore, CORE_VERSION } from "./core.js";

class AdditiveProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.core = null;
    this.playing = false;
    this.pos = 0;
    this.blocks = 0;
    this.renderMs = 0;
    const canTime = typeof performance !== "undefined" && typeof performance.now === "function";
    this.now = canTime ? () => performance.now() : () => 0;

    // Config can arrive synchronously (processorOptions) or later (port message).
    // Synchronous is what makes OfflineAudioContext rendering bit-exact: no message race.
    const o = options && options.processorOptions;
    if (o && o.cfg) {
      this.core = new AdditiveCore(o.cfg);
      this.core.setPlanes(o.planes);
      this.pos = o.startSample || 0;
      this.playing = o.play !== false;
    }

    this.port.onmessage = (ev) => {
      const m = ev.data || {};
      if (m.type === "init") {
        this.core = new AdditiveCore(m.cfg);
        this.core.setPlanes(m.planes);
        this.pos = m.startSample || 0;
        this.port.postMessage({ type: "ready", coreVersion: CORE_VERSION, total: this.core.totalSamples });
      } else if (m.type === "play") {
        this.playing = !!m.on;
        this.port.postMessage({ type: "playing", on: this.playing, pos: this.pos });
      } else if (m.type === "seek") {
        this.pos = Math.max(0, m.pos | 0);
      } else if (m.type === "stats") {
        this.port.postMessage({ type: "stats", blocks: this.blocks, pos: this.pos, renderMs: this.renderMs });
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0] && outputs[0][0];
    if (!out) return true;
    out.fill(0);
    if (!this.core || !this.playing) return true;

    const t0 = this.now();
    this.core.render(out, this.pos, out.length);
    this.renderMs += this.now() - t0;
    this.pos += out.length;
    this.blocks++;
    return true;
  }
}

registerProcessor("additive-core", AdditiveProcessor);
