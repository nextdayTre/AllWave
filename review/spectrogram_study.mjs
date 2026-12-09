// Compares "what the audio encodes" (the conditioned [P,C] plane strips) against
// "what the spectrogram shows", for three slot durations. Writes PNGs to review/shots/.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { buildPlasmaShowreelSequence } from "../js/glyph_grid.js";
import {
  buildFreqGrid, renderPlaneGreenRGBA, renderSlotAudio, renderStftSpectrogramRGBA,
} from "../js/dsp.js";

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "shots");
fs.mkdirSync(OUT, { recursive: true });

// ---- minimal PNG writer (8-bit RGB) ----
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function writePng(file, rgba, w, h) {
  const stride = w * 3;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4, d = y * (stride + 1) + 1 + x * 3;
      raw[d] = rgba[s]; raw[d + 1] = rgba[s + 1]; raw[d + 2] = rgba[s + 2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  fs.writeFileSync(file, Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0)),
  ]));
}

const resizeNearest = (src, sw, sh, dw, dh) => {
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(sh - 1, Math.floor((y / dh) * sh));
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(sw - 1, Math.floor((x / dw) * sw));
      const s = (sy * sw + sx) * 4, d = (y * dw + x) * 4;
      out[d] = src[s]; out[d + 1] = src[s + 1]; out[d + 2] = src[s + 2]; out[d + 3] = 255;
    }
  }
  return out;
};
const blit = (dst, dw, dx, dy, src, sw, sh) => {
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const s = (y * sw + x) * 4, d = ((dy + y) * dw + (dx + x)) * 4;
    dst[d] = src[s]; dst[d + 1] = src[s + 1]; dst[d + 2] = src[s + 2]; dst[d + 3] = 255;
  }
};

const N = 12;
const seq = buildPlasmaShowreelSequence({ bpm: 120, beatsPerFrame: 0.25, totalFrames: N, width: 320, height: 180 });
const frames = seq.frames;
console.log(`plasma frames: ${frames.length}, ${frames[0].grid.width}x${frames[0].grid.height}`);

// Exactly the config app.js derives: 512 oscs, 16.35 Hz base, 10 octaves, log, pps = stream fps (60).
function cfgFor(slotS, fftSize) {
  return {
    partials: 512, sr: 48000, fMinHz: 16.35, fMaxHz: 16742, freqScale: "log",
    slotDurationS: slotS, pps: 60, condMode: "raw", colEqAlpha: 0, featherMs: 2.0,
    phaseMode: "schroeder", slotGapMs: slotS < 0.25 ? 4.0 : 12.0, bitDepth: 24, fftSize,
  };
}

const VARIANTS = [
  { label: "0.125s (current 8 fps)", slot: 0.125, fft: 1024 },
  { label: "0.5s", slot: 0.5, fft: 2048 },
  { label: "1.0s", slot: 1.0, fft: 4096 },
];

const W = 1460;
for (const v of VARIANTS) {
  const cfg = cfgFor(v.slot, v.fft);
  const C = Math.max(8, Math.round(v.slot * cfg.pps));
  const freqs = buildFreqGrid(cfg);
  const t0 = performance.now();

  const planes = [];
  // (plane conditioning needs dsp's function; import it here to keep the top list short)
  const { rgbaToConditionedPlane } = await import("../js/dsp.js");
  for (let i = 0; i < frames.length; i++) {
    planes.push(rgbaToConditionedPlane(frames[i].grid.rgba, frames[i].grid.width, frames[i].grid.height, cfg, frames[i].polarity, "raw", true).plane);
  }

  // Row 1: the [P,C] plane strips the audio is built from (green, exactly like the app's clip cards)
  const P = 512;
  const stripW = C * frames.length;
  const strip = new Uint8ClampedArray(stripW * P * 4);
  for (let i = 0; i < frames.length; i++) {
    const g = renderPlaneGreenRGBA(planes[i], P, C);
    blit(strip, stripW, i * C, 0, g, C, P);
  }
  const stripUp = resizeNearest(strip, stripW, P, W, 380);

  // Row 2: the actual audio's spectrogram
  const audio = new Float64Array(frames.length * Math.round(v.slot * cfg.sr));
  let pos = 0;
  for (let i = 0; i < frames.length; i++) {
    const seg = renderSlotAudio(planes[i], P, C, freqs, cfg);
    audio.set(seg, pos); pos += seg.length;
  }
  const spec = renderStftSpectrogramRGBA(audio, cfg, stripW, 380, -78.0);
  const specUp = resizeNearest(spec.rgba, spec.width, spec.height, W, 380);

  // Compose: strips on top, spectrogram below, 8px divider
  const H = 380 + 8 + 380;
  const comp = new Uint8ClampedArray(W * H * 4);
  for (let i = 3; i < comp.length; i += 4) comp[i] = 255;
  blit(comp, W, 0, 0, stripUp, W, 380);
  for (let y = 380; y < 388; y++) for (let x = 0; x < W; x++) {
    const d = (y * W + x) * 4; comp[d] = 90; comp[d + 1] = 90; comp[d + 2] = 90;
  }
  blit(comp, W, 0, 388, specUp, W, 380);

  const file = path.join(OUT, `spec-study-${String(v.slot).replace(".", "_")}s.png`);
  writePng(file, comp, W, H);
  console.log(`${v.label.padEnd(24)} C=${String(C).padStart(3)} cols/frame · ${(performance.now() - t0).toFixed(0)} ms · ${path.basename(file)}`);
}
