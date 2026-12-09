// Deep links: the whole project state lives in the URL fragment, so a link reproduces a view.
//
//   https://host/studio/#stpg=<base64url JSON>
//
// Portable on purpose: no Node built-ins, works in the browser and in the CLI.

import { PROFILE_IDS, FREQ_AXES, COND_MODES, QUADRATURE_MODES, getProfile, isValidProfile } from "../engine/profiles.js";

export const DEEPLINK_KEY = "stpg";
export const DEEPLINK_VERSION = 1;

export const SOURCES = Object.freeze(["demo", "files", "tuning-fork", "vector"]);

export const DEFAULT_STATE = Object.freeze({
  v: DEEPLINK_VERSION,
  source: "demo",
  frames: 12,
  rows: 512,
  cols: 12,
  slotDur: 0.5,
  breathing: true,
  profile: "musical-log",
  freqAxis: "log",
  condMode: "raw",
  quadrature: "off",
  preamble: false,
  pilots: false,
  speed: 1,
});

const LIMITS = {
  frames: [1, 256],
  rows: [64, 2048],
  cols: [8, 512], // the conditioner clamps C to >= 8
  slotDur: [0.0625, 8],
  speed: [0.125, 8],
};

function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }
function num(v, fallback) { const n = Number(v); return Number.isFinite(n) ? n : fallback; }

/** Normalise arbitrary input into a valid state. Returns {state, warnings}. */
export function normalizeState(input = {}) {
  const warnings = [];
  const s = { ...DEFAULT_STATE };

  // Resolve channel profile first so its defaults apply to any fields the caller omitted
  if (input.profile !== undefined) {
    if (isValidProfile(input.profile)) {
      const prof = getProfile(input.profile);
      s.profile = prof.id;
      s.freqAxis = prof.freqAxis;
      s.condMode = prof.condMode;
      s.breathing = prof.breathing;
      s.quadrature = prof.quadrature;
      s.preamble = prof.preamble;
      s.pilots = prof.pilots;
      s.rows = prof.rows;
      s.cols = prof.cols;
      s.slotDur = prof.slotDur;
    } else {
      warnings.push(`unknown profile "${input.profile}", defaulted to musical-log`);
    }
  }

  if (input.source === undefined) {
    // default, not a warning
  } else if (typeof input.source === "string" && SOURCES.includes(input.source)) {
    s.source = input.source;
  } else if (typeof input.source === "string") {
    s.source = "demo";
  } else {
    warnings.push("source defaulted to demo");
  }

  s.frames = Math.round(clamp(num(input.frames, s.frames), ...LIMITS.frames));
  s.rows = Math.round(clamp(num(input.rows, s.rows), ...LIMITS.rows));
  s.cols = Math.round(clamp(num(input.cols, s.cols), ...LIMITS.cols));
  s.slotDur = Math.round(clamp(num(input.slotDur, s.slotDur), ...LIMITS.slotDur) * 10000) / 10000;
  s.speed = Math.round(clamp(num(input.speed, s.speed), ...LIMITS.speed) * 1000) / 1000;
  if (input.breathing !== undefined) s.breathing = !!input.breathing;

  if (input.freqAxis !== undefined) {
    if (FREQ_AXES.includes(input.freqAxis)) s.freqAxis = input.freqAxis;
    else warnings.push(`freqAxis defaulted to ${s.freqAxis}`);
  }
  if (input.condMode !== undefined) {
    if (COND_MODES.includes(input.condMode)) s.condMode = input.condMode;
    else warnings.push(`condMode defaulted to ${s.condMode}`);
  }
  if (input.quadrature !== undefined) {
    if (QUADRATURE_MODES.includes(input.quadrature)) s.quadrature = input.quadrature;
    else warnings.push(`quadrature defaulted to ${s.quadrature}`);
  }
  if (input.preamble !== undefined) s.preamble = !!input.preamble;
  if (input.pilots !== undefined) s.pilots = !!input.pilots;

  if (input.frames !== undefined && num(input.frames, NaN) !== s.frames) warnings.push(`frames clamped to ${s.frames}`);
  if (input.rows !== undefined && num(input.rows, NaN) !== s.rows) warnings.push(`rows clamped to ${s.rows}`);
  if (input.cols !== undefined && num(input.cols, NaN) !== s.cols) warnings.push(`cols clamped to ${s.cols}`);
  if (input.slotDur !== undefined && num(input.slotDur, NaN) !== s.slotDur) warnings.push(`slotDur clamped to ${s.slotDur}`);
  if (input.speed !== undefined && num(input.speed, NaN) !== s.speed) warnings.push(`speed clamped to ${s.speed}`);
  return { state: s, warnings };
}

// ---------------------------------------------------------------- base64url (portable)
function utf8ToB64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const b64 = typeof btoa === "function" ? btoa(bin) : Buffer.from(bin, "binary").toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64UrlToUtf8(s) {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = typeof atob === "function" ? atob(b64) : Buffer.from(b64, "base64").toString("binary");
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/** Canonical fragment payload (no leading '#').
 *  New Fourier-Spec fields are omitted when equal to legacy defaults so existing v1 links stay byte-identical. */
export function encodeFragment(state) {
  const { state: s } = normalizeState(state);
  // Fixed key order: the same state always serialises identically.
  const ordered = {
    v: DEEPLINK_VERSION, source: s.source, frames: s.frames,
    rows: s.rows, cols: s.cols, slotDur: s.slotDur, breathing: s.breathing,
  };
  if (s.profile !== DEFAULT_STATE.profile) ordered.profile = s.profile;
  if (s.freqAxis !== DEFAULT_STATE.freqAxis) ordered.freqAxis = s.freqAxis;
  if (s.condMode !== DEFAULT_STATE.condMode) ordered.condMode = s.condMode;
  if (s.quadrature !== DEFAULT_STATE.quadrature) ordered.quadrature = s.quadrature;
  if (s.preamble !== DEFAULT_STATE.preamble) ordered.preamble = s.preamble;
  if (s.pilots !== DEFAULT_STATE.pilots) ordered.pilots = s.pilots;
  if (s.speed !== DEFAULT_STATE.speed) ordered.speed = s.speed;
  return `${DEEPLINK_KEY}=${utf8ToB64Url(JSON.stringify(ordered))}`;
}

/** Full link. `base` may be a full URL or empty for a fragment-only result. */
export function buildDeeplink(state, base = "") {
  const fragment = `#${encodeFragment(state)}`;
  if (!base) return fragment;
  const clean = String(base).split("#")[0];
  return clean + fragment;
}

/** Parse a URL or a bare fragment. Returns {ok, state, warnings} or {ok:false, reason}. */
export function parseDeeplink(url) {
  const raw = String(url || "");
  const idx = raw.indexOf(`${DEEPLINK_KEY}=`);
  if (idx < 0) return { ok: false, reason: "no-deeplink" };
  let value = raw.slice(idx + DEEPLINK_KEY.length + 1);
  const amp = value.indexOf("&");
  if (amp >= 0) value = value.slice(0, amp);
  let parsed;
  try {
    parsed = JSON.parse(b64UrlToUtf8(value));
  } catch (_) {
    return { ok: false, reason: "bad-payload" };
  }
  if (!parsed || typeof parsed !== "object") return { ok: false, reason: "bad-payload" };
  if (parsed.v !== DEEPLINK_VERSION) return { ok: false, reason: "unsupported-version" };
  const { state, warnings } = normalizeState(parsed);
  if (parsed.source === "files") warnings.push("file sources are not link-representable; using demo frames");
  return { ok: true, state, warnings };
}
