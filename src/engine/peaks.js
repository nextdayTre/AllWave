// Hierarchical PCM peak/RMS pyramid for O(width) RX11-style Chime-Floor zoom.
//
// level 0 : one bucket per `bucketSize` samples (default 256) -> {min, max, rms, count}
// level L : pairs merged (min of mins, max of maxs, count-weighted rms)
//
// Zoom regimes:
//   samplesPerPixel >= 1 : O(width) bipolar peak/RMS column envelope
//   samplesPerPixel <  1 : direct sample-floor dots from the raw PCM array

const DEFAULT_BUCKET = 256;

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

export function levelBucketSize(peaks, level) {
  return peaks.bucketSize * Math.pow(2, level);
}

export function levelForSamplesPerPixel(peaks, spp) {
  if (!(spp > 0)) return 0;
  const target = spp / peaks.bucketSize;
  if (target <= 1) return 0;
  return Math.min(peaks.levelCount - 1, Math.max(0, Math.floor(Math.log2(target))));
}

export function queryRange(peaks, level, startSample, endSample) {
  const lv = peaks.levels[Math.min(peaks.levelCount - 1, Math.max(0, level))];
  const bw = levelBucketSize(peaks, level);
  const b0 = Math.max(0, Math.floor(startSample / bw));
  const b1 = Math.min(lv.min.length, Math.max(b0 + 1, Math.ceil(endSample / bw)));
  let lo = Infinity;
  let hi = -Infinity;
  let energy = 0;
  let total = 0;
  for (let b = b0; b < b1; b++) {
    const c = lv.count[b];
    if (!c) continue;
    if (lv.min[b] < lo) lo = lv.min[b];
    if (lv.max[b] > hi) hi = lv.max[b];
    energy += lv.rms[b] ** 2 * c;
    total += c;
  }
  if (!total) return { min: 0, max: 0, rms: 0, count: 0 };
  return { min: lo, max: hi, rms: Math.sqrt(energy / total), count: total };
}

export function envelopeToPixelSpan(env, height, mode = "top") {
  const e = Math.min(1, Math.max(0, Number.isFinite(env) ? env : 0));
  if (e === 0 || height <= 0) return { top: 0, bottom: 0 };
  if (mode === "centred") {
    const mid = Math.floor(height / 2);
    const half = Math.floor(e * ((height - 1) / 2));
    return { top: Math.max(0, mid - half), bottom: Math.min(height, mid + half + 1) };
  }
  if (mode === "bottom") {
    const h = Math.floor(e * (height / 2));
    return { top: height - h, bottom: height };
  }
  if (mode === "full") {
    return { top: height - Math.floor(e * height), bottom: height };
  }
  return { top: 0, bottom: Math.floor(e * (height / 2)) };
}

/**
 * Compute per-column bipolar min/max/rms for a viewport [startSample, endSample).
 * When spp < bucketSize and raw `samples` is provided, computes exact per-column min/max/rms
 * so sub-bucket zooms stay sample-accurate down to the individual sample-dot floor.
 */
export function renderColumns(peaks, { startSample = 0, endSample = peaks.sampleCount, width, samples = null }) {
  const w = Math.max(1, Math.floor(width));
  const s0 = Math.max(0, startSample);
  const s1 = Math.max(s0, Math.min(peaks.sampleCount, endSample));
  const span = s1 - s0;
  const spp = span / w;
  const level = levelForSamplesPerPixel(peaks, spp);

  const min = new Float32Array(w);
  const max = new Float32Array(w);
  const rms = new Float32Array(w);

  if (samples && spp < peaks.bucketSize && span > 0) {
    for (let x = 0; x < w; x++) {
      const a = Math.max(0, Math.floor(s0 + x * spp));
      const b = Math.min(samples.length, Math.max(a + 1, Math.ceil(s0 + (x + 1) * spp)));
      let lo = Infinity;
      let hi = -Infinity;
      let ss = 0;
      let c = 0;
      for (let i = a; i < b; i++) {
        const v = samples[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
        ss += v * v;
        c++;
      }
      min[x] = c ? lo : 0;
      max[x] = c ? hi : 0;
      rms[x] = c ? Math.sqrt(ss / c) : 0;
    }
  } else {
    for (let x = 0; x < w; x++) {
      const a = s0 + x * spp;
      const b = s0 + (x + 1) * spp;
      const q = queryRange(peaks, level, a, b);
      min[x] = q.min;
      max[x] = q.max;
      rms[x] = q.rms;
    }
  }

  return { level, samplesPerPixel: spp, min, max, rms };
}
