// Self-describing Acoustic L2 Preamble (Slot 0) — FOURIER-SPEC.md §5.3.
//
// Encodes the 64-byte (512-bit) Layer-2 header (`ST` + version + flags + params + trim + CRC16)
// into a 32-row x 16-column high-contrast binary spectrogram banner framed by continuous boundary
// pilot rails at fMin and fMax, and decodes it back from audio with CRC16 verification.
//
// Pure, zero-dependency module runnable in both Node and browser.

import { AdditiveCore, applySoftKnee } from "./additive-core.js";
import { buildFreqGrid } from "../../js/dsp.js";
import { L2_BYTES, bytesToBlocks, blocksToBytes, decodeLayer2 } from "../../studio/payload.js";
import { CHANNEL_PROFILES, getProfile } from "./profiles.js";

export const PREAMBLE_ROWS = 32;
export const PREAMBLE_COLS = 16; // 32 * 16 = 512 bits = 64 bytes

/**
 * Compute interior row bounds [rowStart, rowEnd) for data cell `r` (0..31, bottom-up)
 * inside a `P`-row spectrogram plane, leaving guard space around pilot rails at row 0 and row P-1.
 */
export function preambleRowBounds(P) {
  const guard = Math.max(2, Math.round(P * 0.04));
  const lo = guard;
  const hi = Math.max(lo + PREAMBLE_ROWS, P - guard);
  return { lo, hi, span: hi - lo };
}

/**
 * Shared exact center row for data band `r` (0..31, bottom-up) inside a `P`-row plane.
 * Using a single clean carrier partial per band eliminates intra-band beating while keeping
 * maximum frequency separation between adjacent data rows.
 */
export function preambleBandRow(r, P) {
  const { lo, span } = preambleRowBounds(P);
  const r0 = lo + Math.floor((r * span) / PREAMBLE_ROWS);
  const r1 = Math.max(r0 + 1, lo + Math.floor(((r + 1) * span) / PREAMBLE_ROWS));
  return Math.min(P - 2, Math.max(1, Math.floor((r0 + r1) * 0.5)));
}

/**
 * Render a 64-byte L2 payload into a bottom-anchored [P, C] Float32Array plane suitable for Slot 0.
 * Bit layout: bitIdx = r * PREAMBLE_COLS + c (MSB-first per byte, r=0 is bottom data band).
 * When `pilots` is true, continuous pilot rails are drawn at row 0 (fMin) and row P-1 (fMax).
 */
export function buildPreamblePlane(l2Bytes, P, C, { pilots = true, pilotAmp = 0.85, cellAmp = 1.0 } = {}) {
  if (!l2Bytes || l2Bytes.length < L2_BYTES) {
    throw new Error(`preamble requires ${L2_BYTES} bytes`);
  }
  const plane = new Float32Array(P * C);
  const bits = bytesToBlocks(l2Bytes.subarray(0, L2_BYTES)); // 512 values of 0 or 255
  const colStep = C / PREAMBLE_COLS;

  for (let r = 0; r < PREAMBLE_ROWS; r++) {
    const row = preambleBandRow(r, P);
    const off = row * C;
    for (let c = 0; c < PREAMBLE_COLS; c++) {
      if (bits[r * PREAMBLE_COLS + c] <= 127) continue;
      const c0 = Math.floor(c * colStep);
      const c1 = Math.max(c0 + 1, Math.min(C, Math.floor((c + 1) * colStep)));
      for (let cc = c0; cc < c1; cc++) {
        plane[off + cc] = cellAmp;
      }
    }
  }

  if (pilots && P >= 8) {
    for (let c = 0; c < C; c++) {
      plane[c] = pilotAmp;
      plane[(P - 1) * C + c] = pilotAmp;
    }
  }

  return plane;
}

/**
 * Decode a 64-byte L2 payload directly from a [P, C] Slot-0 plane (ideal digital path).
 */
export function decodePreambleFromPlane(plane, P, C) {
  const colStep = C / PREAMBLE_COLS;
  const energies = new Float64Array(PREAMBLE_ROWS * PREAMBLE_COLS);

  for (let r = 0; r < PREAMBLE_ROWS; r++) {
    const row = preambleBandRow(r, P);
    for (let c = 0; c < PREAMBLE_COLS; c++) {
      const c0 = Math.floor(c * colStep);
      const c1 = Math.max(c0 + 1, Math.min(C, Math.floor((c + 1) * colStep)));
      const cc = Math.min(C - 1, Math.floor((c0 + c1) * 0.5));
      energies[r * PREAMBLE_COLS + c] = plane[row * C + cc];
    }
  }

  return decodeCellEnergies(energies);
}

