// Spectral Studio — the wired-up shell: sources -> timeline -> engine -> arc payload.

import { WorkletEngine } from "../src/engine/worklet-engine.js";
import { applySoftKnee } from "../src/engine/additive-core.js";
import { LevelModel, CREST_MAX, calibrate } from "../src/engine/level.js";
import { makeTimeline } from "../src/engine/timeline.js";
import { renderOffline } from "../src/engine/offline.js";
import { getProfile, gaborBudget } from "../src/engine/profiles.js";
import { buildPreamblePlane } from "../src/engine/preamble.js";
import { getLut, lutIndex, buildRgba } from "../src/engine/colormaps.js";
import { buildPeakPyramid, renderColumns } from "../src/engine/peaks.js";
import { computeStftViewport, dbToNorm, freqAtNormY, normYForFreq } from "../src/engine/stft.js";
import { quantizePcm, splitCavity, encodeBitWaveHex, registerToPcm, evaluateTrackBus, resolveLatticePull, resolveCavityRatio } from "../src/engine/tracks.js";
import { buildFreqGrid, conditionFrameSequence, renderEventOnOffRGBA, encodeWavMono } from "../js/dsp.js";
import { buildPlasmaShowreelSequence } from "../js/glyph_grid.js";
import { encodeLayer2, decodeLayer2, bytesToBlocks, blocksToBytes } from "./payload.js";
import { renderCover, planeTileCanvas, averageColor, extractBlocks } from "./cover.js";
import { attachId3v2ToMp3, encodeAudioToMp3, injectPngTextChunk } from "../js/mp3_cartridge.js";
import { parseDeeplink, buildDeeplink, normalizeState } from "../src/agent/deeplink.mjs";
import { callTool as callRegistryTool, getManifest, toolNames } from "../src/agent/tools.mjs";
import { buildTuningForkFrames, parseTriadInput, triadFrameToPlanes, CANONICAL_SIN_HEX, quadraturePartnerHex } from "../src/agent/triad.mjs";
import { createBridge } from "./bridge.js";
import { mountSuiteNav, openThanksModal } from "./suite-nav.js";
import { createOscRack, spectrumToWaveSlice, DEFAULT_OSC_SPECS } from "./osc-rack.js";
import { createOscEditor } from "./osc-editor.js";
import { createDefaultBank, resampleFrame, framesToTimelineRGBA, FRAME_SIZE } from "../src/engine/wavetable.js";
import { WavetableBankSynth } from "../src/engine/wavetable-synth.js";
import { createKeyboardBench, renderTextCardRGBA } from "./keyboard-bench.js";
import { initPwa } from "./pwa.js";
import {
  analyzeBitActivity,
  noiseShapingCurveDb,
  applyDitherAndShape,
  alignAndDiffCodec,
} from "../src/engine/mastering.js";

const $ = (id) => document.getElementById(id);
const SR = 48000;
const FMIN = 16.35;
const FMAX = Math.min(22050, FMIN * Math.pow(2, 10));
const KNEE = 0.7;
const SLOT_STEPS = [0.125, 0.25, 0.5, 1, 2, 4];
const BANDWIDTH = 16000; // Hz — default musical-log bound; dynamically updated by active channel profile

const state = {
  engine: null,
  slots: [],          // { id, name, rgba, w, h, color, plane, vector? }
  sourceKind: "demo", // "demo" | "files" | "tuning-fork" | "vector"
  selected: 0,
  profile: "musical-log",
  freqAxis: "log",
  fMinHz: FMIN,
  fMaxHz: FMAX,
  bandwidthHz: BANDWIDTH,
  condMode: "raw",
  breathing: true,
  quadrature: "off",
  preamble: false,
  pilots: false,
  speed: 1,
  autoStretch: false,
  stageView: "spectrogram", // "spectrogram" | "stft" | "flipbook"
  rows: 512,
  cols: 12,
  slotDur: 0.5,
  planes: [],
  cosPlanes: null,
  onPlanes: null,
  offPlanes: null,
  fillRatio: 0,
  freqs: null,
  timeline: null,
  model: null,
  trim: null,
  gain: 1,
  calib: null,
  payloadBytes: null,
  playing: false,
  freqData: null,
  pcm: null,
  pcmSr: SR,
  pcmDirty: true,
  peaks: null,
  monitorPcm: null,
  monitorPeaks: null,
  externalAudio: null, // { name, sr, duration } when inspecting a dropped WAV/audio file
  triadMeta: null,     // normalized Chime/BitWave Triad metadata when sourceKind === "vector"
};

// Local Slice-B DAW Tracklist & Derived Bus state (never mutates agent publicState).
const tracks = {
  visible: true,
  showCavityRails: false,
  cavityR: 0.70,
  bits: 4,
  kappa: 1.0,
  domain: "spectrum",        // "spectrum" | "waveform"
  geometry: "cylinder",      // "cylinder" | "sphere"
  trackBSource: "quantized", // "quantized" | "cavity" | "copy" | "bitwave"
  busMode: "mix",            // "mix" | "null" | "cavity" | "shell" | "collapse"
  collapseWet: 0.5,
  a: { mute: false, solo: false, invert: false },
  b: { mute: true, solo: false, invert: false },
  z: { mute: false, solo: false, invert: false },
  bitwaveHexA: CANONICAL_SIN_HEX,
  bitwaveHexB: quadraturePartnerHex(CANONICAL_SIN_HEX),
  lastHex: "",
  busResult: null,
  auditionNode: null,
};

// Local Slice-A optical bench display state (never mutates agent publicState).
const BENCH_DEFAULTS = {
  blend: 100,             // 0 = pure PCM waveform, 100 = pure Spectrogram
  fftSize: 2048,
  windowName: "hann",
  kaiserBeta: 8,
  reassign: false,
  freqScale: "auto",      // "auto" | "linear" | "log"
  colormap: "allwave_emerald",
  gamma: 1.0,
  lowDb: -80,
  highDb: 0,
  gateDb: -120,
  showGrid: true,
};
const bench = { ...BENCH_DEFAULTS };
const view = { x0: 0, x1: 1, y0: 0, y1: 1 };
const pointer = { inside: false, x: 0, y: 0, dragging: false, moved: false, startX: 0, startY: 0, startView: null };

// Local DAW / Two-View UI state (strictly visual — never mutates agent publicState).
let oscRack = null;
let oscEditor = null;
let wtBank = createDefaultBank();
let wtSynth = new WavetableBankSynth();
let kbBench = null;
let triadBroadcastCh = null;
let benchExpanded = false;
const flip = {
  mode: "stft",       // "stft" | "phosphor" | "event" | "orig"
  loop: true,
  cacheKey: "",
  stftFrames: new Map(), // slotIdx -> HTMLCanvasElement (decoded from real PCM audio)
  phosphorFrames: new Map(), // slotIdx -> HTMLCanvasElement (crisp emerald phosphor)
};
let benchTool = "scrub"; // "scrub" | "marquee"
let selectionBox = null; // { x0, x1, y0, y1 } normalized to [0..1] full timeline/band
let drawerOpen = false;
let benchSyncCh = null;

// Local Ozone-inspired Pre-Flight Mastering state (never mutates agent publicState).
const preflight = {
  tab: "codec",          // "codec" | "dither"
  kbps: 192,             // 96 | 128 | 192 | 256 | 320
  codecMon: "dry",       // "dry" | "mp3" | "artifacts"
  codecCache: null,      // { kbps, len, aligned, artifacts, lagSamples, snrDb, artifactRmsDb }
  jpegQ: 0.65,
  jpegDiff: false,
  jpegLastBlob: null,
  bitDepth: 24,          // 24 | 16 | 12 | 8 | 4
  dither: "tpdf",        // "off" | "rect" | "tpdf"
  shaping: "none",       // "none" | "high" | "visual"
  dcBlock: false,
  ditherMon: "dry",      // "dry" | "shaped" | "err"
  ditherResult: null,
  monitorOverride: null, // Float32Array routed to Optical Bench STFT & audition when previewing
  monitorPeaks: null,
};

let rebuildTimer = 0;
let calTimer = 0;
let stftTimer = 0;
let rebuiltOnce = false;

// ---------------------------------------------------------------- helpers
const pad2 = (n) => String(n).padStart(2, "0");
function fmtTime(s) {
  const m = Math.floor(s / 60);
  const sec = s - m * 60;
  return `${m}:${sec.toFixed(2).padStart(5, "0")}`;
}
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
function setBusy(on, text = "working…") {
  const el = $("busy");
  el.textContent = text;
  el.classList.toggle("hidden", !on);
}
const db = (x) => 20 * Math.log10(Math.max(x, 1e-12));

