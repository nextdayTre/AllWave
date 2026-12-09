// Studio payload — the bytes that ride along in the cover art.
//
// Two layers, by design:
//   L1  the full recipe as JSON inside a PNG tEXt chunk (lossless; survives PNG pipelines)
//   L2  a compact binary header inside an 8x8 macro-block strip drawn on the cover
//       (survives JPEG recompression because every block is uniform)
//
// This module is pure byte math so it can be tested in Node. Rendering lives in cover.js.

export const MAGIC_0 = 0x53; // 'S'
export const MAGIC_1 = 0x54; // 'T'
export const PAYLOAD_VERSION = 1;

export const FLAG_TRIM = 1 << 0;
export const FLAG_BREATHING = 1 << 1;
export const FLAG_LINEAR_AXIS = 1 << 2;
export const FLAG_OUTLINE = 1 << 3;
export const FLAG_QUADRATURE = 1 << 4;
export const FLAG_PILOTS = 1 << 5;

export const L2_BYTES = 64; // 512 macro-blocks at 1 bit each

// ---------------------------------------------------------------------------- checksums
const CRC_TABLE = (() => {
  const t = new Uint16Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n << 8;
    for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
    t[n] = c;
  }
  return t;
})();

export function crc16(bytes, start = 0, end = bytes.length) {
  let c = 0xffff;
  for (let i = start; i < end; i++) c = ((c << 8) & 0xffff) ^ CRC_TABLE[((c >> 8) ^ bytes[i]) & 0xff];
  return c;
}

const u16 = (v) => [v & 0xff, (v >> 8) & 0xff];
const quad = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
const clamp8 = (v) => Math.max(0, Math.min(255, Math.round(v)));

// ---------------------------------------------------------------------------- encode
/**
 * @param {{rows:number, cols:number, slotDurS:number, numSlots:number, gain:number,
 *          knee:number, brightness:number, density:number, seed:number,
 *          breathing:boolean, trim?:Float32Array|null}} p
 * @returns {Uint8Array} L2_BYTES
 */
export function encodeLayer2(p) {
  const trim = p.trim && p.trim.length <= 24 ? Array.from(p.trim) : null;
  const bytes = [];
  bytes.push(MAGIC_0, MAGIC_1, PAYLOAD_VERSION);
  bytes.push(
    (trim ? FLAG_TRIM : 0)
    | (p.breathing ? FLAG_BREATHING : 0)
    | (p.linearAxis ? FLAG_LINEAR_AXIS : 0)
    | (p.outline ? FLAG_OUTLINE : 0)
    | (p.quadrature ? FLAG_QUADRATURE : 0)
    | (p.pilots ? FLAG_PILOTS : 0)
  );
  bytes.push(...u16(Math.max(1, Math.round(p.rows))));
  bytes.push(...u16(Math.max(1, Math.round(p.cols))));
  bytes.push(...u16(Math.max(1, Math.round(p.slotDurS * 1000))));
  bytes.push(...u16(Math.max(0, Math.round(p.numSlots))));
  bytes.push(...u16(Math.round(p.gain * 10000)));
  bytes.push(clamp8(p.knee * 255));
  bytes.push(clamp8(p.brightness * 255));
  bytes.push(clamp8(p.density * 255));
  bytes.push(...quad((p.seed || 0) >>> 0));
  bytes.push(trim ? trim.length : 0);
  if (trim) for (const t of trim) bytes.push(clamp8(t * 255));

  const body = Uint8Array.from(bytes);
  const sum = crc16(body);
  const out = new Uint8Array(L2_BYTES);
  out.set(body.subarray(0, L2_BYTES - 2));
  out[L2_BYTES - 2] = sum & 0xff;
  out[L2_BYTES - 1] = (sum >> 8) & 0xff;

  // Pad the remainder with a deterministic pattern so the strip visibly carries bits.
  let s = (sum | 1) >>> 0;
  for (let i = body.length; i < L2_BYTES - 2; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = (s >>> 16) & 0xff;
  }
  return out;
}

/** @returns {{ok:boolean, reason?:string, fields?:object}} */
export function decodeLayer2(bytes) {
  if (!bytes || bytes.length < L2_BYTES) return { ok: false, reason: "short" };
  if (bytes[0] !== MAGIC_0 || bytes[1] !== MAGIC_1) return { ok: false, reason: "magic" };

  const flags = bytes[3];
  const trimCount = Math.min(24, bytes[21]);
  const trimBytes = flags & FLAG_TRIM ? trimCount : 0;
  const used = 22 + trimBytes; // header + trim; the CRC covers exactly this
  const expected = bytes[L2_BYTES - 2] | (bytes[L2_BYTES - 1] << 8);
  const actual = crc16(bytes, 0, used);
  if (actual !== expected) return { ok: false, reason: "crc" };

  const trim = [];
  if (trimBytes) for (let i = 0; i < trimBytes; i++) trim.push(bytes[22 + i] / 255);

  return {
    ok: true,
    fields: {
      version: bytes[2],
      rows: bytes[4] | (bytes[5] << 8),
      cols: bytes[6] | (bytes[7] << 8),
      slotDurS: (bytes[8] | (bytes[9] << 8)) / 1000,
      numSlots: bytes[10] | (bytes[11] << 8),
      gain: (bytes[12] | (bytes[13] << 8)) / 10000,
      knee: bytes[14] / 255,
      brightness: bytes[15] / 255,
      density: bytes[16] / 255,
      seed: (bytes[17] | (bytes[18] << 8) | (bytes[19] << 16) | (bytes[20] << 24)) >>> 0,
      breathing: !!(flags & FLAG_BREATHING),
      linearAxis: !!(flags & FLAG_LINEAR_AXIS),
      outline: !!(flags & FLAG_OUTLINE),
      quadrature: !!(flags & FLAG_QUADRATURE),
      pilots: !!(flags & FLAG_PILOTS),
      trim,
    },
  };
}

// ---------------------------------------------------------------------------- macro-blocks
/** bytes -> 512 block values (0 or 255), MSB first. */
export function bytesToBlocks(bytes) {
  const blocks = new Uint8Array(bytes.length * 8);
  for (let i = 0; i < bytes.length; i++) {
    for (let b = 0; b < 8; b++) blocks[i * 8 + b] = (bytes[i] >> (7 - b)) & 1 ? 255 : 0;
  }
  return blocks;
}

/** 0/255 block values -> bytes. */
export function blocksToBytes(blocks) {
  const bytes = new Uint8Array(Math.floor(blocks.length / 8));
  for (let i = 0; i < bytes.length; i++) {
    let v = 0;
    for (let b = 0; b < 8; b++) v = (v << 1) | (blocks[i * 8 + b] > 127 ? 1 : 0);
    bytes[i] = v;
  }
  return bytes;
}

// ---------------------------------------------------------------------------- L1
export function encodeLayer1Json(recipe) {
  return JSON.stringify(recipe);
}

export function decodeLayer1Json(text) {
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" ? v : null;
  } catch (_) {
    return null;
  }
}