/**
 * Synthesize a standalone Slot-0 acoustic preamble waveform using AdditiveCore.
 */
export function renderPreambleAudio(l2Bytes, {
  sr = 48000, fMinHz = 350, fMaxHz = 2950, freqAxis = "linear",
  rows = 128, cols = 64, durationS = 1.0, pilots = true, gain = 0.08, kneeThreshold = 0.7,
} = {}) {
  const C = Math.max(PREAMBLE_COLS, cols | 0);
  const P = Math.max(PREAMBLE_ROWS + 8, rows | 0);
  const freqs = buildFreqGrid({ partials: P, sr, fMinHz, fMaxHz, freqScale: freqAxis });
  const plane = buildPreamblePlane(l2Bytes, P, C, { pilots });
  const core = new AdditiveCore({ P, C, sr, slotDur: durationS, freqs, gain, fadeMs: 4 });
  core.setPlanes([plane]);
  const out = new Float32Array(core.totalSamples);
  core.render(out, 0, out.length);
  applySoftKnee(out, out.length, kneeThreshold, 1.0);
  return { audio: out, plane, freqs, P, C, durationS };
}

/**
 * Decode a Slot-0 acoustic preamble from mono PCM samples using windowed matched-frequency DFT
 * integration over the 32x16 cell plateaus and boundary pilots.
 */
export function decodeAcousticPreamble(audio, {
  sr = 48000, fMinHz = 350, fMaxHz = 2950, freqAxis = "linear",
  rows = 128, durationS = 1.0, startSample = 0,
} = {}) {
  const P = Math.max(PREAMBLE_ROWS + 8, rows | 0);
  const freqs = buildFreqGrid({ partials: P, sr, fMinHz, fMaxHz, freqScale: freqAxis });
  const totalLen = Math.round(durationS * sr);
  if (!audio || startSample + totalLen > audio.length) {
    return { ok: false, reason: "short-audio", pilotsDetected: false };
  }

  const cellLen = totalLen / PREAMBLE_COLS;
  // AdditiveCore linearly interpolates column c0 -> c0+1; sampling [8% .. 68%] of each cell
  // stays inside the flat plateau of bit c before the right-edge crossfade into bit c+1.
  const winStart = Math.floor(cellLen * 0.08);
  const winLen = Math.max(16, Math.floor(cellLen * 0.60));

  // Tukey(0.35) taper gives a narrow main lobe (< 1.2/T_w) with clean sidelobe rejection
  const win = new Float64Array(winLen);
  const taper = Math.max(1, Math.floor(winLen * 0.175));
  for (let i = 0; i < winLen; i++) {
    if (i < taper) win[i] = 0.5 * (1 - Math.cos((Math.PI * i) / taper));
    else if (i >= winLen - taper) win[i] = 0.5 * (1 - Math.cos((Math.PI * (winLen - 1 - i)) / taper));
    else win[i] = 1.0;
  }

  // Precompute exact carrier frequency for each of the 32 data bands
  const bandFreqs = new Float64Array(PREAMBLE_ROWS);
  for (let r = 0; r < PREAMBLE_ROWS; r++) {
    bandFreqs[r] = freqs[preambleBandRow(r, P)];
  }

  const energies = new Float64Array(PREAMBLE_ROWS * PREAMBLE_COLS);
  let pilotLoSum = 0, pilotHiSum = 0;
  const fPilotLo = freqs[0];
  const fPilotHi = freqs[P - 1];

  for (let c = 0; c < PREAMBLE_COLS; c++) {
    const s0 = startSample + Math.floor(c * cellLen) + winStart;
    pilotLoSum += toneMag(audio, s0, winLen, win, fPilotLo, sr);
    pilotHiSum += toneMag(audio, s0, winLen, win, fPilotHi, sr);
    for (let r = 0; r < PREAMBLE_ROWS; r++) {
      energies[r * PREAMBLE_COLS + c] = toneMag(audio, s0, winLen, win, bandFreqs[r], sr);
    }
  }

  const decoded = decodeCellEnergies(energies);
  const meanEnergy = energies.reduce((a, b) => a + b, 0) / energies.length;
  const pilotLoMean = pilotLoSum / PREAMBLE_COLS;
  const pilotHiMean = pilotHiSum / PREAMBLE_COLS;
  const pilotsDetected = pilotLoMean > meanEnergy * 0.25 && pilotHiMean > meanEnergy * 0.25;

  return {
    ...decoded,
    pilotsDetected,
    pilotRatio: Number((Math.min(pilotLoMean, pilotHiMean) / Math.max(meanEnergy, 1e-12)).toFixed(3)),
  };
}