// ---------------------------------------------------------------- content
function addSlotFromRGBA(name, rgba, w, h, vector = null) {
  const slot = {
    id: `s_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name, rgba, w, h, color: averageColor(rgba, w, h), plane: null, vector,
  };
  state.slots.push(slot);
  return slot;
}

function applyProfileDefaults(profileId, { silent = false } = {}) {
  const prof = getProfile(profileId);
  state.profile = prof.id;
  state.freqAxis = prof.freqAxis;
  state.fMinHz = prof.fMinHz;
  state.fMaxHz = prof.fMaxHz;
  state.bandwidthHz = prof.bandwidthHz;
  state.condMode = prof.condMode;
  state.breathing = prof.breathing;
  state.quadrature = prof.quadrature;
  state.preamble = prof.preamble;
  state.pilots = prof.pilots;
  state.rows = prof.rows;
  state.cols = Math.min(64, Math.max(8, prof.cols));
  state.slotDur = snapSlotDur(prof.slotDur);
  syncControlsFromState();
  if (!silent) scheduleRebuild(0);
}

function loadDemo(frames = 12, opts = {}) {
  const n = Math.max(12, Math.min(48, Math.round(Number(frames) || 12)));
  const seq = buildPlasmaShowreelSequence({ bpm: 120, beatsPerFrame: opts.videoMode ? 0.25 : 0.5, totalFrames: n, width: 320, height: 180 });
  state.slots = [];
  for (const f of seq.frames) addSlotFromRGBA(f.filename, f.grid.rgba, f.grid.width, f.grid.height);
  state.selected = 0;
  state.sourceKind = "demo";
  state.triadMeta = null;
  if (opts.videoMode) {
    // Crisp 24-frame linear-Hz Video-as-Audio showreel (matches Chime Preset #15 sparse outline STFT clarity)
    state.freqAxis = "linear";
    state.fMinHz = 200;
    state.fMaxHz = 12000;
    state.bandwidthHz = 11800;
    state.condMode = "outline";
    state.breathing = false;
    state.quadrature = "off";
    state.preamble = false;
    state.pilots = false;
    state.rows = 128;
    state.cols = 24;
    state.slotDur = 0.25;
    state.speed = 1;
    syncControlsFromState();
    document.querySelectorAll("[data-fps]").forEach((b) => b.classList.toggle("on", b.dataset.fps === "4"));
    setStageViewMode("flipbook");
  }
  $("proj").textContent = `plasma_showreel · ${state.slots.length} frames`;
  if (!opts.silent) scheduleRebuild(0);
  return state.slots.length;
}

function normalizePastedScreenshotRGBA(rgba, w, h) {
  // Detect light-background screenshots (e.g. black text on white page) and invert to luminous ink on pure black
  const n = w * h;
  let lumaSum = 0;
  const step = Math.max(1, Math.floor(n / 4096));
  let samples = 0;
  for (let i = 0; i < n; i += step) {
    const o = i * 4;
    lumaSum += (0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2]) / 255;
    samples++;
  }
  const avgLuma = samples ? lumaSum / samples : 0;
  if (avgLuma <= 0.55) return rgba;
  const out = new Uint8ClampedArray(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    out[i] = 255 - rgba[i];
    out[i + 1] = 255 - rgba[i + 1];
    out[i + 2] = 255 - rgba[i + 2];
    out[i + 3] = rgba[i + 3];
  }
  return out;
}

function loadPlayableVisualSlot(name, rgba, w, h, { replaceDemo = true, autoInvertLight = false } = {}) {
  const pixels = autoInvertLight ? normalizePastedScreenshotRGBA(rgba, w, h) : rgba;
  if (replaceDemo && state.sourceKind === "demo") {
    state.slots = [];
  }
  addSlotFromRGBA(name, pixels, w, h);
  state.selected = state.slots.length - 1;
  state.sourceKind = "files";
  state.triadMeta = null;
  state.freqAxis = "linear";
  state.fMinHz = 220;
  state.fMaxHz = 7400;
  state.bandwidthHz = 16000;
  state.condMode = "raw";
  state.breathing = false;
  state.quadrature = "off";
  state.rows = 256;
  state.cols = 200;
  state.slotDur = 4;
  syncControlsFromState();
  $("proj").textContent = name.slice(0, 28);
  setStageViewMode("live");
  if (kbBench) kbBench.clearWaterfall();
  scheduleRebuild(0);
}

function loadDefaultTextCard() {
  const card = renderTextCardRGBA(
    "The Truth Hz: Sound Was Here First",
    "Cognition burns calories, depiction rides photons, and speech vibrates air. Press any key below to hear and bend these words live in the frequency domain."
  );
  loadPlayableVisualSlot("text_card.png", card.rgba, card.w, card.h, { replaceDemo: true });
}

async function handlePastedBlob(blob, label = "pasted_screenshot.png") {
  if (!blob) return false;
  setBusy(true, "loading pasted screenshot…");
  try {
    const { rgba, w, h } = await decodeFileToRGBA(blob);
    loadPlayableVisualSlot(label, rgba, w, h, { replaceDemo: true, autoInvertLight: true });
    $("export-note").textContent = `pasted ${w}×${h} screenshot — play any key below`;
    return true;
  } catch (err) {
    $("export-note").textContent = `paste failed: ${err.message || err}`;
    return false;
  } finally {
    setBusy(false);
  }
}

async function pasteFromClipboardApi() {
  if (!navigator.clipboard || typeof navigator.clipboard.read !== "function") {
    $("export-note").textContent = "Press Ctrl+V (Cmd+V) anywhere to paste a screenshot";
    return false;
  }
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const imgType = item.types.find((t) => t.startsWith("image/"));
      if (imgType) {
        const blob = await item.getType(imgType);
        return await handlePastedBlob(blob, `clipboard_${Date.now() % 10000}.png`);
      }
    }
    $("export-note").textContent = "No image in clipboard — take a screenshot and press Ctrl+V";
  } catch (_) {
    $("export-note").textContent = "Press Ctrl+V (Cmd+V) anywhere to paste a screenshot";
  }
  return false;
}

function loadTuningFork(opts = {}) {
  const frames = buildTuningForkFrames({ width: 256, height: 256 });
  state.slots = [];
  for (const f of frames) addSlotFromRGBA(f.name, f.rgba, f.width, f.height);
  state.selected = 0;
  state.sourceKind = "tuning-fork";
  state.triadMeta = null;
  if (!opts.keepSettings) {
    applyProfileDefaults("mobile-air", { silent: true });
    state.condMode = "raw"; // Tuning Fork is already sparse luminous contours on pure black
    state.cols = 32;
    state.slotDur = 1;
    state.preamble = true;
    state.pilots = true;
    syncControlsFromState();
  }
  $("proj").textContent = `fourier_tuning_fork · ${state.slots.length} cards`;
  if (!opts.silent) scheduleRebuild(0);
  return state.slots.length;
}

function loadTriadInput(raw, { labelOverride = null, silent = false } = {}) {
  const parsed = parseTriadInput(raw);
  if (!parsed.ok) {
    $("export-note").textContent = `Triad import failed: ${parsed.reason}`;
    return false;
  }
  if (parsed.profile) {
    applyProfileDefaults(parsed.profile, { silent: true });
    if (parsed.slotDur) state.slotDur = snapSlotDur(parsed.slotDur);
    if (parsed.rows) state.rows = Math.max(64, Math.min(512, parsed.rows));
    syncControlsFromState();
  } else {
    state.freqAxis = parsed.freqAxis || "linear";
    state.fMinHz = parsed.channel && Number.isFinite(Number(parsed.channel.fMin)) ? Number(parsed.channel.fMin) : 200;
    state.fMaxHz = parsed.channel && Number.isFinite(Number(parsed.channel.fMax)) ? Number(parsed.channel.fMax) : 8000;
    state.bandwidthHz = Math.max(100, state.fMaxHz - state.fMinHz);
    state.quadrature = parsed.quadrature || "iq";
    state.breathing = false;
    state.condMode = "raw";
    state.rows = parsed.rows ? Math.max(64, Math.min(512, parsed.rows)) : Math.min(256, state.rows);
    state.cols = Math.max(24, Math.min(64, state.cols));
    if (parsed.slotDur) state.slotDur = snapSlotDur(parsed.slotDur);
    syncControlsFromState();
  }

  state.slots = [];
  for (const f of parsed.frames) {
    const preview = triadFrameToPlanes(f, 128, 64, { pilots: false });
    addSlotFromRGBA(f.label || f.hex || "vector", preview.rgba, 64, 128, f);
  }
  // Map parallel Chime/BitWave lanes, collapse gradient, cavity rails & domain onto Tracklist (SUITE-CAUSALITY §§1-5)
  if (parsed.domain === "waveform" || parsed.domain === "spectrum") {
    tracks.domain = parsed.domain;
  }
  if (parsed.collapse) {
    tracks.collapseWet = parsed.collapse.lambda;
    tracks.kappa = resolveLatticePull(parsed.collapse);
    tracks.geometry = parsed.collapse.geometry === "sphere" ? "sphere" : "cylinder";
  }
  if (parsed.cavity) {
    tracks.cavityR = Math.max(0.1, Math.min(1, resolveCavityRatio(parsed.cavity, tracks.cavityR).eta));
    if (parsed.laneMode === "cavity") tracks.showCavityRails = true;
  }
  if (parsed.polarity !== undefined) {
    tracks.a.invert = parsed.polarity < 0;
  }
  if (parsed.lanes && parsed.lanes.length) {
    const lane = parsed.lanes[0];
    if (lane.a) tracks.bitwaveHexA = lane.a;
    tracks.bitwaveHexB = lane.b || quadraturePartnerHex(tracks.bitwaveHexA);
    if (lane.showB && lane.b) {
      tracks.trackBSource = "bitwave";
      tracks.b.mute = false;
      if (parsed.laneMode === "cavity") tracks.busMode = "cavity";
      else if (lane.op === "SUB") tracks.busMode = "null";
      else if (lane.op === "ADD") tracks.busMode = "mix";
    }
  } else if (parsed.frames.length && parsed.frames[0].hex) {
    tracks.bitwaveHexA = parsed.frames[0].hex;
    tracks.bitwaveHexB = parsed.frames[0].cosHex || quadraturePartnerHex(parsed.frames[0].hex);
  }
  syncTracklistUI();
  state.selected = 0;
  state.sourceKind = "vector";
  state.triadMeta = {
    format: parsed.format,
    kind: parsed.kind || null,
    domain: parsed.domain || "waveform",
    lanesCount: (parsed.lanes || []).length,
    collapse: parsed.collapse || null,
    cavity: parsed.cavity || null,
    dyadic: parsed.dyadic || null,
    pFamily: parsed.pFamily || null,
  };
  $("proj").textContent = labelOverride || parsed.label;
  $("export-note").textContent = `loaded ${parsed.format} · ${parsed.frames.length} slot(s) · ${(parsed.lanes || []).length} lane(s)`;
  if (!silent) scheduleRebuild(0);
  return true;
}

async function addFiles(files) {
  const arr = Array.from(files);
  const jsonFile = arr.find((f) => /\.(json|bitwave)$/i.test(f.name) || f.type === "application/json");
  if (jsonFile) {
    const text = await jsonFile.text();
    if (loadTriadInput(text, { labelOverride: jsonFile.name })) return;
  }
  const audioFile = arr.find((f) => /^audio\//.test(f.type) || /\.(wav|mp3|flac|ogg|m4a)$/i.test(f.name));
  const list = arr.filter((f) => /^image\//.test(f.type) || /\.(png|jpe?g|webp)$/i.test(f.name));
  if (!list.length && audioFile) {
    await loadExternalAudioFile(audioFile);
    return;
  }
  if (!list.length) return;
  list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  setBusy(true, `loading ${list.length} image(s)…`);
  for (const file of list) {
    const { rgba, w, h } = await decodeFileToRGBA(file);
    addSlotFromRGBA(file.name, rgba, w, h);
  }
  state.selected = Math.max(0, state.slots.length - list.length);
  state.sourceKind = "files";
  state.triadMeta = null;
  $("proj").textContent = `${state.slots.length} images`;
  setBusy(false);
  scheduleRebuild(0);
}

async function loadExternalAudioFile(file) {
  if (!state.engine || !state.engine.ctx) return;
  setBusy(true, `decoding ${file.name}…`);
  try {
    const ab = await file.arrayBuffer();
    const audioBuf = await state.engine.ctx.decodeAudioData(ab.slice(0));
    const len = audioBuf.length;
    const ch = audioBuf.numberOfChannels;
    const mono = new Float32Array(len);
    for (let c = 0; c < ch; c++) {
      const d = audioBuf.getChannelData(c);
      for (let i = 0; i < len; i++) mono[i] += d[i] / ch;
    }
    state.externalAudio = { name: file.name, sr: audioBuf.sampleRate, duration: audioBuf.duration };
    setPcmBuffer(mono, audioBuf.sampleRate);
    resetViewZoom();
    setStageViewMode("stft");
    $("proj").textContent = `audio · ${file.name}`;
    $("stage-meta").textContent = `${file.name} · ${audioBuf.duration.toFixed(2)} s · ${(audioBuf.sampleRate / 1000).toFixed(1)} kHz`;
    $("export-note").textContent = `inspecting audio in STFT/PCM bench (${len.toLocaleString()} samples)`;
  } catch (err) {
    $("export-note").textContent = `Audio decode failed: ${err.message || err}`;
  }
  setBusy(false);
}

async function decodeFileToRGBA(file, maxW = 480, maxH = 270) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxW / bmp.width, maxH / bmp.height);
  const w = Math.max(8, Math.round(bmp.width * scale));
  const h = Math.max(8, Math.round(bmp.height * scale));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  ctx.drawImage(bmp, 0, 0, w, h);
  const rgba = new Uint8ClampedArray(ctx.getImageData(0, 0, w, h).data);
  bmp.close();
  return { rgba, w, h };
}

// ---------------------------------------------------------------- rebuild
function scheduleRebuild(delay = 180) {
  clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(() => { rebuild().catch((e) => console.error(e)); }, delay);
}

async function rebuild() {
  if (!state.slots.length) {
    state.timeline = null;
    renderFilmstrip();
    updateMeters();
    $("hero-hint").classList.remove("hidden");
    return;
  }
  $("hero-hint").classList.add("hidden");

  const rows = state.rows;
  const cols = state.cols;
  const cfg = {
    partials: rows, sr: SR, fMinHz: state.fMinHz, fMaxHz: state.fMaxHz, freqScale: state.freqAxis,
    slotDurationS: state.slotDur, pps: cols / state.slotDur,
    condMode: state.condMode, colEqAlpha: 0, featherMs: 2.0,
  };
  const freqs = buildFreqGrid(cfg);

  let planes = [];
  let cosPlanes = null;
  let onPlanes = null;
  let offPlanes = null;
  let fillRatio = 0;

  if (state.sourceKind === "vector" && state.slots.every((s) => s.vector)) {
    cosPlanes = [];
    let active = 0, total = 0;
    for (const s of state.slots) {
      const proj = triadFrameToPlanes(s.vector, rows, cols, { pilots: state.pilots });
      s.plane = proj.sinPlane;
      planes.push(proj.sinPlane);
      cosPlanes.push(proj.cosPlane);
      total += proj.sinPlane.length;
      for (let k = 0; k < proj.sinPlane.length; k++) if (proj.sinPlane[k] > 0.05) active++;
    }
    fillRatio = total > 0 ? active / total : 0;
  } else {
    const frameInputs = state.slots.map((s) => ({ rgba: s.rgba, width: s.w, height: s.h }));
    const cond = conditionFrameSequence(frameInputs, cfg, {
      condMode: state.condMode,
      breathing: state.breathing,
      pilots: state.pilots,
    });
    planes = cond.planes;
    onPlanes = cond.onPlanes;
    offPlanes = cond.offPlanes;
    fillRatio = cond.fillRatio;
    if (state.quadrature === "iq" && onPlanes && offPlanes) {
      cosPlanes = onPlanes;
      planes = offPlanes;
    }
    for (let i = 0; i < state.slots.length; i++) state.slots[i].plane = planes[i];
  }

  const contentModel = new LevelModel({ P: rows, C: cols, planes, cosPlanes });
  const contentTrim = contentModel.gainTrim();
  const contentPred = contentModel.predict();

  let effectivePlanes = planes;
  let effectiveCosPlanes = cosPlanes;
  if (state.preamble) {
    const estGain = Math.min(1, 0.89 / Math.max(CREST_MAX * contentPred.rms, 1e-9));
    const preBytes = encodeLayer2({
      rows, cols, slotDurS: state.slotDur, numSlots: state.slots.length,
      gain: estGain, knee: KNEE,
      brightness: Math.min(1, fillRatio), density: Math.min(1, contentPred.neffMean / Math.max(1, rows)),
      seed: hashSeed(), breathing: state.breathing,
      linearAxis: state.freqAxis === "linear",
      outline: state.condMode === "outline" || state.condMode === "event" || state.condMode === "hybrid",
      quadrature: state.quadrature !== "off",
      pilots: state.pilots,
      trim: contentTrim,
    });
    const prePlane = buildPreamblePlane(preBytes, rows, cols, { pilots: true });
    effectivePlanes = [prePlane, ...planes];
    if (cosPlanes) effectiveCosPlanes = [new Float32Array(rows * cols), ...cosPlanes];
  }

  const model = state.preamble
    ? new LevelModel({ P: rows, C: cols, planes: effectivePlanes, cosPlanes: effectiveCosPlanes })
    : contentModel;
  const trim = state.preamble ? model.gainTrim() : contentTrim;
  const tl = makeTimeline({
    P: rows, C: cols, slotDur: state.slotDur, freqs,
    planes: effectivePlanes, cosPlanes: effectiveCosPlanes,
    quadratureMode: state.quadrature, freqAxis: state.freqAxis, speed: state.speed,
    slotGain: trim,
  });

  state.planes = effectivePlanes;
  state.cosPlanes = effectiveCosPlanes;
  state.onPlanes = onPlanes;
  state.offPlanes = offPlanes;
  state.fillRatio = fillRatio;
  state.freqs = freqs;
  state.timeline = tl;
  state.model = model;
  state.trim = trim;
  state.colIntervalMs = ((state.slotDur / state.speed) / state.cols) * 1000;
  state.calib = null; // content changed: the old peak is meaningless
  state.externalAudio = null;
  state.pcmDirty = true;
  preflight.codecCache = null;
  preflight.ditherResult = null;
  if (preflight.monitorOverride) {
    preflight.monitorOverride = null;
    preflight.monitorPeaks = null;
    preflight.codecMon = "dry";
    preflight.ditherMon = "dry";
  }
  invalidateStftCache();

  const est = state.model.predict();
  state.gain = Math.min(1, 0.89 / Math.max(CREST_MAX * est.rms, 1e-9));

  const wasFlipPlaying = state.playing && state.stageView === "flipbook";
  const wantLoop = state.stageView === "flipbook" && flip.loop;
  await state.engine.prepare(tl, {
    gain: state.gain, kneeThreshold: KNEE, speed: state.speed, autoStretch: state.autoStretch, loop: wantLoop,
  });
  state.engine.setGain(state.gain);
  if (wasFlipPlaying) {
    state.engine.setLoop(wantLoop);
    state.engine.play();
    state.playing = true;
  } else {
    state.playing = false;
  }

  rebuiltOnce = true;
  sizeOffscreen();
  renderSourceList();
  renderFilmstrip();
  renderCoverPanel();
  renderScore();
  refreshOscRackStacks();
  renderOverviewMinimap();
  renderTrackWaves();
  updateMeters();
  updateTransport();
  publishState();
  scheduleCalibration();
  if (state.stageView === "stft" || bench.blend < 100) {
    schedulePcmAnalysis(30);
  }
}

function scheduleCalibration() {
  clearTimeout(calTimer);
  calTimer = setTimeout(runCalibration, 900);
}

async function runCalibration() {
  if (!state.timeline) return;
  setBusy(true, "calibrating (one render)…");
  await new Promise((r) => setTimeout(r, 16));
  try {
    let rawBuf = null;
    const cal = calibrate(state.timeline, (tl, opts) => {
      rawBuf = renderOffline(tl, opts);
      return rawBuf;
    }, { sampleRate: SR });
    state.calib = cal;
    state.gain = Math.min(1, 0.89 / Math.max(cal.peak, 1e-9));
    state.engine.setGain(state.gain);
    if (rawBuf && !state.externalAudio) {
      const gained = new Float32Array(rawBuf.length);
      const g = state.gain;
      for (let i = 0; i < rawBuf.length; i++) gained[i] = rawBuf[i] * g;
      applySoftKnee(gained, gained.length, KNEE, 1.0);
      setPcmBuffer(gained, SR);
      renderTrackWaves();
    }
    updateMeters();
    renderCoverPanel();
    publishState();
  } catch (err) {
    console.error("calibration failed", err);
  }
  setBusy(false);
}

// ---------------------------------------------------------------- hero canvas
const hero = $("hero");
const hctx = hero.getContext("2d");
const off = document.createElement("canvas");
let offCtx = off.getContext("2d");
let colX = 0;
let lastColAt = 0;

function sizeHero() {
  const r = hero.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  hero.width = Math.max(1, Math.floor(r.width * dpr));
  hero.height = Math.max(1, Math.floor(r.height * dpr));
}

/**
 * The offscreen buffer is exactly one pixel-column per timeline column, so the live fill and the
 * static score share one geometry: playing paints the score in from the left, one column per
 * column-period.
 */
function sizeOffscreen() {
  const totalSlots = Math.max(state.planes.length, state.slots.length);
  const total = Math.max(64, totalSlots * state.cols);
  off.width = total;
  off.height = Math.max(64, state.rows);
  offCtx = off.getContext("2d");
  offCtx.fillStyle = "#05070a";
  offCtx.fillRect(0, 0, off.width, off.height);
  colX = 0;
}

const flipCanvas = document.createElement("canvas");
const flipCtx = flipCanvas.getContext("2d");

function clearFlipCaches() {
  flip.stftFrames.clear();
  flip.phosphorFrames.clear();
  flip.cacheKey = "";
}

function getFlipPhosphorCanvas(idx, slot) {
  const key = `${bench.colormap}|${bench.gamma}|${state.slots.length}`;
  if (flip.cacheKey !== key) {
    flip.phosphorFrames.clear();
    flip.cacheKey = key;
  }
  if (flip.phosphorFrames.has(idx)) return flip.phosphorFrames.get(idx);
  const { rgba, w, h } = slot;
  const lut = getLut(bench.colormap);
  const out = new Uint8ClampedArray(w * h * 4);
  const n = w * h;
  const useGamma = bench.gamma > 0 && bench.gamma !== 1;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    let v = (0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2]) / 255;
    if (useGamma && v > 0) v = Math.pow(v, bench.gamma);
    const li = lutIndex(v) * 3;
    out[o] = lut[li];
    out[o + 1] = lut[li + 1];
    out[o + 2] = lut[li + 2];
    out[o + 3] = 255;
  }
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  c.getContext("2d").putImageData(new ImageData(out, w, h), 0, 0);
  flip.phosphorFrames.set(idx, c);
  return c;
}

function getFlipStftCanvas(slotIdx, timelineSlotIdx) {
  if (flip.stftFrames.has(slotIdx)) return flip.stftFrames.get(slotIdx);
  ensurePcmBuffer();
  const pcm = state.pcm;
  if (!pcm || !pcm.length) return null;
  const totalSlots = Math.max(1, state.planes.length);
  const sr = state.pcmSr || SR;
  const slotSamples = Math.max(64, Math.floor(pcm.length / totalSlots));
  const s0 = Math.max(0, Math.min(pcm.length - 64, timelineSlotIdx * slotSamples));
  const s1 = Math.min(pcm.length, s0 + slotSamples);
  const effDur = (s1 - s0) / sr;
  // 1024-pt STFT resolves 128 linear rows cleanly (~47 Hz/bin at 48 kHz) while keeping crisp temporal detail
  const fftSize = effDur <= 0.14 ? 512 : 1024;
  const outW = 192;
  const outH = 128;
  const fScale = effectiveFreqScale();
  const fMin = fScale === "linear" ? Math.max(0, state.fMinHz) : Math.max(16, state.fMinHz);
  const fMax = Math.max(fMin + 100, state.fMaxHz);
  const res = computeStftViewport(pcm, sr, {
    startSample: s0,
    endSample: s1,
    outW,
    outH,
    fftSize,
    windowName: "hann",
    fMinHz: fMin,
    fMaxHz: fMax,
    freqScale: fScale,
    lowDb: -80,
    highDb: 0,
    reassign: false,
  });
  // Auto-anchor per-frame dynamic range (peak - 38 dB .. peak) so real STFT contours pop cleanly against black
  let peakDb = -120;
  for (let i = 0; i < res.db.length; i++) if (res.db[i] > peakDb) peakDb = res.db[i];
  const hiDb = Math.max(-50, peakDb);
  const loDb = hiDb - 36;
  const norm = new Float32Array(res.db.length);
  const invSpan = 1 / Math.max(1e-6, hiDb - loDb);
  for (let i = 0; i < res.db.length; i++) {
    const v = (res.db[i] - loDb) * invSpan;
    norm[i] = v <= 0 ? 0 : v >= 1 ? 1 : v;
  }
  const rgba = buildRgba(norm, outW, outH, {
    colormap: bench.colormap,
    gamma: 1.25,
    gate: 0.12,
  });
  const c = document.createElement("canvas");
  c.width = outW; c.height = outH;
  c.getContext("2d").putImageData(new ImageData(rgba, outW, outH), 0, 0);
  flip.stftFrames.set(slotIdx, c);
  return c;
}

function renderFlipbookStage() {
  if (!hero.width || !hero.height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  hctx.fillStyle = "#05070a";
  hctx.fillRect(0, 0, hero.width, hero.height);
  if (!state.slots.length) return;

  const effDur = state.slotDur / state.speed;
  const pos = state.engine ? state.engine.position : 0;
  const totalDur = Math.max(1e-6, (state.planes.length || state.slots.length) * effDur);
  let slotIdx = state.playing ? Math.floor(pos / Math.max(1e-6, effDur)) : state.selected;
  const preSlots = state.preamble ? 1 : 0;
  if (state.playing && preSlots) slotIdx = slotIdx - 1;
  const isPreamble = state.playing && preSlots > 0 && slotIdx < 0;

  let drawCanvas = null;
  let caption = "";
  let frameAspect = 16 / 9;
  const idx = state.playing && flip.loop && !isPreamble
    ? ((slotIdx % state.slots.length) + state.slots.length) % state.slots.length
    : Math.max(0, Math.min(state.slots.length - 1, slotIdx));
  if (state.playing && !isPreamble) state.selected = idx;
  const fps = (1 / Math.max(1e-4, effDur)).toFixed(1);

  if (isPreamble) {
    const pl = state.planes[0];
    const srcW = state.cols, srcH = state.rows;
    const srcRgba = new Uint8ClampedArray(srcW * srcH * 4);
    for (let y = 0; y < srcH; y++) {
      const rOff = (srcH - 1 - y) * srcW;
      for (let x = 0; x < srcW; x++) {
        const v = Math.min(1, Math.max(0, pl[rOff + x]));
        const o = (y * srcW + x) * 4;
        srcRgba[o] = Math.round(v * 90);
        srcRgba[o + 1] = Math.round(v * 255);
        srcRgba[o + 2] = Math.round(v * 200);
        srcRgba[o + 3] = 255;
      }
    }
    flipCanvas.width = srcW; flipCanvas.height = srcH;
    flipCtx.putImageData(new ImageData(srcRgba, srcW, srcH), 0, 0);
    drawCanvas = flipCanvas;
    caption = "SLOT 0 · ACOUSTIC L2 PREAMBLE (512b CRC16)";
  } else {
    const s = state.slots[idx];
    frameAspect = s.w && s.h ? s.w / s.h : (16 / 9);
    const mode = flip.mode;
    if (mode === "stft") {
      drawCanvas = getFlipStftCanvas(idx, idx + preSlots) || getFlipPhosphorCanvas(idx, s);
      caption = `AUDIO STFT · FRAME ${pad2(idx + 1)}/${state.slots.length} · ${fps} FPS`;
    } else if (mode === "event") {
      if (state.onPlanes && state.offPlanes && state.onPlanes[idx]) {
        const srcW = state.cols, srcH = state.rows;
        const evRgba = renderEventOnOffRGBA(state.onPlanes[idx], state.offPlanes[idx], state.rows, state.cols);
        flipCanvas.width = srcW; flipCanvas.height = srcH;
        flipCtx.putImageData(new ImageData(new Uint8ClampedArray(evRgba), srcW, srcH), 0, 0);
      } else {
        const prevSlot = state.slots[(idx - 1 + state.slots.length) % state.slots.length];
        const w = s.w, h = s.h;
        const cur = s.rgba, prv = prevSlot.rgba;
        const out = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < cur.length; i += 4) {
          const l1 = (0.299 * cur[i] + 0.587 * cur[i + 1] + 0.114 * cur[i + 2]) / 255;
          const l0 = (0.299 * prv[i] + 0.587 * prv[i + 1] + 0.114 * prv[i + 2]) / 255;
          const d = l1 - l0;
          if (d > 0.03) { out[i] = 40; out[i + 1] = Math.min(255, Math.round(d * 520)); out[i + 2] = 120; }
          else if (d < -0.03) { out[i] = 20; out[i + 1] = Math.min(255, Math.round(-d * 360)); out[i + 2] = Math.min(255, Math.round(-d * 560)); }
          out[i + 3] = 255;
        }
        flipCanvas.width = w; flipCanvas.height = h;
        flipCtx.putImageData(new ImageData(out, w, h), 0, 0);
      }
      drawCanvas = flipCanvas;
      caption = `EVENT-CAM Δ · FRAME ${pad2(idx + 1)}/${state.slots.length} · ${fps} FPS`;
    } else if (mode === "orig") {
      flipCanvas.width = s.w; flipCanvas.height = s.h;
      flipCtx.putImageData(new ImageData(new Uint8ClampedArray(s.rgba), s.w, s.h), 0, 0);
      drawCanvas = flipCanvas;
      caption = `ORIGINAL · FRAME ${pad2(idx + 1)}/${state.slots.length} · ${fps} FPS`;
    } else {
      drawCanvas = getFlipPhosphorCanvas(idx, s);
      caption = `PHOSPHOR · FRAME ${pad2(idx + 1)}/${state.slots.length} · ${fps} FPS`;
    }
  }

  // Fit cleanly into a cinema-framed 16:9 / source-aspect viewport with progress bar below
  const padTop = Math.round(28 * dpr);
  const padBot = Math.round(20 * dpr);
  const padX = Math.round(18 * dpr);
  const availW = Math.max(40, hero.width - padX * 2);
  const availH = Math.max(40, hero.height - padTop - padBot);
  let dw = availW;
  let dh = Math.round(dw / frameAspect);
  if (dh > availH) {
    dh = availH;
    dw = Math.round(dh * frameAspect);
  }
  const dx = Math.round((hero.width - dw) * 0.5);
  const dy = Math.round(padTop + (availH - dh) * 0.5);

  if (drawCanvas) {
    hctx.imageSmoothingEnabled = true;
    hctx.drawImage(drawCanvas, dx, dy, dw, dh);
  }

  // Subtle polarity-aware frame border (+POS emerald / -NEG cyan)
  const isNeg = state.breathing && (idx & 1) === 1;
  hctx.strokeStyle = isNeg ? "rgba(66, 212, 235, 0.52)" : "rgba(52, 222, 134, 0.48)";
  hctx.lineWidth = Math.max(1.2, 1.4 * dpr);
  hctx.strokeRect(dx + 0.5, dy + 0.5, dw - 1, dh - 1);

  // Clean live video progress bar directly underneath the frame
  const barY = dy + dh + Math.round(6 * dpr);
  const barH = Math.max(3, Math.round(3.5 * dpr));
  const prog = state.playing
    ? Math.max(0, Math.min(1, pos / totalDur))
    : (idx + 0.5) / Math.max(1, state.slots.length);
  hctx.fillStyle = "rgba(255, 255, 255, 0.1)";
  hctx.fillRect(dx, barY, dw, barH);
  hctx.fillStyle = isNeg ? "#42d4eb" : "#34de86";
  hctx.fillRect(dx, barY, Math.round(dw * prog), barH);

  drawHudPill(caption, dx, Math.max(4 * dpr, dy - 24 * dpr), dpr, isNeg ? "#7be7f8" : "#6ef2b0");
}

function columnImage(vals, H) {
  const img = offCtx.createImageData(1, H);
  const d = img.data;
  const lut = getLut(bench.colormap);
  const gamma = bench.gamma;
  const useGamma = gamma > 0 && gamma !== 1;
  for (let y = 0; y < H; y++) {
    let v = Math.min(1, Math.max(0, vals[y]));
    if (useGamma) v = Math.pow(v, gamma);
    const idx = lutIndex(v) * 3;
    const o = y * 4;
    d[o] = lut[idx];
    d[o + 1] = lut[idx + 1];
    d[o + 2] = lut[idx + 2];
    d[o + 3] = 255;
  }
  return img;
}

// ---------------------------------------------------------------- Slice A: PCM + STFT bench
const stftCanvas = document.createElement("canvas");
const stftCtx = stftCanvas.getContext("2d");
let stftCache = null; // { result, x0, x1, y0, y1, fMinHz, fMaxHz, freqScale }
let pcmTimer = 0;

function invalidateStftCache() {
  stftCache = null;
  clearFlipCaches();
}

function effectiveFreqScale() {
  if (bench.freqScale === "linear" || bench.freqScale === "log") return bench.freqScale;
  return state.freqAxis === "linear" ? "linear" : "log";
}

function fullBandHz() {
  if (state.externalAudio) {
    const nyq = state.externalAudio.sr * 0.5;
    return { fMin: effectiveFreqScale() === "linear" ? 0 : 20, fMax: nyq };
  }
  const fMin = effectiveFreqScale() === "linear" ? Math.max(0, state.fMinHz) : Math.max(10, state.fMinHz);
  const fMax = Math.max(fMin + 10, state.fMaxHz);
  return { fMin, fMax };
}

function viewBandHz() {
  const { fMin, fMax } = fullBandHz();
  const scale = effectiveFreqScale();
  const vMin = freqAtNormY(view.y0, fMin, fMax, scale);
  const vMax = freqAtNormY(view.y1, fMin, fMax, scale);
  return { fMin: vMin, fMax: Math.max(vMin + 1, vMax), fullMin: fMin, fullMax: fMax, scale };
}

function isZoomed() {
  return view.x0 > 1e-6 || view.x1 < 1 - 1e-6 || view.y0 > 1e-6 || view.y1 < 1 - 1e-6;
}

function syncZoomBadge() {
  const btn = $("btn-zoom-reset");
  if (btn) btn.classList.toggle("hidden", !isZoomed());
}

function resetViewZoom() {
  view.x0 = 0; view.x1 = 1;
  view.y0 = 0; view.y1 = 1;
  syncZoomBadge();
  if (state.stageView === "stft") scheduleStftRender(10);
}

function setPcmBuffer(buf, sr = SR) {
  state.pcm = buf;
  state.pcmSr = sr;
  state.pcmDirty = false;
  state.peaks = buf && buf.length ? buildPeakPyramid(buf, { bucketSize: 256 }) : null;
  recomputeTrackBus({ renderStft: state.stageView === "stft" });
}

function ensurePcmBuffer() {
  if (!state.pcmDirty && state.pcm) return state.pcm;
  if (!state.timeline) return null;
  const audio = renderOffline(state.timeline, {
    sampleRate: SR, gain: state.gain, kneeThreshold: KNEE, speed: state.speed,
  });
  setPcmBuffer(audio, SR);
  return audio;
}

function getMonitorPcm() {
  ensurePcmBuffer();
  if (preflight.monitorOverride) return preflight.monitorOverride;
  return state.monitorPcm || state.pcm;
}

function getMonitorPeaks() {
  if (preflight.monitorPeaks) return preflight.monitorPeaks;
  return state.monitorPeaks || state.peaks;
}

function dbToMeterPct(dbVal) {
  if (!Number.isFinite(dbVal) || dbVal <= -72) return 0;
  return Math.max(0, Math.min(100, ((dbVal + 72) / 72) * 100));
}

function fmtTrackDb(m) {
  if (!m || m.peak < 1e-6) return "NULL −∞";
  return `${m.peakDb.toFixed(1)} dB`;
}

function syncTracklistUI() {
  const tl = $("tracklist");
  if (!tl) return;
  tl.classList.toggle("hidden", !tracks.visible);
  $("btn-tracks").classList.toggle("on", !!tracks.visible);
  $("btn-tracks").setAttribute("aria-pressed", String(!!tracks.visible));

  const cavOn = tracks.showCavityRails || tracks.busMode === "cavity" || tracks.busMode === "shell";
  $("btn-cavity-rails").classList.toggle("on", cavOn);
  $("btn-cavity-rails").setAttribute("aria-pressed", String(cavOn));
  $("inp-cavity-r").value = String(tracks.cavityR);
  $("lbl-cavity-r").textContent = tracks.cavityR.toFixed(2);

  $("sel-bits").value = String(tracks.bits);
  $("inp-kappa").value = String(Math.round(tracks.kappa * 100));
  $("lbl-kappa").textContent = `${Math.round(tracks.kappa * 100)}%`;

  $("sel-domain").value = tracks.domain;
  $("sel-geom").value = tracks.geometry;
  $("trk-geom-wrap").classList.toggle("hidden", tracks.domain !== "waveform");

  $("sel-track-b").value = tracks.trackBSource;
  $("sel-bus-mode").value = tracks.busMode;
  $("trk-wet-wrap").classList.toggle("hidden", tracks.busMode !== "collapse");
  $("inp-collapse-wet").value = String(Math.round(tracks.collapseWet * 100));
  $("lbl-collapse-wet").textContent = `${Math.round(tracks.collapseWet * 100)}%`;

  const nameA = tracks.domain === "waveform"
    ? `BitWave A (${tracks.bitwaveHexA.slice(0, 8)}… · ${tracks.geometry})`
    : state.externalAudio
      ? `Audio · ${state.externalAudio.name}`
      : state.sourceKind === "vector"
        ? `Triad Synth (${tracks.bitwaveHexA.slice(0, 8)}…)`
        : "Timeline Synth (Dry)";
  $("trk-a-name").textContent = nameA;

  for (const k of ["a", "b", "z"]) {
    const t = tracks[k];
    const row = $(`trk-row-${k}`);
    row.classList.toggle("muted-row", !!t.mute);
    row.classList.toggle("solo-row", !!t.solo);
    $(`trk-${k}-m`).classList.toggle("on-m", !!t.mute);
    $(`trk-${k}-m`).setAttribute("aria-pressed", String(!!t.mute));
    $(`trk-${k}-s`).classList.toggle("on-s", !!t.solo);
    $(`trk-${k}-s`).setAttribute("aria-pressed", String(!!t.solo));
    $(`trk-${k}-inv`).classList.toggle("on-inv", !!t.invert);
    $(`trk-${k}-inv`).setAttribute("aria-pressed", String(!!t.invert));
  }

  const bus = tracks.busResult;
  if (bus && bus.meters) {
    const map = [["a", bus.meters.A], ["b", bus.meters.B], ["z", bus.meters.Z]];
    for (const [k, m] of map) {
      $(`trk-${k}-bar`).style.width = `${dbToMeterPct(m.peakDb).toFixed(1)}%`;
      const dbEl = $(`trk-${k}-db`);
      dbEl.textContent = fmtTrackDb(m);
      dbEl.classList.toggle("null-ok", k === "z" && m.peak < 1e-6);
    }
  }
  $("btn-trk-hex").textContent = tracks.lastHex ? `HEX ${tracks.lastHex}` : "HEX —";
}

function recomputeTrackBus({ renderStft = true } = {}) {
  const basePcm = state.pcm;
  if (!basePcm || !basePcm.length) {
    tracks.busResult = null;
    state.monitorPcm = null;
    state.monitorPeaks = null;
    syncTracklistUI();
    return;
  }

  const sr = state.pcmSr || SR;
  const effSlotSamples = Math.max(64, Math.round((state.slotDur / Math.max(1e-6, state.speed)) * sr));

  const samplesA = tracks.domain === "waveform"
    ? registerToPcm(tracks.bitwaveHexA, basePcm.length, sr, {
      freqHz: 110, geometry: tracks.geometry, slotSamples: effSlotSamples,
    })
    : basePcm;

  let samplesB;
  if (tracks.trackBSource === "cavity") {
    samplesB = splitCavity(samplesA, tracks.cavityR).cavity;
  } else if (tracks.trackBSource === "copy") {
    samplesB = samplesA;
  } else if (tracks.trackBSource === "bitwave") {
    const hexB = tracks.bitwaveHexB || quadraturePartnerHex(tracks.bitwaveHexA);
    samplesB = registerToPcm(hexB, samplesA.length, sr, {
      freqHz: 110, geometry: tracks.geometry, slotSamples: effSlotSamples,
    });
  } else {
    samplesB = quantizePcm(samplesA, tracks.bits, tracks.kappa);
  }

  const bus = evaluateTrackBus({
    trackA: { samples: samplesA, mute: tracks.a.mute, solo: tracks.a.solo, invert: tracks.a.invert, gain: 1 },
    trackB: { samples: samplesB, mute: tracks.b.mute, solo: tracks.b.solo, invert: tracks.b.invert, gain: 1 },
    busMode: tracks.busMode,
    cavityR: tracks.cavityR,
    collapseWet: tracks.collapseWet,
    zState: { mute: tracks.z.mute, solo: tracks.z.solo, invert: tracks.z.invert },
  });

  tracks.busResult = bus;
  state.monitorPcm = bus.output;
  state.monitorPeaks = bus.output.length ? buildPeakPyramid(bus.output, { bucketSize: 256 }) : null;
  const hexMode = (tracks.showCavityRails || tracks.busMode === "cavity" || tracks.busMode === "shell") ? "cavity" : "quant";
  tracks.lastHex = encodeBitWaveHex(bus.output, { nibbles: 16, mode: hexMode, r: tracks.cavityR });

  invalidateStftCache();
  syncTracklistUI();
  renderTrackWaves();
  refreshOscRackStacks();
  if (renderStft && state.stageView === "stft") scheduleStftRender(15);
}

function stopAuditionBus() {
  if (tracks.auditionNode) {
    try { tracks.auditionNode.stop(); } catch (_) {}
    try { tracks.auditionNode.disconnect(); } catch (_) {}
    tracks.auditionNode = null;
  }
  const btn = $("btn-audition-bus");
  if (btn) {
    btn.textContent = "▶ Bus";
    btn.classList.remove("primary");
  }
}

async function toggleAuditionBus() {
  if (tracks.auditionNode) {
    stopAuditionBus();
    return;
  }
  if (!state.engine || !state.engine.ctx) return;
  const pcm = getMonitorPcm();
  if (!pcm || !pcm.length) return;
  const ctx = state.engine.ctx;
  if (ctx.state === "suspended") await ctx.resume();
  const ab = ctx.createBuffer(1, pcm.length, state.pcmSr || SR);
  ab.getChannelData(0).set(pcm);
  const src = ctx.createBufferSource();
  src.buffer = ab;
  src.connect(ctx.destination);
  src.onended = () => {
    if (tracks.auditionNode === src) stopAuditionBus();
  };
  tracks.auditionNode = src;
  src.start();
  const btn = $("btn-audition-bus");
  if (btn) {
    btn.textContent = "■ Bus";
    btn.classList.add("primary");
  }
}

function schedulePcmAnalysis(delay = 30) {
  clearTimeout(pcmTimer);
  pcmTimer = setTimeout(() => {
    ensurePcmBuffer();
    if (state.stageView === "stft") renderStftNow();
  }, delay);
}

function shadeStftCacheToCanvas() {
  if (!stftCache || !stftCache.result) return;
  const { width, height, db: dbGrid } = stftCache.result;
  const total = width * height;
  const norm = new Float32Array(total);
  const lowDb = bench.lowDb;
  const highDb = bench.highDb;
  const gateDb = bench.gateDb;
  for (let i = 0; i < total; i++) {
    const v = dbGrid[i];
    if (gateDb > lowDb && v < gateDb) norm[i] = 0;
    else norm[i] = dbToNorm(v, lowDb, highDb);
  }
  const rgba = buildRgba(norm, width, height, {
    colormap: bench.colormap,
    gamma: bench.gamma,
    gate: 0,
  });
  stftCanvas.width = width;
  stftCanvas.height = height;
  stftCtx.putImageData(new ImageData(rgba, width, height), 0, 0);
}

function renderStftNow() {
  const pcm = getMonitorPcm();
  if (!pcm || !pcm.length) return;
  const dpr = window.devicePixelRatio || 1;
  const cssW = Math.max(256, Math.round((hero.width || 800) / dpr));
  const cssH = Math.max(180, Math.round((hero.height || 400) / dpr));
  const outW = Math.min(720, cssW);
  const outH = Math.min(360, cssH);
  const startSample = Math.floor(view.x0 * pcm.length);
  const endSample = Math.max(startSample + 1, Math.ceil(view.x1 * pcm.length));
  const { fMin, fMax, scale } = viewBandHz();

  const res = computeStftViewport(pcm, state.pcmSr, {
    startSample,
    endSample,
    outW,
    outH,
    fftSize: bench.fftSize,
    windowName: bench.windowName,
    kaiserBeta: bench.kaiserBeta,
    reassign: bench.reassign,
    freqScale: scale,
    fMinHz: fMin,
    fMaxHz: fMax,
    lowDb: bench.lowDb,
    highDb: bench.highDb,
    gateDb: bench.gateDb,
  });
  stftCache = {
    result: res,
    x0: view.x0, x1: view.x1,
    y0: view.y0, y1: view.y1,
    fMinHz: fMin, fMaxHz: fMax,
    freqScale: scale,
  };
  shadeStftCacheToCanvas();
}

function scheduleStftRender(delay = 40) {
  clearTimeout(stftTimer);
  stftTimer = setTimeout(() => {
    if (state.stageView === "stft") renderStftNow();
  }, delay);
}

function getHeroLayout() {
  const dpr = window.devicePixelRatio || 1;
  const rulerR = bench.showGrid ? Math.round(54 * dpr) : 0;
  const rulerB = bench.showGrid ? Math.round(22 * dpr) : 0;
  const plotW = Math.max(1, hero.width - rulerR);
  const plotH = Math.max(1, hero.height - rulerB);
  return { dpr, rulerR, rulerB, plotW, plotH };
}

function totalDurationSec() {
  if (state.externalAudio) return state.externalAudio.duration;
  if (state.pcm && state.pcm.length) return state.pcm.length / state.pcmSr;
  if (state.engine && state.engine.duration > 0) return state.engine.duration;
  const totalSlots = Math.max(state.planes.length, state.slots.length);
  return totalSlots * (state.slotDur / Math.max(1e-6, state.speed));
}

function fmtHz(hz) {
  if (hz >= 10000) return `${(hz / 1000).toFixed(1)}k`;
  if (hz >= 1000) return `${(hz / 1000).toFixed(hz % 1000 === 0 ? 0 : 1)}k`;
  if (hz >= 100) return `${Math.round(hz)}`;
  return `${hz.toFixed(hz < 10 ? 1 : 0)}`;
}

function fmtRulerTime(sec, spanSec) {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  if (spanSec < 0.02) return `${m}:${rem.toFixed(4).padStart(7, "0")}`;
  if (spanSec < 0.5) return `${m}:${rem.toFixed(3).padStart(6, "0")}`;
  return `${m}:${rem.toFixed(2).padStart(5, "0")}`;
}

function computeHzTicks(fMin, fMax, scale) {
  if (scale === "log") {
    const candidates = [20, 30, 50, 80, 100, 150, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 4000, 5000, 7500, 10000, 15000, 20000];
    const inside = candidates.filter((f) => f >= fMin * 1.02 && f <= fMax * 0.98);
    if (inside.length >= 3) return inside;
  }
  // Linear or very narrow log zoom: nice evenly spaced ticks
  const span = Math.max(1, fMax - fMin);
  const rawStep = span / 6;
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const normStep = rawStep / mag;
  const nice = normStep <= 1.5 ? 1 : normStep <= 3 ? 2 : normStep <= 7 ? 5 : 10;
  const step = nice * mag;
  const start = Math.ceil(fMin / step) * step;
  const ticks = [];
  for (let f = start; f < fMax - step * 0.15; f += step) ticks.push(f);
  return ticks;
}

function drawPcmLayer(plotW, plotH, dpr, alpha) {
  const pcm = state.monitorPcm || state.pcm;
  const peaks = getMonitorPeaks();
  if (!pcm || !pcm.length || !peaks || alpha <= 0.004) return;

  const n = pcm.length;
  const s0 = view.x0 * n;
  const s1 = view.x1 * n;
  const span = Math.max(1e-6, s1 - s0);
  const cssW = Math.max(1, Math.round(plotW / dpr));
  const spp = span / cssW;
  const midY = plotH * 0.5;
  const ampScale = plotH * 0.44;

  hctx.save();
  hctx.beginPath();
  hctx.rect(0, 0, plotW, plotH);
  hctx.clip();

  // Zero-crossing axis line
  hctx.strokeStyle = `rgba(140, 224, 240, ${(0.22 * alpha).toFixed(3)})`;
  hctx.lineWidth = Math.max(1, dpr);
  hctx.beginPath();
  hctx.moveTo(0, midY);
  hctx.lineTo(plotW, midY);
  hctx.stroke();

  if (spp >= 1.25) {
    // O(width) hierarchical peak + RMS envelope
    const cols = renderColumns(peaks, { startSample: s0, endSample: s1, width: cssW, samples: pcm });
    const stepX = plotW / cssW;
    // Peak outer silhouette
    hctx.fillStyle = `rgba(66, 212, 235, ${(0.42 * alpha).toFixed(3)})`;
    for (let x = 0; x < cssW; x++) {
      const yTop = midY - cols.max[x] * ampScale;
      const yBot = midY - cols.min[x] * ampScale;
      const h = Math.max(dpr, yBot - yTop);
      hctx.fillRect(x * stepX, yTop, Math.max(dpr, stepX + 0.4), h);
    }
    // Brighter inner RMS core
    hctx.fillStyle = `rgba(110, 242, 176, ${(0.78 * alpha).toFixed(3)})`;
    for (let x = 0; x < cssW; x++) {
      const r = cols.rms[x] * ampScale;
      if (r < 0.25) continue;
      hctx.fillRect(x * stepX, midY - r, Math.max(dpr, stepX + 0.4), Math.max(dpr, r * 2));
    }
  } else {
    // Chime-Floor individual sample regime (RX11 sample-dot zoom)
    const i0 = Math.max(0, Math.floor(s0) - 1);
    const i1 = Math.min(n - 1, Math.ceil(s1) + 1);
    const pxPerSample = plotW / span;

    // Connecting PCM trace
    hctx.strokeStyle = `rgba(88, 226, 248, ${(0.92 * alpha).toFixed(3)})`;
    hctx.lineWidth = Math.max(1.25, 1.5 * dpr);
    hctx.beginPath();
    for (let i = i0; i <= i1; i++) {
      const x = (i - s0) * pxPerSample;
      const y = midY - pcm[i] * ampScale;
      if (i === i0) hctx.moveTo(x, y);
      else hctx.lineTo(x, y);
    }
    hctx.stroke();

    // Subtle stems when deeply zoomed into sample floor
    if (spp < 0.16) {
      hctx.strokeStyle = `rgba(66, 212, 235, ${(0.24 * alpha).toFixed(3)})`;
      hctx.lineWidth = Math.max(1, dpr);
      hctx.beginPath();
      for (let i = i0; i <= i1; i++) {
        const x = (i - s0) * pxPerSample;
        const y = midY - pcm[i] * ampScale;
        hctx.moveTo(x, midY);
        hctx.lineTo(x, y);
      }
      hctx.stroke();
    }

    // Discrete sample dots on the sample-rate grid
    if (spp < 0.65) {
      const dotR = Math.min(4.2, Math.max(2.0, pxPerSample * 0.18)) * dpr;
      hctx.fillStyle = `rgba(176, 255, 220, ${(0.96 * alpha).toFixed(3)})`;
      hctx.strokeStyle = `rgba(5, 12, 18, ${(0.85 * alpha).toFixed(3)})`;
      hctx.lineWidth = Math.max(1, 0.9 * dpr);
      for (let i = i0; i <= i1; i++) {
        const x = (i - s0) * pxPerSample;
        if (x < -dotR || x > plotW + dotR) continue;
        const y = midY - pcm[i] * ampScale;
        hctx.beginPath();
        hctx.arc(x, y, dotR, 0, Math.PI * 2);
        hctx.fill();
        hctx.stroke();
      }
    }
  }

  // Chime-style Red Cavity Rails (±r) & outer shell corridor shading
  if (tracks.showCavityRails || tracks.busMode === "cavity" || tracks.busMode === "shell") {
    const r = tracks.cavityR;
    const yPos = midY - r * ampScale;
    const yNeg = midY + r * ampScale;
    const yCeilPos = midY - ampScale;
    const yCeilNeg = midY + ampScale;

    // Subtle coral wash in the outer shell bands [r..1]
    hctx.fillStyle = `rgba(242, 99, 92, ${(0.075 * alpha).toFixed(3)})`;
    hctx.fillRect(0, yCeilPos, plotW, Math.max(0, yPos - yCeilPos));
    hctx.fillRect(0, yNeg, plotW, Math.max(0, yCeilNeg - yNeg));

    // Red dashed cavity rails at +r and -r
    hctx.strokeStyle = `rgba(242, 99, 92, ${(0.82 * alpha).toFixed(3)})`;
    hctx.lineWidth = Math.max(1, 1.2 * dpr);
    hctx.setLineDash([5 * dpr, 4 * dpr]);
    hctx.beginPath();
    hctx.moveTo(0, Math.round(yPos) + 0.5);
    hctx.lineTo(plotW, Math.round(yPos) + 0.5);
    hctx.moveTo(0, Math.round(yNeg) + 0.5);
    hctx.lineTo(plotW, Math.round(yNeg) + 0.5);
    hctx.stroke();
    hctx.setLineDash([]);

    hctx.font = `${Math.round(9 * dpr)}px "JetBrains Mono", monospace`;
    hctx.fillStyle = `rgba(255, 148, 142, ${(0.88 * alpha).toFixed(3)})`;
    hctx.textBaseline = "bottom";
    hctx.fillText(`+r ${r.toFixed(2)}`, 6 * dpr, yPos - 2 * dpr);
    hctx.textBaseline = "top";
    hctx.fillText(`−r ${r.toFixed(2)}`, 6 * dpr, yNeg + 2 * dpr);
  }
  hctx.restore();
}

function drawGridAndRulers(plotW, plotH, rulerR, rulerB, dpr) {
  const dur = totalDurationSec();
  const t0 = view.x0 * dur;
  const t1 = view.x1 * dur;
  const spanSec = Math.max(1e-6, t1 - t0);
  const { fMin, fMax, scale } = viewBandHz();
  const hzTicks = computeHzTicks(fMin, fMax, scale);

  hctx.save();
  // 1. Subtle horizontal Hz guide lines inside plot
  hctx.strokeStyle = "rgba(164, 198, 214, 0.08)";
  hctx.lineWidth = Math.max(1, dpr);
  for (const hz of hzTicks) {
    const u = normYForFreq(hz, fMin, fMax, scale);
    const y = Math.round((1 - u) * plotH) + 0.5;
    if (y < 6 || y > plotH - 6) continue;
    hctx.beginPath();
    hctx.moveTo(0, y);
    hctx.lineTo(plotW, y);
    hctx.stroke();
  }

  // 2. Even slot / measure vertical dividers ("sheet music" bars)
  if (!state.externalAudio && state.planes.length > 0 && dur > 0) {
    const nSlots = state.planes.length;
    const effSlotDur = dur / nSlots;
    const pxPerSlot = (effSlotDur / spanSec) * plotW;
    const labelEvery = pxPerSlot >= 34 * dpr ? 1 : Math.max(1, Math.ceil((38 * dpr) / Math.max(1, pxPerSlot)));

    hctx.font = `${Math.round(9.5 * dpr)}px "JetBrains Mono", monospace`;
    hctx.textBaseline = "top";
    for (let s = 0; s <= nSlots; s++) {
      const tSlot = s * effSlotDur;
      if (tSlot < t0 - effSlotDur * 0.01 || tSlot > t1 + effSlotDur * 0.01) continue;
      const x = Math.round(((tSlot - t0) / spanSec) * plotW) + 0.5;
      if (x >= 0 && x <= plotW) {
        hctx.strokeStyle = s === 0 || s === nSlots ? "rgba(52, 222, 134, 0.28)" : "rgba(164, 216, 212, 0.16)";
        hctx.beginPath();
        hctx.moveTo(x, 0);
        hctx.lineTo(x, plotH);
        hctx.stroke();
      }
      if (s < nSlots && s % labelEvery === 0) {
        const lbl = state.preamble ? (s === 0 ? "L2" : `M${s}`) : `M${s + 1}`;
        const lx = Math.max(4 * dpr, x + 4 * dpr);
        if (lx < plotW - 18 * dpr) {
          hctx.fillStyle = state.preamble && s === 0 ? "rgba(66, 212, 235, 0.85)" : "rgba(132, 168, 178, 0.72)";
          hctx.fillText(lbl, lx, 5 * dpr);
        }
      }
    }
  }

  // 3. Right Hz ruler + active palette colorbar
  if (rulerR > 0) {
    hctx.fillStyle = "rgba(5, 8, 13, 0.94)";
    hctx.fillRect(plotW, 0, rulerR, hero.height);
    hctx.strokeStyle = "rgba(164, 198, 214, 0.14)";
    hctx.beginPath();
    hctx.moveTo(plotW + 0.5, 0);
    hctx.lineTo(plotW + 0.5, plotH);
    hctx.stroke();

    // Active LUT vertical colorbar (6px)
    const barW = Math.round(6 * dpr);
    const barX = plotW + Math.round(3 * dpr);
    const lut = getLut(bench.colormap);
    const steps = Math.min(128, Math.max(32, Math.floor(plotH / 2)));
    const segH = plotH / steps;
    for (let i = 0; i < steps; i++) {
      let v = 1 - i / (steps - 1);
      if (bench.gamma > 0 && bench.gamma !== 1) v = Math.pow(v, bench.gamma);
      const li = lutIndex(v) * 3;
      hctx.fillStyle = `rgb(${lut[li]},${lut[li + 1]},${lut[li + 2]})`;
      hctx.fillRect(barX, i * segH, barW, Math.ceil(segH) + 1);
    }

    // Frequency tick labels
    hctx.font = `${Math.round(9.5 * dpr)}px "JetBrains Mono", monospace`;
    hctx.fillStyle = "rgba(156, 176, 197, 0.85)";
    hctx.textBaseline = "middle";
    const textX = barX + barW + Math.round(5 * dpr);
    let lastLabelY = -999;
    for (const hz of hzTicks) {
      const u = normYForFreq(hz, fMin, fMax, scale);
      const y = (1 - u) * plotH;
      if (y < 15 * dpr || y > plotH - 16 * dpr) continue;
      if (Math.abs(y - lastLabelY) < 14 * dpr) continue;
      lastLabelY = y;
      hctx.fillText(fmtHz(hz), textX, y);
    }
    // Top / bottom endpoint labels
    hctx.fillStyle = "rgba(110, 242, 176, 0.72)";
    hctx.textBaseline = "top";
    hctx.fillText(fmtHz(fMax), textX, 2 * dpr);
    hctx.textBaseline = "bottom";
    hctx.fillText(fmtHz(fMin), textX, plotH - 2 * dpr);
  }

  // 4. Bottom time / sample ruler
  if (rulerB > 0) {
    hctx.fillStyle = "rgba(5, 8, 13, 0.94)";
    hctx.fillRect(0, plotH, plotW, rulerB);
    hctx.strokeStyle = "rgba(164, 198, 214, 0.14)";
    hctx.beginPath();
    hctx.moveTo(0, plotH + 0.5);
    hctx.lineTo(hero.width, plotH + 0.5);
    hctx.stroke();

    const targetTicks = Math.max(3, Math.floor(plotW / (105 * dpr)));
    const rawStep = spanSec / targetTicks;
    const mag = Math.pow(10, Math.floor(Math.log10(Math.max(1e-6, rawStep))));
    const normStep = rawStep / mag;
    const nice = normStep <= 1.5 ? 1 : normStep <= 3 ? 2 : normStep <= 7 ? 5 : 10;
    const step = nice * mag;
    const firstT = Math.ceil(t0 / step) * step;

    hctx.font = `${Math.round(9.5 * dpr)}px "JetBrains Mono", monospace`;
    hctx.fillStyle = "rgba(148, 168, 190, 0.85)";
    hctx.textBaseline = "middle";
    for (let t = firstT; t <= t1; t += step) {
      const x = ((t - t0) / spanSec) * plotW;
      if (x < 4 * dpr || x > plotW - 44 * dpr) continue;
      hctx.strokeStyle = "rgba(164, 198, 214, 0.25)";
      hctx.beginPath();
      hctx.moveTo(Math.round(x) + 0.5, plotH);
      hctx.lineTo(Math.round(x) + 0.5, plotH + 4 * dpr);
      hctx.stroke();
      hctx.fillText(fmtRulerTime(t, spanSec), x + 3 * dpr, plotH + rulerB * 0.56);
    }

    // Right corner scale tag
    if (rulerR > 0) {
      hctx.fillStyle = "rgba(132, 149, 170, 0.72)";
      hctx.fillText(scale === "linear" ? "Hz lin" : "Hz log", plotW + 6 * dpr, plotH + rulerB * 0.56);
    }
  }
  hctx.restore();
}

function drawPlayheadAndHud(plotW, plotH, dpr) {
  const dur = totalDurationSec();
  if (dur <= 0) return;

  // Playhead line
  if (!state.externalAudio && state.engine) {
    const frac = state.engine.position / dur;
    if (frac >= view.x0 && frac <= view.x1) {
      const px = Math.round(((frac - view.x0) / Math.max(1e-9, view.x1 - view.x0)) * plotW) + 0.5;
      hctx.save();
      hctx.strokeStyle = state.playing ? "rgba(110, 242, 176, 0.92)" : "rgba(52, 222, 134, 0.5)";
      hctx.lineWidth = Math.max(1.2, 1.4 * dpr);
      hctx.beginPath();
      hctx.moveTo(px, 0);
      hctx.lineTo(px, plotH);
      hctx.stroke();
      hctx.restore();
    }
  }

  // Zoom / Chime-Floor badge (bottom-left inside plot when zoomed)
  const zoomX = 1 / Math.max(1e-9, view.x1 - view.x0);
  const zoomY = 1 / Math.max(1e-9, view.y1 - view.y0);
  const cssW = Math.max(1, plotW / dpr);
  const pcmLen = state.pcm ? state.pcm.length : Math.round(dur * state.pcmSr);
  const spp = ((view.x1 - view.x0) * pcmLen) / cssW;
  const inSampleFloor = spp < 0.65 && bench.blend < 100;

  if (isZoomed()) {
    const parts = [`${zoomX.toFixed(zoomX >= 10 ? 0 : 1)}×T`];
    if (zoomY > 1.02) parts.push(`${zoomY.toFixed(1)}×F`);
    if (spp < 10) parts.push(`${spp.toFixed(2)} smp/px`);
    if (inSampleFloor) parts.push("SAMPLE FLOOR");
    drawHudPill(parts.join(" · "), 8 * dpr, plotH - 24 * dpr, dpr, inSampleFloor ? "#6ef2b0" : "#9cb0c5");
  }

  // Hover crosshair + live cursor telemetry
  if (pointer.inside && pointer.x >= 0 && pointer.x <= plotW && pointer.y >= 0 && pointer.y <= plotH) {
    const xFrac = view.x0 + (pointer.x / plotW) * (view.x1 - view.x0);
    const tSec = xFrac * dur;
    const smpIdx = Math.max(0, Math.min(pcmLen - 1, Math.round(tSec * state.pcmSr)));
    const { fMin, fMax, scale } = viewBandHz();
    const uY = 1 - pointer.y / plotH;
    const hz = freqAtNormY(uY, fMin, fMax, scale);

    hctx.save();
    hctx.strokeStyle = "rgba(220, 230, 242, 0.22)";
    hctx.lineWidth = Math.max(1, dpr);
    hctx.setLineDash([3 * dpr, 3 * dpr]);
    hctx.beginPath();
    hctx.moveTo(Math.round(pointer.x) + 0.5, 0);
    hctx.lineTo(Math.round(pointer.x) + 0.5, plotH);
    hctx.moveTo(0, Math.round(pointer.y) + 0.5);
    hctx.lineTo(plotW, Math.round(pointer.y) + 0.5);
    hctx.stroke();
    hctx.restore();

    let extra = "";
    const activePcm = state.monitorPcm || state.pcm;
    if (bench.blend === 0 && activePcm && activePcm.length) {
      extra = ` · amp ${activePcm[smpIdx] >= 0 ? "+" : ""}${activePcm[smpIdx].toFixed(4)}`;
    } else if (state.stageView === "stft" && stftCache && stftCache.result) {
      const r = stftCache.result;
      const cx = Math.max(0, Math.min(r.width - 1, Math.floor((pointer.x / plotW) * r.width)));
      const cy = Math.max(0, Math.min(r.height - 1, Math.floor((pointer.y / plotH) * r.height)));
      const dbf = r.db[cy * r.width + cx];
      extra = ` · ${dbf > -290 ? dbf.toFixed(1) : "−∞"} dBFS`;
    }
    const spanSec = (view.x1 - view.x0) * dur;
    const label = `${fmtRulerTime(tSec, spanSec)} · #${smpIdx.toLocaleString()} · ${hz >= 1000 ? (hz / 1000).toFixed(2) + " kHz" : hz.toFixed(1) + " Hz"}${extra}`;
    drawHudPill(label, 8 * dpr, 22 * dpr, dpr, "#dce6f2");
    const bc = $("bench-cursor");
    if (bc) bc.textContent = `Cursor: ${fmtTimecode(tSec)} | ${hz >= 1000 ? (hz / 1000).toFixed(2) + " kHz" : Math.round(hz) + " Hz"}${extra ? extra.replace(" · ", " | ") : ""}`;
  }

  // Marquee Time x Frequency Selection Box (Image #2)
  if (selectionBox) {
    const sx0 = ((selectionBox.x0 - view.x0) / Math.max(1e-9, view.x1 - view.x0)) * plotW;
    const sx1 = ((selectionBox.x1 - view.x0) / Math.max(1e-9, view.x1 - view.x0)) * plotW;
    const syTop = (1 - (selectionBox.y1 - view.y0) / Math.max(1e-9, view.y1 - view.y0)) * plotH;
    const syBot = (1 - (selectionBox.y0 - view.y0) / Math.max(1e-9, view.y1 - view.y0)) * plotH;
    const rx = Math.min(sx0, sx1), ry = Math.min(syTop, syBot);
    const rw = Math.abs(sx1 - sx0), rh = Math.abs(syBot - syTop);
    if (rw > 2 && rh > 2) {
      hctx.save();
      hctx.fillStyle = "rgba(66, 212, 235, 0.10)";
      hctx.fillRect(rx, ry, rw, rh);
      hctx.strokeStyle = "rgba(158, 240, 255, 0.85)";
      hctx.lineWidth = Math.max(1, dpr);
      hctx.setLineDash([4 * dpr, 3 * dpr]);
      hctx.strokeRect(rx + 0.5, ry + 0.5, rw, rh);
      hctx.setLineDash([]);
      // Corner handles
      const hs = 4 * dpr;
      hctx.fillStyle = "#e8f7fc";
      for (const [cx, cy] of [[rx, ry], [rx + rw, ry], [rx, ry + rh], [rx + rw, ry + rh]]) {
        hctx.fillRect(cx - hs * 0.5, cy - hs * 0.5, hs, hs);
      }

      const { fMin, fMax, scale } = fullBandHz();
      const fLo = freqAtNormY(selectionBox.y0, fMin, fMax, scale);
      const fHi = freqAtNormY(selectionBox.y1, fMin, fMax, scale);
      const dtMs = Math.abs(selectionBox.x1 - selectionBox.x0) * dur * 1000;
      let peakDb = null;
      if (state.stageView === "stft" && stftCache && stftCache.result) {
        const r = stftCache.result;
        const c0 = Math.max(0, Math.floor((rx / plotW) * r.width));
        const c1 = Math.min(r.width - 1, Math.ceil(((rx + rw) / plotW) * r.width));
        const r0 = Math.max(0, Math.floor((ry / plotH) * r.height));
        const r1 = Math.min(r.height - 1, Math.ceil(((ry + rh) / plotH) * r.height));
        let best = -300;
        for (let y = r0; y <= r1; y++) {
          const rowOff = y * r.width;
          for (let x = c0; x <= c1; x++) {
            const v = r.db[rowOff + x];
            if (v > best) best = v;
          }
        }
        if (best > -290) peakDb = best;
      }
      const fTxt = `${Math.round(fLo).toLocaleString()} Hz – ${Math.round(fHi).toLocaleString()} Hz`;
      const tTxt = dtMs >= 1000 ? `Δ ${(dtMs / 1000).toFixed(2)} s` : `Δ ${Math.round(dtMs)} ms`;
      const dbTxt = peakDb != null ? `${peakDb.toFixed(1)} dBFS` : "";
      const cardX = Math.min(plotW - 170 * dpr, rx + 8 * dpr);
      const cardY = Math.max(26 * dpr, Math.min(plotH - 54 * dpr, ry + 8 * dpr));
      drawHudPill(`Sel: ${fTxt} · ${tTxt}${dbTxt ? " · " + dbTxt : ""}`, cardX, cardY, dpr, "#9ef0ff");
      const bs = $("bench-selection");
      if (bs) bs.textContent = `Selection: ${fTxt} (${tTxt}${dbTxt ? ", " + dbTxt : ""})`;
      const clr = $("btn-clear-sel");
      if (clr) clr.classList.remove("hidden");
      hctx.restore();
    }
  }
}

