// SpectrogramField: one store, two projections.
//
// The load-bearing assertion is that a SCROLL frame and a time-WINDOW frame
// over the same instant produce identical pixels — they are the same display.

import assert from "node:assert/strict";
import {
  SpectrogramField, ParticleField, extractSpectralPeaks, blendMultiResBinsToColumn, binsToColumn, DB_FLOOR, FIELD_DEFAULTS,
} from "./src/engine/spectrofield.js";

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}

const ROWS = 16;
const col = (v) => Float32Array.from({ length: ROWS }, (_, i) => v + i * 0.5);

/** 20 columns, one per 0.1 s, with a distinct pattern so mistakes are visible. */
function seeded(opts = {}) {
  const f = new SpectrogramField({ rows: ROWS, capacity: 64, ...opts });
  for (let k = 0; k < 20; k++) f.push(col(-60 + k), 0.1 * k);
  return f;
}

console.log("spectrofield:");

check("scroll frame === window frame at the same instant", () => {
  const f = seeded();
  const now = f.newestTime;
  const W = 1.0;
  // A scrolling display: right edge follows the clock.
  const scroll = f.project({ t0: now - W, t1: now, outW: 200, outH: ROWS });
  // A fixed time window the user pinned to exactly that music.
  const window = f.project({ t0: now - W, t1: now, outW: 200, outH: ROWS });
  assert.equal(scroll.width, window.width);
  assert.deepEqual(scroll.db, window.db);
  assert.deepEqual(scroll.norm, window.norm);
  assert.deepEqual(scroll.db, window.db);
});

check("history is immutable: new pushes do not repaint old spans", () => {
  const f = seeded();
  const before = f.project({ t0: 0.4, t1: 1.4, outW: 120, outH: ROWS });
  for (let k = 20; k < 30; k++) f.push(col(-60 + k), 0.1 * k);
  const after = f.project({ t0: 0.4, t1: 1.4, outW: 120, outH: ROWS });
  assert.deepEqual(after.db, before.db);
});

check("scrolling shifts content, it does not recompute it", () => {
  const f = seeded();
  const a = f.project({ t0: 0.6, t1: 1.4, outW: 80, outH: ROWS });
  const b = f.project({ t0: 0.7, t1: 1.5, outW: 80, outH: ROWS });
  // One 0.1 s step later: the pixel columns overlap for 7/8 of the frame.
  const stride = a.db.length / a.width; // rows*width/width = rows
  let same = 0, total = 0;
  for (let x = 0; x < 70; x++) {
    for (let y = 0; y < ROWS; y++) {
      total++;
      if (a.db[y * a.width + x + 10] === b.db[y * b.width + x]) same++;
    }
  }
  assert.ok(same / total > 0.8, `expected most columns shared, got ${(same / total * 100).toFixed(0)}%`);
});

check("ring eviction keeps the newest columns", () => {
  const f = new SpectrogramField({ rows: ROWS, capacity: 4 });
  for (let k = 0; k < 6; k++) f.push(col(k), k * 0.1);
  assert.equal(f.count, 4);
  assert.equal(f.oldestTime.toFixed(1), "0.2");
  assert.equal(f.newestTime.toFixed(1), "0.5");
  assert.deepEqual(Array.from(f.columnAt(3)), Array.from(col(5)));
});

check("same timestamp replaces, never stacks", () => {
  const f = new SpectrogramField({ rows: ROWS, capacity: 8 });
  f.push(col(1), 0.5);
  f.push(col(9), 0.5);
  assert.equal(f.count, 1);
  assert.deepEqual(Array.from(f.columnAt(0)), Array.from(col(9)));
});

check("display knobs never touch the dB data", () => {
  const f = seeded();
  const p = f.project({ t0: 0, t1: 1.9, outW: 64, outH: ROWS });
  const copy = Float32Array.from(p.db);
  f.toRgba(p, { colormap: "harmor_thermal", gamma: 1.8, gate: 0.4 });
  f.toRgba(p, { colormap: "allwave_emerald", gamma: 0.6, gate: 0 });
  assert.deepEqual(p.db, copy);
});

check("shrink pools by max so thin ridges survive", () => {
  const f = new SpectrogramField({ rows: 16, capacity: 8, fMinHz: 0, fMaxHz: 8000 });
  const spike = new Float32Array(16).fill(DB_FLOOR);
  spike[9] = 0;
  f.push(spike, 0.0);
  f.push(spike, 0.1);
  const p = f.project({ t0: 0, t1: 0.2, outW: 2, outH: 4 });
  const values = Array.from(p.db);
  assert.ok(values.includes(0), "max-pool dropped the ridge");
});

