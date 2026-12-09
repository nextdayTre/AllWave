// Tool registry — the single contract every transport speaks (CLI, MCP, browser bridge).
//
// Rules:
//   • pure: no DOM, no UI state, no globals; file access is injected through `ctx`
//   • deterministic: same args -> byte-identical envelope; no timestamps or randomness
//   • never throws across a transport: failures become {ok:false, error:{code,...}}

import { buildFromFrames, demoFrames, tuningForkFrames, round, SAMPLE_RATE, MIN_COLS } from "./build.mjs";
import { buildDeeplink, parseDeeplink, normalizeState, DEFAULT_STATE, DEEPLINK_KEY, DEEPLINK_VERSION, SOURCES } from "./deeplink.mjs";
import { encodeLayer2, decodeLayer2, L2_BYTES } from "../../studio/payload.js";
import { renderOffline } from "../engine/offline.js";
import { encodeWavMono } from "../../js/dsp.js";
import { CREST_MAX } from "../engine/level.js";
import { PROFILE_IDS, FREQ_AXES, COND_MODES, QUADRATURE_MODES, getProfile, gaborBudget } from "../engine/profiles.js";
import { decodeAcousticPreambleAuto, decodeWavMono } from "../engine/preamble.js";
import { parseTriadInput, octaveTileHex, CHIME_PRESET_15 } from "./triad.mjs";

export const SCHEMA_VERSION = 1;
export const TOOLSET = { id: "stpg-studio", version: "0.2.0" };

export const ERROR_CODES = Object.freeze([
  "E_UNKNOWN_TOOL", "E_BAD_ARGS", "E_EMPTY_INPUT", "E_BAD_ENUM",
  "E_TOO_LARGE", "E_UNSUPPORTED", "E_INTERNAL",
]);

export class ToolError extends Error {
  constructor(code, message, hint) {
    super(message);
    this.code = ERROR_CODES.includes(code) ? code : "E_INTERNAL";
    this.hint = hint;
  }
}

// ---------------------------------------------------------------- envelope
export function okEnvelope(tool, data, { deeplink = null, warnings = [] } = {}) {
  return { ok: true, schemaVersion: SCHEMA_VERSION, tool, data, deeplink, warnings };
}

export function errEnvelope(tool, code, message, hint) {
  const error = { code, message };
  if (hint) error.hint = hint;
  return { ok: false, schemaVersion: SCHEMA_VERSION, tool, error, deeplink: null, warnings: [] };
}

// ---------------------------------------------------------------- arg helpers
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const asInt = (v, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? n : d; };
const asNum = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

function requireObject(args) {
  if (args === undefined || args === null) return {};
  if (!isObj(args)) throw new ToolError("E_BAD_ARGS", "args must be an object");
  return args;
}

// ---------------------------------------------------------------- shared builders
function checkEnums(args) {
  if (args.source !== undefined && !SOURCES.includes(String(args.source))) {
    throw new ToolError("E_BAD_ENUM", `unsupported source "${args.source}"`, `use ${SOURCES.join(", ")}`);
  }
  if (args.profile !== undefined && !PROFILE_IDS.includes(String(args.profile))) {
    throw new ToolError("E_BAD_ENUM", `unsupported profile "${args.profile}"`, `use ${PROFILE_IDS.join(", ")}`);
  }
  if (args.freqAxis !== undefined && !FREQ_AXES.includes(String(args.freqAxis))) {
    throw new ToolError("E_BAD_ENUM", `unsupported freqAxis "${args.freqAxis}"`, `use ${FREQ_AXES.join(", ")}`);
  }
  if (args.condMode !== undefined && !COND_MODES.includes(String(args.condMode))) {
    throw new ToolError("E_BAD_ENUM", `unsupported condMode "${args.condMode}"`, `use ${COND_MODES.join(", ")}`);
  }
  if (args.quadrature !== undefined && !QUADRATURE_MODES.includes(String(args.quadrature))) {
    throw new ToolError("E_BAD_ENUM", `unsupported quadrature "${args.quadrature}"`, `use ${QUADRATURE_MODES.join(", ")}`);
  }
}