function drawHudPill(text, x, y, dpr, color = "#dce6f2") {
  hctx.save();
  hctx.font = `${Math.round(10 * dpr)}px "JetBrains Mono", monospace`;
  const padX = 7 * dpr;
  const h = 18 * dpr;
  const w = hctx.measureText(text).width + padX * 2;
  hctx.fillStyle = "rgba(5, 9, 15, 0.82)";
  hctx.strokeStyle = "rgba(164, 198, 214, 0.22)";
  hctx.lineWidth = Math.max(1, dpr);
  hctx.beginPath();
  hctx.roundRect(x, y, w, h, 4 * dpr);
  hctx.fill();
  hctx.stroke();
  hctx.fillStyle = color;
  hctx.textBaseline = "middle";
  hctx.fillText(text, x + padX, y + h * 0.52);
  hctx.restore();
}

function renderHeroStage(nowTs = 0) {
  if (!hero.width || !hero.height) return;
  if (state.stageView === "live" && kbBench) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const effSlotDur = Math.max(1e-6, state.slotDur / state.speed);
    const pos = state.engine ? state.engine.position : 0;
    const preSlots = state.preamble ? 1 : 0;
    const rawSlot = Math.floor(pos / effSlotDur) - preSlots;
    const activeIdx = state.engine && state.engine.liveMode && kbBench.state.slotLock
      ? Math.max(0, Math.min(state.slots.length - 1, state.selected))
      : Math.max(0, Math.min(state.slots.length - 1, rawSlot >= 0 ? rawSlot : state.selected));
    const slotFrac = ((pos % effSlotDur) + effSlotDur) % effSlotDur / effSlotDur;
    const liveAnalyser = (state.engine && (state.engine.specAnalyser || state.engine.analyser)) || null;
    const livePlaying = state.playing || !!(wtSynth && wtSynth.isSounding);
    kbBench.drawLiveStage(hctx, hero.width, hero.height, dpr, {
      slot: state.slots[activeIdx] || state.slots[0] || null,
      slotFrac: state.playing ? slotFrac : 0,
      playing: livePlaying,
      analyser: liveAnalyser,
      sr: state.engine ? state.engine.sampleRate : SR,
      colormap: bench.colormap,
      gamma: bench.gamma,
      lowDb: bench.lowDb,
      highDb: bench.highDb,
      gateDb: bench.gateDb,
      freqAxis: bench.freqScale === "auto" ? state.freqAxis : bench.freqScale,
      fMinHz: state.fMinHz,
      fMaxHz: state.fMaxHz,
      pitchRatio: state.engine ? state.engine.pitchRatio : 1,
      nowTs: nowTs || performance.now(),
    });
    return;
  }
  if (state.stageView === "flipbook") {
    renderFlipbookStage();
    return;
  }

  const { dpr, rulerR, rulerB, plotW, plotH } = getHeroLayout();
  hctx.fillStyle = "#05070a";
  hctx.fillRect(0, 0, hero.width, hero.height);

  const specAlpha = bench.blend / 100;
  const pcmAlpha = 1 - specAlpha;

  // 1. Spectrogram layer (Model or STFT)
  if (specAlpha > 0.004) {
    hctx.save();
    hctx.globalAlpha = specAlpha;
    hctx.imageSmoothingEnabled = true;

    if (state.stageView === "stft") {
      if (stftCache && stftCanvas.width > 0 && stftCanvas.height > 0) {
        // Map cached STFT smoothly during live wheel zoom before crisp recompute lands
        const cx0 = stftCache.x0, cx1 = stftCache.x1;
        const cy0 = stftCache.y0, cy1 = stftCache.y1;
        const cSpanX = Math.max(1e-9, cx1 - cx0);
        const cSpanY = Math.max(1e-9, cy1 - cy0);
        const vSpanX = Math.max(1e-9, view.x1 - view.x0);
        const vSpanY = Math.max(1e-9, view.y1 - view.y0);
        const dx = ((cx0 - view.x0) / vSpanX) * plotW;
        const dw = (cSpanX / vSpanX) * plotW;
        const dy = ((view.y1 - cy1) / vSpanY) * plotH;
        const dh = (cSpanY / vSpanY) * plotH;
        hctx.beginPath();
        hctx.rect(0, 0, plotW, plotH);
        hctx.clip();
        hctx.drawImage(stftCanvas, dx, dy, dw, dh);
      } else {
        drawHudPill("computing dBFS STFT…", 10 * dpr, 10 * dpr, dpr, "#6ef2b0");
      }
    } else if (off.width > 0 && off.height > 0) {
      const sx = view.x0 * off.width;
      const sw = Math.max(1e-6, (view.x1 - view.x0) * off.width);
      const sy = (1 - view.y1) * off.height;
      const sh = Math.max(1e-6, (view.y1 - view.y0) * off.height);
      hctx.drawImage(off, sx, sy, sw, sh, 0, 0, plotW, plotH);
    }
    hctx.restore();
  }

  // 2. PCM Waveform / Chime-Floor sample dots layer
  if (pcmAlpha > 0.004) {
    const boosted = bench.blend === 0 ? 1 : Math.min(1, pcmAlpha * 1.15 + 0.12);
    drawPcmLayer(plotW, plotH, dpr, boosted);
  }

  // 3. Even measure gridlines + Hz/time rulers
  if (bench.showGrid) {
    drawGridAndRulers(plotW, plotH, rulerR, rulerB, dpr);
  }

  // 4. Playhead + hover crosshair + telemetry
  drawPlayheadAndHud(plotW, plotH, dpr);
}

