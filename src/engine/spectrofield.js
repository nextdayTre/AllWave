// Shared spectrogram display core.
//
// ONE time-indexed column store, TWO projections: a scrolling waterfall and a
// fixed time window. They are the same data, the same axis and the same
// colouring — "scrolling" is just a window whose right edge follows the clock.
//
// Pure: no DOM, no timers, no canvas. Callers push dB columns and project them.
// The projection is separable from display knobs (gate / colormap / gamma), so
// changing how it looks never re-runs analysis — the /relight idea, applied to
// live input.

import { freqAtNormY, dbToNorm, DB_DEFAULTS } from "./stft.js";
import { buildRgba } from "./colormaps.js";

/** Silence floor for a column that received no measurement. */
export const DB_FLOOR = -300;

export const FIELD_DEFAULTS = Object.freeze({
  rows: 256,          // vertical bins (row 0 = TOP = highest frequency)
  capacity: 4096,     // columns retained (~68 s at 60 columns/s)
  fMinHz: 300,        // mobile-air: phone speaker/mic band, not DC..24k
  fMaxHz: 8000,
  freqScale: "linear",
  lowDb: -90,
  highDb: 0,
  gateDb: -120,
});

/**
 * A ring buffer of spectrogram columns, each stamped with the time of its
 * centre. Times must be non-decreasing.
 */
export class SpectrogramField {
  constructor(opts = {}) {
    const d = FIELD_DEFAULTS;
    this.rows = Math.max(2, Math.floor(opts.rows ?? d.rows));
    this.capacity = Math.max(2, Math.floor(opts.capacity ?? d.capacity));
    this.fMinHz = opts.fMinHz ?? d.fMinHz;
    this.fMaxHz = opts.fMaxHz ?? d.fMaxHz;
    this.freqScale = opts.freqScale === "log" ? "log" : "linear";

    this._cols = new Array(this.capacity);
    this._times = new Float64Array(this.capacity);
    this._start = 0;        // ring index of oldest
    this._count = 0;        // live columns
    this._rowFreq = null;   // cached Hz per row
    this._dirtyRows = true;
  }

  /** Frequency in Hz of each row, row 0 = top = fMax. Cached until setBand. */
  get rowFreqs() {
    if (this._rowFreq) return this._rowFreq;
    const n = this.rows;
    const out = new Float64Array(n);
    for (let y = 0; y < n; y++) {
      const u = n > 1 ? 1 - y / (n - 1) : 0;
      out[y] = freqAtNormY(u, this.fMinHz, this.fMaxHz, this.freqScale);
    }
    this._rowFreq = out;
    this._dirtyRows = false;
    return out;
  }

  /** Re-band the display without discarding history. */
  setBand({ fMinHz, fMaxHz, freqScale } = {}) {
    if (fMinHz != null) this.fMinHz = fMinHz;
    if (fMaxHz != null) this.fMaxHz = fMaxHz;
    if (freqScale) this.freqScale = freqScale === "log" ? "log" : "linear";
    this._rowFreq = null;
    this._dirtyRows = true;
    return this;
  }

  /** Grow the buffer in place (e.g. after a rotate). */
  setRows(rows) {
    const n = Math.max(2, Math.floor(rows));
    if (n === this.rows) return this;
    this.rows = n;
    this._rowFreq = null;
    this._dirtyRows = true;
    this.clear();
    return this;
  }

  clear() {
    this._cols.length = 0;
    this._cols = new Array(this.capacity);
    this._start = 0;
    this._count = 0;
    return this;
  }

  get count() { return this._count; }

  /** Time of the newest column, or null when empty. */
  get newestTime() {
    if (!this._count) return null;
    return this._times[(this._start + this._count - 1) % this.capacity];
  }

  /** Time of the oldest retained column, or null when empty. */
  get oldestTime() {
    if (!this._count) return null;
    return this._times[this._start];
  }

  /**
   * Append one column.
   * @param {Float32Array|number[]} dbColumn absolute dBFS per row, length rows
   * @param {number} t seconds, centre time of the analysis window
   */
  push(dbColumn, t) {
    const rows = this.rows;
    let col;
    if (dbColumn instanceof Float32Array) {
      col = dbColumn;
    } else {
      col = new Float32Array(rows);
      for (let i = 0; i < rows; i++) {
        const v = dbColumn[i];
        col[i] = Number.isFinite(v) ? v : DB_FLOOR;
      }
    }

    const lastT = this._count ? this.newestTime : -Infinity;
    // Same instant twice: replace, don't stack (one column per time slot).
    if (this._count && t <= lastT) {
      const idx = (this._start + this._count - 1) % this.capacity;
      this._times[idx] = Math.max(t, this.oldestTime);
      this._cols[idx] = col;
      return this;
    }

    const idx = (this._start + this._count) % this.capacity;
    this._cols[idx] = col;
    this._times[idx] = t;
    if (this._count < this.capacity) this._count++;
    else this._start = (this._start + 1) % this.capacity;
    return this;
  }

  /** Copy out column k (0 = oldest) — for tests and inspectors. */
  columnAt(k) {
    if (k < 0 || k >= this._count) return null;
    return this._cols[(this._start + k) % this.capacity];
  }

  _timeAt(k) {
    return this._times[(this._start + k) % this.capacity];
  }

  /** Index of the last column with time <= t, or -1. */
  _indexAtOrBefore(t) {
    let lo = 0, hi = this._count - 1, best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this._timeAt(mid) <= t) { best = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return best;
  }

