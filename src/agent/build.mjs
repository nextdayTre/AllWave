// Shared timeline builder: frames (RGBA or Triad vector) -> planes -> trim -> validated timeline.
// Pure and portable — the CLI, the browser bridge and the tests all call this.

import { buildFreqGrid, conditionFrameSequence } from "../../js/dsp.js";
import { buildPlasmaShowreelSequence } from "../../js/glyph_grid.js";
import { LevelModel, CREST_MAX } from "../engine/level.js";
import { makeTimeline } from "../engine/timeline.js";
import { getProfile, gaborBudget } from "../engine/profiles.js";
import { buildPreamblePlane } from "../engine/preamble.js";
import { encodeLayer2 } from "../../studio/payload.js";
import { buildTuningForkFrames, triadFrameToPlanes } from "./triad.mjs";

export const SAMPLE_RATE = 48000;
export const FMIN_HZ = 16.35;
export const FMAX_HZ = Math.min(22050, FMIN_HZ * Math.pow(2, 10));
export const MIN_COLS = 8; // rgbaToConditionedPlane clamps C to >= 8

/** Procedural demo frames (no files needed). */
export function demoFrames({ totalFrames = 12, width = 320, height = 180, bpm = 120, beatsPerFrame = 0.5 } = {}) {
  const seq = buildPlasmaShowreelSequence({ bpm, beatsPerFrame, totalFrames, width, height });
  return seq.frames.map((f) => ({
    name: f.filename,
    width: f.grid.width,
    height: f.grid.height,
    rgba: f.grid.rgba,
  }));
}

/** Universal Calibration Reference ("Fourier Tuning Fork") frames. */
export function tuningForkFrames({ width = 256, height = 256 } = {}) {
  return buildTuningForkFrames({ width, height });
}

function hashFrameNames(frames) {
  let h = 2166136261 >>> 0;
  for (const f of frames) {
    const nm = String(f.name || f.label || "");
    for (let i = 0; i < nm.length; i++) h = Math.imul(h ^ nm.charCodeAt(i), 16777619);
  }
  return h >>> 0;
}

/**
 * @param {Array<{name?:string,label?:string,width?:number,height?:number,rgba?:Uint8ClampedArray,hex?:string,cos?:ArrayLike<number>,sin?:ArrayLike<number>}>} frames
 * @param {{rows?:number, cols?:number, slotDur?:number, breathing?:boolean,
 *          profile?:string, freqAxis?:"log"|"linear", fMinHz?:number, fMaxHz?:number,
 *          condMode?:"raw"|"outline"|"stroke"|"event"|"hybrid",
 *          quadrature?:"off"|"pulse"|"iq", preamble?:boolean, pilots?:boolean, speed?:number}} opts
 */