/** Static "score": the whole timeline as it will look in a spectrogram. */
function renderScore() {
  if (!offCtx) return;
  const W = off.width, H = off.height;
  offCtx.fillStyle = "#05070a";
  offCtx.fillRect(0, 0, W, H);
  if (!state.planes.length) return;
  const total = state.planes.length * state.cols;
  for (let s = 0; s < state.planes.length; s++) {
    const plane = state.planes[s];
    const cosPlane = state.cosPlanes && state.cosPlanes[s] ? state.cosPlanes[s] : null;
    for (let c = 0; c < state.cols; c++) {
      const x = s * state.cols + c;
      if (x >= off.width) break;
      const vals = new Float32Array(H);
      for (let y = 0; y < H; y++) {
        const row = Math.min(state.rows - 1, Math.floor(((H - 1 - y) / H) * state.rows));
        const a = plane[row * state.cols + c];
        const b = cosPlane ? cosPlane[row * state.cols + c] : 0;
        vals[y] = cosPlane ? Math.min(1, Math.hypot(a, b)) : a;
      }
      offCtx.putImageData(columnImage(vals, H), x, 0);
    }
  }
  colX = Math.min(total, off.width);
}

function pushLiveColumn(ts) {
  const analyser = state.engine && state.engine.analyser;
  if (!analyser) return;
  const bins = analyser.frequencyBinCount;
  if (!state.freqData || state.freqData.length !== bins) state.freqData = new Float32Array(bins);
  analyser.getFloatFrequencyData(state.freqData);

  const H = off.height;
  const vals = new Float32Array(H);
  const fLo = state.fMinHz;
  const fHi = state.fMaxHz;
  const isLinear = state.freqAxis === "linear";
  for (let y = 0; y < H; y++) {
    const u = 1 - y / (H - 1);
    const f = isLinear ? (fLo + u * (fHi - fLo)) : (fLo * Math.pow(fHi / fLo, u));
    const bin = Math.min(bins - 1, Math.max(0, Math.round((f / (SR / 2)) * bins)));
    vals[y] = dbToNorm(state.freqData[bin], bench.lowDb, bench.highDb);
  }

  if (colX >= off.width) return; // the pass is complete
  offCtx.putImageData(columnImage(vals, H), colX, 0);
  colX++;
}

function heroLoop(ts) {
  requestAnimationFrame(heroLoop);
  renderHeroStage(ts);
}

// ---------------------------------------------------------------- filmstrip
function renderFilmstrip() {
  const strip = $("strip");
  strip.innerHTML = "";
  if (!state.slots.length) {
    strip.innerHTML = `<div class="empty">no slots yet — drop images or load the demo</div>`;
    return;
  }
  state.slots.forEach((s, i) => {
    const card = document.createElement("div");
    card.className = "card" + (i === state.selected ? " sel" : "");
    const hd = document.createElement("div");
    hd.className = "hd";
    hd.innerHTML = `<span>${pad2(i + 1)}</span><span>${(i * state.slotDur).toFixed(2)}s</span>`;
    card.appendChild(hd);

    const tile = planeTileCanvas(s.plane || new Float32Array(state.rows * state.cols), state.rows, state.cols);
    card.appendChild(tile);

    const ft = document.createElement("div");
    ft.className = "ft";
    const trimDb = state.trim ? db(state.trim[i]) : 0;
    ft.innerHTML = `<span>${s.name.slice(0, 12)}</span><span>${trimDb >= 0 ? "+" : ""}${trimDb.toFixed(1)}dB</span>`;
    card.appendChild(ft);

    const del = document.createElement("div");
    del.className = "del";
    del.textContent = "×";
    del.title = "remove";
    del.onclick = (ev) => {
      ev.stopPropagation();
      state.slots.splice(i, 1);
      state.selected = Math.max(0, Math.min(state.selected, state.slots.length - 1));
      scheduleRebuild(0);
    };
    card.appendChild(del);

    card.onclick = () => {
      state.selected = i;
      if (state.engine && state.timeline) {
        state.engine.seek((i + (state.preamble ? 1 : 0)) * (state.slotDur / state.speed));
        if (kbBench && kbBench.state.slotLock) {
          state.engine.setLiveSlot(i + (state.preamble ? 1 : 0));
        }
      }
      renderFilmstrip();
      updateTransport();
    };
    strip.appendChild(card);
  });
  const am = $("album-meta");
  if (am) am.textContent = `${state.slots.length} ${state.slots.length === 1 ? "clip" : "clips"}`;
}

function renderSourceList() {
  const list = $("src-list");
  list.innerHTML = "";
  state.slots.forEach((s, i) => {
    const row = document.createElement("div");
    row.className = "src";
    const c = document.createElement("canvas");
    c.width = 44; c.height = 26;
    const cx = c.getContext("2d");
    cx.drawImage((() => {
      const t = document.createElement("canvas");
      t.width = s.w; t.height = s.h;
      t.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(s.rgba), s.w, s.h), 0, 0);
      return t;
    })(), 0, 0, 44, 26);
    row.appendChild(c);
    const nm = document.createElement("div");
    nm.className = "nm";
    nm.textContent = s.name;
    nm.title = s.name;
    row.appendChild(nm);
    const x = document.createElement("div");
    x.className = "x";
    x.textContent = "×";
    x.onclick = () => {
      state.slots.splice(i, 1);
      state.selected = Math.max(0, Math.min(state.selected, state.slots.length - 1));
      scheduleRebuild(0);
    };
    row.appendChild(x);
    list.appendChild(row);
  });
  const sc = $("src-count");
  if (sc) sc.textContent = String(state.slots.length);
}

// ---------------------------------------------------------------- cover + payload
function buildRecipe() {
  return {
    schema: "stpg/1",
    engine: "worklet-additive",
    sampleRate: SR,
    profile: state.profile,
    freqAxis: state.freqAxis,
    fMinHz: state.fMinHz,
    fMaxHz: state.fMaxHz,
    condMode: state.condMode,
    quadrature: state.quadrature,
    preamble: state.preamble,
    pilots: state.pilots,
    speed: state.speed,
    rows: state.rows,
    cols: state.cols,
    slotDurS: state.slotDur,
    numSlots: state.slots.length,
    gain: state.gain,
    knee: KNEE,
    breathing: state.breathing,
    seed: hashSeed(),
    slots: state.slots.map((s) => s.name),
    trim: state.trim ? Array.from(state.trim).map((v) => Number(v.toFixed(4))) : [],
    calibrated: !!state.calib,
  };
}

function hashSeed() {
  let h = 2166136261 >>> 0;
  for (const s of state.slots) {
    for (let i = 0; i < s.name.length; i++) h = Math.imul(h ^ s.name.charCodeAt(i), 16777619);
  }
  return h >>> 0;
}

function densityOf() {
  if (!state.model) return 0.5;
  const p = state.model.predict();
  return Math.min(1, p.neffMean / Math.max(1, state.rows));
}

function brightnessOf() {
  if (!state.planes.length) return 0.5;
  let sum = 0, n = 0;
  for (const pl of state.planes) for (let i = 0; i < pl.length; i += 7) { sum += pl[i]; n++; }
  return Math.min(1, sum / Math.max(1, n));
}