function stateFromArgs(args) {
  checkEnums(args);
  const { state, warnings } = normalizeState({
    source: args.source,
    frames: args.frames,
    rows: args.rows,
    cols: args.cols,
    slotDur: args.slotDur,
    breathing: args.breathing,
    profile: args.profile,
    freqAxis: args.freqAxis,
    condMode: args.condMode,
    quadrature: args.quadrature,
    preamble: args.preamble,
    pilots: args.pilots,
    speed: args.speed,
  });
  return { state, warnings };
}

function parseVectorArg(args) {
  const raw = args.vector !== undefined ? args.vector : args.hex;
  const parsed = parseTriadInput(raw);
  if (!parsed.ok) {
    throw new ToolError("E_BAD_ARGS", `invalid vector input: ${parsed.reason}`, "pass chime-triad/1 JSON, stpg-vec/1 JSON, .bitwave.json, or hex registers");
  }
  if (parsed.frames.length > 256) throw new ToolError("E_TOO_LARGE", "at most 256 vector frames");
  return parsed;
}

function framesFor(state, args, ctx, parsedVector = null) {
  if (state.source === "files") {
    const files = Array.isArray(args.files) ? args.files : [];
    if (!files.length) throw new ToolError("E_EMPTY_INPUT", "source=files requires a non-empty files[] array", "pass --files a.png,b.png");
    if (files.length > 256) throw new ToolError("E_TOO_LARGE", "at most 256 frames");
    if (typeof ctx.loadFrames !== "function") {
      throw new ToolError("E_UNSUPPORTED", "this transport cannot read files", "use the CLI, or pass source=demo");
    }
    return ctx.loadFrames(files);
  }
  if (state.source === "tuning-fork") {
    return tuningForkFrames();
  }
  if (state.source === "vector") {
    return (parsedVector || parseVectorArg(args)).frames;
  }
  if (state.frames > 256) throw new ToolError("E_TOO_LARGE", "at most 256 frames");
  return demoFrames({ totalFrames: state.frames });
}

function checkLimits(args) {
  const bad = (v, lo, hi) => Number.isFinite(Number(v)) && (Number(v) < lo || Number(v) > hi);
  if (bad(args.frames, 1, 256)) throw new ToolError("E_TOO_LARGE", "frames must be 1..256");
  if (Array.isArray(args.files) && args.files.length > 256) throw new ToolError("E_TOO_LARGE", "at most 256 files");
  if (bad(args.rows, 64, 2048)) throw new ToolError("E_TOO_LARGE", "rows must be 64..2048");
  if (bad(args.cols, MIN_COLS, 512)) throw new ToolError("E_TOO_LARGE", "cols must be 8..512");
  if (bad(args.speed, 0.125, 8)) throw new ToolError("E_TOO_LARGE", "speed must be 0.125..8");
  if (bad(args.sampleRate, 8000, 96000)) throw new ToolError("E_TOO_LARGE", "sampleRate must be 8000..96000");
  if (bad(args.octaveK, 0, 5)) throw new ToolError("E_TOO_LARGE", "octaveK must be 0..5");
  if (bad(args.widthBits, 8, 256)) throw new ToolError("E_TOO_LARGE", "widthBits must be 8..256");
}

