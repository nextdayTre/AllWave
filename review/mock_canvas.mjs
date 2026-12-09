// Renders a clean spectrogram strip to use as the hero canvas in the UI wireframe.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { buildPlasmaShowreelSequence } from "../js/glyph_grid.js";
import { buildFreqGrid, renderSlotAudio, renderStftSpectrogramRGBA, rgbaToConditionedPlane } from "../js/dsp.js";

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "shots");
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
function writePng(file, rgba, w, h) {
  const stride = w * 3, raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4, d = y * (stride + 1) + 1 + x * 3;
      raw[d] = rgba[s]; raw[d + 1] = rgba[s + 1]; raw[d + 2] = rgba[s + 2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]));
}

const N = 12;
const seq = buildPlasmaShowreelSequence({ bpm: 120, beatsPerFrame: 0.25, totalFrames: N, width: 320, height: 180 });
const cfg = {
  partials: 512, sr: 48000, fMinHz: 16.35, fMaxHz: 16742, freqScale: "log",
  slotDurationS: 0.5, pps: 60, condMode: "raw", colEqAlpha: 0, featherMs: 2.0,
  phaseMode: "schroeder", slotGapMs: 12.0, bitDepth: 24, fftSize: 2048,
};
const P = 512, C = Math.round(cfg.slotDurationS * cfg.pps);
const freqs = buildFreqGrid(cfg);
const planes = seq.frames.map((f) => rgbaToConditionedPlane(f.grid.rgba, f.grid.width, f.grid.height, cfg, f.polarity, "raw", true).plane);
const audio = new Float64Array(N * Math.round(cfg.slotDurationS * cfg.sr));
let pos = 0;
for (const pl of planes) { const seg = renderSlotAudio(pl, P, C, freqs, cfg); audio.set(seg, pos); pos += seg.length; }
const peak = audio.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
for (let i = 0; i < audio.length; i++) audio[i] *= 0.89 / peak;

const spec = renderStftSpectrogramRGBA(audio, cfg, 1600, 850, -78.0);
writePng(path.join(OUT, "mock-canvas.png"), spec.rgba, spec.width, spec.height);
console.log(`wrote mock-canvas.png ${spec.width}x${spec.height} (${(N * cfg.slotDurationS).toFixed(1)} s)`);