function renderCoverPanel() {
  if (!state.slots.length) {
    $("payload").innerHTML = `<span class="muted">no payload yet</span>`;
    return;
  }
  const bytes = encodeLayer2({
    rows: state.rows, cols: state.cols, slotDurS: state.slotDur,
    numSlots: state.slots.length, gain: state.gain, knee: KNEE,
    brightness: brightnessOf(), density: densityOf(), seed: hashSeed(),
    breathing: state.breathing,
    linearAxis: state.freqAxis === "linear",
    outline: state.condMode === "outline" || state.condMode === "event" || state.condMode === "hybrid",
    quadrature: state.quadrature !== "off",
    pilots: state.pilots,
    trim: state.trim,
  });
  state.payloadBytes = bytes;

  const blocks = bytesToBlocks(bytes);
  const blank = new Float32Array(state.rows * state.cols);
  const tiles = state.slots.map((s) => planeTileCanvas(s.plane || blank, state.rows, state.cols));
  const colors = state.slots.map((s) => s.color);
  renderCover($("cover"), {
    blocks, tiles, colors,
    label: "STPG/1",
    info: `L2 · ${bytes.length} B · ${state.slots.length} slots`,
  });

  const dec = decodeLayer2(bytes);
  // Read the strip back out of what was actually drawn: this is the check that matters.
  const readBack = blocksToBytes(extractBlocks($("cover")));
  const identical = readBack.length === bytes.length && readBack.every((v, i) => v === bytes[i]);
  const readOk = identical && dec.ok;

  const recipe = buildRecipe();
  const l1 = JSON.stringify(recipe).length;
  $("payload").innerHTML = `
    <span>L1 · PNG tEXt (JSON)</span><b>${l1.toLocaleString()} B</b>
    <span>L2 · 8×8 macro-strip</span><b>${bytes.length} B · 512 bits</b>
    <span>cover read-back</span><b class="${readOk ? "ok" : ""}">${readOk ? "verified" : (dec.reason || "mismatch")}</b>
    <span>trim</span><b>${state.trim ? state.trim.length : 0} slots</b>
    <span>gain</span><b>${state.gain.toFixed(4)}</b>
  `;
  state.readBackOk = readOk;
  state.readBack = Array.from(readBack);
  const pill = $("payload-pill-text");
  if (pill) {
    pill.textContent = readOk
      ? `L2 Slot-0 Verified · ${bytes.length} B · CRC16 OK`
      : `L2 Slot-0 · ${bytes.length} B · ${dec.reason || "check"}`;
  }
}

// ---------------------------------------------------------------- meters + transport
function updateMeters() {
  if (!state.model) {
    $("lvl").innerHTML = `<span class="muted">no content</span>`;
    return;
  }
  const p = state.model.predict();
  const peakEst = state.calib ? state.calib.peak : CREST_MAX * p.rms;
  const src = state.calib ? "measured" : "est";
  $("lvl").innerHTML = `
    <span>level <b>${p.rmsDb.toFixed(1)} dB</b></span>
    <span>peak ${src} <b>${db(peakEst).toFixed(1)} dB</b></span>
    <span>crest <b>${(peakEst / Math.max(p.rms, 1e-9)).toFixed(2)}</b></span>
    <span>gain <b>${state.gain.toFixed(4)}</b></span>`;

  const effSlotDur = state.slotDur / state.speed;
  const budget = gaborBudget({
    rows: state.rows, cols: state.cols, slotDur: effSlotDur,
    fMinHz: state.fMinHz, fMaxHz: state.fMaxHz, bandwidthHz: state.bandwidthHz,
  });
  const colsPerSec = budget.colsPerSec;
  const limit = budget.maxColsPerSec;
  const over = !budget.withinLimit;
  $("bw-label").textContent = `${colsPerSec.toFixed(1)} cols/s`;
  $("bw-fill").style.width = `${Math.min(100, budget.utilization * 100)}%`;
  document.querySelector(".bw").classList.toggle("over", over);
  $("bw-label").title = `rows × cols/s <= ${Math.round(budget.bandwidthHz)} Hz (limit ${limit.toFixed(1)} cols/s at ${state.rows} rows)`;
  const fillPct = Math.round(state.fillRatio * 100);
  const bandLabel = `${Math.round(state.fMinHz)}–${(state.fMaxHz / 1000).toFixed(1)}kHz ${state.freqAxis}`;
  $("grid-meta").textContent = `${state.rows}×${state.cols} · ${bandLabel} · ${fillPct}% fill`;
  const totalSlots = state.planes.length || state.slots.length;
  $("stage-meta").textContent = state.slots.length
    ? `${state.slots.length} slots${state.preamble ? " + L2" : ""} · ${(totalSlots * effSlotDur).toFixed(2)} s · ${state.speed}×`
    : "no source";
}

function fmtTimecode(s) {
  const sec = Math.max(0, Number(s) || 0);
  const m = Math.floor(sec / 60);
  const rem = sec - m * 60;
  return `${String(m).padStart(2, "0")}:${rem.toFixed(3).padStart(6, "0")}`;
}

function updateTransport() {
  const e = state.engine;
  const dur = e ? e.duration : 0;
  const pos = e ? e.position : 0;
  $("time").textContent = `${fmtTime(pos)} / ${fmtTime(dur)}`;
  const tc = $("time-tc");
  if (tc) tc.textContent = fmtTimecode(pos);
  const effSlot = Math.max(1e-4, state.slotDur / Math.max(1e-4, state.speed));
  const slotFloat = pos / effSlot;
  const barNum = Math.floor(slotFloat) + 1;
  const beatNum = Math.floor((slotFloat - Math.floor(slotFloat)) * 4) + 1;
  const tb = $("time-bar");
  if (tb) tb.textContent = `BAR ${String(barNum).padStart(2, "0")}.${beatNum}`;
  const rpm = $("time-rpm");
  if (rpm) {
    const cps = state.cols / effSlot;
    rpm.textContent = `${Math.round(SR / 1000)} kHz · ${cps.toFixed(cps >= 100 ? 0 : 1)} cols/s`;
  }
  $("seek-fill").style.width = dur > 0 ? `${(pos / dur) * 100}%` : "0%";
  $("btn-play").textContent = state.playing ? "❚❚" : "▶";
  $("btn-play").classList.toggle("on", state.playing);
  const badge = $("state-badge");
  badge.textContent = state.playing ? "playing" : (dur > 0 ? "ready" : "empty");
  badge.className = "badge" + (state.playing ? " playing" : (dur > 0 ? "" : " warn"));
  const mv = $("master-vbar");
  if (mv && state.model) {
    const p = state.model.predict();
    mv.style.height = `${Math.max(12, Math.min(100, dbToMeterPct(p.rmsDb))).toFixed(0)}%`;
  }
  if (oscRack && dur > 0) {
    oscRack.setTimelinePos(pos / dur);
    for (let i = 0; i < wtBank.length; i++) {
      if (oscRack.oscs[i] && oscRack.oscs[i].sync) {
        wtBank[i].wtPos = oscRack.oscs[i].wtPos;
      }
    }
    if (wtSynth && wtSynth.isSounding) wtSynth.refreshAll();
  }
  renderOverviewMinimap();
}

// ---------------------------------------------------------------- 4-Oscillator 3D Stacks + Wavetable Bank
function averageSlotSpectrum(plane, rows, cols) {
  const spec = new Float32Array(rows);
  if (!plane || !rows || !cols) return spec;
  const invC = 1 / cols;
  for (let p = 0; p < rows; p++) {
    let acc = 0;
    const offR = p * cols;
    for (let c = 0; c < cols; c++) acc += plane[offR + c] || 0;
    spec[p] = acc * invC;
  }
  return spec;
}

function refreshOscRackStacks() {
  if (!oscRack || !state.planes.length) return;
  const nSlots = state.planes.length;
  const rows = state.rows;
  const cols = state.cols;
  const startIdx = state.preamble && nSlots > 1 ? 1 : 0;
  const count = Math.max(1, nSlots - startIdx);
  const stackCount = Math.min(14, Math.max(6, count));

  const stack1 = []; // OSC 1: +cos Sustain (Carrier spectrum across timeline)
  const stack2 = []; // OSC 2: +sin Grain (Inter-slot transient / quadrature edge)
  const stack3 = []; // OSC 3: I/Q Overlap (BitWave hex / 4-bit quantized contour)
  const stack4 = []; // OSC 4: -cos Brake (Drop-off / Derived Bus Z residual)

  const slotSpecs = [];
  for (let k = 0; k < stackCount; k++) {
    const s = startIdx + Math.min(count - 1, Math.floor((k / Math.max(1, stackCount - 1)) * (count - 1)));
    slotSpecs.push(averageSlotSpectrum(state.planes[s], rows, cols));
  }

  for (let k = 0; k < stackCount; k++) {
    const cur = slotSpecs[k];
    const prev = k > 0 ? slotSpecs[k - 1] : cur;

    // OSC 1: Carrier (+cos)
    const w1 = spectrumToWaveSlice(cur, 48, { quad: "cos", polarity: 1 });
    stack1.push(w1);

    // OSC 2: Rising edge / onset grain (+sin)
    const rise = new Float32Array(rows);
    for (let p = 0; p < rows; p++) rise[p] = Math.max(0, cur[p] - prev[p] * 0.65);
    stack2.push(spectrumToWaveSlice(rise, 48, { quad: "sin", polarity: 1 }));

    // OSC 3: BitWave / 4-bit quantized stepped wave (or actual imported BitWave nibbles!)
    const slotObj = state.slots[Math.min(state.slots.length - 1, Math.floor((k / Math.max(1, stackCount - 1)) * Math.max(0, state.slots.length - 1)))];
    if (slotObj && slotObj.vector && typeof slotObj.vector.hex === "string" && slotObj.vector.hex.length >= 4) {
      const hex = slotObj.vector.hex.replace(/^0x/i, "");
      const w3 = new Float32Array(48);
      for (let i = 0; i < 48; i++) {
        const nib = parseInt(hex[Math.floor((i / 48) * hex.length)], 16);
        w3[i] = Number.isFinite(nib) ? ((nib - 8) / 8) : 0;
      }
      stack3.push(w3);
    } else {
      const levels = Math.max(2, Math.min(16, (1 << Math.min(4, tracks.bits)) - 1));
      const w3 = new Float32Array(48);
      for (let i = 0; i < 48; i++) {
        const q = Math.round(w1[i] * (levels * 0.5)) / (levels * 0.5);
        w3[i] = w1[i] * (1 - tracks.kappa) + q * tracks.kappa;
      }
      stack3.push(w3);
    }

    // OSC 4: Drop-off edge brake (-cos) or Bus Z residual
    const drop = new Float32Array(rows);
    for (let p = 0; p < rows; p++) drop[p] = Math.max(0, prev[p] - cur[p] * 0.65);
    const w4 = spectrumToWaveSlice(drop, 48, { quad: "cos", polarity: -1 });
    stack4.push(w4);
  }

  const stacks = [stack1, stack2, stack3, stack4];
  const tags = [`${count}f`, "Δ+", `${tracks.bits}b`, "Ø"];
  for (let idx = 0; idx < 4; idx++) {
    if (wtBank[idx] && wtBank[idx].custom) {
      oscRack.setStack(idx, wtBank[idx].frames, `${wtBank[idx].frames.length}f·WT`);
    } else {
      if (wtBank[idx]) {
        wtBank[idx].frames = stacks[idx].map((s) => resampleFrame(s, FRAME_SIZE));
        wtBank[idx].activeFrame = Math.min(wtBank[idx].activeFrame, wtBank[idx].frames.length - 1);
      }
      oscRack.setStack(idx, stacks[idx], tags[idx]);
    }
  }
  if (wtSynth) wtSynth.setBank(wtBank);
  if (oscEditor && oscEditor.isOpen()) oscEditor.refresh();
}

function captureTimelineFramesForOsc(oscIdx) {
  if (!state.planes.length) return null;
  const nSlots = state.planes.length;
  const rows = state.rows;
  const cols = state.cols;
  const startIdx = state.preamble && nSlots > 1 ? 1 : 0;
  const count = Math.max(1, nSlots - startIdx);
  const stackCount = Math.min(24, count);
  const quad = oscIdx === 1 ? "sin" : "cos";
  const polarity = oscIdx === 3 ? -1 : 1;
  const frames = [];
  for (let k = 0; k < stackCount; k++) {
    const s = startIdx + Math.min(count - 1, Math.floor((k / Math.max(1, stackCount - 1)) * (count - 1)));
    const spec = averageSlotSpectrum(state.planes[s], rows, cols);
    const wave48 = spectrumToWaveSlice(spec, 64, { quad, polarity });
    frames.push(resampleFrame(wave48, FRAME_SIZE));
  }
  return frames;
}

function sendOscFramesToTimeline(oscIdx, osc, { domain = "spectrum" } = {}) {
  const spec = DEFAULT_OSC_SPECS[oscIdx % DEFAULT_OSC_SPECS.length];
  const baked = framesToTimelineRGBA(osc.frames, {
    w: 240,
    h: 160,
    domain,
    accentRgb: spec.rgb,
  });
  state.slots = baked.map((fr, i) => ({
    name: `${osc.id.replace(/\s+/g, "").toLowerCase()}_f${String(i + 1).padStart(2, "0")}.png`,
    rgba: fr.rgba,
    w: fr.w,
    h: fr.h,
    vector: { hex: fr.hex, domain },
  }));
  state.selected = 0;
  state.sourceKind = "files";
  $("proj").textContent = `${osc.id} (${baked.length}f ${domain})`;
  $("export-note").textContent = `baked ${osc.id} (${baked.length}f ${domain}) onto timeline`;
  scheduleRebuild(0);
}

function renderOverviewMinimap() {
  const cv = $("overview-canvas");
  if (!cv) return;
  const r = cv.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.max(1, Math.round(r.width * dpr));
  const H = Math.max(1, Math.round(r.height * dpr));
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  const g = cv.getContext("2d");
  g.fillStyle = "#03060a";
  g.fillRect(0, 0, W, H);

  if (off && off.width > 0 && off.height > 0) {
    g.save();
    g.globalAlpha = 0.72;
    g.drawImage(off, 0, 0, off.width, off.height, 0, 0, W, H);
    g.restore();
  }

  // Dim outside active viewport [view.x0 .. view.x1]
  const vx0 = Math.round(view.x0 * W);
  const vx1 = Math.round(view.x1 * W);
  g.fillStyle = "rgba(3, 6, 10, 0.62)";
  if (vx0 > 0) g.fillRect(0, 0, vx0, H);
  if (vx1 < W) g.fillRect(vx1, 0, W - vx1, H);

  // Glowing zoom bracket (Nota / RX style)
  g.strokeStyle = "rgba(158, 240, 255, 0.78)";
  g.lineWidth = Math.max(1.2, 1.4 * dpr);
  g.strokeRect(vx0 + 0.5, 0.5, Math.max(6, vx1 - vx0 - 1), H - 1);
  g.fillStyle = "rgba(158, 240, 255, 0.9)";
  g.fillRect(vx0, 0, Math.max(2, 2.5 * dpr), H);
  g.fillRect(Math.max(vx0 + 4, vx1 - 2.5 * dpr), 0, Math.max(2, 2.5 * dpr), H);

  // Playhead vertical marker
  const dur = totalDurationSec();
  if (dur > 0 && state.engine) {
    const px = Math.round((state.engine.position / dur) * W) + 0.5;
    g.strokeStyle = "#6ef2b0";
    g.lineWidth = Math.max(1.2, 1.5 * dpr);
    g.beginPath();
    g.moveTo(px, 0);
    g.lineTo(px, H);
    g.stroke();
  }
}

function renderTrackWaves() {
  const bus = tracks.busResult;
  const specs = [
    ["trk-wave-a", bus ? bus.A : state.pcm, "#42d4eb", "rgba(66,212,235,0.16)", false],
    ["trk-wave-b", bus ? bus.B : null, "#f5a623", "rgba(245,166,35,0.16)", true],
    ["trk-wave-z", bus ? bus.Z : null, "#f2647d", "rgba(242,100,125,0.16)", false],
  ];
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  for (const [id, samples, stroke, fill, stepped] of specs) {
    const cv = $(id);
    if (!cv) continue;
    const r = cv.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const W = Math.max(1, Math.round(r.width * dpr));
    const H = Math.max(1, Math.round(r.height * dpr));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const g = cv.getContext("2d");
    g.fillStyle = "rgba(4, 7, 12, 0.85)";
    g.fillRect(0, 0, W, H);

    // Subtle colored clip outline
    g.strokeStyle = fill;
    g.lineWidth = 1;
    g.strokeRect(0.5, 0.5, W - 1, H - 1);

    const mid = H * 0.5;
    g.strokeStyle = "rgba(164, 198, 214, 0.12)";
    g.beginPath();
    g.moveTo(0, mid);
    g.lineTo(W, mid);
    g.stroke();

    if (samples && samples.length > 0) {
      const bins = Math.min(W, 240);
      const step = samples.length / bins;
      g.strokeStyle = stroke;
      g.fillStyle = fill;
      g.lineWidth = Math.max(1, 1.15 * dpr);
      g.beginPath();
      for (let x = 0; x < bins; x++) {
        const s0 = Math.floor(x * step);
        const s1 = Math.max(s0 + 1, Math.min(samples.length, Math.floor((x + 1) * step)));
        let hi = -1, lo = 1;
        const inc = Math.max(1, Math.floor((s1 - s0) / 16));
        for (let i = s0; i < s1; i += inc) {
          const v = samples[i];
          if (v > hi) hi = v;
          if (v < lo) lo = v;
        }
        const px = (x / (bins - 1)) * W;
        const yHi = mid - hi * (H * 0.42);
        const yLo = mid - lo * (H * 0.42);
        g.moveTo(px, yHi);
        g.lineTo(px, yLo);
      }
      g.stroke();
    } else if (state.planes.length) {
      // Clean analytical energy preview before offline PCM calibration lands
      const n = state.planes.length * state.cols;
      g.strokeStyle = stroke;
      g.lineWidth = Math.max(1, 1.25 * dpr);
      g.beginPath();
      for (let x = 0; x < W; x += Math.max(2, Math.round(stepped ? 10 * dpr : 3 * dpr))) {
        const frac = x / Math.max(1, W - 1);
        const idx = Math.min(n - 1, Math.floor(frac * n));
        const s = Math.floor(idx / state.cols);
        const c = idx % state.cols;
        const pl = state.planes[s];
        let acc = 0;
        if (pl) {
          const stride = Math.max(1, Math.floor(state.rows / 32));
          for (let p = 0; p < state.rows; p += stride) acc += pl[p * state.cols + c] || 0;
          acc /= Math.ceil(state.rows / stride);
        }
        const amp = Math.min(0.88, acc * 2.2) * (H * 0.42);
        const y = mid + (stepped ? (Math.round(Math.sin(frac * 24) * 3) / 3) * amp : Math.sin(frac * 70) * amp);
        if (x === 0) g.moveTo(x, y);
        else if (stepped) { g.lineTo(x, y); }
        else g.lineTo(x, y);
      }
      g.stroke();
    }
  }
}

function tick() {
  requestAnimationFrame(tick);
  updateTransport();
}

function togglePlay() {
  if (!state.engine || !state.timeline) return;
  if (state.playing) {
    if (kbBench && state.engine.liveMode) kbBench.releaseAll();
    state.engine.pause();
    state.playing = false;
  } else {
    // Keep the crisp Model spectrogram intact on play (do not wipe to black!).
    state.engine.setLoop(state.stageView === "flipbook" && flip.loop);
    state.engine.play();
    state.playing = true;
    lastColAt = 0;
  }
  updateTransport();
  publishState();
}

// ---------------------------------------------------------------- exports
async function canvasToPngBytes(canvas) {
  const blob = await new Promise((r) => canvas.toBlob(r, "image/png"));
  return new Uint8Array(await blob.arrayBuffer());
}

async function exportWav() {
  if (!state.timeline) return;
  setBusy(true, "rendering WAV…");
  await new Promise((r) => setTimeout(r, 16));
  let audio = renderOffline(state.timeline, { sampleRate: SR, gain: state.gain, kneeThreshold: KNEE });
  const bits = preflight.bitDepth;
  if (bits < 24 || preflight.dcBlock) {
    audio = applyDitherAndShape(audio, {
      bitDepth: bits,
      dither: preflight.dither,
      shaping: preflight.shaping,
      sr: SR,
      dcBlock: preflight.dcBlock,
    }).output;
  }
  const wavBits = bits <= 16 ? 16 : 24;
  const wav = encodeWavMono(audio, SR, wavBits);
  setBusy(false);
  download(new Blob([wav], { type: "audio/wav" }), `spectral_${state.slots.length}slots_${bits}b_${Date.now()}.wav`);
  const tag = bits < 24 ? `${bits}b ${preflight.dither}/${preflight.shaping}` : "24-bit";
  $("export-note").textContent = `WAV (${tag}) · ${(wav.length / 1024 / 1024).toFixed(2)} MB · ${(audio.length / SR).toFixed(2)} s`;
}

async function exportMp3() {
  if (!state.timeline) return;
  if (!window.lamejs) { $("export-note").textContent = "lamejs not loaded — cannot encode MP3"; return; }
  const kbps = preflight.kbps || 192;
  setBusy(true, `rendering + encoding MP3 ${kbps}k…`);
  await new Promise((r) => setTimeout(r, 16));
  try {
    let audio = renderOffline(state.timeline, { sampleRate: SR, gain: state.gain, kneeThreshold: KNEE });
    if (preflight.dcBlock) {
      audio = applyDitherAndShape(audio, { bitDepth: 24, dither: "off", shaping: "none", sr: SR, dcBlock: true }).output;
    }
    const mp3 = encodeAudioToMp3(audio, SR, kbps, window.lamejs);
    if (preflight.jpegDiff) {
      preflight.jpegDiff = false;
      renderCoverPanel();
    }
    const png = await canvasToPngBytes($("cover"));
    const tagged = injectPngTextChunk(png, "stpg", JSON.stringify(buildRecipe()));
    const chapters = state.slots.map((s, i) => ({
      startMs: Math.round((i + (state.preamble ? 1 : 0)) * (state.slotDur / state.speed) * 1000),
      endMs: Math.round((i + 1 + (state.preamble ? 1 : 0)) * (state.slotDur / state.speed) * 1000),
      title: `${pad2(i + 1)}_${s.name}`,
    }));
    const full = attachId3v2ToMp3(mp3, {
      coverPngBytes: tagged,
      title: "Spectral Studio",
      album: "SPTG",
      chapters,
    });
    download(new Blob([full], { type: "audio/mpeg" }), `spectral_${state.slots.length}slots_${kbps}k_${Date.now()}.mp3`);
    $("export-note").textContent = `MP3 ${kbps}k + APIC cartridge · ${(full.length / 1024).toFixed(0)} KB`;
  } catch (err) {
    $("export-note").textContent = `MP3 failed: ${err.message || err}`;
  }
  setBusy(false);
}

async function exportCover() {
  if (!state.slots.length) return;
  const png = await canvasToPngBytes($("cover"));
  const withText = injectPngTextChunk(png, "stpg", JSON.stringify(buildRecipe()));
  download(new Blob([withText], { type: "image/png" }), `spectral_cover_${Date.now()}.png`);
  $("export-note").textContent = `cover PNG · ${(withText.length / 1024).toFixed(0)} KB (L1 tEXt embedded)`;
}

function exportRecipeJson() {
  if (!state.slots.length) return;
  const blob = new Blob([JSON.stringify(buildRecipe(), null, 2)], { type: "application/json" });
  download(blob, `spectral_recipe_${Date.now()}.json`);
  $("export-note").textContent = "recipe JSON saved";
}

