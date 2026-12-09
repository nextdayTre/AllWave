// Measurements for the storage questions (v2):
//  1. What does MP3 actually destroy, measured in the spectral domain (what you see)?
//  2. How big is the payload needed to restore the exact source?
//  3. Capacity of a document page as a spectrogram, for text and for photographic pages.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildPlasmaShowreelSequence } from "../js/glyph_grid.js";
import {
  buildFreqGrid, encodeWavMono, renderSlotAudio, rgbaToConditionedPlane,
} from "../js/dsp.js";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "out");
fs.mkdirSync(DIR, { recursive: true });
const ff = (args) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);
const kb = (n) => (n / 1024).toFixed(n / 1024 < 10 ? 2 : 1) + " KB";

// ---- compact radix-2 FFT + magnitude STFT ----
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let ur = 1, ui = 0;
      for (let j = 0; j < len / 2; j++) {
        const a = i + j, b = a + len / 2;
        const tr = re[b] * ur - im[b] * ui, ti = re[b] * ui + im[b] * ur;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nu = ur * wr - ui * wi; ui = ur * wi + ui * wr; ur = nu;
      }
    }
  }
}
function magStft(sig, N = 1024, hop = 512) {
  const frames = Math.floor((sig.length - N) / hop);
  const bins = N / 2;
  const out = new Float32Array(frames * bins);
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < N; i++) { re[i] = sig[f * hop + i] * win[i]; im[i] = 0; }
    fft(re, im);
    for (let b = 0; b < bins; b++) out[f * bins + b] = Math.hypot(re[b], im[b]);
  }
  return { out, frames, bins };
}
function spectralError(ref, dec) {
  const A = magStft(ref), B = magStft(dec);
  const n = Math.min(A.out.length, B.out.length);
  let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, cnt = 0, absDb = 0;
  let peak = 0;
  for (let i = 0; i < Math.min(n, 200000); i++) if (A.out[i] > peak) peak = A.out[i];
  for (let i = 0; i < n; i += 7) {
    const a = A.out[i], b = B.out[i];
    if (a / peak < 1e-4 && b / peak < 1e-4) continue;
    const la = Math.log10(a + 1e-9), lb = Math.log10(b + 1e-9);
    sa += la; sb += lb; saa += la * la; sbb += lb * lb; sab += la * lb;
    absDb += Math.abs(20 * (la - lb)); cnt++;
  }
  const corr = (cnt * sab - sa * sb) / Math.sqrt((cnt * saa - sa * sa) * (cnt * sbb - sb * sb));
  return { corr, meanAbsDb: absDb / cnt };
}

// ---------- 1. Plasma showreel ----------
const seq = buildPlasmaShowreelSequence({ bpm: 120, beatsPerFrame: 0.25, totalFrames: 24, width: 320, height: 180 });
const cfg = {
  partials: 512, sr: 48000, fMinHz: 16.35, fMaxHz: 16742, freqScale: "log",
  slotDurationS: 0.125, pps: 60, condMode: "raw", colEqAlpha: 0, featherMs: 2.0,
  phaseMode: "schroeder", slotGapMs: 4.0, bitDepth: 24, fftSize: 1024,
};
const P = 512, C = Math.round(cfg.slotDurationS * cfg.pps);
const freqs = buildFreqGrid(cfg);
const planes = seq.frames.map((f) => rgbaToConditionedPlane(f.grid.rgba, f.grid.width, f.grid.height, cfg, f.polarity, "raw", true).plane);

const tSynth = performance.now();
const segs = planes.map((pl) => renderSlotAudio(pl, P, C, freqs, cfg));
const synthMs = performance.now() - tSynth;
const audio = new Float64Array(segs.reduce((a, s) => a + s.length, 0));
let pos = 0; for (const s of segs) { audio.set(s, pos); pos += s.length; }
const peak = audio.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
for (let i = 0; i < audio.length; i++) audio[i] *= 0.89 / peak;

const DUR = audio.length / cfg.sr;
const wavPath = path.join(DIR, "plasma24.wav");
fs.writeFileSync(wavPath, encodeWavMono(audio, cfg.sr, 24));
console.log(`\n=== 1. Source: 24-frame plasma showreel ===`);
console.log(`audio            ${DUR.toFixed(2)} s, 24-bit PCM ${kb(audio.length * 3)} / 16-bit ${kb(audio.length * 2)}`);
console.log(`synth cost       ${synthMs.toFixed(0)} ms  ->  ${(DUR * 1000 / synthMs).toFixed(1)}x real-time for 512 partials in plain JS (no WASM)`);

