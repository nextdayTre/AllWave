// Pure live video/screen conditioning, Fragment-style vertical slice extraction,
// synthetic resolution calibration pattern, and Chime z=0 specFrame builder.
//
// Zero DOM dependencies in all exported DSP functions (runs identically in Node and browser).

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Convert top-down RGBA (`w * h * 4`) to top-down luminance `Float32Array(w * h)` in [0, 1].
 */
export function rgbaToLuma(rgba, w, h, out = null) {
  const n = w * h;
  const dst = out && out.length === n ? out : new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i << 2;
    dst[i] = (0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2]) / 255;
  }
  return dst;
}

/**
 * Condition a live top-down luminance frame (`w * h`) for additive spectrogram synthesis.
 *
 * Modes:
 *   - "outline" : Sobel gradient magnitude + adaptive percentile burst-guard (~6% active fill)
 *   - "event"   : Neuromorphic inter-frame delta |cur - prev| (static background falls silent)
 *   - "raw"     : Direct luminance with light-background auto-inversion guard
 */
export function conditionLiveLuma(luma, w, h, {
  mode = "outline",
  prevLuma = null,
  targetFill = 0.08,
  eventGate = 0.045,
  out = null,
} = {}) {
  const n = w * h;
  const dst = out && out.length === n ? out : new Float32Array(n);

  if (mode === "event") {
    let active = 0;
    if (!prevLuma || prevLuma.length !== n) {
      dst.fill(0);
      return { frame: dst, fillRatio: 0 };
    }
    const scale = 1 / Math.max(0.05, 1 - eventGate);
    for (let i = 0; i < n; i++) {
      const d = Math.abs(luma[i] - prevLuma[i]);
      if (d > eventGate) {
        const v = clamp((d - eventGate) * scale * 2.2, 0, 1);
        dst[i] = v;
        if (v > 0.04) active++;
      } else {
        dst[i] = 0;
      }
    }
    return { frame: dst, fillRatio: n > 0 ? active / n : 0 };
  }

  if (mode === "outline") {
    let maxMag = 1e-6;
    // Fast 3x3 Sobel edge magnitude (borders zeroed cleanly)
    dst.fill(0);
    for (let y = 1; y < h - 1; y++) {
      const r0 = (y - 1) * w;
      const r1 = y * w;
      const r2 = (y + 1) * w;
      for (let x = 1; x < w - 1; x++) {
        const tl = luma[r0 + x - 1], tc = luma[r0 + x], tr = luma[r0 + x + 1];
        const ml = luma[r1 + x - 1],                    mr = luma[r1 + x + 1];
        const bl = luma[r2 + x - 1], bc = luma[r2 + x], br = luma[r2 + x + 1];
        const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
        const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
        const mag = Math.sqrt(gx * gx + gy * gy);
        dst[r1 + x] = mag;
        if (mag > maxMag) maxMag = mag;
      }
    }

    // Adaptive 64-bin histogram percentile threshold (O(N), zero sorting) -> Shard 2 burst guard
    const BINS = 64;
    const hist = new Uint32Array(BINS);
    const invMax = 1 / maxMag;
    for (let i = 0; i < n; i++) {
      const b = Math.min(BINS - 1, Math.floor(dst[i] * invMax * (BINS - 1)));
      hist[b]++;
    }
    const wantActive = Math.max(4, Math.round(n * clamp(targetFill, 0.02, 0.25)));
    let acc = 0;
    let cutBin = BINS - 1;
    for (let b = BINS - 1; b >= 1; b--) {
      acc += hist[b];
      cutBin = b;
      if (acc >= wantActive) break;
    }
    // Use lower edge of cutBin so crisp uniform/binary edges clustered in top bin still survive
    const thresh = Math.max(0.04, ((cutBin - 0.5) / BINS) * maxMag);
    const invSpan = 1 / Math.max(1e-6, maxMag - thresh);

    let active = 0;
    for (let i = 0; i < n; i++) {
      const m = dst[i];
      if (m >= thresh) {
        const v = Math.pow(clamp((m - thresh) * invSpan, 0.15, 1), 0.72);
        dst[i] = v;
        if (v > 0.04) active++;
      } else {
        dst[i] = 0;
      }
    }
    return { frame: dst, fillRatio: n > 0 ? active / n : 0 };
  }

  // "raw": normalized luminance; if scene is mostly white paper/UI (mean > 0.72), invert subtly
  let sum = 0;
  for (let i = 0; i < n; i++) sum += luma[i];
  const mean = n > 0 ? sum / n : 0;
  const invert = mean > 0.74;
  let active = 0;
  for (let i = 0; i < n; i++) {
    const v = invert ? 1 - luma[i] : luma[i];
    dst[i] = v;
    if (v > 0.05) active++;
  }
  return { frame: dst, fillRatio: n > 0 ? active / n : 0 };
}

/**
 * Extract one bottom-anchored frequency column `Float32Array(h)` (p=0 bottom -> fMin, p=h-1 top -> fMax)
 * from a top-down conditioned frame (`w * h`).
 *
 * `scanMode`:
 *   - "slit"  : Fragment-style vertical column at normalized `scanX` in [0, 1] (averaged over +/-1 px for stability)
 *   - "mean"  : Horizontal projection across full width (good for full-frame Event-Cam motion)
 */
