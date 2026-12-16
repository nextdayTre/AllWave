// Generate candidate demo images (raw RGBA) for review + the final PNG.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { demoFrames, buildFromFrames } from "../src/agent/build.mjs";
import { renderOffline } from "../src/engine/offline.js";
import { computeStftViewport } from "../src/engine/stft.js";
import { buildRgba } from "../src/engine/colormaps.js";
import { normalizeDb } from "../src/engine/spectrofield.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "review", "shots", "cohesion", "gen");
fs.mkdirSync(OUT, { recursive: true });

const W = 384, H = 256, SR = 48000, SLOT = 0.5, FRAMES = 12;
const frames = demoFrames({ totalFrames: FRAMES, width: 320, height: 180 });

function write(name, rgba, w, h) {
  fs.writeFileSync(path.join(OUT, `${name}.rgba`), Buffer.from(rgba));
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify({ w, h, name }));
}

for (const mode of ["outline", "raw"]) {
  const built = buildFromFrames(frames, {
    profile: "musical-log", rows: H, cols: 12, slotDur: SLOT,
    condMode: mode, breathing: true, pilots: false,
  });
  const samples = renderOffline(built.timeline, { sampleRate: SR });
  const view = computeStftViewport(samples, SR, {
    fftSize: 2048, windowName: "hann", freqScale: "log",
    fMinHz: 20, fMaxHz: 16742, lowDb: -100, highDb: 0, gateDb: -140,
    outW: W, outH: H, startSample: 0, endSample: samples.length,
  });
  const variants = [
    { id: "a", low: -62, high: -8, gamma: 1.15 },
    { id: "b", low: -80, high: -5, gamma: 0.9 },
    { id: "c", low: -80, high: 0, gamma: 1.0 },
  ];
  for (const v of variants) {
    const norm = normalizeDb(view.db, { lowDb: v.low, highDb: v.high, gateDb: -110 });
    const rgba = buildRgba(norm, W, H, { colormap: "allwave_emerald", gamma: v.gamma, gate: 0 });
    write(`stft-${mode}-${v.id}`, rgba, W, H);
  }

  // model score, direct amplitude, same as the Studio's renderScore
  const C = built.timeline.C, P = built.timeline.P;
  const norm = new Float32Array(W * H);
  for (let x = 0; x < W; x++) {
    const s = Math.min(built.timeline.planes.length - 1, Math.floor((x / W) * built.timeline.planes.length));
    const plane = built.timeline.planes[s];
    const c = Math.min(C - 1, Math.floor(((x / W) * built.timeline.planes.length - s) * C));
    for (let y = 0; y < H; y++) {
      const r = Math.min(P - 1, Math.max(0, Math.round((1 - y / (H - 1)) * (P - 1))));
      norm[y * W + x] = Math.max(0, Math.min(1, plane[r * C + c]));
    }
  }
  for (const gamma of [0.8, 1.0]) {
    const rgba = buildRgba(norm, W, H, { colormap: "allwave_emerald", gamma, gate: 0 });
    write(`model-${mode}-g${String(gamma).replace(".", "p")}`, rgba, W, H);
  }
}
console.log("wrote candidates to", OUT);