// ---------------------------------------------------------------- wiring
function setStageViewMode(mode) {
  state.stageView = mode;
  $("tab-spec").classList.toggle("on", mode === "spectrogram");
  $("tab-spec").setAttribute("aria-selected", String(mode === "spectrogram"));
  $("tab-stft").classList.toggle("on", mode === "stft");
  $("tab-stft").setAttribute("aria-selected", String(mode === "stft"));
  $("tab-flip").classList.toggle("on", mode === "flipbook");
  $("tab-flip").setAttribute("aria-selected", String(mode === "flipbook"));
  if ($("tab-live")) {
    $("tab-live").classList.toggle("on", mode === "live");
    $("tab-live").setAttribute("aria-selected", String(mode === "live"));
  }
  const hideBenchCtls = mode === "flipbook" || mode === "live";
  $("blend-ctl").classList.toggle("hidden", hideBenchCtls);
  $("btn-grid").classList.toggle("hidden", hideBenchCtls);
  $("btn-spec-settings").classList.toggle("hidden", false);
  if ($("flip-ctls")) $("flip-ctls").classList.toggle("hidden", mode !== "flipbook");
  if (state.engine) state.engine.setLoop(mode === "flipbook" && flip.loop);
  if (mode === "stft") {
    schedulePcmAnalysis(10);
  }
}

function syncBenchModalFromState() {
  $("spec-fft").value = String(bench.fftSize);
  $("spec-window").value = bench.windowName;
  $("spec-kaiser").value = String(bench.kaiserBeta);
  $("spec-kaiser-val").textContent = bench.kaiserBeta.toFixed(1);
  $("spec-kaiser-row").classList.toggle("hidden", bench.windowName !== "kaiser");
  $("spec-fscale").value = bench.freqScale;
  $("spec-reassign").checked = !!bench.reassign;
  $("spec-grid-chk").checked = !!bench.showGrid;
  $("spec-cmap").value = bench.colormap;
  $("spec-gamma").value = String(bench.gamma);
  $("spec-gamma-val").textContent = bench.gamma.toFixed(2);
  $("spec-low").value = String(bench.lowDb);
  $("spec-low-val").textContent = `${bench.lowDb} dB`;
  $("spec-high").value = String(bench.highDb);
  $("spec-high-val").textContent = `${bench.highDb >= 0 ? "+" : ""}${bench.highDb} dB`;
  $("spec-gate").value = String(bench.gateDb);
  $("spec-gate-val").textContent = bench.gateDb <= bench.lowDb ? "off" : `${bench.gateDb} dB`;
  $("btn-grid").classList.toggle("on", !!bench.showGrid);
  $("btn-grid").setAttribute("aria-pressed", String(!!bench.showGrid));
  $("inp-blend").value = String(bench.blend);
}

function openSpecModal() {
  syncBenchModalFromState();
  $("spec-modal").classList.remove("hidden");
}
function closeSpecModal() {
  $("spec-modal").classList.add("hidden");
}

function bindHeroInteractions() {
  const toCanvasCoords = (e) => {
    const r = hero.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    return { x: (e.clientX - r.left) * dpr, y: (e.clientY - r.top) * dpr };
  };

  hero.addEventListener("wheel", (e) => {
    if (state.stageView === "flipbook") return;
    e.preventDefault();
    const { x, y } = toCanvasCoords(e);
    const { plotW, plotH } = getHeroLayout();
    const factor = Math.exp(Math.max(-0.5, Math.min(0.5, e.deltaY * 0.0018)));
    const overRightRuler = x > plotW;

    if (e.shiftKey || overRightRuler) {
      // Y-axis (Hz) zoom anchored at cursor Y
      const u = Math.max(0, Math.min(1, 1 - y / plotH));
      const anchor = view.y0 + u * (view.y1 - view.y0);
      const curSpan = view.y1 - view.y0;
      const nextSpan = Math.max(0.015, Math.min(1, curSpan * factor));
      let ny0 = anchor - u * nextSpan;
      let ny1 = ny0 + nextSpan;
      if (ny0 < 0) { ny1 -= ny0; ny0 = 0; }
      if (ny1 > 1) { ny0 = Math.max(0, ny0 - (ny1 - 1)); ny1 = 1; }
      view.y0 = ny0;
      view.y1 = ny1;
    } else {
      // X-axis (Chime-Floor time) zoom anchored at cursor X down to individual sample dots
      const u = Math.max(0, Math.min(1, x / plotW));
      const anchor = view.x0 + u * (view.x1 - view.x0);
      const pcmLen = Math.max(1024, state.pcm ? state.pcm.length : Math.round(totalDurationSec() * state.pcmSr));
      const minSpan = Math.min(0.05, 8 / pcmLen);
      const curSpan = view.x1 - view.x0;
      const nextSpan = Math.max(minSpan, Math.min(1, curSpan * factor));
      let nx0 = anchor - u * nextSpan;
      let nx1 = nx0 + nextSpan;
      if (nx0 < 0) { nx1 -= nx0; nx0 = 0; }
      if (nx1 > 1) { nx0 = Math.max(0, nx0 - (nx1 - 1)); nx1 = 1; }
      view.x0 = nx0;
      view.x1 = nx1;
    }

    syncZoomBadge();
    if (state.stageView === "stft") scheduleStftRender(45);
    if (bench.blend < 100 && state.pcmDirty) schedulePcmAnalysis(10);
  }, { passive: false });

  hero.addEventListener("pointerdown", (e) => {
    if (state.stageView === "flipbook" || e.button !== 0) return;
    const { x, y } = toCanvasCoords(e);
    pointer.dragging = true;
    pointer.moved = false;
    pointer.startX = x;
    pointer.startY = y;
    pointer.startView = { ...view };
    hero.setPointerCapture(e.pointerId);
    if (benchTool === "marquee" && benchExpanded) {
      const { plotW, plotH } = getHeroLayout();
      const fx = view.x0 + Math.max(0, Math.min(1, x / plotW)) * (view.x1 - view.x0);
      const fy = view.y0 + Math.max(0, Math.min(1, 1 - y / plotH)) * (view.y1 - view.y0);
      selectionBox = { x0: fx, x1: fx, y0: fy, y1: fy };
      return;
    }
    if (isZoomed()) hero.classList.add("panning");
  });

  hero.addEventListener("pointermove", (e) => {
    const { x, y } = toCanvasCoords(e);
    pointer.inside = true;
    pointer.x = x;
    pointer.y = y;

    if (!pointer.dragging || !pointer.startView || state.stageView === "flipbook") return;
    const dx = x - pointer.startX;
    const dy = y - pointer.startY;
    if (Math.hypot(dx, dy) > 4) pointer.moved = true;

    if (benchTool === "marquee" && benchExpanded && selectionBox) {
      const { plotW, plotH } = getHeroLayout();
      const fx0 = view.x0 + Math.max(0, Math.min(1, pointer.startX / plotW)) * (view.x1 - view.x0);
      const fx1 = view.x0 + Math.max(0, Math.min(1, x / plotW)) * (view.x1 - view.x0);
      const fy0 = view.y0 + Math.max(0, Math.min(1, 1 - pointer.startY / plotH)) * (view.y1 - view.y0);
      const fy1 = view.y0 + Math.max(0, Math.min(1, 1 - y / plotH)) * (view.y1 - view.y0);
      selectionBox = {
        x0: Math.min(fx0, fx1),
        x1: Math.max(fx0, fx1),
        y0: Math.min(fy0, fy1),
        y1: Math.max(fy0, fy1),
      };
      return;
    }

    if (!isZoomed()) return;

    const { plotW, plotH } = getHeroLayout();
    const sv = pointer.startView;
    const spanX = sv.x1 - sv.x0;
    const spanY = sv.y1 - sv.y0;
    let nx0 = sv.x0 - (dx / plotW) * spanX;
    nx0 = Math.max(0, Math.min(1 - spanX, nx0));
    let ny0 = sv.y0 + (dy / plotH) * spanY;
    ny0 = Math.max(0, Math.min(1 - spanY, ny0));
    view.x0 = nx0;
    view.x1 = nx0 + spanX;
    view.y0 = ny0;
    view.y1 = ny0 + spanY;
    renderOverviewMinimap();
    if (state.stageView === "stft") scheduleStftRender(45);
  });

  const endDrag = (e) => {
    if (!pointer.dragging) return;
    const wasMoved = pointer.moved;
    pointer.dragging = false;
    pointer.startView = null;
    hero.classList.remove("panning");
    try { hero.releasePointerCapture(e.pointerId); } catch (_) {}

    // Click without drag seeks playhead cleanly
    if (!wasMoved && !state.externalAudio && state.engine && state.timeline && state.stageView !== "flipbook") {
      const { x } = toCanvasCoords(e);
      const { plotW } = getHeroLayout();
      if (x >= 0 && x <= plotW) {
        const frac = view.x0 + (x / plotW) * (view.x1 - view.x0);
        state.engine.seek(Math.max(0, Math.min(state.engine.duration, frac * state.engine.duration)));
        updateTransport();
      }
    }
  };

  hero.addEventListener("pointerup", endDrag);
  hero.addEventListener("pointercancel", endDrag);
  hero.addEventListener("pointerleave", () => { pointer.inside = false; });
  hero.addEventListener("dblclick", () => {
    if (state.stageView !== "flipbook") resetViewZoom();
  });
}