export function extractSliceColumn(frame, w, h, {
  scanX = 0.5,
  scanMode = "slit",
  out = null,
} = {}) {
  const dst = out && out.length === h ? out : new Float32Array(h);
  if (scanMode === "mean") {
    const invW = 1 / Math.max(1, w);
    for (let y = 0; y < h; y++) {
      const rowOff = y * w;
      let acc = 0;
      for (let x = 0; x < w; x++) acc += frame[rowOff + x];
      dst[h - 1 - y] = clamp(acc * invW * 1.4, 0, 1);
    }
    return dst;
  }

  const cx = clamp(Math.round(scanX * (w - 1)), 0, w - 1);
  const x0 = Math.max(0, cx - 1);
  const x1 = Math.min(w - 1, cx + 1);
  const invSpan = 1 / (x1 - x0 + 1);
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    let acc = 0;
    for (let x = x0; x <= x1; x++) acc += frame[rowOff + x];
    // Flip Y so row 0 = bottom (lowest frequency), row h-1 = top (highest frequency)
    dst[h - 1 - y] = clamp(acc * invSpan, 0, 1);
  }
  return dst;
}

/**
 * Deterministic multi-feature visual test column for instant A/B verification of
 * Single-Track vs. 4-Voice Dynamic-Adaptive ADSR Klein synthesis:
 *   1. Sustained horizontal bar (tests V1 +cos Cylinder sidelobe-free thinness)
 *   2. Hard-stop horizontal bar ending abruptly at 50% cycle (tests V4 -cos Active Edge-Brake!)
 *   3. Crisp 1-tick vertical Morse pulses across multiple harmonics (tests V2 +sin Grain!)
 *   4. Sweeping diagonal contour (tests V3 I/Q Staggered Overlap legato!)
 */
export function generateCalibrationColumn(P, tick, period = 72, out = null) {
  const col = out && out.length === P ? out : new Float32Array(P);
  col.fill(0);
  const t = ((tick % period) + period) % period;
  const u = t / period;

  // 1. Steady sustained horizontal reference line at 22% height
  const ySustain = Math.round(P * 0.22);
  col[ySustain] = 0.85;

  // 2. Hard-stop horizontal bar at 48% height (ON for first half, abrupt drop to 0 at t === period/2)
  const yStop = Math.round(P * 0.48);
  if (t >= 4 && t < Math.floor(period * 0.52)) {
    col[yStop] = 0.95;
    if (yStop + 1 < P) col[yStop + 1] = 0.45;
  }

  // 3. Sharp single-tick vertical Morse / impulse bar every 18 ticks (rows 62%..86%)
  if (t === 14 || t === 32 || t === 54) {
    const pLo = Math.round(P * 0.62);
    const pHi = Math.round(P * 0.86);
    for (let p = pLo; p <= pHi; p += 2) col[p] = 1.0;
  }

  // 4. Sweeping diagonal contour (smoothly moving across mid-upper band)
  const diagFrac = 0.28 + 0.56 * (0.5 - 0.5 * Math.cos(2 * Math.PI * u));
  const yDiag = clamp(Math.round(diagFrac * (P - 1)), 1, P - 2);
  col[yDiag] = Math.max(col[yDiag], 0.9);
  col[yDiag - 1] = Math.max(col[yDiag - 1], 0.35);
  col[yDiag + 1] = Math.max(col[yDiag + 1], 0.35);

  return col;
}

/**
 * Render the calibration pattern as a full top-down 2D preview frame (`w * h`) so the
 * Live Synth preview canvas displays the exact same geometry being scanned by the playhead.
 */
export function generateCalibrationFrame(w, h, phaseTick = 0, out = null) {
  const frame = out && out.length === w * h ? out : new Float32Array(w * h);
  const col = new Float32Array(h);
  for (let x = 0; x < w; x++) {
    generateCalibrationColumn(h, x + phaseTick, w, col);
    for (let p = 0; p < h; p++) {
      const y = h - 1 - p; // top-down image coordinate
      frame[y * w + x] = col[p];
    }
  }
  return frame;
}

/**
 * Pack a rolling list of bottom-anchored columns `[col_0 ... col_{C-1}]` into the exact
 * `specFrame` packet consumed by Ramanujan Chime's `Engine.archimedesSliceSpec`
 * (`{ schema: "itwave-slice/1", rows, cols, plane: Float32Array(rows * cols), mode }`).
 */
export function packChimeSliceFrame(columns, rows, mode = "klein4") {
  const cols = columns.length;
  const plane = new Float32Array(rows * cols);
  for (let c = 0; c < cols; c++) {
    const col = columns[c];
    if (!col) continue;
    for (let p = 0; p < rows; p++) {
      plane[p * cols + c] = col[p] || 0;
    }
  }
  return {
    schema: "itwave-slice/1",
    rows,
    cols,
    plane,
    mode,
  };
}
