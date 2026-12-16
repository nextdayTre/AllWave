// Container writers salvaged from the prototypes' export bay.
//
// REFERENCE ONLY. Nothing in src/ or studio/ imports this file.
//
// ---------------------------------------------------------------------------
// ON THE TWO NAMED HOSTS — read this before judging the module by its constants
// ---------------------------------------------------------------------------
// REAPER (JSFX) and Serum 2 appear in these prototypes because they were the
// fastest available *hosts* to test against while the maths was being worked
// out — a means to an end for auditioning a 2-D partial matrix and a wavetable,
// NOT a mandated technology, required integration, or a roadmap commitment.
// Nothing in AllWave needs either one. What is worth keeping is only the
// container arithmetic:
//
//   * a float32 stereo WAV whose two channels are two 2-D planes, and
//   * a RIFF metadata chunk that declares a wavetable's frame size.
//
// Both are vendor-neutral byte layouts. The host-specific fact — one host's
// `clm ` chunk convention, one host's magic header float — is quarantined in the
// named constants below and flagged where it is used, so a future reader can
// drop the adapter without thinking it is load-bearing.
//
// Sources:
//   workbench/reaper_plane.py   float32 stereo writer + dual-plane header layout
//   workbench/synth.py          `clm ` chunk append + frame-size declaration
//   verify_workbench.py         the byte assertions the Python suite makes

/** Identifies a dual-plane matrix payload. Host convention, not a spec. */
export const DUAL_PLANE_MAGIC = 0.516125;
/** Payload layout version (2.0 = 32-bit IEEE float stereo dual-plane). */
export const DUAL_PLANE_VERSION = 2.0;
/** Wavetable frame size the Python exporter declared. */
export const CLM_FRAME_SIZE = 2048;

const RIFF_HEADER_BYTES = 44;

/**
 * 32-bit IEEE float stereo WAV (wFormatTag = 3).
 * Full float precision, no 16-bit quantisation of plane data.
 *
 * @param {{left:ArrayLike<number>, right:ArrayLike<number>, sampleRate?:number}} spec
 * @returns {Uint8Array}
 */
export function buildFloat32StereoWav({ left, right, sampleRate = 48000 }) {
  const frames = Math.min(left.length, right.length);
  const payloadBytes = frames * 8;
  const total = RIFF_HEADER_BYTES + payloadBytes;
  const buf = new ArrayBuffer(total);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);

  writeAscii(u8, 0, "RIFF");
  dv.setUint32(4, total - 8, true);
  writeAscii(u8, 8, "WAVE");
  writeAscii(u8, 12, "fmt ");
  dv.setUint32(16, 16, true); // fmt chunk size
  dv.setUint16(20, 3, true); // wFormatTag = 3 (IEEE float)
  dv.setUint16(22, 2, true); // channels
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2 * 4, true); // byte rate
  dv.setUint16(32, 8, true); // block align (2 ch × 4 B)
  dv.setUint16(34, 32, true); // bits per sample
  writeAscii(u8, 36, "data");
  dv.setUint32(40, payloadBytes, true);

  let o = RIFF_HEADER_BYTES;
  for (let i = 0; i < frames; i++) {
    dv.setFloat32(o, left[i], true);
    dv.setFloat32(o + 4, right[i], true);
    o += 8;
  }
  return u8;
}

/**
 * Two 2-D planes as the two channels of one float32 stereo WAV.
 *
 * Header (first 8 stereo frames = 16 floats), matching workbench/reaper_plane.py:
 *   frame 0: Ch0 = magic,            Ch1 = version
 *   frame 1: Ch0 = P/1024,           Ch1 = C/1024
 *   frame 2: Ch0 = duration/64,      Ch1 = f0/1024
 *   frame 3..7: reserved zeros
 *   frame 8..: for c in 0..C-1, for p in 0..P-1  (column-major, bottom row = partial 1)
 *
 * @param {{amps:ArrayLike<number>, pitchOct:ArrayLike<number>, P:number, C:number,
 *          duration:number, f0:number, sampleRate?:number}} spec
 * @returns {Uint8Array}
 */
export function buildDualPlaneWav({ amps, pitchOct, P, C, duration, f0, sampleRate = 48000 }) {
  const n = P * C;
  if (amps.length < n || pitchOct.length < n) {
    throw new Error(`need ${n} plane values (P*C), got ${amps.length}/${pitchOct.length}`);
  }
  const left = new Float64Array(8 + n);
  const right = new Float64Array(8 + n);

  left[0] = DUAL_PLANE_MAGIC;
  right[0] = DUAL_PLANE_VERSION;
  left[1] = P / 1024;
  right[1] = C / 1024;
  left[2] = clamp(duration, 0.05, 63) / 64;
  right[2] = clamp(f0, 8, 1000) / 1024;

  let o = 8;
  for (let c = 0; c < C; c++) {
    for (let p = 0; p < P; p++) {
      left[o] = clamp(amps[p * C + c], 0, 1);
      right[o] = pitchOct[p * C + c];
      o++;
    }
  }
  return buildFloat32StereoWav({ left, right, sampleRate });
}

/**
 * Append a RIFF metadata chunk declaring the wavetable frame size, and fix up the
 * container length. The `clm ` tag and the `<!>NNNN` payload are one host's
 * convention; the operation itself is generic.
 *
 * @param {Uint8Array} wavBytes a WAV produced elsewhere
 * @param {number} [frameSize]
 * @returns {Uint8Array} a new buffer (input is not mutated)
 */
export function appendWavetableChunk(wavBytes, frameSize = CLM_FRAME_SIZE) {
  if (ascii(wavBytes, 0, 4) !== "RIFF" || ascii(wavBytes, 8, 4) !== "WAVE") {
    throw new Error("not a RIFF/WAVE buffer");
  }
  const text = `<!>${String(frameSize).padStart(4, "0")} 00000000 wavetable (Harmor Spectral Workbench)`;
  let data = new TextEncoder().encode(text);
  if (data.length % 2 === 1) {
    const padded = new Uint8Array(data.length + 1); // NUL pad to even
    padded.set(data);
    data = padded;
  }

  const chunk = new Uint8Array(8 + data.length);
  chunk.set(new TextEncoder().encode("clm "), 0);
  new DataView(chunk.buffer).setUint32(4, data.length, true);
  chunk.set(data, 8);

  const out = new Uint8Array(wavBytes.length + chunk.length);
  out.set(wavBytes, 0);
  out.set(chunk, wavBytes.length);
  new DataView(out.buffer).setUint32(4, out.length - 8, true); // RIFF size
  return out;
}

/** Reader used by the tests and by anyone inspecting an export. */
export function readWavHeader(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    riff: ascii(bytes, 0, 4),
    riffSize: dv.getUint32(4, true),
    wave: ascii(bytes, 8, 4),
    formatTag: dv.getUint16(20, true),
    channels: dv.getUint16(22, true),
    sampleRate: dv.getUint32(24, true),
    bitsPerSample: dv.getUint16(34, true),
    dataBytes: dv.getUint32(40, true),
    fileBytes: bytes.length,
  };
}

function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

function writeAscii(u8, offset, s) {
  for (let i = 0; i < s.length; i++) u8[offset + i] = s.charCodeAt(i);
}

function ascii(u8, offset, len) {
  let s = "";
  for (let i = 0; i < len; i++) s += String.fromCharCode(u8[offset + i]);
  return s;
}