function bind() {
  $("btn-open").onclick = () => fileInput.click();
  if ($("btn-text-card")) {
    $("btn-text-card").onclick = () => {
      loadDefaultTextCard();
      if (kbBench) kbBench.setCollapsed(false);
      document.body.classList.remove("kb-collapsed");
    };
  }
  window.addEventListener("paste", (e) => {
    const active = document.activeElement;
    if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) return;
    const dt = e.clipboardData;
    if (!dt) return;
    const items = Array.from(dt.items || []);
    const imgItem = items.find((it) => it.type && it.type.startsWith("image/"));
    if (imgItem) {
      const blob = imgItem.getAsFile();
      if (blob) {
        e.preventDefault();
        handlePastedBlob(blob, `screenshot_${Date.now() % 10000}.png`);
      }
    }
  });
  $("btn-demo").onclick = () => {
    loadDemo(24, { videoMode: true });
  };
  document.querySelectorAll("[data-fmode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      flip.mode = btn.dataset.fmode;
      document.querySelectorAll("[data-fmode]").forEach((b) => b.classList.toggle("on", b === btn));
    });
  });
  document.querySelectorAll("[data-fps]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const fps = Number(btn.dataset.fps) || 8;
      document.querySelectorAll("[data-fps]").forEach((b) => b.classList.toggle("on", b === btn));
      if (fps === 4) { state.slotDur = 0.25; state.speed = 1; }
      else if (fps === 8) { state.slotDur = 0.125; state.speed = 1; }
      else if (fps === 12) { state.slotDur = 0.125; state.speed = 1.5; }
      syncControlsFromState();
      clearFlipCaches();
      scheduleRebuild(0);
    });
  });
  if ($("btn-flip-loop")) {
    $("btn-flip-loop").onclick = () => {
      flip.loop = !flip.loop;
      $("btn-flip-loop").classList.toggle("on", flip.loop);
      $("btn-flip-loop").setAttribute("aria-pressed", String(flip.loop));
      if (state.engine) state.engine.setLoop(state.stageView === "flipbook" && flip.loop);
    };
  }
  $("btn-tuning-fork").onclick = () => loadTuningFork();
  $("btn-bitwave").onclick = () => {
    const raw = window.prompt(
      "Paste a BitWave hex register (e.g. 8ADEFEDA85210125), .bitwave.json, chime-triad/1, or stpg-vec/1 JSON:",
      CANONICAL_SIN_HEX
    );
    if (raw && raw.trim()) loadTriadInput(raw.trim());
  };
  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = "image/png,image/jpeg,image/webp,application/json,.json,.bitwave,audio/wav,.wav,audio/*";
  fileInput.multiple = true;
  fileInput.onchange = () => { if (fileInput.files.length) addFiles(fileInput.files); fileInput.value = ""; };

  $("drop").onclick = () => fileInput.click();
  const drop = $("drop");
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault(); drop.classList.remove("over");
    e.stopPropagation(); // otherwise the window handler adds the same files again
    if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    if (e.dataTransfer && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  });

  $("btn-play").onclick = togglePlay;
  $("btn-rewind").onclick = () => { stopAuditionBus(); state.engine.seek(0); state.playing = false; state.engine.pause(); renderScore(); updateTransport(); publishState(); };
  $("btn-stop").onclick = () => { stopAuditionBus(); if (kbBench) kbBench.releaseAll(); state.engine.stop(); state.playing = false; renderScore(); updateTransport(); publishState(); };
  $("btn-cal").onclick = runCalibration;

  $("seek").onclick = (e) => {
    if (!state.engine || !state.timeline) return;
    const r = e.currentTarget.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    state.engine.seek(f * state.engine.duration);
    updateTransport();
    publishState();
  };

  $("tab-spec").onclick = () => setStageViewMode("spectrogram");
  $("tab-stft").onclick = () => setStageViewMode("stft");
  $("tab-flip").onclick = () => setStageViewMode("flipbook");
  if ($("tab-live")) $("tab-live").onclick = () => setStageViewMode("live");

  // RX11 PCM <-> Spectrogram blend slider
  $("inp-blend").oninput = () => {
    bench.blend = Math.max(0, Math.min(100, parseInt($("inp-blend").value, 10) || 0));
    if (bench.blend < 100 && (state.pcmDirty || !state.pcm)) {
      schedulePcmAnalysis(10);
    }
  };

  $("btn-grid").onclick = () => {
    bench.showGrid = !bench.showGrid;
    syncBenchModalFromState();
  };
  $("btn-tracks").onclick = () => {
    tracks.visible = !tracks.visible;
    syncTracklistUI();
    requestAnimationFrame(() => {
      sizeHero();
      if (state.stageView === "stft") scheduleStftRender(20);
    });
  };
  $("btn-zoom-reset").onclick = resetViewZoom;

  // Slice B — DAW Tracklist & Derived Bus controls
  const ensureBlendShowsPcm = () => {
    if (bench.blend >= 100) {
      bench.blend = 55;
      $("inp-blend").value = "55";
    }
  };
  const onTrackChange = ({ revealPcm = false } = {}) => {
    if (revealPcm) ensureBlendShowsPcm();
    ensurePcmBuffer();
    recomputeTrackBus({ renderStft: state.stageView === "stft" });
  };

  $("btn-cavity-rails").onclick = () => {
    tracks.showCavityRails = !tracks.showCavityRails;
    onTrackChange({ revealPcm: tracks.showCavityRails });
  };
  $("inp-cavity-r").oninput = () => {
    tracks.cavityR = Math.max(0.1, Math.min(1, Number($("inp-cavity-r").value) || 0.7));
    onTrackChange({ revealPcm: tracks.showCavityRails || tracks.busMode === "cavity" || tracks.busMode === "shell" });
  };
  $("sel-bits").onchange = () => {
    tracks.bits = parseInt($("sel-bits").value, 10) || 32;
    onTrackChange();
  };
  $("inp-kappa").oninput = () => {
    tracks.kappa = Math.max(0, Math.min(1, (Number($("inp-kappa").value) || 0) / 100));
    onTrackChange();
  };
  $("sel-domain").onchange = () => {
    tracks.domain = $("sel-domain").value === "waveform" ? "waveform" : "spectrum";
    onTrackChange({ revealPcm: tracks.domain === "waveform" });
  };
  $("sel-geom").onchange = () => {
    tracks.geometry = $("sel-geom").value === "sphere" ? "sphere" : "cylinder";
    onTrackChange();
  };
  $("sel-track-b").onchange = () => {
    tracks.trackBSource = $("sel-track-b").value;
    onTrackChange();
  };
  $("sel-bus-mode").onchange = () => {
    tracks.busMode = $("sel-bus-mode").value;
    const isCav = tracks.busMode === "cavity" || tracks.busMode === "shell";
    onTrackChange({ revealPcm: isCav });
  };
  $("inp-collapse-wet").oninput = () => {
    tracks.collapseWet = Math.max(0, Math.min(1, (Number($("inp-collapse-wet").value) || 0) / 100));
    onTrackChange();
  };

  for (const k of ["a", "b", "z"]) {
    $(`trk-${k}-m`).onclick = () => {
      tracks[k].mute = !tracks[k].mute;
      onTrackChange();
    };
    $(`trk-${k}-s`).onclick = () => {
      tracks[k].solo = !tracks[k].solo;
      onTrackChange();
    };
    $(`trk-${k}-inv`).onclick = () => {
      tracks[k].invert = !tracks[k].invert;
      onTrackChange();
    };
  }
  $("btn-trk-hex").onclick = () => {
    if (tracks.lastHex) copyText(tracks.lastHex, $("btn-trk-hex"));
  };
  $("btn-audition-bus").onclick = toggleAuditionBus;
  syncTracklistUI();

  // Spectrogram & STFT settings modal
  $("btn-spec-settings").onclick = openSpecModal;
  $("spec-close").onclick = closeSpecModal;
  $("spec-modal").addEventListener("click", (e) => { if (e.target === $("spec-modal")) closeSpecModal(); });

  const onStftParamChange = () => {
    syncBenchModalFromState();
    if (state.stageView === "stft") scheduleStftRender(20);
  };
  const onDisplayParamChange = () => {
    syncBenchModalFromState();
    renderScore();
    if (stftCache) shadeStftCacheToCanvas();
  };

  $("spec-fft").onchange = () => { bench.fftSize = parseInt($("spec-fft").value, 10) || 2048; onStftParamChange(); };
  $("spec-window").onchange = () => { bench.windowName = $("spec-window").value; onStftParamChange(); };
  $("spec-kaiser").oninput = () => { bench.kaiserBeta = Number($("spec-kaiser").value) || 8; onStftParamChange(); };
  $("spec-fscale").onchange = () => { bench.freqScale = $("spec-fscale").value; onStftParamChange(); };
  $("spec-reassign").onchange = () => { bench.reassign = $("spec-reassign").checked; onStftParamChange(); };
  $("spec-grid-chk").onchange = () => { bench.showGrid = $("spec-grid-chk").checked; syncBenchModalFromState(); };

  $("spec-cmap").onchange = () => { bench.colormap = $("spec-cmap").value; onDisplayParamChange(); };
  $("spec-gamma").oninput = () => { bench.gamma = Number($("spec-gamma").value) || 1; onDisplayParamChange(); };
  $("spec-low").oninput = () => { bench.lowDb = Number($("spec-low").value); onDisplayParamChange(); };
  $("spec-high").oninput = () => { bench.highDb = Number($("spec-high").value); onDisplayParamChange(); };
  $("spec-gate").oninput = () => { bench.gateDb = Number($("spec-gate").value); onDisplayParamChange(); };

  $("spec-reset").onclick = () => {
    Object.assign(bench, BENCH_DEFAULTS);
    syncBenchModalFromState();
    renderScore();
    if (state.stageView === "stft") scheduleStftRender(10);
  };

  bindHeroInteractions();

  $("sel-profile").onchange = () => applyProfileDefaults($("sel-profile").value);
  $("sel-cond").onchange = () => { state.condMode = $("sel-cond").value; scheduleRebuild(0); };
  $("sel-axis").onchange = () => { state.freqAxis = $("sel-axis").value; scheduleRebuild(0); };
  $("sel-quad").onchange = () => { state.quadrature = $("sel-quad").value; scheduleRebuild(0); };

  $("btn-breath").onclick = () => {
    state.breathing = !state.breathing;
    syncControlsFromState();
    scheduleRebuild(0);
  };
  $("btn-preamble").onclick = () => {
    state.preamble = !state.preamble;
    syncControlsFromState();
    scheduleRebuild(0);
  };
  $("btn-pilots").onclick = () => {
    state.pilots = !state.pilots;
    syncControlsFromState();
    scheduleRebuild(0);
  };

  $("sel-speed").onchange = () => {
    state.speed = Number($("sel-speed").value) || 1;
    state.colIntervalMs = ((state.slotDur / state.speed) / state.cols) * 1000;
    state.pcmDirty = true;
    invalidateStftCache();
    if (state.engine) state.engine.setSpeed(state.speed);
    if (state.stageView === "stft" || bench.blend < 100) schedulePcmAnalysis(30);
    updateMeters();
    updateTransport();
    publishState();
  };
  $("btn-autostretch").onclick = () => {
    state.autoStretch = !state.autoStretch;
    syncControlsFromState();
    if (state.engine) state.engine.setAutoStretch(state.autoStretch);
  };

  $("sel-rows").onchange = () => { state.rows = parseInt($("sel-rows").value, 10) || 512; scheduleRebuild(0); };
  $("inp-cols").oninput = () => {
    state.cols = parseInt($("inp-cols").value, 10) || 12;
    $("lbl-cols").textContent = String(state.cols);
    scheduleRebuild(200);
    updateMeters();
  };
  $("inp-slot").oninput = () => {
    const i = parseInt($("inp-slot").value, 10) || 0;
    state.slotDur = SLOT_STEPS[Math.max(0, Math.min(SLOT_STEPS.length - 1, i))];
    $("lbl-slot").textContent = `${state.slotDur.toFixed(2)} s`;
    scheduleRebuild(200);
    updateMeters();
  };

  $("btn-wav").onclick = exportWav;
  $("btn-mp3").onclick = exportMp3;
  $("btn-cover").onclick = exportCover;
  $("btn-json").onclick = exportRecipeJson;

  window.addEventListener("keydown", (e) => {
    if (e.code === "Space" && !["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement.tagName)) {
      e.preventDefault();
      togglePlay();
    }
  });

  window.addEventListener("resize", () => {
    sizeHero();
    renderScore();
    renderOverviewMinimap();
    renderTrackWaves();
    if (oscRack) oscRack.renderAll();
    if (state.stageView === "stft") scheduleStftRender(60);
  });

  // Two-View Toggle (Timeline + 4-Osc <-> Expanded Full-Screen Optical Bench)
  function setBenchExpanded(on) {
    benchExpanded = !!on;
    document.body.classList.toggle("bench-expanded", benchExpanded);
    const btn = $("btn-expand-bench");
    if (btn) {
      btn.classList.toggle("on", benchExpanded);
      btn.setAttribute("aria-pressed", String(benchExpanded));
    }
    const tabNm = $("bench-tab-name");
    if (tabNm) tabNm.textContent = `${$("proj").textContent.split(" ")[0] || "Master_Bench"}.stft`;
    const bi = $("bench-band-info");
    if (bi) bi.textContent = `${state.stageView.toUpperCase()} · ${Math.round(SR / 1000)} kHz · ${state.freqAxis}`;
    requestAnimationFrame(() => {
      sizeHero();
      renderScore();
      renderOverviewMinimap();
      if (state.stageView === "stft") scheduleStftRender(20);
      if (oscRack && !benchExpanded) oscRack.renderAll();
    });
  }

  function openPopOutBench() {
    const base = `${location.origin}${location.pathname}?view=bench${location.hash || ""}`;
    window.open(base, "allwave_optical_bench", "width=1360,height=820");
  }

  function setDrawerOpen(on) {
    drawerOpen = !!on;
    const dr = $("arc-drawer");
    const bd = $("arc-backdrop");
    const btn = $("btn-export-drawer");
    if (dr) {
      dr.classList.toggle("open", drawerOpen);
      dr.setAttribute("aria-hidden", String(!drawerOpen));
    }
    if (bd) bd.classList.toggle("hidden", !drawerOpen);
    if (btn) {
      btn.classList.toggle("open", drawerOpen);
      btn.setAttribute("aria-expanded", String(drawerOpen));
    }
    if (drawerOpen) {
      drawDitherShapingCurve();
      refreshBitMeter();
    } else if (preflight.jpegDiff) {
      preflight.jpegDiff = false;
      const dBtn = $("btn-jpeg-diff");
      if (dBtn) { dBtn.classList.remove("on"); dBtn.setAttribute("aria-pressed", "false"); }
      renderCoverPanel();
    }
  }

  // ---------- Pre-Flight Mastering: Codec Preview (MP3 + Cover JPEG) & Dither / Bit Meter ----------
  function setPreflightMonitor(buf, { openStft = true } = {}) {
    preflight.monitorOverride = buf || null;
    preflight.monitorPeaks = buf && buf.length ? buildPeakPyramid(buf, { bucketSize: 256 }) : null;
    invalidateStftCache();
    if (buf && openStft && state.stageView !== "stft") {
      setStageViewMode("stft");
    } else if (state.stageView === "stft") {
      scheduleStftRender(15);
    }
    refreshBitMeter();
  }

  function syncPreflightUI() {
    document.querySelectorAll(".pf-tab[data-pftab]").forEach((b) => {
      const on = b.dataset.pftab === preflight.tab;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", String(on));
    });
    const pCodec = $("pf-pane-codec");
    const pDith = $("pf-pane-dither");
    if (pCodec) pCodec.classList.toggle("hidden", preflight.tab !== "codec");
    if (pDith) pDith.classList.toggle("hidden", preflight.tab !== "dither");

    document.querySelectorAll("#pf-kbps-pills .pf-pill").forEach((b) => b.classList.toggle("on", Number(b.dataset.kbps) === preflight.kbps));
    document.querySelectorAll("#pf-codec-mon .pf-pill").forEach((b) => b.classList.toggle("on", b.dataset.cmon === preflight.codecMon));
    document.querySelectorAll("#pf-jpeg-pills .pf-pill").forEach((b) => b.classList.toggle("on", Math.abs(Number(b.dataset.jq) - preflight.jpegQ) < 0.01));
    document.querySelectorAll("#pf-bits-pills .pf-pill").forEach((b) => b.classList.toggle("on", Number(b.dataset.mbits) === preflight.bitDepth));
    document.querySelectorAll("#pf-dither-pills .pf-pill").forEach((b) => b.classList.toggle("on", b.dataset.dith === preflight.dither));
    document.querySelectorAll("#pf-shape-pills .pf-pill").forEach((b) => b.classList.toggle("on", b.dataset.shape === preflight.shaping));
    document.querySelectorAll("#pf-dith-mon .pf-pill").forEach((b) => b.classList.toggle("on", b.dataset.dmon === preflight.ditherMon));

    const dcBtn = $("btn-dc-block");
    if (dcBtn) { dcBtn.classList.toggle("on", preflight.dcBlock); dcBtn.setAttribute("aria-pressed", String(preflight.dcBlock)); }
    const mp3Btn = $("btn-mp3");
    if (mp3Btn) mp3Btn.textContent = `MP3 ${preflight.kbps}k Cartridge`;
    const wavBtn = $("btn-wav");
    if (wavBtn) wavBtn.textContent = preflight.bitDepth === 24 ? "WAV 24-bit (L2)" : `WAV ${preflight.bitDepth}b (L2)`;
  }

  function initBitMeterDom() {
    const leds = $("bm-leds");
    if (!leds || leds.children.length === 24) return;
    leds.innerHTML = "";
    for (let i = 0; i < 24; i++) {
      const d = document.createElement("div");
      d.className = "bm-led";
      d.title = `Bit ${i + 1}`;
      leds.appendChild(d);
    }
  }

  function refreshBitMeter() {
    initBitMeterDom();
    const leds = $("bm-leds");
    if (!leds) return;
    const buf = preflight.monitorOverride || state.monitorPcm || state.pcm;
    if (!buf || !buf.length) return;
    const info = analyzeBitActivity(buf);
    for (let i = 0; i < 24; i++) {
      const el = leds.children[i];
      if (!el) continue;
      el.className = "bm-led";
      if (info.activity[i] > 0.0001) {
        if (i < 4) el.classList.add("on-nibble");
        else if (i < 8) el.classList.add("on-byte");
        else if (i < 16) el.classList.add("on-cd");
        else el.classList.add("on-hi");
      }
    }
    const act = $("bm-active");
    if (act) act.textContent = `${info.maxActiveBit}b`;
    const dcEl = $("bm-dc");
    if (dcEl) dcEl.textContent = `${(info.dcOffset * 100).toFixed(2)}%`;
  }

  function drawDitherShapingCurve() {
    const cv = $("dither-curve");
    if (!cv) return;
    const g = cv.getContext("2d");
    const W = cv.width, H = cv.height;
    g.fillStyle = "#03060a";
    g.fillRect(0, 0, W, H);

    // Log-frequency axis 20 Hz .. 20 kHz
    const fLo = 20, fHi = 20000;
    const xForHz = (hz) => ((Math.log(Math.max(fLo, Math.min(fHi, hz))) - Math.log(fLo)) / (Math.log(fHi) - Math.log(fLo))) * W;

    // Highlight active AllWave image frequency band [fMin..fMax] in faint emerald
    const bx0 = xForHz(state.fMinHz || 200);
    const bx1 = xForHz(Math.min(fHi, state.fMaxHz || 8000));
    g.fillStyle = "rgba(52, 222, 134, 0.09)";
    g.fillRect(bx0, 0, Math.max(2, bx1 - bx0), H);

    // Subtle 0 dB reference line & vertical Hz ticks
    const midY = H * 0.56;
    g.strokeStyle = "rgba(164, 198, 214, 0.12)";
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(0, midY + 0.5);
    g.lineTo(W, midY + 0.5);
    for (const hz of [100, 1000, 8000, 16000]) {
      const tx = Math.round(xForHz(hz)) + 0.5;
      g.moveTo(tx, 0);
      g.lineTo(tx, H);
    }
    g.stroke();

    // Exact analytical noise shaping curve
    const freqs = new Float32Array(W);
    for (let x = 0; x < W; x++) {
      freqs[x] = fLo * Math.pow(fHi / fLo, x / Math.max(1, W - 1));
    }
    const dbCurve = noiseShapingCurveDb(preflight.shaping, freqs, SR);
    g.save();
    g.strokeStyle = preflight.shaping === "none" ? "#8495aa" : "#42d4eb";
    g.lineWidth = 1.6;
    g.beginPath();
    for (let x = 0; x < W; x++) {
      // Map [-24 dB .. +16 dB] cleanly to [H-5 .. 6]
      const norm = Math.max(0, Math.min(1, (dbCurve[x] + 24) / 40));
      const y = (H - 6) - norm * (H - 12);
      if (x === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
    g.restore();

    g.font = '9px "JetBrains Mono", monospace';
    g.fillStyle = "rgba(110, 242, 176, 0.72)";
    g.fillText("IMAGE BAND", Math.max(4, bx0 + 4), 10);
    g.fillStyle = "rgba(156, 176, 197, 0.72)";
    g.fillText("20Hz", 3, H - 3);
    g.fillText("1k", Math.round(xForHz(1000)) + 2, H - 3);
    g.fillText("20k", W - 22, H - 3);
  }

  function applyDitherPreview() {
    const dry = ensurePcmBuffer();
    if (!dry || !dry.length) return;
    const res = applyDitherAndShape(dry, {
      bitDepth: preflight.bitDepth,
      dither: preflight.dither,
      shaping: preflight.shaping,
      sr: state.pcmSr || SR,
      dcBlock: preflight.dcBlock,
    });
    preflight.ditherResult = res;
    const errEl = $("bm-err");
    if (errEl) errEl.textContent = `Err ${res.errorRmsDb > -140 ? res.errorRmsDb.toFixed(1) + " dB" : "−∞"}`;

    if (preflight.ditherMon === "dry") {
      setPreflightMonitor(null, { openStft: false });
    } else if (preflight.ditherMon === "shaped") {
      preflight.codecMon = "dry";
      setPreflightMonitor(res.output, { openStft: true });
    } else {
      preflight.codecMon = "dry";
      setPreflightMonitor(res.error, { openStft: true });
    }
    drawDitherShapingCurve();
    syncPreflightUI();
  }

  async function runCodecPreview(mode) {
    preflight.codecMon = mode;
    syncPreflightUI();
    const stat = $("pf-codec-stat");
    if (mode === "dry") {
      setPreflightMonitor(null, { openStft: false });
      if (stat) { stat.className = "pf-stat mono"; stat.textContent = "Monitoring lossless Dry PCM"; }
      return;
    }
    if (!window.lamejs) {
      if (stat) { stat.className = "pf-stat mono warn"; stat.textContent = "lamejs unavailable for MP3 preview"; }
      return;
    }
    const dry = ensurePcmBuffer();
    if (!dry || !dry.length) return;

    const sr = state.pcmSr || SR;
    const cache = preflight.codecCache;
    if (!cache || cache.kbps !== preflight.kbps || cache.len !== dry.length) {
      setBusy(true, `encoding MP3 ${preflight.kbps}k preview…`);
      await new Promise((r) => setTimeout(r, 16));
      try {
        const mp3Bytes = encodeAudioToMp3(dry, sr, preflight.kbps, window.lamejs);
        const ctx = (state.engine && state.engine.ctx) || new (window.AudioContext || window.webkitAudioContext)({ sampleRate: sr });
        const decodedBuf = await ctx.decodeAudioData(mp3Bytes.buffer.slice(mp3Bytes.byteOffset, mp3Bytes.byteOffset + mp3Bytes.byteLength));
        const decPcm = decodedBuf.getChannelData(0);
        const alignedRes = alignAndDiffCodec(dry, decPcm);
        preflight.codecCache = {
          kbps: preflight.kbps,
          len: dry.length,
          bytes: mp3Bytes.length,
          ...alignedRes,
        };
      } catch (err) {
        setBusy(false);
        if (stat) { stat.className = "pf-stat mono warn"; stat.textContent = `MP3 preview failed: ${err.message || err}`; }
        return;
      }
      setBusy(false);
    }

    const c = preflight.codecCache;
    preflight.ditherMon = "dry";
    syncPreflightUI();
    setPreflightMonitor(mode === "artifacts" ? c.artifacts : c.aligned, { openStft: true });
    if (stat) {
      stat.className = mode === "artifacts" ? "pf-stat mono warn" : "pf-stat mono ok";
      stat.textContent = `${c.kbps}k (${(c.bytes / 1024).toFixed(0)} KB) · lag ${c.lagSamples} smp · SNR ${c.snrDb.toFixed(1)} dB · art ${c.artifactRmsDb.toFixed(1)} dB`;
    }
  }

  async function runCoverJpegTest({ toggleDiff = false } = {}) {
    const cv = $("cover");
    const stat = $("pf-jpeg-stat");
    if (!cv || !state.payloadBytes) return;
    if (toggleDiff) preflight.jpegDiff = !preflight.jpegDiff;
    const diffBtn = $("btn-jpeg-diff");
    if (diffBtn) {
      diffBtn.classList.toggle("on", preflight.jpegDiff);
      diffBtn.setAttribute("aria-pressed", String(preflight.jpegDiff));
    }

    // Always start from fresh clean cover render so repeated tests never compound generation loss
    renderCoverPanel();
    const g = cv.getContext("2d");
    const origImg = g.getImageData(0, 0, cv.width, cv.height);

    const blob = await new Promise((res) => cv.toBlob(res, "image/jpeg", preflight.jpegQ));
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    URL.revokeObjectURL(url);

    const tmp = document.createElement("canvas");
    tmp.width = cv.width;
    tmp.height = cv.height;
    const tg = tmp.getContext("2d");
    tg.drawImage(img, 0, 0, tmp.width, tmp.height);

    const rbBytes = blocksToBytes(extractBlocks(tmp));
    const dec = decodeLayer2(rbBytes);
    const exactMatch = rbBytes.length === state.payloadBytes.length && rbBytes.every((v, i) => v === state.payloadBytes[i]);
    const ok = dec.ok && exactMatch;

    if (preflight.jpegDiff) {
      const compImg = tg.getImageData(0, 0, tmp.width, tmp.height);
      const diffImg = g.createImageData(cv.width, cv.height);
      const a = origImg.data, b = compImg.data, out = diffImg.data;
      for (let i = 0; i < a.length; i += 4) {
        out[i]     = Math.min(255, Math.abs(a[i] - b[i]) * 8);
        out[i + 1] = Math.min(255, Math.abs(a[i + 1] - b[i + 1]) * 8);
        out[i + 2] = Math.min(255, Math.abs(a[i + 2] - b[i + 2]) * 8);
        out[i + 3] = 255;
      }
      g.putImageData(diffImg, 0, 0);
    }

    if (stat) {
      stat.className = ok ? "pf-stat mono ok" : "pf-stat mono warn";
      stat.textContent = `JPEG Q${Math.round(preflight.jpegQ * 100)} (${(blob.size / 1024).toFixed(1)} KB) · L2 ${ok ? "CRC16 OK ✓" : "DEGRADED (" + (dec.reason || "bit err") + ")"}`;
    }
  }

  // Wire Pre-Flight UI events
  document.querySelectorAll(".pf-tab[data-pftab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      preflight.tab = btn.dataset.pftab;
      syncPreflightUI();
      if (preflight.tab === "dither") {
        drawDitherShapingCurve();
        refreshBitMeter();
      }
    });
  });

  document.querySelectorAll("#pf-kbps-pills .pf-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      preflight.kbps = Number(btn.dataset.kbps) || 192;
      preflight.codecCache = null;
      syncPreflightUI();
      if (preflight.codecMon !== "dry") runCodecPreview(preflight.codecMon);
    });
  });

  document.querySelectorAll("#pf-codec-mon .pf-pill").forEach((btn) => {
    btn.addEventListener("click", () => runCodecPreview(btn.dataset.cmon));
  });

  document.querySelectorAll("#pf-jpeg-pills .pf-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      preflight.jpegQ = Number(btn.dataset.jq) || 0.65;
      syncPreflightUI();
      runCoverJpegTest({ toggleDiff: false });
    });
  });
  if ($("btn-jpeg-test")) $("btn-jpeg-test").onclick = () => runCoverJpegTest({ toggleDiff: false });
  if ($("btn-jpeg-diff")) $("btn-jpeg-diff").onclick = () => runCoverJpegTest({ toggleDiff: true });

  document.querySelectorAll("#pf-bits-pills .pf-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      preflight.bitDepth = Number(btn.dataset.mbits) || 24;
      if (preflight.ditherMon === "dry" && preflight.bitDepth < 24) preflight.ditherMon = "shaped";
      applyDitherPreview();
    });
  });
  document.querySelectorAll("#pf-dither-pills .pf-pill").forEach((btn) => {
    btn.addEventListener("click", () => { preflight.dither = btn.dataset.dith; applyDitherPreview(); });
  });
  document.querySelectorAll("#pf-shape-pills .pf-pill").forEach((btn) => {
    btn.addEventListener("click", () => { preflight.shaping = btn.dataset.shape; applyDitherPreview(); });
  });
  if ($("btn-dc-block")) {
    $("btn-dc-block").onclick = () => { preflight.dcBlock = !preflight.dcBlock; applyDitherPreview(); };
  }
  document.querySelectorAll("#pf-dith-mon .pf-pill").forEach((btn) => {
    btn.addEventListener("click", () => { preflight.ditherMon = btn.dataset.dmon; applyDitherPreview(); });
  });
  if ($("btn-pf-audition")) $("btn-pf-audition").onclick = toggleAuditionBus;
  if ($("btn-pf-audition-2")) $("btn-pf-audition-2").onclick = toggleAuditionBus;
  syncPreflightUI();

  if ($("btn-expand-bench")) $("btn-expand-bench").onclick = () => setBenchExpanded(!benchExpanded);
  if ($("btn-expand-hero")) $("btn-expand-hero").onclick = () => setBenchExpanded(true);
  if ($("btn-back-timeline")) $("btn-back-timeline").onclick = () => setBenchExpanded(false);
  if ($("btn-popout-bench")) $("btn-popout-bench").onclick = openPopOutBench;
  if ($("btn-popout-bench-top")) $("btn-popout-bench-top").onclick = openPopOutBench;

  if ($("btn-export-drawer")) $("btn-export-drawer").onclick = () => setDrawerOpen(!drawerOpen);
  if ($("arc-close")) $("arc-close").onclick = () => setDrawerOpen(false);
  if ($("arc-backdrop")) $("arc-backdrop").onclick = () => setDrawerOpen(false);

  // Sidebar & 4-Osc Rack collapse toggles
  if ($("btn-toggle-sidebar")) {
    $("btn-toggle-sidebar").onclick = () => {
      const collapsed = document.body.classList.toggle("sidebar-collapsed");
      $("btn-toggle-sidebar").classList.toggle("on", !collapsed);
      $("btn-toggle-sidebar").setAttribute("aria-pressed", String(!collapsed));
      requestAnimationFrame(() => { sizeHero(); renderOverviewMinimap(); renderTrackWaves(); if (oscRack) oscRack.renderAll(); });
    };
  }
  if ($("btn-toggle-rack")) {
    $("btn-toggle-rack").onclick = () => {
      const collapsed = document.body.classList.toggle("rack-collapsed");
      $("btn-toggle-rack").textContent = collapsed ? "4-Osc ▴" : "4-Osc ▾";
      $("btn-toggle-rack").setAttribute("aria-pressed", String(!collapsed));
      requestAnimationFrame(() => { sizeHero(); renderOverviewMinimap(); renderTrackWaves(); if (oscRack && !collapsed) oscRack.renderAll(); });
    };
  }
  const toggleKbDock = () => {
    const collapsed = document.body.classList.toggle("kb-collapsed");
    if (kbBench) kbBench.setCollapsed(collapsed);
    if ($("btn-toggle-kb")) {
      $("btn-toggle-kb").textContent = collapsed ? "Keys ▴" : "Keys ▾";
      $("btn-toggle-kb").setAttribute("aria-pressed", String(!collapsed));
    }
    requestAnimationFrame(() => { sizeHero(); renderOverviewMinimap(); renderTrackWaves(); });
  };
  if ($("btn-toggle-kb")) $("btn-toggle-kb").onclick = toggleKbDock;
  if ($("btn-toggle-kb-bench")) $("btn-toggle-kb-bench").onclick = toggleKbDock;

  // Speed segmented pills (synced with #sel-speed)
  document.querySelectorAll(".spd-btn[data-spd]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const spd = btn.dataset.spd;
      $("sel-speed").value = spd;
      $("sel-speed").dispatchEvent(new Event("change"));
      syncControlsFromState();
    });
  });

  // Channel Profile radio chips inside Export Drawer (synced with #sel-profile)
  document.querySelectorAll(".prof-chip[data-prof]").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyProfileDefaults(btn.dataset.prof);
    });
  });

  // View 2 Left Tool Rail
  document.querySelectorAll(".btool[data-btool]").forEach((btn) => {
    btn.addEventListener("click", () => {
      benchTool = btn.dataset.btool;
      document.querySelectorAll(".btool[data-btool]").forEach((b) => b.classList.toggle("on", b.dataset.btool === benchTool));
      hero.style.cursor = benchTool === "marquee" ? "crosshair" : (isZoomed() ? "grab" : "crosshair");
    });
  });
  if ($("btool-zoom-reset")) $("btool-zoom-reset").onclick = resetViewZoom;
  if ($("btool-cavity")) $("btool-cavity").onclick = () => $("btn-cavity-rails").click();
  if ($("btool-grid")) $("btool-grid").onclick = () => $("btn-grid").click();
  if ($("btool-settings")) $("btool-settings").onclick = openSpecModal;
  if ($("btn-clear-sel")) {
    $("btn-clear-sel").onclick = () => {
      selectionBox = null;
      $("bench-selection").textContent = "Selection: drag Marquee tool to measure Hz × ms";
      $("btn-clear-sel").classList.add("hidden");
    };
  }

  // Overview Minimap click/drag scrubbing & zoom panning
  const ovStrip = $("overview-strip");
  if (ovStrip) {
    let ovDrag = false;
    const seekOrPan = (e) => {
      const r = ovStrip.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
      if (isZoomed()) {
        const span = view.x1 - view.x0;
        const nx0 = Math.max(0, Math.min(1 - span, frac - span * 0.5));
        view.x0 = nx0;
        view.x1 = nx0 + span;
        renderOverviewMinimap();
        if (state.stageView === "stft") scheduleStftRender(45);
      } else if (state.engine && state.timeline) {
        state.engine.seek(frac * state.engine.duration);
        updateTransport();
      }
    };
    ovStrip.addEventListener("pointerdown", (e) => {
      ovDrag = true;
      try { ovStrip.setPointerCapture(e.pointerId); } catch (_) {}
      seekOrPan(e);
    });
    ovStrip.addEventListener("pointermove", (e) => { if (ovDrag) seekOrPan(e); });
    ovStrip.addEventListener("pointerup", () => { ovDrag = false; });
    ovStrip.addEventListener("pointercancel", () => { ovDrag = false; });
  }

  // agent panel
  if ($("btn-thanks")) {
    $("btn-thanks").onclick = () => openThanksModal();
  }
  $("btn-agent").onclick = toggleAgentPanel;
  $("agent-close").onclick = closeAgentPanel;
  $("agent-panel").addEventListener("click", (e) => { if (e.target === $("agent-panel")) closeAgentPanel(); });
  $("agent-copy-link").onclick = () => copyText($("agent-deeplink").textContent, $("agent-copy-link"));
  $("agent-copy-prompt").onclick = () => copyText($("agent-prompt").textContent, $("agent-copy-prompt"));
  window.addEventListener("popstate", () => { applyLink(location.hash); });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!$("spec-modal").classList.contains("hidden")) closeSpecModal();
      if (!$("agent-panel").classList.contains("hidden")) closeAgentPanel();
      if (drawerOpen) setDrawerOpen(false);
    }
    if (e.key === "Tab" && !["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement.tagName)) {
      e.preventDefault();
      setBenchExpanded(!benchExpanded);
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "a") {
      e.preventDefault();
      toggleAgentPanel();
    }
  });

  // Expose two-view / drawer helpers for Pop-Out & testing
  window.__STUDIO_UI = { setBenchExpanded, setDrawerOpen, setBenchTool: (t) => { benchTool = t; }, preflight, runCodecPreview, runCoverJpegTest, applyDitherPreview };
}

// ---------------------------------------------------------------- agent surface
const round1 = (x) => Math.round((Number(x) || 0) * 10) / 10;
const round2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
const round3 = (x) => Math.round((Number(x) || 0) * 1000) / 1000;
const round6 = (x) => Math.round((Number(x) || 0) * 1e6) / 1e6;