function buildFor(args, ctx) {
  checkLimits(args);
  let parsedVector = null;
  let mergedArgs = args;

  if (args.source === "vector") {
    parsedVector = parseVectorArg(args);
    // Inherit Triad packet defaults for any fields the caller did not explicitly override
    mergedArgs = { ...args };
    if (mergedArgs.profile === undefined && parsedVector.profile && PROFILE_IDS.includes(parsedVector.profile)) {
      mergedArgs.profile = parsedVector.profile;
    }
    if (mergedArgs.freqAxis === undefined && parsedVector.freqAxis) {
      mergedArgs.freqAxis = parsedVector.freqAxis;
    }
    if (mergedArgs.quadrature === undefined && parsedVector.quadrature) {
      mergedArgs.quadrature = parsedVector.quadrature;
    }
    if (mergedArgs.slotDur === undefined && parsedVector.slotDur) {
      mergedArgs.slotDur = parsedVector.slotDur;
    }
    if (mergedArgs.rows === undefined && parsedVector.rows && parsedVector.rows >= 64 && parsedVector.rows <= 2048) {
      mergedArgs.rows = parsedVector.rows;
    }
    if (mergedArgs.breathing === undefined) {
      mergedArgs.breathing = false;
    }
  }

  const { state, warnings } = stateFromArgs(mergedArgs);
  const frames = framesFor(state, mergedArgs, ctx, parsedVector);
  if (state.source === "demo" && frames.length !== state.frames) {
    warnings.push(`source produced ${frames.length} frames, not ${state.frames}`);
  }

  const buildOpts = { ...state };
  if (args.sampleRate !== undefined) buildOpts.sampleRate = asInt(args.sampleRate, SAMPLE_RATE);
  if (parsedVector && parsedVector.channel) {
    if (Number.isFinite(Number(parsedVector.channel.fMin))) buildOpts.fMinHz = Number(parsedVector.channel.fMin);
    if (Number.isFinite(Number(parsedVector.channel.fMax))) buildOpts.fMaxHz = Number(parsedVector.channel.fMax);
  }

  const built = buildFromFrames(frames, buildOpts);
  return { state, warnings, built, parsedVector, frameNames: frames.map((f) => f.name || f.label || "slot") };
}

function summarizeTriad(parsed) {
  if (!parsed) return null;
  const pFamily = parsed.automation && parsed.automation.pFamily
    ? {
      framesCount: parsed.automation.pFamily.length,
      quadrants: parsed.automation.pFamily.map((p) => p && p.quadrant).filter(Boolean),
      first: parsed.automation.pFamily[0] || null,
    }
    : (parsed.pFamily || null);
  return {
    format: parsed.format,
    kind: parsed.kind || null,
    domain: parsed.domain || "waveform",
    widthBits: parsed.widthBits || null,
    nibbles: parsed.nibbles || null,
    lanes: parsed.lanes || [],
    collapse: parsed.collapse || null,
    cavity: parsed.cavity || null,
    dyadic: parsed.dyadic || null,
    pFamily,
  };
}

function chimeDestinationFor(baseOverride) {
  const raw = typeof baseOverride === "string" && baseOverride.trim()
    ? baseOverride.trim().split("?")[0].split("#")[0]
    : CHIME_PRESET_15.defaultBase;
  const base = raw.endsWith("/") ? raw : raw + "/";
  return {
    preset: CHIME_PRESET_15.preset,
    name: CHIME_PRESET_15.name,
    url: `${base}?preset=${CHIME_PRESET_15.preset}`,
    staticUrl: `${base}?preset=${CHIME_PRESET_15.preset}&static=1`,
    profile: CHIME_PRESET_15.profile,
    sampleRate: CHIME_PRESET_15.sampleRate,
    condMode: CHIME_PRESET_15.condMode,
    preamble: CHIME_PRESET_15.preamble,
  };
}

function deeplinkFor(state) {
  const linkSource = state.source === "tuning-fork" ? "tuning-fork" : "demo";
  return buildDeeplink({ ...state, source: linkSource });
}