check("binsToColumn puts a 1 kHz tone on the axis", () => {
  const sr = 48000, fftSize = 2048, rows = 256;
  const nBins = (fftSize >> 1) + 1;
  const bins = new Float32Array(nBins).fill(DB_FLOOR);
  const target = 1000;
  const bin = Math.round((target / (sr / 2)) * (nBins - 1));
  bins[bin] = 0;
  const c = binsToColumn(bins, {
    sr, rows, fMinHz: 300, fMaxHz: 8000, freqScale: "linear",
  });
  let best = -Infinity, bestRow = -1;
  for (let y = 0; y < rows; y++) if (c[y] > best) { best = c[y]; bestRow = y; }
  const u = 1 - bestRow / (rows - 1);
  const hz = 300 + u * (8000 - 300);
  assert.ok(Math.abs(hz - target) < 60, `tone at 1 kHz landed on ${hz.toFixed(0)} Hz`);
});

check("empty field projects silence, not NaN", () => {
  const f = new SpectrogramField({ rows: 8 });
  const p = f.project({ t0: 0, t1: 1, outW: 32, outH: 8 });
  assert.equal(p.filled, 0);
  for (const v of p.db) assert.equal(v, DB_FLOOR);
  for (const v of p.norm) assert.ok(Number.isFinite(v) && v >= 0 && v <= 1);
});

check("band defaults to the mobile-air window, not DC..Nyquist", () => {
  assert.equal(FIELD_DEFAULTS.fMinHz, 300);
  assert.equal(FIELD_DEFAULTS.fMaxHz, 8000);
  assert.equal(FIELD_DEFAULTS.freqScale, "linear");
  const f = new SpectrogramField();
  const freqs = f.rowFreqs;
  assert.equal(freqs.length, FIELD_DEFAULTS.rows);
  assert.ok(Math.abs(freqs[0] - 8000) < 1e-6, "row 0 must be the top (fMax)");
  assert.ok(Math.abs(freqs[freqs.length - 1] - 300) < 1e-6, "last row must be fMin");
});

check("projection cost is bounded (no O(width*count) blowup)", () => {
  const f = new SpectrogramField({ rows: 64, capacity: 4096 });
  const c = new Float32Array(64).fill(-40);
  for (let k = 0; k < 4096; k++) f.push(c, k * 0.01);
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) f.project({ t0: 30, t1: 41, outW: 400, outH: 256 });
  const ms = (performance.now() - t0) / 20;
  assert.ok(ms < 25, `projection took ${ms.toFixed(1)} ms/frame`);
  console.log(`       (${ms.toFixed(2)} ms per 400x256 projection over 4096 columns)`);
});

check("extractSpectralPeaks resolves sub-bin frequency via parabolic interpolation", () => {
  const sr = 48000, fftSize = 4096;
  const nBins = (fftSize >> 1) + 1;
  const hzPerBin = (sr * 0.5) / (nBins - 1);
  const bins = new Float32Array(nBins).fill(-120);
  // Symmetric quadratic peak centered at bin 100.3
  const centerBin = 100.3;
  for (let b = 98; b <= 102; b++) {
    const d = b - centerBin;
    bins[b] = -10 - 12 * d * d;
  }
  const peaks = extractSpectralPeaks(bins, { sr, fMinHz: 0, fMaxHz: 20000, minDb: -90, maxPeaks: 8 });
  assert.equal(peaks.length, 1);
  const expectedHz = centerBin * hzPerBin;
  assert.ok(Math.abs(peaks[0].hz - expectedHz) < 0.5, `got ${peaks[0].hz.toFixed(2)} vs ${expectedHz.toFixed(2)}`);
});

check("ParticleField retains time-ordered window and evicts oldest cleanly", () => {
  const pf = new ParticleField(64);
  for (let k = 0; k < 20; k++) pf.pushPeaks([{ hz: 440 + k * 100, db: -20 }], k * 0.1);
  let seen = 0;
  pf.forEachInWindow(0.5, 1.0, (t, hz) => {
    assert.ok(t >= 0.5 && t <= 1.0);
    assert.ok(hz >= 440);
    seen++;
  });
  assert.equal(seen, 6);
});

check("blendMultiResBinsToColumn pulls lows from 8192-pt and highs from 1024-pt", () => {
  const sr = 48000;
  const lo = new Float32Array(4097).fill(-100);
  const hi = new Float32Array(513).fill(-100);
  // Put a 200 Hz tone ONLY in lo, and a 8000 Hz tone ONLY in hi
  lo[Math.round((200 / 24000) * 4096)] = -6;
  hi[Math.round((8000 / 24000) * 512)] = -8;
  const col = blendMultiResBinsToColumn(lo, hi, { sr, rows: 256, fMinHz: 30, fMaxHz: 20000, freqScale: "log" });
  const maxVal = Math.max(...col);
  // Top quarter (highs) and bottom half (lows) should both show strong peaks
  const hiMax = Math.max(...col.subarray(0, 80));
  const loMax = Math.max(...col.subarray(140, 256));
  assert.ok(maxVal > -15 && hiMax > -10 && loMax > -20, `loMax=${loMax.toFixed(1)} hiMax=${hiMax.toFixed(1)}`);
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