function toneMag(audio, start, len, win, freqHz, sr) {
  const w = (2 * Math.PI * freqHz) / sr;
  const cw = Math.cos(w);
  const sw = Math.sin(w);
  let u = 1, v = 0;
  let re = 0, im = 0;
  for (let i = 0; i < len; i++) {
    const x = audio[start + i] * win[i];
    re += x * u;
    im += x * v;
    const nu = cw * u - sw * v;
    const nv = sw * u + cw * v;
    u = nu;
    v = nv;
  }
  return Math.hypot(re, im) / len;
}

/**
 * Bimodal Otsu-style threshold over 512 cell energies -> 64 bytes -> decodeLayer2 CRC16 check.
 */
function decodeCellEnergies(energies) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < energies.length; i++) {
    if (energies[i] < lo) lo = energies[i];
    if (energies[i] > hi) hi = energies[i];
  }
  if (hi - lo < 1e-9) return { ok: false, reason: "flat-signal" };

  // 128-bin Otsu threshold between OFF and ON clusters
  const BINS = 128;
  const hist = new Uint32Array(BINS);
  const invSpan = (BINS - 1) / (hi - lo);
  for (let i = 0; i < energies.length; i++) {
    hist[Math.min(BINS - 1, Math.floor((energies[i] - lo) * invSpan))]++;
  }
  const N = energies.length;
  let sumAll = 0;
  for (let b = 0; b < BINS; b++) sumAll += b * hist[b];
  let wB = 0, sumB = 0, bestVar = -1, bestBin = BINS >> 1;
  for (let b = 0; b < BINS - 1; b++) {
    wB += hist[b];
    if (wB === 0) continue;
    const wF = N - wB;
    if (wF === 0) break;
    sumB += b * hist[b];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > bestVar) { bestVar = v; bestBin = b; }
  }

  // Try Otsu threshold first, then minor offset fallback (±10%) for noisy channels
  const baseThr = lo + ((bestBin + 0.5) / (BINS - 1)) * (hi - lo);
  const candidates = [baseThr, lo + 0.5 * (hi - lo), baseThr * 0.9, baseThr * 1.1];
  let lastDec = { ok: false, reason: "crc" };

  for (const thr of candidates) {
    const blocks = new Uint8Array(energies.length);
    for (let i = 0; i < energies.length; i++) blocks[i] = energies[i] >= thr ? 255 : 0;
    const bytes = blocksToBytes(blocks);
    const dec = decodeLayer2(bytes);
    if (dec.ok) return { ...dec, bytes, threshold: thr };
    lastDec = dec;
  }

  return lastDec;
}

/**
 * Auto-detect and decode a Slot-0 acoustic L2 preamble across the 4 canonical channel profiles
 * (mirroring The Ramanujan Chime's `Engine.decodeItWaveL2Preamble`), or using an explicit profile/grid.
 */
