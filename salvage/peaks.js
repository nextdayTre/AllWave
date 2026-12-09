// Waveform peak/RMS pyramid — the one item with NO prototype implementation.
//
// REFERENCE ONLY. Nothing in src/ or studio/ imports this file.
//
// The prototypes only ever had a per-render O(N) min/max loop (harmor/display/
// waveform.py, 39 lines, no cache). What they DID specify:
//
//   docs/research/spectrogram/Module_3_*.md  §2.4.2  envelope = max(peak+, |peak-|)
//                                            (DC-immune by using both extremes),
//                                            y = floor(env * H/2), top-half default,
//                                            with centred / bottom / full-height options
//   docs/research/spectrogram/TRD_*.md       §    "precompute tiles at multiple zoom
//                                            levels: 1x, 2x, 4x ... cache the pyramid"
//   docs/research/spectrogram/FSD_*.md       §    on zoom-out use box-filter decimation,
//                                            NOT nearest-neighbour, or it aliases
//
// This file is that design, written fresh. One pass up front, then any zoom is O(width).
//
//   level 0 : one bucket per `bucketSize` samples  -> {min, max, rms}
//   level L : pairs of level L-1 buckets merged     (min of mins, max of maxs,
//                                                    count-weighted rms)
//
// Draw rule: samplesPerPixel >= 1 -> vertical span from min/max.
//            samplesPerPixel <  1 -> individual sample dots (spp < 1 means the user is
//            zoomed past one sample per pixel, so there is nothing to decimate).

const DEFAULT_BUCKET = 256;

/**
 * @param {ArrayLike<number>} samples mono PCM
 * @param {{bucketSize?: number, maxLevels?: number}} [opts]
 * @returns {{bucketSize:number, sampleCount:number, levelCount:number,
 *            levels: Array<{min:Float32Array,max:Float32Array,rms:Float32Array,count:Uint32Array}>}}
 */
