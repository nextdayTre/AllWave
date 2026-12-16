// Colormap LUTs for AllWave spectrogram & model-plane display (zero dependencies).
//
// Build rule matches numpy: linspace(0, 1, 256) -> piecewise-linear interp ->
// roundHalfToEven -> clamp [0, 255].
// Display order: gate -> gamma -> LUT.

export const LUT_SIZE = 256;

export const PALETTE_LABELS = {
  allwave_emerald: "AllWave Emerald",
  spectrolite:     "Spectrolite Silver",
  harmor_thermal:  "Harmor Thermal",
  harmor_blue:    "Harmor Blue",
  green_and_white:"RX11 Green & White",
  color:          "Companion Color",
  magma:          "Magma",
  inferno:        "Inferno",
  viridis:        "Viridis",
  gray:           "Grayscale",
};

export const PALETTES = {
  // AllWave's signature obsidian-to-emerald-cyan phosphor ramp with incandescent peak highlight.
  allwave_emerald: [
    [0.0,  [3, 5, 8]],
    [0.14, [6, 26, 20]],
    [0.36, [14, 96, 58]],
    [0.62, [44, 186, 110]],
    [0.84, [132, 240, 174]],
    [0.95, [215, 255, 230]],
    [1.0,  [248, 255, 252]],
  ],
  // Spectrolite-inspired velvet charcoal-to-incandescent silver-white monochrome phosphor.
  spectrolite: [
    [0.0,  [0, 0, 0]],
    [0.14, [10, 12, 14]],
    [0.32, [34, 38, 42]],
    [0.54, [96, 102, 108]],
    [0.74, [186, 192, 198]],
    [0.88, [238, 242, 246]],
    [1.0,  [255, 255, 255]],
  ],
  harmor_thermal: [
    [0.0,  [0, 0, 0]],
    [0.08, [16, 3, 28]],
    [0.22, [58, 10, 84]],
    [0.42, [138, 20, 108]],
    [0.62, [212, 52, 46]],
    [0.8,  [248, 140, 14]],
    [0.93, [255, 222, 96]],
    [1.0,  [255, 255, 235]],
  ],
  harmor_blue: [
    [0.0,  [0, 2, 10]],
    [0.25, [4, 24, 95]],
    [0.55, [14, 78, 205]],
    [0.82, [65, 165, 255]],
    [1.0,  [215, 248, 255]],
  ],
  green_and_white: [
    [0.0,  [0, 0, 0]],
    [0.45, [0, 110, 30]],
    [0.75, [60, 220, 60]],
    [1.0,  [255, 255, 255]],
  ],
  color: [
    [0.0,  [0, 0, 0]],
    [0.12, [40, 0, 70]],
    [0.25, [140, 0, 160]],
    [0.38, [40, 40, 220]],
    [0.5,  [0, 170, 220]],
    [0.62, [0, 200, 90]],
    [0.74, [210, 220, 0]],
    [0.86, [240, 90, 0]],
    [0.95, [240, 40, 40]],
    [1.0,  [255, 255, 255]],
  ],
  magma: [
    [0.0,  [0, 0, 0]],
    [0.04, [0, 0, 4]],
    [0.28, [80, 18, 123]],
    [0.52, [182, 54, 121]],
    [0.76, [251, 136, 97]],
    [1.0,  [252, 253, 191]],
  ],
  inferno: [
    [0.0,  [0, 0, 0]],
    [0.04, [0, 0, 4]],
    [0.28, [87, 16, 110]],
    [0.52, [188, 55, 84]],
    [0.76, [249, 142, 9]],
    [1.0,  [252, 255, 164]],
  ],
  viridis: [
    [0.0,  [0, 0, 0]],
    [0.04, [68, 1, 84]],
    [0.28, [59, 82, 139]],
    [0.52, [33, 145, 140]],
    [0.76, [94, 201, 98]],
    [1.0,  [253, 231, 37]],
  ],
  gray: [
    [0.0, [0, 0, 0]],
    [1.0, [255, 255, 255]],
  ],
};

export const PALETTE_NAMES = Object.keys(PALETTES);

function roundHalfToEven(x) {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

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

/** @returns {Uint8Array} cached 256x3 RGB LUT. */
export function getLut(name = "allwave_emerald") {
  const key = name === "itwave_emerald" ? "allwave_emerald" : name;
  if (!PALETTES[key]) {
    throw new Error(`unknown colormap ${name}; have ${PALETTE_NAMES.join(", ")}`);
  }
  if (!cache.has(key)) cache.set(key, buildLut(PALETTES[key]));
  return cache.get(key);
}

export function lutIndex(norm) {
  const n = Number.isFinite(norm) ? norm : 0;
  return Math.max(0, Math.min(LUT_SIZE - 1, roundHalfToEven(n * (LUT_SIZE - 1))));
}

/** Display pipeline: gate -> gamma -> LUT. */
export function shade(norm, { colormap = "allwave_emerald", gamma = 1, gate = 0 } = {}) {
  let v = Number.isFinite(norm) ? norm : 0;
  v = Math.max(0, Math.min(1, v));
  if (gate > 0 && v < gate) return [0, 0, 0];
  if (gamma > 0 && gamma !== 1) v = Math.pow(v, gamma);
  const lut = getLut(colormap);
  const i = lutIndex(v) * 3;
  return [lut[i], lut[i + 1], lut[i + 2]];
}

/** Shade a normalized [0, 1] buffer into RGBA (w * h * 4). */
export function buildRgba(norm, w, h, opts = {}) {
  const out = new Uint8ClampedArray(w * h * 4);
  const { colormap = "allwave_emerald", gamma = 1, gate = 0 } = opts;
  const lut = getLut(colormap);
  const useGamma = gamma > 0 && gamma !== 1;
  const total = w * h;
  for (let i = 0; i < total; i++) {
    let v = norm[i];
    if (!Number.isFinite(v) || v <= 0) v = 0;
    else if (v > 1) v = 1;
    const o = i * 4;
    if (gate > 0 && v < gate) {
      out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 255;
      continue;
    }
    if (useGamma) v = Math.pow(v, gamma);
    const idx = lutIndex(v) * 3;
    out[o] = lut[idx];
    out[o + 1] = lut[idx + 1];
    out[o + 2] = lut[idx + 2];
    out[o + 3] = 255;
  }
  return out;
}