// ---------- 2. MP3 round trip, spectral domain ----------
const decode = (file) => {
  const raw = path.join(DIR, "dec.f32");
  ff(["-i", file, "-f", "f32le", "-acodec", "pcm_f32le", "-ac", "1", "-ar", "48000", raw]);
  const b = fs.readFileSync(raw);
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
};
console.log(`\n=== 2. MP3 round trip: what survives into the spectrogram ===`);
const rows = [];
for (const br of [64, 96, 128, 192, 320]) {
  const mp3 = path.join(DIR, `p${br}.mp3`);
  ff(["-i", wavPath, "-codec:a", "libmp3lame", "-b:a", `${br}k`, mp3]);
  const dec = decode(mp3);
  const { corr, meanAbsDb } = spectralError(audio, dec);
  rows.push({ br, size: fs.statSync(mp3).size, corr, meanAbsDb });
  console.log(`  ${String(br).padStart(3)} kbps  ${kb(rows.at(-1).size).padStart(8)}  spectral corr ${corr.toFixed(4)}  mean |ΔdB| ${meanAbsDb.toFixed(1)} dB`);
}

// ---------- 3. Restoration payload ----------
console.log(`\n=== 3. Payload needed to restore the source exactly ===`);
const raster = Buffer.alloc(planes.length * P * C);
planes.forEach((pl, k) => { for (let i = 0; i < pl.length; i++) raster[k * P * C + i] = Math.round(Math.min(1, Math.max(0, pl[i])) * 255); });
const z = zlib.deflateSync(raster, { level: 9 });
console.log(`  plane raster, 8-bit      raw ${kb(raster.length).padStart(9)}   zlib ${kb(z.length).padStart(8)}`);
console.log(`  sample-domain residual   16-bit ${kb(audio.length * 2).padStart(9)}  (the "delta" approach)`);
console.log(`  -> storing the cause (raster) is ${(audio.length * 2 / raster.length).toFixed(1)}x smaller than storing the residual`);
console.log(`  -> 96k MP3 + raster = ${kb(rows[1].size + z.length)} total for a 3 s shareable cartridge`);

// ---------- 4. Page capacity ----------
console.log(`\n=== 4. Document page as a spectrogram ===`);
console.log(`    bound: rows x columns/s <= ~16000 Hz (time-frequency uncertainty, 16 kHz usable band)\n`);
const W = 1600, H = 900;
function slideRGBA() {
  const px = new Uint8ClampedArray(W * H * 4).fill(255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4;
    const inText = y > 60 && y < H - 80 && (y - 60) % 26 < 14;
    const inMargin = x > 90 && x < W - 90;
    if (inText && inMargin && ((Math.floor((y - 60) / 26) * 7 + (x % 97)) % 3 !== 0)) { px[o] = 20; px[o + 1] = 20; px[o + 2] = 24; }
  }
  return px;
}
function photoRGBA() {
  const px = new Uint8ClampedArray(W * H * 4);
  let s = 12345;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const n = (s >>> 24) & 0xff;
    const o = (y * W + x) * 4;
    px[o] = Math.min(255, 90 + 120 * Math.sin(x * 0.011) + n * 0.25);
    px[o + 1] = Math.min(255, 70 + 100 * Math.sin(y * 0.009 + 1) + n * 0.25);
    px[o + 2] = Math.min(255, 110 + 90 * Math.cos((x + y) * 0.006) + n * 0.25);
    px[o + 3] = 255;
  }
  return px;
}
for (const [label, rgba] of [["text slide", slideRGBA()], ["photo page", photoRGBA()]]) {
  console.log(`  -- ${label} --`);
  for (const [rowsN, cols] of [[256, 600], [256, 1000], [512, 1000]]) {
    const colsPerSec = 16000 / rowsN;
    const secs = cols / colsPerSec;
    const dcfg = { ...cfg, partials: rowsN, slotDurationS: secs, pps: colsPerSec };
    const { plane } = rgbaToConditionedPlane(rgba, W, H, dcfg, "pos", "raw", true);
    const bytes = Buffer.alloc(plane.length);
    for (let i = 0; i < plane.length; i++) bytes[i] = Math.round(plane[i] * 255);
    const zz = zlib.deflateSync(bytes, { level: 9 });
    console.log(`     ${rowsN}r x ${String(cols).padStart(4)}c  ${secs.toFixed(1).padStart(5)} s/page  raster ${kb(zz.length).padStart(8)}  24-bit WAV ${kb(secs * 144000).padStart(8)}  96k MP3 ${kb(secs * 12000).padStart(8)}`);
  }
}