export function buildPeakPyramid(samples, opts = {}) {
  const bucketSize = Math.max(1, Math.floor(opts.bucketSize || DEFAULT_BUCKET));
  const maxLevels = Math.max(1, Math.floor(opts.maxLevels || 24));
  const n = samples.length;
  const nb = Math.ceil(n / bucketSize);

  const min = new Float32Array(nb);
  const max = new Float32Array(nb);
  const rms = new Float32Array(nb);
  const count = new Uint32Array(nb);

  for (let b = 0; b < nb; b++) {
    const start = b * bucketSize;
    const end = Math.min(n, start + bucketSize);
    let lo = Infinity;
    let hi = -Infinity;
    let ss = 0;
    for (let i = start; i < end; i++) {
      const v = samples[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
      ss += v * v;
    }
    const c = end - start;
    min[b] = c ? lo : 0;
    max[b] = c ? hi : 0;
    count[b] = c;
    rms[b] = c ? Math.sqrt(ss / c) : 0;
  }

  const levels = [{ min, max, rms, count }];

  while (levels.length < maxLevels) {
    const prev = levels[levels.length - 1];
    const prevN = prev.min.length;
    if (prevN <= 1) break;
    const nb2 = Math.ceil(prevN / 2);
    const lv = {
      min: new Float32Array(nb2),
      max: new Float32Array(nb2),
      rms: new Float32Array(nb2),
      count: new Uint32Array(nb2),
    };
    for (let i = 0; i < nb2; i++) {
      const a = 2 * i;
      const b = a + 1;
      const ca = prev.count[a];
      const cb = b < prevN ? prev.count[b] : 0;
      const c = ca + cb;
      lv.count[i] = c;
      if (!c) continue;
      const lo = b < prevN ? Math.min(prev.min[a], prev.min[b]) : prev.min[a];
      const hi = b < prevN ? Math.max(prev.max[a], prev.max[b]) : prev.max[a];
      lv.min[i] = lo;
      lv.max[i] = hi;
      const energy = prev.rms[a] ** 2 * ca + (b < prevN ? prev.rms[b] ** 2 * cb : 0);
      lv.rms[i] = Math.sqrt(energy / c);
    }
    levels.push(lv);
  }

  return { bucketSize, sampleCount: n, levelCount: levels.length, levels };
}

/** Bucket width in samples at a given level. */
export function levelBucketSize(peaks, level) {
  return peaks.bucketSize * Math.pow(2, level);
}

/**
 * Choose the coarsest level whose buckets are still finer than one pixel.
 * spp <= bucketSize selects level 0 (the floor, not an error: below one sample per
 * pixel we draw individual samples from level 0).
 */
export function levelForSamplesPerPixel(peaks, spp) {
  if (!(spp > 0)) return 0;
  const target = spp / peaks.bucketSize;
  if (target <= 1) return 0;
  return Math.min(peaks.levelCount - 1, Math.max(0, Math.floor(Math.log2(target))));
}

/**
 * Aggregate the envelope over a sample range at a fixed level.
 * Levels coarser than the range simply cover extra samples — that is the decimation.
 * @returns {{min:number, max:number, rms:number, count:number}}
 */
export function columnEnvelope(peaks, level, startSample, endSample) {
  const lv = peaks.levels[Math.max(0, Math.min(peaks.levelCount - 1, level))];
  const bw = levelBucketSize(peaks, level);
  const s = Math.max(0, Math.floor(startSample));
  const e = Math.min(peaks.sampleCount, Math.max(s + 1, Math.floor(endSample)));
  const b0 = Math.floor(s / bw);
  const b1 = Math.min(lv.min.length - 1, Math.floor((e - 1) / bw));

  let lo = Infinity;
  let hi = -Infinity;
  let energy = 0;
  let count = 0;
  for (let b = b0; b <= b1; b++) {
    const c = lv.count[b];
    if (!c) continue;
    if (lv.min[b] < lo) lo = lv.min[b];
    if (lv.max[b] > hi) hi = lv.max[b];
    energy += lv.rms[b] ** 2 * c;
    count += c;
  }
  if (!count) return { min: 0, max: 0, rms: 0, count: 0 };
  return { min: lo, max: hi, rms: Math.sqrt(energy / count), count };
}

/**
 * The RX11 figure: amplitude from BOTH extremes, so a DC offset cannot inflate one
 * side of the drawing relative to the other.
 */
export function envelopeAmplitude(env) {
  return Math.min(1, Math.max(env.max, Math.abs(env.min), 0));
}

/**
 * Where a column's waveform lands vertically.
 * @param {"top-half"|"centered"|"bottom-half"} mode
 * @returns {{top:number, bottom:number}} pixel rows, inclusive
 */
export function envelopeToPixel(env, height, mode = "top-half") {
  const e = envelopeAmplitude(env);
  const h = Math.max(1, Math.floor(height));
  if (mode === "centered") {
    // Span the full pixel extent (h-1), not h, or full scale overflows by one row.
    const mid = (h - 1) / 2;
    const half = (e * (h - 1)) / 2;
    return { top: Math.round(mid - half), bottom: Math.round(mid + half) };
  }
  const depth = Math.floor((e * h) / 2);
  if (mode === "bottom-half") return { top: h - 1 - depth, bottom: h - 1 };
  return { top: 0, bottom: depth };
}

/**
 * Full column pass for a viewport. O(width) regardless of how long the file is.
 * @returns {{tops:Int32Array, bottoms:Int32Array, level:number, samplesPerPixel:number}}
 */
export function renderColumns(peaks, { startSample, endSample, width, height, mode = "top-half" }) {
  const w = Math.max(1, Math.floor(width));
  const span = Math.max(1, endSample - startSample);
  const spp = span / w;
  const level = levelForSamplesPerPixel(peaks, spp);
  const tops = new Int32Array(w);
  const bottoms = new Int32Array(w);

  for (let x = 0; x < w; x++) {
    const s = startSample + (x * span) / w;
    const e = startSample + ((x + 1) * span) / w;
    const env = columnEnvelope(peaks, level, s, e);
    const px = envelopeToPixel(env, height, mode);
    tops[x] = px.top;
    bottoms[x] = px.bottom;
  }
  return { tops, bottoms, level, samplesPerPixel: spp };
}