export function buildFromFrames(frames, opts = {}) {
  if (!Array.isArray(frames) || frames.length === 0) throw new Error("no frames");
  const prof = getProfile(opts.profile || "musical-log");
  const sampleRate = Math.max(8000, Math.min(96000, Math.round(Number(opts.sampleRate) || SAMPLE_RATE)));
  const rows = Math.round(opts.rows || prof.rows || 512);
  const cols = Math.max(MIN_COLS, Math.round(opts.cols || prof.cols || 12));
  const slotDur = Number(opts.slotDur || prof.slotDur || 0.5);
  const freqAxis = opts.freqAxis || prof.freqAxis || "log";
  const fMinHz = Number.isFinite(Number(opts.fMinHz)) ? Number(opts.fMinHz) : prof.fMinHz;
  const fMaxHz = Number.isFinite(Number(opts.fMaxHz)) ? Number(opts.fMaxHz) : prof.fMaxHz;
  const condMode = opts.condMode || prof.condMode || "raw";
  const breathing = opts.breathing !== undefined ? !!opts.breathing : prof.breathing;
  const quadrature = opts.quadrature || prof.quadrature || "off";
  const preamble = opts.preamble !== undefined ? !!opts.preamble : false;
  const pilots = opts.pilots !== undefined ? !!opts.pilots : false;
  const speed = Math.max(0.125, Math.min(8, Number(opts.speed) || 1));

  const cfg = {
    partials: rows, sr: sampleRate, fMinHz, fMaxHz, freqScale: freqAxis,
    slotDurationS: slotDur, pps: cols / slotDur, condMode, colEqAlpha: 0, featherMs: 2.0,
  };
  const freqs = buildFreqGrid(cfg);

  const isVector = frames.every((f) => !f.rgba && (f.hex || f.sin || f.cos));
  let planes;
  let cosPlanes = null;
  let onPlanes = null;
  let offPlanes = null;
  let fillRatio = 0;

  if (isVector) {
    planes = [];
    cosPlanes = [];
    let active = 0, total = 0;
    for (const f of frames) {
      const proj = triadFrameToPlanes(f, rows, cols, { pilots });
      planes.push(proj.sinPlane);
      cosPlanes.push(proj.cosPlane);
      total += proj.sinPlane.length;
      for (let k = 0; k < proj.sinPlane.length; k++) {
        if (Math.abs(proj.sinPlane[k]) > 0.05 || Math.abs(proj.cosPlane[k]) > 0.05) active++;
      }
    }
    fillRatio = total > 0 ? active / total : 0;
  } else {
    const cond = conditionFrameSequence(frames, cfg, { condMode, breathing, pilots });
    planes = cond.planes;
    onPlanes = cond.onPlanes;
    offPlanes = cond.offPlanes;
    fillRatio = cond.fillRatio;
    if (quadrature === "iq" && onPlanes && offPlanes) {
      // Orthogonal dual-channel Event-Cam: I = +ON, Q = -OFF
      cosPlanes = onPlanes;
      planes = offPlanes;
    }
  }

  let effectivePlanes = planes;
  let effectiveCosPlanes = cosPlanes;
  let preambleBytes = null;

  // Compute payload-level model first so Slot-0 L2 preamble encodes exact content parameters & trim
  const contentModel = new LevelModel({ P: rows, C: cols, planes, cosPlanes });
  const contentTrim = contentModel.gainTrim();
  const contentPred = contentModel.predict();

  if (preamble) {
    const estGain = Math.min(1, 0.89 / Math.max(CREST_MAX * contentPred.rms, 1e-9));
    preambleBytes = encodeLayer2({
      rows, cols, slotDurS: slotDur, numSlots: frames.length, gain: estGain, knee: 0.7,
      brightness: Math.min(1, fillRatio), density: Math.min(1, contentPred.neffMean / Math.max(1, rows)),
      seed: hashFrameNames(frames), breathing,
      linearAxis: freqAxis === "linear",
      outline: condMode === "outline" || condMode === "event" || condMode === "hybrid",
      quadrature: quadrature !== "off",
      pilots,
      trim: contentTrim,
    });
    const prePlane = buildPreamblePlane(preambleBytes, rows, cols, { pilots: true });
    effectivePlanes = [prePlane, ...planes];
    if (cosPlanes) effectiveCosPlanes = [new Float32Array(rows * cols), ...cosPlanes];
  }

  const model = preamble
    ? new LevelModel({ P: rows, C: cols, planes: effectivePlanes, cosPlanes: effectiveCosPlanes })
    : contentModel;
  const trim = preamble ? model.gainTrim() : contentTrim;
  const predicted = preamble ? model.predict() : contentPred;

  const timeline = makeTimeline({
    P: rows, C: cols, slotDur, freqs, planes: effectivePlanes,
    cosPlanes: effectiveCosPlanes,
    quadratureMode: quadrature,
    freqAxis,
    speed,
    slotGain: trim,
  });

  const gabor = gaborBudget({
    rows, cols, slotDur: slotDur / speed, fMinHz, fMaxHz, bandwidthHz: Math.max(100, fMaxHz - fMinHz),
  });

  return {
    profile: prof.id, freqAxis, fMinHz, fMaxHz, condMode, quadrature, preamble, pilots, speed,
    sampleRate, rows, cols, slotDur, breathing,
    frames: frames.length,
    totalSlots: effectivePlanes.length,
    durationS: (effectivePlanes.length * slotDur) / speed,
    freqs, planes: effectivePlanes, cosPlanes: effectiveCosPlanes, onPlanes, offPlanes,
    preambleBytes, fillRatio: round(fillRatio, 4),
    gabor: {
      bandwidthHz: round(gabor.bandwidthHz, 1),
      colsPerSec: round(gabor.colsPerSec, 3),
      pixelRate: round(gabor.pixelRate, 1),
      utilization: round(gabor.utilization, 4),
      withinLimit: gabor.withinLimit,
    },
    model, trim, timeline,
    level: {
      rmsDb: round(predicted.rmsDb, 2),
      peakEstimate: round(predicted.peakEstimate, 3),
      neffMean: round(predicted.neffMean, 1),
    },
  };
}

export function round(x, digits = 2) {
  const f = Math.pow(10, digits);
  return Math.round((Number(x) || 0) * f) / f;
}