  /**
   * Project the field onto a time window.
   *
   * Both display modes call exactly this:
   *   scroll  -> { t0: newestTime - windowSec, t1: newestTime }
   *   window  -> { t0, t1 } from the user's cursor / pinch
   *
   * @returns {{width:number,height:number,db:Float32Array,norm:Float32Array,
   *            t0:number,t1:number,filled:number}}
   */
  project({
    t0, t1,
    outW = 512,
    outH = this.rows,
    lowDb = FIELD_DEFAULTS.lowDb,
    highDb = FIELD_DEFAULTS.highDb,
    gateDb = FIELD_DEFAULTS.gateDb,
  } = {}) {
    const width = Math.max(1, Math.floor(outW));
    const height = Math.max(1, Math.floor(outH));
    const rows = this.rows;

    let a = Number.isFinite(t0) ? t0 : 0;
    let b = Number.isFinite(t1) ? t1 : (this.newestTime ?? a);
    if (b <= a) b = a + 1e-6;

    const db = new Float32Array(width * rows);
    db.fill(DB_FLOOR);

    let filled = 0;
    if (this._count) {
      // Column x covers [ta, tb). Columns are time-ordered, so two binary
      // searches per pixel column bound it — O(width log count), not O(width*count).
      const eps = 1e-12;
      for (let x = 0; x < width; x++) {
        const ta = a + (x / width) * (b - a);
        const tb = a + ((x + 1) / width) * (b - a);
        const lo = this._indexAtOrBefore(ta - eps) + 1;   // first column >= ta
        const hi = this._indexAtOrBefore(tb - eps) + 1;   // first column >= tb

        // A gap (no column inside this pixel column) holds the previous column
        // so a sparse push cadence cannot paint black bands into a continuous
        // tone. Only columns before any data at all stay silent.
        let c0 = lo, c1 = hi;
        if (c1 <= c0) {
          if (lo > 0) { c0 = lo - 1; c1 = lo; }
          else { c0 = 0; c1 = 1; }
        }
        filled++;

        for (let y = 0; y < rows; y++) {
          let best = DB_FLOOR;
          for (let c = c0; c < c1; c++) {
            const v = this._cols[(this._start + c) % this.capacity][y];
            if (v > best) best = v;
          }
          db[y * width + x] = best;
        }
      }
    }

    // Vertical resample (row 0 = top). Max-pool when shrinking so thin ridges
    // survive on a phone; nearest when growing (native rows are the truth).
    let out = db;
    if (height !== rows) {
      out = new Float32Array(width * height);
      if (height < rows) {
        for (let x = 0; x < width; x++) {
          for (let y = 0; y < height; y++) {
            const r0 = Math.floor((y * rows) / height);
            const r1 = Math.max(r0 + 1, Math.floor(((y + 1) * rows) / height));
            let best = DB_FLOOR;
            for (let r = r0; r < r1; r++) {
              const v = db[r * width + x];
              if (v > best) best = v;
            }
            out[y * width + x] = best;
          }
        }
      } else {
        for (let x = 0; x < width; x++) {
          for (let y = 0; y < height; y++) {
            const r = Math.min(rows - 1, Math.floor((y * rows) / height));
            out[y * width + x] = db[r * width + x];
          }
        }
      }
    }

    const norm = new Float32Array(width * height);
    for (let i = 0; i < norm.length; i++) {
      const v = out[i];
      const n = dbToNorm(v, lowDb, highDb);
      norm[i] = (gateDb > lowDb && v < gateDb) ? 0 : n;
    }

    return { width, height, db: out, norm, t0: a, t1: b, filled };
  }

  /** Colour a projection. Display knobs only — no analysis is repeated. */
  toRgba(projection, { colormap = "itwave_emerald", gamma = 1, gate = 0 } = {}) {
    return buildRgba(projection.norm, projection.width, projection.height,
      { colormap, gamma, gate });
  }
}

/**
 * Map linear analyser bins onto field rows.
 *
 * `binDb[i]` is the dBFS of FFT bin i (linear spacing up to Nyquist). Rows are
 * the display's frequency axis, so this is the only place the band is applied.
 */
export function binsToColumn(binDb, {
  sr, rows, fMinHz, fMaxHz, freqScale = "linear", floor = DB_FLOOR,
} = {}) {
  const nyquist = sr * 0.5;
  const nBins = binDb.length;
  const col = new Float32Array(rows);
  for (let y = 0; y < rows; y++) {
    const u = rows > 1 ? 1 - y / (rows - 1) : 0;
    const hz = freqAtNormY(u, fMinHz, fMaxHz, freqScale);
    const bf = Math.max(0, Math.min(nBins - 1, (hz / nyquist) * (nBins - 1)));
    const b0 = Math.floor(bf);
    const b1 = Math.min(nBins - 1, b0 + 1);
    const frac = bf - b0;
    const a = Number.isFinite(binDb[b0]) ? binDb[b0] : floor;
    const b = Number.isFinite(binDb[b1]) ? binDb[b1] : floor;
    col[y] = a * (1 - frac) + b * frac;
  }
  return col;
}

/** dBFS floor used when a column is entirely silent. */
export const SILENCE_DB = DB_DEFAULTS.gateDb;

/**
 * Normalise a dB grid with an explicit window. Separated from `project()` so a
 * caller can pick the window from the data it just measured (a quiet room needs
 * a different floor than a loud one) without re-running the analysis.
 */
export function normalizeDb(db, { lowDb = -100, highDb = 0, gateDb = -120 } = {}) {
  const out = new Float32Array(db.length);
  for (let i = 0; i < db.length; i++) {
    const v = db[i];
    const n = dbToNorm(v, lowDb, highDb);
    out[i] = (gateDb > lowDb && v < gateDb) ? 0 : n;
  }
  return out;
}