// ---------------------------------------------------------------- tools
const TOOLS = [
  {
    name: "manifest",
    title: "Tool manifest",
    description: "Return the tool catalogue, schema version and deeplink grammar.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    outputKeys: ["tools"],
    run: () => okEnvelope("manifest", getManifest()),
  },
  {
    name: "build_timeline",
    title: "Build a timeline",
    description: "Turn demo frames, image files, tuning-fork calibration cards, or Triad vectors (chime-triad/1, stpg-vec/1, .bitwave.json, hex) into planes, level-model trim and a validated timeline.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", enum: [...SOURCES] },
        files: { type: "array", items: { type: "string" } },
        vector: { description: "chime-triad/1 JSON, stpg-vec/1 JSON, .bitwave.json, or bare hex registers (when source=vector)" },
        hex: { type: "string", description: "Hex register shortcut when source=vector" },
        frames: { type: "integer", minimum: 1, maximum: 256 },
        rows: { type: "integer", minimum: 64, maximum: 2048 },
        cols: { type: "integer", minimum: MIN_COLS, maximum: 512 },
        slotDur: { type: "number", minimum: 0.0625, maximum: 8 },
        breathing: { type: "boolean" },
        profile: { type: "string", enum: [...PROFILE_IDS] },
        freqAxis: { type: "string", enum: [...FREQ_AXES] },
        condMode: { type: "string", enum: [...COND_MODES] },
        quadrature: { type: "string", enum: [...QUADRATURE_MODES] },
        preamble: { type: "boolean" },
        pilots: { type: "boolean" },
        speed: { type: "number", minimum: 0.125, maximum: 8 },
        sampleRate: { type: "integer", minimum: 8000, maximum: 96000 },
      },
      additionalProperties: false,
    },
    outputKeys: ["rows", "cols", "slotDur", "frames", "durationS", "level", "trim"],
    run: (args, ctx) => {
      const { state, warnings, built, parsedVector } = buildFor(args, ctx);
      const data = {
        rows: built.rows,
        cols: built.cols,
        slotDur: built.slotDur,
        frames: built.frames,
        durationS: round(built.durationS, 4),
        profile: built.profile,
        freqAxis: built.freqAxis,
        condMode: built.condMode,
        quadrature: built.quadrature,
        preamble: built.preamble,
        pilots: built.pilots,
        speed: built.speed,
        fillRatio: built.fillRatio,
        level: built.level,
        trim: Array.from(built.trim).map((t) => round(t, 4)),
      };
      if (args.sampleRate !== undefined) data.sampleRate = built.sampleRate;
      if (parsedVector) data.triad = summarizeTriad(parsedVector);
      return okEnvelope("build_timeline", data, { deeplink: deeplinkFor(state), warnings });
    },
  },
  {
    name: "render_audio",
    title: "Render audio",
    description: "Render the timeline to WAV (24-bit) or MP3 and report size + sha256. Supports Slot-0 L2 acoustic preamble compatible with The Ramanujan Chime Preset #15. Does not play it.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", enum: [...SOURCES] },
        files: { type: "array", items: { type: "string" } },
        vector: { description: "chime-triad/1 JSON, stpg-vec/1 JSON, .bitwave.json, or bare hex registers (when source=vector)" },
        hex: { type: "string", description: "Hex register shortcut when source=vector" },
        frames: { type: "integer", minimum: 1, maximum: 256 },
        rows: { type: "integer", minimum: 64, maximum: 2048 },
        cols: { type: "integer", minimum: MIN_COLS, maximum: 512 },
        slotDur: { type: "number", minimum: 0.0625, maximum: 8 },
        breathing: { type: "boolean" },
        profile: { type: "string", enum: [...PROFILE_IDS] },
        freqAxis: { type: "string", enum: [...FREQ_AXES] },
        condMode: { type: "string", enum: [...COND_MODES] },
        quadrature: { type: "string", enum: [...QUADRATURE_MODES] },
        preamble: { type: "boolean" },
        pilots: { type: "boolean" },
        speed: { type: "number", minimum: 0.125, maximum: 8 },
        sampleRate: { type: "integer", minimum: 8000, maximum: 96000 },
        format: { type: "string", enum: ["wav", "mp3"] },
        bitrate: { type: "integer", minimum: 64, maximum: 320 },
        outPath: { type: "string" },
      },
      additionalProperties: false,
    },
    outputKeys: ["format", "bytes", "sha256", "durationS", "sampleRate", "path"],
    run: (args, ctx) => {
      const format = args.format === undefined ? "wav" : String(args.format);
      if (!["wav", "mp3"].includes(format)) throw new ToolError("E_BAD_ENUM", `unsupported format "${format}"`, "use wav or mp3");
      const { state, warnings, built } = buildFor(args, ctx);
      if (args.outPath !== undefined && typeof args.outPath !== "string") throw new ToolError("E_BAD_ARGS", "outPath must be a string");

      const sr = built.sampleRate || SAMPLE_RATE;
      const rms = built.level.peakEstimate > 0 ? built.model.totalRms() : 0;
      const gain = rms > 1e-9 ? Math.min(1, 0.89 / (CREST_MAX * rms)) : 1;
      const audio = renderOffline(built.timeline, { sampleRate: sr, gain, kneeThreshold: 0.7 });

      let bytes;
      if (format === "wav") {
        bytes = encodeWavMono(audio, sr, 24);
      } else {
        if (typeof ctx.encodeMp3 !== "function") {
          throw new ToolError("E_UNSUPPORTED", "MP3 needs an encoder in this transport", "use the Node CLI (node scripts/agent-cli.mjs)");
        }
        bytes = ctx.encodeMp3(audio, sr, asInt(args.bitrate, 192));
      }

      const path = typeof ctx.writeFile === "function" && args.outPath ? ctx.writeFile(args.outPath, bytes) : null;
      return okEnvelope("render_audio", {
        format,
        bytes: bytes.length,
        sha256: ctx.sha256 ? ctx.sha256(bytes) : null,
        durationS: round(built.durationS, 4),
        sampleRate: sr,
        path,
      }, { deeplink: deeplinkFor(state), warnings });
    },
  },
  {
    name: "encode_payload",
    title: "Encode payload",
    description: "Build the 64-byte L2 macro-block payload (magic, header, trim, CRC16).",
    inputSchema: {
      type: "object",
      properties: {
        rows: { type: "integer" }, cols: { type: "integer" },
        slotDurS: { type: "number" }, numSlots: { type: "integer" },
        gain: { type: "number" }, knee: { type: "number" },
        brightness: { type: "number" }, density: { type: "number" },
        seed: { type: "integer" }, breathing: { type: "boolean" },
        linearAxis: { type: "boolean" }, outline: { type: "boolean" },
        quadrature: { type: "boolean" }, pilots: { type: "boolean" },
        trim: { type: "array", items: { type: "number" } },
      },
      additionalProperties: false,
    },
    outputKeys: ["length", "bits", "base64", "hex", "crc"],
    run: (args) => {
      const bytes = encodeLayer2({
        rows: asInt(args.rows, 512),
        cols: asInt(args.cols, 12),
        slotDurS: asNum(args.slotDurS, 0.5),
        numSlots: asInt(args.numSlots, 12),
        gain: asNum(args.gain, 0.02),
        knee: asNum(args.knee, 0.7),
        brightness: asNum(args.brightness, 0.5),
        density: asNum(args.density, 0.5),
        seed: asInt(args.seed, 1),
        breathing: args.breathing !== false,
        linearAxis: !!args.linearAxis,
        outline: !!args.outline,
        quadrature: !!args.quadrature,
        pilots: !!args.pilots,
        trim: Array.isArray(args.trim) ? Float32Array.from(args.trim) : null,
      });
      return okEnvelope("encode_payload", {
        length: bytes.length,
        bits: bytes.length * 8,
        base64: toBase64(bytes),
        hex: toHex(bytes),
        crc: bytes[bytes.length - 2] | (bytes[bytes.length - 1] << 8),
      }, { warnings: bytes.length !== L2_BYTES ? ["payload length is not 64 bytes"] : [] });
    },
  },
  {
    name: "decode_payload",
    title: "Decode payload",
    description: "Decode the 64-byte L2 payload from base64, hex, or a WAV file's Slot-0 acoustic preamble and verify its magic and CRC16.",
    inputSchema: {
      type: "object",
      properties: {
        base64: { type: "string" },
        hex: { type: "string" },
        wavPath: { type: "string", description: "Path to a WAV file carrying a Slot-0 acoustic L2 preamble" },
        profile: { type: "string", enum: [...PROFILE_IDS, "auto"] },
        freqAxis: { type: "string", enum: [...FREQ_AXES] },
        rows: { type: "integer", minimum: 40, maximum: 2048 },
        durationS: { type: "number", minimum: 0.1, maximum: 8 },
        fMinHz: { type: "number" },
        fMaxHz: { type: "number" },
      },
      additionalProperties: false,
    },
    outputKeys: ["valid", "reason", "fields"],
    run: (args, ctx) => {
      if (typeof args.wavPath === "string") {
        if (!args.wavPath.trim()) throw new ToolError("E_BAD_ARGS", "wavPath cannot be empty");
        if (args.profile !== undefined && args.profile !== "auto" && !PROFILE_IDS.includes(String(args.profile))) {
          throw new ToolError("E_BAD_ENUM", `unsupported profile "${args.profile}"`, `use auto, ${PROFILE_IDS.join(", ")}`);
        }
        if (args.freqAxis !== undefined && !FREQ_AXES.includes(String(args.freqAxis))) {
          throw new ToolError("E_BAD_ENUM", `unsupported freqAxis "${args.freqAxis}"`, `use ${FREQ_AXES.join(", ")}`);
        }
        if (typeof ctx.readFile !== "function") {
          throw new ToolError("E_UNSUPPORTED", "this transport cannot read audio files", "use the Node CLI or MCP server");
        }
        const rawBytes = ctx.readFile(args.wavPath);
        const wav = decodeWavMono(rawBytes);
        if (!wav.ok) {
          return okEnvelope("decode_payload", { valid: false, reason: wav.reason, fields: null });
        }
        const dec = decodeAcousticPreambleAuto(wav.samples, {
          sr: wav.sampleRate,
          profile: args.profile || "auto",
          freqAxis: args.freqAxis,
          rows: args.rows,
          durationS: args.durationS,
          fMinHz: args.fMinHz,
          fMaxHz: args.fMaxHz,
        });
        if (!dec.ok) {
          return okEnvelope("decode_payload", { valid: false, reason: dec.reason || "not-found", fields: null });
        }
        return okEnvelope("decode_payload", {
          valid: true,
          reason: null,
          fields: dec.fields,
          acoustic: {
            profile: dec.profile || null,
            freqAxis: dec.freqAxis || (dec.fields.linearAxis ? "linear" : "log"),
            fMinHz: dec.fMinHz ?? null,
            fMaxHz: dec.fMaxHz ?? null,
            durationS: dec.durationS ?? null,
            sampleRate: wav.sampleRate,
            pilotsDetected: !!dec.pilotsDetected,
            pilotRatio: dec.pilotRatio ?? null,
          },
        });
      }
      let bytes;
      if (typeof args.base64 === "string") bytes = fromBase64(args.base64);
      else if (typeof args.hex === "string") bytes = fromHex(args.hex);
      else throw new ToolError("E_BAD_ARGS", "pass base64, hex, or wavPath");
      const dec = decodeLayer2(bytes);
      return okEnvelope("decode_payload", dec.ok
        ? { valid: true, reason: null, fields: dec.fields }
        : { valid: false, reason: dec.reason, fields: null });
    },
  },
  {
    name: "build_deeplink",
    title: "Build deeplink",
    description: "Canonical #stpg= link for a project state.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", enum: [...SOURCES] },
        frames: { type: "integer" }, rows: { type: "integer" }, cols: { type: "integer" },
        slotDur: { type: "number" }, breathing: { type: "boolean" },
        profile: { type: "string", enum: [...PROFILE_IDS] },
        freqAxis: { type: "string", enum: [...FREQ_AXES] },
        condMode: { type: "string", enum: [...COND_MODES] },
        quadrature: { type: "string", enum: [...QUADRATURE_MODES] },
        preamble: { type: "boolean" }, pilots: { type: "boolean" }, speed: { type: "number" },
        base: { type: "string" },
      },
      additionalProperties: false,
    },
    outputKeys: ["deeplink", "state"],
    run: (args, ctx) => {
      const { state, warnings } = stateFromArgs(args);
      const base = typeof args.base === "string" ? args.base : (ctx.defaultBase || "");
      return okEnvelope("build_deeplink", { deeplink: buildDeeplink(state, base), state }, { warnings });
    },
  },
  {
    name: "resolve_deeplink",
    title: "Resolve deeplink",
    description: "Parse a #stpg= link back into a normalised project state.",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string" } },
      required: ["url"],
      additionalProperties: false,
    },
    outputKeys: ["state"],
    run: (args) => {
      if (typeof args.url !== "string" || !args.url.trim()) throw new ToolError("E_BAD_ARGS", "url is required");
      const parsed = parseDeeplink(args.url);
      if (!parsed.ok) throw new ToolError("E_BAD_ARGS", `cannot resolve deeplink: ${parsed.reason}`, `expected #${DEEPLINK_KEY}=<base64url>`);
      return okEnvelope("resolve_deeplink", { state: parsed.state }, { warnings: parsed.warnings });
    },
  },
  {
    name: "inspect_triad",
    title: "Inspect Triad payload",
    description: "Parse and validate a Ramanujan Chime (chime-triad/1, stpg-vec/1), BitWave (.bitwave.json), or bare hex register payload; resolves parallel lanes, Attract κ vs latticePull, cavity sin²ψ+cos²ψ=1, dyadic octave-tiling (R_W^(2^k)), pFamily I/Q rotation, Gabor budget, and Chime Preset #15 handoff metadata.",
    inputSchema: {
      type: "object",
      properties: {
        vector: { description: "chime-triad/1 JSON, stpg-vec/1 JSON, .bitwave.json, or bare hex registers" },
        hex: { type: "string", description: "Bare hex register shortcut" },
        octaveK: { type: "integer", minimum: 0, maximum: 5, description: "Optional bitwise octave-tiling step k (2^k cycles)" },
        widthBits: { type: "integer", minimum: 8, maximum: 256, description: "Optional target BitWave register width in bits (multiple of 8)" },
        profile: { type: "string", enum: [...PROFILE_IDS] },
        chimeBase: { type: "string", description: "Optional base URL for The Ramanujan Chime (default http://127.0.0.1:8080/)" },
      },
      additionalProperties: false,
    },
    outputKeys: ["format", "domain", "framesCount", "lanes", "collapse", "cavity", "dyadic", "pFamily", "gabor", "chimeDestination"],
    run: (args, ctx) => {
      checkLimits(args);
      checkEnums(args);
      const parsed = parseVectorArg(args);

      const profId = args.profile || (parsed.profile && PROFILE_IDS.includes(parsed.profile) ? parsed.profile : "physical-archive");
      const prof = getProfile(profId);
      const rows = parsed.rows || prof.rows;
      const slotDur = parsed.slotDur || prof.slotDur;
      const cols = prof.cols;
      const fMinHz = parsed.channel && Number.isFinite(Number(parsed.channel.fMin)) ? Number(parsed.channel.fMin) : prof.fMinHz;
      const fMaxHz = parsed.channel && Number.isFinite(Number(parsed.channel.fMax)) ? Number(parsed.channel.fMax) : prof.fMaxHz;
      const gb = gaborBudget({ rows, cols, slotDur, fMinHz, fMaxHz, bandwidthHz: Math.max(100, fMaxHz - fMinHz) });

      // Bitwise Octave-Tiling enrichment (Law 2) when hex register + octaveK or dyadic.clefM is available
      const primaryHex = parsed.sinHex || (parsed.frames[0] && parsed.frames[0].hex) || "";
      let dyadic = parsed.dyadic ? { ...parsed.dyadic } : null;
      const requestedK = args.octaveK !== undefined
        ? asInt(args.octaveK, 0)
        : (dyadic && Number.isFinite(dyadic.clefM) && dyadic.clefM >= 0 ? dyadic.clefM : null);
      if (primaryHex && (requestedK !== null || args.widthBits !== undefined)) {
        const tiled = octaveTileHex(
          primaryHex,
          requestedK !== null ? requestedK : 0,
          args.widthBits !== undefined ? asInt(args.widthBits, parsed.widthBits || 64) : (parsed.widthBits || primaryHex.length * 4),
        );
        dyadic = {
          ...(dyadic || {}),
          octaveK: tiled.octaveK,
          cycles: tiled.cycles,
          atomBits: tiled.atomBits,
          atomHex: tiled.atomHex,
          cosAtomHex: tiled.cosAtomHex,
          repunitHex: tiled.repunitHex,
          tiledHex: tiled.tiledHex,
          cosTiledHex: tiled.cosTiledHex,
        };
      }

      const summary = summarizeTriad(parsed);
      const { state } = normalizeState({
        source: "demo",
        profile: prof.id,
        freqAxis: parsed.freqAxis || prof.freqAxis,
        rows: Math.max(64, Math.min(2048, rows)),
        cols,
        slotDur,
        quadrature: parsed.quadrature || "iq",
        breathing: false,
      });
      const base = typeof ctx.defaultBase === "string" ? ctx.defaultBase : "";

      return okEnvelope("inspect_triad", {
        format: summary.format,
        kind: summary.kind,
        label: parsed.label,
        domain: summary.domain,
        widthBits: summary.widthBits,
        nibbles: summary.nibbles,
        framesCount: parsed.frames.length,
        lanes: summary.lanes,
        collapse: summary.collapse,
        cavity: summary.cavity,
        dyadic,
        pFamily: summary.pFamily,
        gabor: {
          profile: prof.id,
          freqAxis: parsed.freqAxis || prof.freqAxis,
          bandwidthHz: round(gb.bandwidthHz, 1),
          colsPerSec: round(gb.colsPerSec, 3),
          pixelRate: round(gb.pixelRate, 1),
          utilization: round(gb.utilization, 4),
          withinLimit: gb.withinLimit,
        },
        chimeDestination: chimeDestinationFor(args.chimeBase),
      }, { deeplink: buildDeeplink(state, base) });
    },
  },
];

