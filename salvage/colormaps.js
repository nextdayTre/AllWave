// Colormap LUTs salvaged verbatim from the prototypes.
//
// REFERENCE ONLY. Nothing in src/ or studio/ imports this file.
//
// Sources:
//   workbench/display.py            harmor_thermal, harmor_blue  (docstring: "measured
//                                   from Harmor's right-hand spectrogram panel")
//   harmor/display/colormaps.py     green_and_white, color, gray, viridis, inferno, magma
//                                   (constructions mirror the RX11 reference: black
//                                   floor at 0 so silence reads as background)
//
// "Companion color" in the shopping list is simply `color` — it is colormaps.DEFAULT
// in the Python viewer, and it is what the Companion Spectrogram's dropdown showed.
//
// BUILD RULE (must match numpy or the LUTs drift by a count):
//   grid = linspace(0, 1, 256)            <- 256 samples, step 1/255, endpoints exact
//   lut  = interp(grid, points)           <- piecewise linear, clamped at the ends
//   lut  = clip(round_half_to_even(lut))  <- numpy rounds .5 to even, JS Math.round
//                                            rounds .5 up; that difference is real.

export const LUT_SIZE = 256;

/** Control points exactly as written in the prototypes. */
export const PALETTES = {
  // Harmor's onboard "Visual Feedback" thermal ramp.
  harmor_thermal: [
    [0.0, [0, 0, 0]],
    [0.08, [16, 3, 28]],
    [0.22, [58, 10, 84]],
    [0.42, [138, 20, 108]],
    [0.62, [212, 52, 46]],
    [0.8, [248, 140, 14]],
    [0.93, [255, 222, 96]],
    [1.0, [255, 255, 235]],
  ],
  // Harmor's IMG-tab blue monochrome gain-plane tint.
  harmor_blue: [
    [0.0, [0, 2, 10]],
    [0.25, [4, 24, 95]],
    [0.55, [14, 78, 205]],
    [0.82, [65, 165, 255]],
    [1.0, [215, 248, 255]],
  ],
  // RX11 "Green and white": black -> green -> white.
  green_and_white: [
    [0.0, [0, 0, 0]],
    [0.45, [0, 110, 30]],
    [0.75, [60, 220, 60]],
    [1.0, [255, 255, 255]],
  ],
  // Full multicolor, the Companion viewer's default ("Companion color").
  color: [
    [0.0, [0, 0, 0]],
    [0.12, [40, 0, 70]],
    [0.25, [140, 0, 160]],
    [0.38, [40, 40, 220]],
    [0.5, [0, 170, 220]],
    [0.62, [0, 200, 90]],
    [0.74, [210, 220, 0]],
    [0.86, [240, 90, 0]],
    [0.95, [240, 40, 40]],
    [1.0, [255, 255, 255]],
  ],
  gray: [
    [0.0, [0, 0, 0]],
    [1.0, [255, 255, 255]],
  ],
  // Perceptual maps: matplotlib anchors, hand-rolled, with an artificial black
  // floor at 0 so silence still reads as the canvas background.
  viridis: [
    [0.0, [0, 0, 0]],
    [0.04, [68, 1, 84]],
    [0.28, [59, 82, 139]],
    [0.52, [33, 145, 140]],
    [0.76, [94, 201, 98]],
    [1.0, [253, 231, 37]],
  ],
  inferno: [
    [0.0, [0, 0, 0]],
    [0.04, [0, 0, 4]],
    [0.28, [87, 16, 110]],
    [0.52, [188, 55, 84]],
    [0.76, [249, 142, 9]],
    [1.0, [252, 255, 164]],
  ],
  magma: [
    [0.0, [0, 0, 0]],
    [0.04, [0, 0, 4]],
    [0.28, [80, 18, 123]],
    [0.52, [182, 54, 121]],
    [0.76, [251, 136, 97]],
    [1.0, [252, 253, 191]],
  ],
};

export const PALETTE_NAMES = Object.keys(PALETTES);

/** numpy's round(): ties to even, not away from zero. */
function roundHalfToEven(x) {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/** Piecewise-linear interpolation of a channel at position `t`, clamped at the ends. */
function interpChannel(points, channel, t) {
  if (t <= points[0][0]) return points[0][1][channel];
  const last = points[points.length - 1];
  if (t >= last[0]) return last[1][channel];
  for (let i = 1; i < points.length; i++) {
    const [x1, c1] = points[i];
    if (t <= x1) {
      const [x0, c0] = points[i - 1];
      const f = x1 === x0 ? 0 : (t - x0) / (x1 - x0);
      return c0[channel] + f * (c1[channel] - c0[channel]);
    }
  }
  return last[1][channel];
}

/**
 * Build a 256-entry RGB LUT.
 * @param {Array<[number, number[]]>} points control points, ascending, endpoints 0 and 1
 * @returns {Uint8Array} length 256*3, RGB triples
 */
export function buildLut(points) {
  const lut = new Uint8Array(LUT_SIZE * 3);
  for (let i = 0; i < LUT_SIZE; i++) {
    const t = i / (LUT_SIZE - 1);
    for (let ch = 0; ch < 3; ch++) {
      const v = roundHalfToEven(interpChannel(points, ch, t));
      lut[i * 3 + ch] = Math.max(0, Math.min(255, v));
    }
  }
  return lut;
}

const cache = new Map();

/** @returns {Uint8Array} the cached 256x3 LUT for a palette name. */
export function getLut(name = "color") {
  if (!PALETTES[name]) {
    throw new Error(`unknown colormap ${name}; have ${PALETTE_NAMES.join(", ")}`);
  }
  if (!cache.has(name)) cache.set(name, buildLut(PALETTES[name]));
  return cache.get(name);
}

/** Index a LUT the way the Python does: round(norm * 255), clamped. */
export function lutIndex(norm) {
  const n = Number.isFinite(norm) ? norm : 0;
  return Math.max(0, Math.min(LUT_SIZE - 1, roundHalfToEven(n * (LUT_SIZE - 1))));
}

/**
 * Display pipeline, in the order that matters:
 *   1. gate  — hard visibility floor; below it is black, above it is NOT rescaled
 *   2. gamma — perceptual curve (0.85 matches Harmor's onboard display)
 *   3. LUT   — palette lookup
 *
 * @returns {[number, number, number]} r,g,b
 */
export function shade(norm, { colormap = "harmor_thermal", gamma = 1, gate = 0 } = {}) {
  let v = Number.isFinite(norm) ? norm : 0;
  v = Math.max(0, Math.min(1, v));
  if (gate > 0 && v < gate) return [0, 0, 0];
  if (gamma > 0 && gamma !== 1) v = Math.pow(v, gamma);
  const lut = getLut(colormap);
  const i = lutIndex(v) * 3;
  return [lut[i], lut[i + 1], lut[i + 2]];
}

/**
 * Convenience for a whole frame: norm is row-major [h][w] with row 0 = low frequency
 * (caller flips vertically for canvas display, as the Python does with flipud).
 *
 * @returns {Uint8ClampedArray} RGBA, length w*h*4
 */
export function buildRgba(norm, w, h, opts = {}) {
  const out = new Uint8ClampedArray(w * h * 4);
  const { colormap = "harmor_thermal", gamma = 1, gate = 0 } = opts;
  for (let i = 0; i < w * h; i++) {
    const [r, g, b] = shade(norm[i], { colormap, gamma, gate });
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = 255;
  }
  return out;
}
