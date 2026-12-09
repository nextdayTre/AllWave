// Offline rendering. Two paths, deliberately:
//
//   renderOffline()    — direct kernel call. Fast; used for export.
//   renderViaWorklet() — the real AudioWorklet inside an OfflineAudioContext. Slow; used to prove
//                        the live path and the export path are the same code.
//
// They must be sample-identical. `compareRenders()` checks that.

import { renderTimeline as renderKernel } from "./additive-core.js";
import { timelineSamples } from "./timeline.js";

const PROCESSOR_URL = new URL("./worklet-processor.js", import.meta.url);

/** Fast path: render the timeline on the current thread through the same master chain. */
export function renderOffline(timeline, opts = {}) {
  const {
    sampleRate = 48000, gain = 1, kneeThreshold = 0.7, ceiling = 1, limiter = true, speed,
  } = opts;
  return renderKernel(timeline, { sampleRate, gain, kneeThreshold, ceiling, limiter, speed });
}

/** Reference path: run the actual AudioWorklet offline. */
export async function renderViaWorklet(timeline, opts = {}) {
  const {
    sampleRate = 48000, gain = 1, kneeThreshold = 0.7, ceiling = 1, loop = false, speed,
  } = opts;
  const effTimeline = speed ? { ...timeline, speed } : timeline;
  const total = timelineSamples(effTimeline, sampleRate);
  if (!total) return new Float32Array(0);

  const ctx = new OfflineAudioContext(1, total, sampleRate);
  await ctx.audioWorklet.addModule(PROCESSOR_URL);
  const node = new AudioWorkletNode(ctx, "additive-engine", {
    numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1],
    processorOptions: {
      timeline: {
        P: timeline.P, C: timeline.C, slotDur: timeline.slotDur,
        freqs: timeline.freqs, planes: timeline.planes,
        cosPlanes: timeline.cosPlanes || null,
        quadratureMode: timeline.quadratureMode || "off",
        speed: speed ?? timeline.speed ?? 1,
        slotGain: timeline.slotGain || null,
      },
      gain, kneeThreshold, ceiling, loop, play: true,
    },
  });
  node.connect(ctx.destination);
  const rendered = await ctx.startRendering();
  return rendered.getChannelData(0).slice();
}

export function compareRenders(a, b) {
  const n = Math.min(a.length, b.length);
  let max = 0, sum = 0;
  for (let i = 0; i < n; i++) {
    const d = a[i] - b[i];
    const ad = d < 0 ? -d : d;
    if (ad > max) max = ad;
    sum += d * d;
  }
  return {
    lengthMismatch: a.length - b.length,
    maxAbsDiff: max,
    rmsDiff: Math.sqrt(sum / Math.max(1, n)),
    identical: max === 0 && a.length === b.length,
  };
}

/** Per-slot RMS in dBFS, for level / trim verification. */
export function slotRmsDb(buffer, slotSamples) {
  const out = [];
  for (let s = 0; s * slotSamples < buffer.length; s++) {
    const start = s * slotSamples;
    const end = Math.min(buffer.length, start + slotSamples);
    let ss = 0;
    for (let i = start; i < end; i++) ss += buffer[i] * buffer[i];
    out.push(20 * Math.log10(Math.max(Math.sqrt(ss / Math.max(1, end - start)), 1e-12)));
  }
  return out;
}