// ---------------------------------------------------------------- registry surface
const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

export function toolNames() { return TOOLS.map((t) => t.name); }

export function getManifest() {
  return {
    id: TOOLSET.id,
    version: TOOLSET.version,
    schemaVersion: SCHEMA_VERSION,
    deeplink: { key: DEEPLINK_KEY, version: DEEPLINK_VERSION, grammar: `#${DEEPLINK_KEY}=<base64url JSON>` },
    defaults: { ...DEFAULT_STATE },
    triad: {
      schemas: ["chime-triad/1", "stpg-vec/1", "bitwave-v1..5", "l2-64b"],
      profiles: [...PROFILE_IDS],
      chimeDestination: chimeDestinationFor(),
    },
    errorCodes: [...ERROR_CODES],
    tools: TOOLS.map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      inputSchema: t.inputSchema,
      outputKeys: t.outputKeys,
    })),
  };
}

/** Call a tool. Never throws. */
export function callTool(name, args = {}, ctx = {}) {
  const tool = BY_NAME.get(name);
  if (!tool) return errEnvelope(String(name), "E_UNKNOWN_TOOL", `unknown tool "${name}"`, `known: ${toolNames().join(", ")}`);
  let a;
  try {
    a = requireObject(args);
  } catch (err) {
    return errEnvelope(name, err.code || "E_BAD_ARGS", err.message, err.hint);
  }
  try {
    return tool.run(a, ctx || {});
  } catch (err) {
    if (err instanceof ToolError) return errEnvelope(name, err.code, err.message, err.hint);
    return errEnvelope(name, "E_INTERNAL", String((err && err.message) || err));
  }
}

/** Deterministic JSON serialisation (stable key order comes from the literals above). */
export function toJson(envelope) {
  return JSON.stringify(envelope, null, 2) + "\n";
}

// ---------------------------------------------------------------- byte helpers
export function toBase64(bytes) {
  return typeof Buffer !== "undefined"
    ? Buffer.from(bytes).toString("base64")
    : btoa(String.fromCharCode(...bytes));
}
export function fromBase64(s) {
  return typeof Buffer !== "undefined"
    ? new Uint8Array(Buffer.from(s, "base64"))
    : Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
export function toHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}
export function fromHex(s) {
  const clean = s.replace(/\s+/g, "");
  if (clean.length % 2) throw new ToolError("E_BAD_ARGS", "hex must have an even number of digits");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  return out;
}