export function decodeAcousticPreambleAuto(audio, opts = {}) {
  const sr = Number(opts.sr) || 48000;
  const startSample = Math.max(0, Math.floor(Number(opts.startSample) || 0));
  if (!audio || !audio.length) return { ok: false, reason: "short-audio", pilotsDetected: false };

  // Explicit parameters or explicit profile
  if (opts.fMinHz !== undefined && opts.fMaxHz !== undefined && opts.rows !== undefined) {
    const durationS = Number(opts.durationS) || 1.0;
    const res = decodeAcousticPreamble(audio, {
      sr,
      fMinHz: Number(opts.fMinHz),
      fMaxHz: Number(opts.fMaxHz),
      freqAxis: opts.freqAxis || "linear",
      rows: Number(opts.rows),
      durationS,
      startSample,
    });
    return { ...res, profile: opts.profile || null, durationS };
  }

  const profileOrder = opts.profile && opts.profile !== "auto"
    ? [getProfile(opts.profile)]
    : [
      CHANNEL_PROFILES["radio-narrow"],
      CHANNEL_PROFILES["physical-archive"],
      CHANNEL_PROFILES["mobile-air"],
      CHANNEL_PROFILES["musical-log"],
    ];

  const durationCandidates = opts.durationS !== undefined
    ? [Number(opts.durationS)]
    : [1.0, 2.0, 0.5, 0.25];

  let last = { ok: false, reason: "not-found", pilotsDetected: false };
  for (const prof of profileOrder) {
    const rows = opts.rows !== undefined ? Number(opts.rows) : prof.rows;
    const freqAxis = opts.freqAxis || prof.freqAxis;
    const fMinHz = opts.fMinHz !== undefined ? Number(opts.fMinHz) : prof.fMinHz;
    const fMaxHz = opts.fMaxHz !== undefined ? Number(opts.fMaxHz) : prof.fMaxHz;
    const durs = opts.durationS !== undefined
      ? durationCandidates
      : Array.from(new Set([prof.slotDur, ...durationCandidates]));

    for (const durationS of durs) {
      const totalLen = Math.round(durationS * sr);
      if (startSample + totalLen > audio.length) continue;
      const res = decodeAcousticPreamble(audio, {
        sr, fMinHz, fMaxHz, freqAxis, rows, durationS, startSample,
      });
      if (res.ok) {
        return {
          ...res,
          profile: prof.id,
          freqAxis: res.fields && res.fields.linearAxis ? "linear" : "log",
          fMinHz,
          fMaxHz,
          durationS,
        };
      }
      last = res;
    }
  }
  return last;
}

/**
 * Pure, zero-dependency RIFF WAV mono PCM decoder (16-bit PCM, 24-bit PCM, 32-bit IEEE float).
 * Multi-channel WAVs are downmixed evenly to mono so acoustic preamble decode works on any export.
 */
export function decodeWavMono(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.length < 44) return { ok: false, reason: "short-wav" };
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const tag = (off) => String.fromCharCode(u8[off], u8[off + 1], u8[off + 2], u8[off + 3]);
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") return { ok: false, reason: "not-wav" };

  let audioFormat = 0, channels = 0, sampleRate = 0, bitsPerSample = 0;
  let dataOffset = -1, dataSize = 0;
  let off = 12;
  while (off + 8 <= u8.length) {
    const id = tag(off);
    const size = dv.getUint32(off + 4, true);
    const body = off + 8;
    if (id === "fmt " && body + 16 <= u8.length) {
      audioFormat = dv.getUint16(body, true);
      channels = dv.getUint16(body + 2, true);
      sampleRate = dv.getUint32(body + 4, true);
      bitsPerSample = dv.getUint16(body + 14, true);
    } else if (id === "data") {
      dataOffset = body;
      dataSize = Math.min(size, u8.length - body);
      break;
    }
    off = body + size + (size & 1);
  }
  if (!sampleRate || !channels || dataOffset < 0) return { ok: false, reason: "malformed-wav" };
  const bytesPerSample = Math.floor(bitsPerSample / 8);
  if (!bytesPerSample || ![16, 24, 32].includes(bitsPerSample)) {
    return { ok: false, reason: `unsupported-bit-depth-${bitsPerSample}` };
  }
  const frameSize = bytesPerSample * channels;
  const numFrames = Math.floor(dataSize / frameSize);
  const samples = new Float32Array(numFrames);

  for (let i = 0; i < numFrames; i++) {
    let acc = 0;
    const base = dataOffset + i * frameSize;
    for (let ch = 0; ch < channels; ch++) {
      const p = base + ch * bytesPerSample;
      let v = 0;
      if (audioFormat === 3 && bitsPerSample === 32) {
        v = dv.getFloat32(p, true);
      } else if (bitsPerSample === 16) {
        v = dv.getInt16(p, true) / 32768;
      } else if (bitsPerSample === 24) {
        let raw = u8[p] | (u8[p + 1] << 8) | (u8[p + 2] << 16);
        if (raw & 0x800000) raw |= ~0xffffff;
        v = raw / 8388608;
      } else if (bitsPerSample === 32) {
        v = dv.getInt32(p, true) / 2147483648;
      }
      acc += v;
    }
    samples[i] = acc / channels;
  }
  return { ok: true, sampleRate, channels, bitsPerSample, samples };
}
