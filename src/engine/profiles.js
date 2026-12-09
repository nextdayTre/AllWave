// Canonical physical channel profiles from docs/FOURIER-SPEC.md §4.2.
// Pure, zero-dependency module shared by the engine, agent builder, CLI, MCP, and Studio UI.

export const CHANNEL_PROFILES = Object.freeze({
  "musical-log": Object.freeze({
    id: "musical-log",
    label: "Musical / Log",
    medium: "Studio / Instrument / DAW",
    freqAxis: "log",
    fMinHz: 16.35,
    fMaxHz: Math.min(22050, 16.35 * Math.pow(2, 10)),
    bandwidthHz: 16000,
    rows: 512,
    cols: 12,
    slotDur: 0.5,
    condMode: "raw",
    breathing: true,
    quadrature: "off",
    preamble: false,
    pilots: false,
  }),
  "mobile-air": Object.freeze({
    id: "mobile-air",
    label: "Mobile Air",
    medium: "Phone Speaker -> Mic (Room)",
    freqAxis: "linear",
    fMinHz: 300,
    fMaxHz: 8000,
    bandwidthHz: 7700,
    rows: 256,
    cols: 40,
    slotDur: 2.0, // 20 cols/s; scales smoothly up to 6.4-12.8s for 128-256 cols
    condMode: "outline",
    breathing: false,
    quadrature: "pulse",
    preamble: true,
    pilots: true,
  }),
  "radio-narrow": Object.freeze({
    id: "radio-narrow",
    label: "Walkie-Talkie",
    medium: "Walkie-Talkie / FRS / EMS FM",
    freqAxis: "linear",
    fMinHz: 350,
    fMaxHz: 2950,
    bandwidthHz: 2600,
    rows: 128,
    cols: 32,
    slotDur: 2.0, // 16 cols/s (128x160 = 10.0s full card)
    condMode: "outline",
    breathing: false,
    quadrature: "pulse",
    preamble: true,
    pilots: true,
  }),
  "physical-archive": Object.freeze({
    id: "physical-archive",
    label: "Vinyl / Archive",
    medium: "Vinyl LP (33 1/3) / Tape / WAV",
    freqAxis: "linear",
    fMinHz: 200,
    fMaxHz: 12000,
    bandwidthHz: 11800,
    rows: 256,
    cols: 32,
    slotDur: 1.0, // 32 cols/s
    condMode: "outline",
    breathing: false,
    quadrature: "off",
    preamble: true,
    pilots: true,
  }),
});

export const PROFILE_IDS = Object.freeze(Object.keys(CHANNEL_PROFILES));
export const FREQ_AXES = Object.freeze(["log", "linear"]);
export const COND_MODES = Object.freeze(["raw", "outline", "stroke", "event", "hybrid"]);
export const QUADRATURE_MODES = Object.freeze(["off", "pulse", "iq"]);

export function getProfile(id) {
  if (typeof id === "string" && Object.prototype.hasOwnProperty.call(CHANNEL_PROFILES, id)) {
    return CHANNEL_PROFILES[id];
  }
  return CHANNEL_PROFILES["musical-log"];
}

export function isValidProfile(id) {
  return typeof id === "string" && Object.prototype.hasOwnProperty.call(CHANNEL_PROFILES, id);
}

export function listProfiles() {
  return PROFILE_IDS.map((id) => CHANNEL_PROFILES[id]);
}

/**
 * Gabor pixel-rate conservation check (FOURIER-SPEC.md §1.3):
 *   R × C_s <= B
 */
export function gaborBudget({ rows, cols, slotDur, fMinHz, fMaxHz, bandwidthHz }) {
  const B = Number.isFinite(bandwidthHz) && bandwidthHz > 0
    ? bandwidthHz
    : Math.max(100, (Number(fMaxHz) || 16742) - (Number(fMinHz) || 16.35));
  const R = Math.max(1, Number(rows) || 512);
  const Cs = Math.max(0, (Number(cols) || 12) / Math.max(1e-6, Number(slotDur) || 0.5));
  const product = R * Cs;
  const maxColsPerSec = B / R;
  return {
    bandwidthHz: B,
    colsPerSec: Cs,
    maxColsPerSec,
    pixelRate: product,
    utilization: product / B,
    withinLimit: product <= B + 1e-6,
  };
}