let bridge = null;
let hashTimer = 0;

/** The state object the bridge returns and #stpg-state contains. No playhead (that is clock). */
function publicState() {
  const p = state.model ? state.model.predict() : null;
  const linkable = state.sourceKind === "demo" || state.sourceKind === "tuning-fork";
  const out = {
    schemaVersion: 1,
    ready: rebuiltOnce,
    source: state.sourceKind,
    profile: state.profile,
    freqAxis: state.freqAxis,
    condMode: state.condMode,
    breathing: state.breathing,
    quadrature: state.quadrature,
    preamble: state.preamble,
    pilots: state.pilots,
    speed: state.speed,
    frames: state.slots.length,
    rows: state.rows,
    cols: state.cols,
    slotDur: state.slotDur,
    durationS: state.engine ? round3(state.engine.duration) : 0,
    playing: !!state.playing,
    gain: round6(state.gain),
    calibrated: !!state.calib,
    level: p ? { rmsDb: round2(p.rmsDb), neff: round1(p.neffMean) } : null,
    payload: state.payloadBytes ? { bytes: state.payloadBytes.length, readBackOk: !!state.readBackOk } : null,
    deeplink: linkable ? currentLink() : null,
  };
  if (state.triadMeta) out.triad = state.triadMeta;
  return out;
}

function currentLink() {
  return buildDeeplink({
    source: state.sourceKind === "tuning-fork" ? "tuning-fork" : "demo",
    frames: state.slots.length,
    rows: state.rows,
    cols: state.cols,
    slotDur: state.slotDur,
    breathing: state.breathing,
    profile: state.profile,
    freqAxis: state.freqAxis,
    condMode: state.condMode,
    quadrature: state.quadrature,
    preamble: state.preamble,
    pilots: state.pilots,
    speed: state.speed,
  });
}

function syncHash() {
  clearTimeout(hashTimer);
  hashTimer = setTimeout(() => {
    const base = location.pathname + location.search;
    const linkable = state.sourceKind === "demo" || state.sourceKind === "tuning-fork";
    if (!linkable || !state.slots.length) {
      history.replaceState(null, "", base);
      return;
    }
    history.replaceState(null, "", base + currentLink());
  }, 160);
}

function publishState() {
  syncHash();
  if (bridge) bridge.publish();
  updateAgentPanel();
}

function ensureRowsOption(v) {
  const sel = $("sel-rows");
  if (![...sel.options].some((o) => o.value === String(v))) {
    const o = document.createElement("option");
    o.value = String(v);
    o.textContent = String(v);
    sel.appendChild(o);
  }
  sel.value = String(v);
}

function syncControlsFromState() {
  ensureRowsOption(state.rows);
  $("sel-profile").value = state.profile;
  $("sel-cond").value = state.condMode;
  $("sel-axis").value = state.freqAxis;
  $("sel-quad").value = state.quadrature;
  $("btn-breath").classList.toggle("on", !!state.breathing);
  $("btn-breath").setAttribute("aria-pressed", String(!!state.breathing));
  $("btn-preamble").classList.toggle("on", !!state.preamble);
  $("btn-preamble").setAttribute("aria-pressed", String(!!state.preamble));
  $("btn-pilots").classList.toggle("on", !!state.pilots);
  $("btn-pilots").setAttribute("aria-pressed", String(!!state.pilots));
  $("btn-autostretch").classList.toggle("on", !!state.autoStretch);
  $("btn-autostretch").setAttribute("aria-pressed", String(!!state.autoStretch));
  const spdSel = $("sel-speed");
  if ([...spdSel.options].some((o) => Number(o.value) === state.speed)) spdSel.value = String(state.speed);
  document.querySelectorAll(".spd-btn[data-spd]").forEach((btn) => {
    btn.classList.toggle("on", Math.abs(Number(btn.dataset.spd) - state.speed) < 0.01);
  });
  document.querySelectorAll(".prof-chip[data-prof]").forEach((btn) => {
    btn.classList.toggle("on", btn.dataset.prof === state.profile);
  });
  $("inp-cols").value = String(Math.min(256, Math.max(8, state.cols)));
  $("lbl-cols").textContent = String(state.cols);
  const idx = SLOT_STEPS.indexOf(state.slotDur);
  $("inp-slot").value = String(idx >= 0 ? idx : 2);
  $("lbl-slot").textContent = `${state.slotDur.toFixed(2)} s`;
}

function snapSlotDur(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return state.slotDur;
  let best = SLOT_STEPS[0], bestErr = Infinity;
  for (const s of SLOT_STEPS) {
    const e = Math.abs(s - n);
    if (e < bestErr) { bestErr = e; best = s; }
  }
  return best;
}

/** Apply a state from a #stpg= link. Returns {ok, state} or {ok:false, error}. */
function applyLink(url) {
  const parsed = parseDeeplink(url);
  if (!parsed.ok) return { ok: false, error: parsed.reason };
  const s = parsed.state;
  const prof = getProfile(s.profile);
  state.profile = prof.id;
  state.fMinHz = prof.fMinHz;
  state.fMaxHz = prof.fMaxHz;
  state.bandwidthHz = prof.bandwidthHz;
  state.freqAxis = s.freqAxis;
  state.condMode = s.condMode;
  state.breathing = s.breathing;
  state.quadrature = s.quadrature;
  state.preamble = s.preamble;
  state.pilots = s.pilots;
  state.speed = s.speed;
  state.rows = s.rows;
  state.cols = Math.min(256, Math.max(8, s.cols));
  state.slotDur = snapSlotDur(s.slotDur);
  syncControlsFromState();
  if (s.source === "tuning-fork") loadTuningFork({ keepSettings: true });
  else loadDemo(s.frames);
  return { ok: true, state: publicState() };
}

/** Bridge setter. Clamps to what the UI can actually represent. */
function applyState(patch) {
  const p = patch && typeof patch === "object" ? patch : {};
  let changed = false;

  if (p.profile !== undefined && p.profile !== state.profile) {
    applyProfileDefaults(p.profile, { silent: true });
    changed = true;
  }

  const norm = normalizeState({
    source: p.source !== undefined ? p.source : state.sourceKind,
    frames: p.frames !== undefined ? p.frames : state.slots.length,
    rows: p.rows !== undefined ? p.rows : state.rows,
    cols: p.cols !== undefined ? p.cols : state.cols,
    slotDur: p.slotDur !== undefined ? p.slotDur : state.slotDur,
    breathing: p.breathing !== undefined ? p.breathing : state.breathing,
    profile: state.profile,
    freqAxis: p.freqAxis !== undefined ? p.freqAxis : state.freqAxis,
    condMode: p.condMode !== undefined ? p.condMode : state.condMode,
    quadrature: p.quadrature !== undefined ? p.quadrature : state.quadrature,
    preamble: p.preamble !== undefined ? p.preamble : state.preamble,
    pilots: p.pilots !== undefined ? p.pilots : state.pilots,
    speed: p.speed !== undefined ? p.speed : state.speed,
  });

  if (p.rows !== undefined && norm.state.rows !== state.rows) { state.rows = norm.state.rows; changed = true; }
  if (p.cols !== undefined) {
    const c = Math.max(8, Math.min(256, norm.state.cols));
    if (c !== state.cols) { state.cols = c; changed = true; }
  }
  if (p.slotDur !== undefined) {
    const d = snapSlotDur(norm.state.slotDur);
    if (d !== state.slotDur) { state.slotDur = d; changed = true; }
  }
  if (p.freqAxis !== undefined && norm.state.freqAxis !== state.freqAxis) { state.freqAxis = norm.state.freqAxis; changed = true; }
  if (p.condMode !== undefined && norm.state.condMode !== state.condMode) { state.condMode = norm.state.condMode; changed = true; }
  if (p.breathing !== undefined && norm.state.breathing !== state.breathing) { state.breathing = norm.state.breathing; changed = true; }
  if (p.quadrature !== undefined && norm.state.quadrature !== state.quadrature) { state.quadrature = norm.state.quadrature; changed = true; }
  if (p.preamble !== undefined && norm.state.preamble !== state.preamble) { state.preamble = norm.state.preamble; changed = true; }
  if (p.pilots !== undefined && norm.state.pilots !== state.pilots) { state.pilots = norm.state.pilots; changed = true; }
  if (p.speed !== undefined && norm.state.speed !== state.speed) {
    state.speed = norm.state.speed;
    if (state.engine) state.engine.setSpeed(state.speed);
    changed = true;
  }
  if (p.source === "vector" && (p.vector !== undefined || p.hex !== undefined)) {
    if (loadTriadInput(p.vector !== undefined ? p.vector : p.hex, { silent: true })) changed = true;
  } else if (p.source === "tuning-fork" && state.sourceKind !== "tuning-fork") {
    loadTuningFork({ keepSettings: true, silent: true });
    changed = true;
  } else if (p.frames !== undefined && state.sourceKind === "demo") {
    const n = Math.max(12, Math.min(48, Math.round(norm.state.frames)));
    if (n !== state.slots.length) { loadDemo(n, { silent: true }); changed = true; }
  }

  if (changed) {
    syncControlsFromState();
    scheduleRebuild(0);
  }
  return publicState();
}

// ---------------------------------------------------------------- live Triad BroadcastChannel
function setupTriadChannel() {
  if (typeof BroadcastChannel === "undefined") return;
  try {
    const ch = new BroadcastChannel("bitwave-feed");
    triadBroadcastCh = ch;
    ch.onmessage = (ev) => {
      const msg = ev && ev.data;
      if (!msg || typeof msg !== "object") return;
      if (
        msg.schema === "chime-triad/1"
        || msg.schema === "stpg-vec/1"
        || msg.type === "bitwave-chime-out"
        || msg.type === "bitwave-feed"
        || msg.type === "bitwave:feed"
      ) {
        const badge = $("triad-feed");
        if (badge) {
          const tag = msg.schema === "chime-triad/1" || msg.type === "bitwave-chime-out"
            ? `Chime ${String(msg.sinHex || msg.hex || "").slice(0, 8)}…`
            : (msg.name || msg.label || (msg.schema === "stpg-vec/1" ? "stpg-vec/1" : "BitWave feed"));
          badge.textContent = `live triad rx: ${tag}`;
          badge.classList.remove("hidden");
        }
        loadTriadInput(msg, { labelOverride: msg.name || (msg.source === "ramanujan-chime" ? "Chime live rx" : "BitWave live rx") });
      }
    };
  } catch (_) {}
}

// ---------- agent panel ----------
function openAgentPanel() {
  $("agent-panel").classList.remove("hidden");
  updateAgentPanel();
}
function closeAgentPanel() {
  $("agent-panel").classList.add("hidden");
}
function toggleAgentPanel() {
  $("agent-panel").classList.contains("hidden") ? openAgentPanel() : closeAgentPanel();
}

function handoffPrompt(s) {
  const link = s.deeplink ? `${location.origin}/studio/${s.deeplink}` : "(file project — not link-representable)";
  return [
    "Drive Spectral Studio through its agent surface.",
    "",
    `Open: ${link}`,
    "",
    "In the page, window.__stpg is the bridge:",
    "  __stpg.getState()",
    "  __stpg.setState({ rows, cols, slotDur })",
    "  __stpg.play() / pause() / setClock(seconds) / step(delta)",
    "  __stpg.call('build_timeline', { source: 'demo' })",
    "  __stpg.call('inspect_triad', { hex: '8ADEFEDA85210125' })",
    "",
    "Headless equivalent (same registry):",
    "  node scripts/agent-cli.mjs build-timeline --source demo --json",
    "  node scripts/agent-cli.mjs inspect-triad --hex 8ADEFEDA85210125 --json",
    "",
    "Downstream 3D destination: The Ramanujan Chime Preset #15 (http://127.0.0.1:8080/?preset=15)",
    "Contract: docs/AGENT-INTERFACE.md · catalogue: agent/manifest.json",
    'Readiness: body[data-agent-ready="true"] · state: #stpg-state',
  ].join("\n");
}

function updateAgentPanel() {
  const panel = $("agent-panel");
  if (!panel || panel.classList.contains("hidden")) return;
  const s = publicState();
  $("agent-bridge").textContent = document.body.getAttribute("data-agent-ready") === "true"
    ? "window.__stpg · ready"
    : "installing…";
  $("agent-tools").textContent = toolNames().join(" · ");
  $("agent-deeplink").textContent = s.deeplink || "file project — not link-representable";
  $("agent-state").textContent = JSON.stringify(s, null, 2);
  $("agent-prompt").textContent = handoffPrompt(s);
}

async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    if (btn) {
      const old = btn.textContent;
      btn.textContent = "copied";
      setTimeout(() => { btn.textContent = old; }, 1200);
    }
  } catch (err) {
    console.warn("[stpg] clipboard unavailable", err);
  }
}

function installBridge() {
  bridge = createBridge({
    getState: publicState,
    actions: {
      setState: applyState,
      setClock(sec) {
        state.engine.seek(Math.max(0, Math.min(state.engine.duration, Number(sec) || 0)));
        publishState();
      },
      step(delta) {
        const next = state.engine.position + (Number(delta) || 0);
        state.engine.seek(Math.max(0, Math.min(state.engine.duration, next)));
        publishState();
      },
      play() { if (!state.playing) togglePlay(); },
      pause() { if (state.playing) togglePlay(); },
      toggle() { togglePlay(); },
      reset() { state.engine.stop(); state.playing = false; renderScore(); publishState(); },
      setDeeplink(url) {
        const r = applyLink(url);
        if (!r.ok) throw new Error(r.error);
        return r.state;
      },
      call(tool, args) {
        return callRegistryTool(tool, args || {}, { defaultBase: `${location.origin}/studio/` });
      },
      manifest() { return getManifest(); },
    },
  });
  window.__stpg = bridge;
  // Readiness is announced by the first completed rebuild, not by installing the bridge.
}

async function boot() {
  // Mount Infinite Compassion Triad & Surface Navigation
  mountSuiteNav($("suite-nav-mount"), { activeSurface: "studio", showSurfaceTabs: true, collapseMd: true });
  initPwa();

  // Mount Serum 2 x BitWave 4-Oscillator 3D Isometric Wavetable Rack + Frame Editor
  const rackHost = $("studio-osc-rack");
  const syncRackFromBank = (idx) => {
    const o = wtBank[idx];
    if (!o || !oscRack) return;
    oscRack.setStack(idx, o.frames, `${o.frames.length}f·WT`);
    oscRack.setOscState(idx, {
      wtPos: o.wtPos,
      level: o.level,
      phaseDeg: o.phaseDeg,
      muted: o.muted,
      solo: o.solo,
      sync: o.sync,
    });
  };

  oscEditor = createOscEditor({
    bank: wtBank,
    getCavityRatio: () => tracks.cavityR,
    onBankChange(idx, o) {
      o.custom = true;
      syncRackFromBank(idx);
      if (wtSynth) {
        wtSynth.setBank(wtBank);
        wtSynth.refreshOsc(idx);
      }
    },
    onAuditionToggle(on) {
      if (!state.engine || !state.engine.ctx) return;
      wtSynth.attach(state.engine.ctx, [state.engine.analyser, state.engine.specAnalyser]);
      wtSynth.setBank(wtBank);
      if (on) {
        if (state.playing) state.engine.pause();
        if (state.stageView === "spectrogram") setStageViewMode("live");
        wtSynth.noteOn(48, { glideMs: 25, legato: false }); // C3 fundamental for rich harmonic audition
      } else {
        wtSynth.noteOff({ releaseMs: 40 });
      }
    },
    onCaptureTimeline(idx) {
      return captureTimelineFramesForOsc(idx);
    },
    onSendTimeline(idx, o, opts) {
      sendOscFramesToTimeline(idx, o, opts);
    },
    onBroadcastChime(pkt) {
      if (triadBroadcastCh) {
        try { triadBroadcastCh.postMessage(pkt); } catch (_) {}
      }
      const badge = $("triad-feed");
      if (badge) {
        badge.textContent = `triad tx: ${pkt.sinHex.slice(0, 8)}… (${pkt.lanes.length} osc)`;
        badge.classList.remove("hidden");
      }
    },
  });

  if (rackHost) {
    oscRack = createOscRack(rackHost, {
      onEdit(idx) {
        if (oscEditor) oscEditor.open(idx);
      },
      onScrub(frac, idx) {
        if (wtBank[idx]) {
          wtBank[idx].wtPos = frac;
          if (wtSynth && wtSynth.isSounding) wtSynth.refreshOsc(idx);
        }
        if (state.engine && state.timeline) {
          state.engine.seek(frac * state.engine.duration);
          updateTransport();
        }
      },
      onChange(idx, st, kind) {
        if (wtBank[idx]) {
          wtBank[idx].muted = st.muted;
          wtBank[idx].solo = st.solo;
          wtBank[idx].sync = st.sync;
          wtBank[idx].wtPos = st.wtPos;
          wtBank[idx].level = st.level;
          wtBank[idx].phaseDeg = st.phaseDeg;
          if (wtBank[idx].frames.length > 1) {
            wtBank[idx].activeFrame = Math.round(st.wtPos * (wtBank[idx].frames.length - 1));
          }
          if (wtSynth) {
            wtSynth.setBank(wtBank);
            wtSynth.refreshOsc(idx);
          }
        }
        // Connect OSC 1 / 3 / 4 mute/solo intuitively to Track A / B / Z
        if (idx === 0 && (kind === "mute" || kind === "solo")) {
          if (kind === "mute") tracks.a.mute = st.muted;
          if (kind === "solo") tracks.a.solo = st.solo;
          ensurePcmBuffer();
          recomputeTrackBus({ renderStft: state.stageView === "stft" });
        } else if (idx === 2 && (kind === "mute" || kind === "solo")) {
          if (kind === "mute") tracks.b.mute = st.muted;
          if (kind === "solo") tracks.b.solo = st.solo;
          ensurePcmBuffer();
          recomputeTrackBus({ renderStft: state.stageView === "stft" });
        } else if (idx === 3 && (kind === "mute" || kind === "solo")) {
          if (kind === "mute") tracks.z.mute = st.muted;
          if (kind === "solo") tracks.z.solo = st.solo;
          ensurePcmBuffer();
          recomputeTrackBus({ renderStft: state.stageView === "stft" });
        }
      },
    });
  }

  // Mount Playable Tactile Piano Keyboard + Live Scrolling Waterfall Bench
  const kbHost = $("studio-kb-dock");
  if (kbHost) {
    kbBench = createKeyboardBench(kbHost, {
      onNoteOn({ midi, rootMidi, glideMs, legato, slotLock, sourceMode }) {
        if (!state.engine) return;
        // Preserve Video / Flip locked animated frame when playing keys; only auto-open Live Play from static Model
        if (state.stageView === "spectrogram") setStageViewMode("live");
        if (sourceMode === "wt") {
          if (state.playing) state.engine.pause();
          wtSynth.attach(state.engine.ctx, [state.engine.analyser, state.engine.specAnalyser]);
          wtSynth.setBank(wtBank);
          wtSynth.noteOn(midi, { glideMs, legato });
          return;
        }
        if (wtSynth.isSounding) wtSynth.noteOff({ releaseMs: 25 });
        if (!state.timeline) return;
        const preSlots = state.preamble ? 1 : 0;
        // In Video / Flip mode, sweep across all animated frames rather than freezing on a single clip
        const lockSingle = slotLock && state.stageView !== "flipbook";
        const slotIndex = lockSingle
          ? Math.max(0, Math.min(state.planes.length - 1, state.selected + preSlots))
          : -1;
        state.engine.noteOn(midi, {
          rootMidi,
          glideMs,
          legato,
          loop: true,
          slotIndex,
        });
        state.playing = true;
        updateTransport();
      },
      onNoteOff() {
        if (wtSynth && wtSynth.isSounding) {
          wtSynth.noteOff({ releaseMs: 45 });
          if (oscEditor) oscEditor.setAuditioning(false);
        }
        if (!state.engine) return;
        state.engine.noteOff({ releaseMs: 35 });
      },
      onSourceModeChange(mode) {
        if (mode === "spec" && wtSynth && wtSynth.isSounding) {
          wtSynth.noteOff({ releaseMs: 30 });
        }
        if (mode === "wt" && state.playing && state.engine) {
          state.engine.pause();
        }
      },
      onSlotLockChange(locked) {
        if (!state.engine) return;
        const preSlots = state.preamble ? 1 : 0;
        state.engine.setLiveSlot(locked ? state.selected + preSlots : -1);
      },
      onTextCard({ title, rgba, w, h }) {
        const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 20) || "text_card";
        loadPlayableVisualSlot(`${slug}.png`, rgba, w, h, { replaceDemo: true });
      },
      onPasteClick: pasteFromClipboardApi,
    });
  }

  bind();
  // Support ?view=bench for Pop-Out Dual-Monitor Fullscreen Optical Bench
  if (new URLSearchParams(location.search).get("view") === "bench" && window.__STUDIO_UI) {
    window.__STUDIO_UI.setBenchExpanded(true);
  }
  sizeHero();
  requestAnimationFrame(heroLoop);
  requestAnimationFrame(tick);

  state.engine = new WorkletEngine();
  $("engine-label").textContent = "starting engine…";
  try {
    await state.engine.init({ sampleRate: SR });
    $("engine-chip").classList.add("on");
    $("engine-label").textContent = "worklet-additive · no deps";
    $("latency").textContent = `baseLatency ${(state.engine.ctx.baseLatency * 1000).toFixed(1)} ms`;
    state.engine.on("state", () => updateTransport());
    state.engine.on("ended", () => { state.playing = false; renderScore(); updateTransport(); publishState(); });
    state.engine.on("noteEnded", () => { state.playing = false; updateTransport(); });
    state.engine.on("stretched", ({ speed }) => {
      state.speed = speed;
      state.colIntervalMs = ((state.slotDur / state.speed) / state.cols) * 1000;
      offCtx.fillStyle = "#05070a";
      offCtx.fillRect(0, 0, off.width, off.height);
      colX = 0;
      syncControlsFromState();
      updateMeters();
      updateTransport();
      publishState();
    });
  } catch (err) {
    $("engine-label").textContent = "engine failed";
    $("state-badge").textContent = "error";
    $("state-badge").className = "badge warn";
    console.error(err);
    return;
  }

  installBridge();
  setupTriadChannel();
  const linked = applyLink(location.hash).ok;
  if (!linked) loadDemo(12);

  window.__STUDIO = {
    state,
    bench,
    tracks,
    view,
    rebuilt: () => rebuiltOnce,
    rebuild: () => rebuild(),
    togglePlay,
    calibrate: runCalibration,
    loadDemo,
    loadTuningFork,
    loadTriadInput,
    applyProfileDefaults,
    setStageViewMode,
    ensurePcmBuffer,
    recomputeTrackBus,
    toggleAuditionBus,
    renderStftNow,
    resetViewZoom,
    kbBench,
    oscRack,
    oscEditor,
    wtBank,
    wtSynth,
    loadDefaultTextCard,
  };
}

boot();
