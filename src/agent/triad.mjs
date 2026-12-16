// Unified Triad Bridge (Ramanujan Chime <-> BitWave <-> AllWave) & Fourier Tuning Fork.
//
// Pure, zero-dependency module runnable in Node (CLI/MCP/tests) and the browser (Studio UI).
// Implements docs/FOURIER-SPEC.md §6.2–§6.6 & docs/SUITE-CAUSALITY.md §§1–5:
//   • chime-triad/1 wire packets (parallel lanes[], collapse κ/latticePull, cavity sin²ψ+cos²ψ=1,
//     dyadic 4-exponent scale pipeline, and pFamily unitary I/Q rotation)
//   • stpg-vec/1 JSON register/vector timelines & Chime fourierTuningFork() calibration cards
//   • Native .bitwave.json (schemas 1–5, op/binop) & live BroadcastChannel('bitwave-feed')
//   • Pure BigInt Bitwise Octave-Tiling & Stride-2^k Decimation (R_W^(2^k) = R_w * (2^W-1)/(2^w-1))
//   • Quadrature Endomorphism (cos²(πμ/2) + sin²(πμ/2) = 1) & Klein Four-Group V_4 2D plane operator
//   • Bare hex register strings (auto-expanding cyclic Z_4 quadrature ladder)
//   • Universal Calibration Reference ("Fourier Tuning Fork") RGBA & quadrature sequence

export const CANONICAL_SIN_HEX = "8ADEFEDA85210125"; // BitWave F1 (+sin)
export const CANONICAL_COS_HEX = "FEDA852101258ADE"; // rol(F1, W/4) (+cos)
export const CANONICAL_NEG_SIN_HEX = "852101258ADEFEDA"; // rol(F1, W/2) (-sin)
export const CANONICAL_NEG_COS_HEX = "01258ADEFEDA8521"; // ror(F1, W/4) (-cos)

export const CHIME_PRESET_15 = Object.freeze({
  preset: 15,
  name: "AllWave Slice — 3D Collapse λ ↔ Plasma-Orb Morph μ",
  defaultBase: "http://127.0.0.1:8080/",
  profile: "physical-archive",
  sampleRate: 28000,
  condMode: "outline",
  preamble: true,
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function roundN(x, digits = 6) {
  const n = Number(x);
  if (!Number.isFinite(n)) return 0;
  const f = Math.pow(10, digits);
  return Math.round(n * f) / f;
}

export function cleanHex(raw) {
  if (typeof raw !== "string") return "";
  const s = raw.replace(/^0x/i, "").replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  return s.length >= 2 ? s : "";
}

/** Exact cyclic nibble left-rotation: rol(hex, steps) mod M. */
export function rotateNibblesLeft(hex, steps = 0) {
  const h = cleanHex(hex);
  if (!h.length) return "";
  const m = h.length;
  const k = ((steps % m) + m) % m;
  return h.slice(k) + h.slice(0, k);
}

/** Return the quarter-turn (+90°) quadrature partner of a BitWave hex register: rol(H, M/4). */
export function quadraturePartnerHex(hex) {
  const h = cleanHex(hex);
  if (!h.length) return "";
  return rotateNibblesLeft(h, Math.max(1, Math.round(h.length / 4)));
}

/** Convert a BitWave hex register to signed [-1, +1] and unsigned [0, 1] nibble arrays. */
export function hexToNibbles(hex) {
  const h = cleanHex(hex);
  const signed = new Float32Array(h.length);
  const unsigned = new Float32Array(h.length);
  for (let i = 0; i < h.length; i++) {
    const v = parseInt(h[i], 16) || 0;
    unsigned[i] = v / 15;
    signed[i] = (v - 7.5) / 7.5;
  }
  return { hex: h, signed, unsigned };
}

/**
 * Pure BigInt Bitwise Octave-Tiling & Stride-2^k Decimation (FOURIER-SPEC §6.6, Chime Law 2):
 *   R_W^(2^k)[j] = R_W[(2^k * j) mod M] = R_w * ((2^W - 1) / (2^w - 1))
 *
 * Zero floats, zero trig: stepping up `octaveK` octaves decimates by stride 2^k to atomic
 * width `w = W / 2^k` (>= 8 bits) and tiles via exact BigInt repunit multiplication.
 */
export function octaveTileHex(hex, octaveK = 0, targetWidthBits = null) {
  const src = cleanHex(hex) || CANONICAL_SIN_HEX;
  const srcBits = src.length * 4;
  let W = targetWidthBits ? Math.round(Number(targetWidthBits)) : srcBits;
  W = clamp(Math.floor(W / 8) * 8, 8, 256);
  const M = W / 4;

  // Normalize root register to length M (repeat/slice cleanly if targetWidthBits differs)
  let rootHex = src;
  if (rootHex.length < M) {
    while (rootHex.length < M) rootHex += src;
  }
  if (rootHex.length > M) rootHex = rootHex.slice(0, M);

  const maxOctave = Math.max(0, Math.floor(Math.log2(W / 8)));
  const k = clamp(Math.round(Number(octaveK) || 0), 0, maxOctave);
  const cycles = 1 << k;
  const atomBits = W / cycles;
  const atomNibbles = atomBits / 4;

  // Stride-2^k decimation for atomic motif (exact match when rootHex is W-bit, or direct atom when src already matches atomBits)
  let atomHex;
  if (src.length === atomNibbles) {
    atomHex = src;
  } else {
    let dec = "";
    for (let j = 0; j < atomNibbles; j++) {
      dec += rootHex[(j * cycles) % M];
    }
    atomHex = dec;
  }
  const cosAtomHex = quadraturePartnerHex(atomHex);

  // Exact BigInt repunit multiplication: R_W^(2^k) = R_w * (2^W - 1) / (2^w - 1)
  const wBig = BigInt(atomBits);
  const WBig = BigInt(W);
  const repunit = ((1n << WBig) - 1n) / ((1n << wBig) - 1n);
  const atomBig = BigInt("0x" + atomHex);
  const cosAtomBig = BigInt("0x" + cosAtomHex);

  const tiledHex = (atomBig * repunit).toString(16).toUpperCase().padStart(M, "0");
  const cosTiledHex = (cosAtomBig * repunit).toString(16).toUpperCase().padStart(M, "0");
  const repunitHex = repunit.toString(16).toUpperCase().padStart(M, "0");

  return {
    widthBits: W,
    nibbles: M,
    octaveK: k,
    maxOctave,
    cycles,
    atomBits,
    atomHex,
    cosAtomHex,
    repunitHex,
    tiledHex,
    cosTiledHex,
  };
}

/**
 * Exact Quadrature Endomorphism Weights (Chime Preset #15 / TRIAD-COMPRESSION-BRIDGE Law 7):
 *   cos²(πμ/2) + sin²(πμ/2) ≡ 1
 * Smoothly trades collapsed 1D waveform (waveGain) for 2D AllWave spectrogram (sliceGain) at λ = 1,
 * while restoring waveGain -> 1.0 during 3D unwind (λ -> 0).
 */
export function allwaveEndomorphismWeights(lambda = 1, mu = 0) {
  const lam = clamp(Number.isFinite(Number(lambda)) ? Number(lambda) : 1, 0, 1);
  const m = clamp(Number.isFinite(Number(mu)) ? Number(mu) : 0, 0, 1);
  const angle = 0.5 * Math.PI * m;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  // At λ=1: waveGain = cos(πμ/2), sliceGain = sin(πμ/2). As λ -> 0, 3D helix lifts back to full visibility.
  const waveGain = roundN(lam * c + (1 - lam), 6);
  const sliceGain = roundN(s, 6);
  return {
    lambda: roundN(lam, 6),
    mu: roundN(m, 6),
    waveGain,
    sliceGain,
    quadratureSum: roundN(c * c + s * s, 6),
  };
}

/** Backwards-compatible alias for allwaveEndomorphismWeights. */
export const itwaveEndomorphismWeights = allwaveEndomorphismWeights;

/**
 * Klein Four-Group V_4 2D Spectrogram Plane Operator (Chime Engine.applyKleinV4ToPlane):
 *   - Conjugate P̄ reflects vertically across frequency axis (p -> P - 1 - p)
 *   - Antipodal −P reflects across both time & frequency (p -> P - 1 - p, c -> C - 1 - c)
 *   - Real trace E_+ = (P + P̄) / 2
 */
export function applyKleinV4ToPlane(plane, P, C, { twinMode = "both", phaseRad = 0 } = {}) {
  const len = P * C;
  const conj = new Float32Array(len);
  const anti = new Float32Array(len);
  const realTrace = new Float32Array(len);
  for (let p = 0; p < P; p++) {
    const pFlip = P - 1 - p;
    const row = p * C;
    const rowFlip = pFlip * C;
    for (let c = 0; c < C; c++) {
      const v = plane[row + c] || 0;
      const vConj = plane[rowFlip + c] || 0;
      const vAnti = plane[rowFlip + (C - 1 - c)] || 0;
      conj[row + c] = vConj;
      anti[row + c] = vAnti;
      realTrace[row + c] = 0.5 * (v + vConj);
    }
  }
  const ph = Number.isFinite(Number(phaseRad)) ? Number(phaseRad) : 0;
  const cWeight = (twinMode === "conjugate" || twinMode === "both") ? 0.5 + 0.5 * Math.cos(ph) : 0;
  const aWeight = (twinMode === "antipodal" || twinMode === "both") ? 0.5 + 0.5 * Math.sin(ph) : 0;
  return { conj, anti, realTrace, twinMode, phaseRad: ph, cWeight: roundN(cWeight, 6), aWeight: roundN(aWeight, 6) };
}

/** Normalize collapse descriptor, keeping Chime Attract κ and wire latticePull unambiguous (SUITE-CAUSALITY §2.1). */
export function normalizeCollapse(raw) {
  if (!raw || typeof raw !== "object") return null;
  const lambda = raw.lambda !== undefined ? clamp(Number(raw.lambda) || 0, 0, 1) : 1;
  const hasKappa = raw.kappa !== undefined && Number.isFinite(Number(raw.kappa));
  const hasPull = raw.latticePull !== undefined && Number.isFinite(Number(raw.latticePull));
  const kappa = hasKappa ? clamp(Number(raw.kappa), 0, 1) : (hasPull ? clamp(1 - Number(raw.latticePull), 0, 1) : 0);
  const latticePull = hasPull ? clamp(Number(raw.latticePull), 0, 1) : (hasKappa ? clamp(1 - kappa, 0, 1) : 0);
  const geometry = raw.geometry === "cylinder" || raw.geometry === "sphere" || raw.geometry === "collapse"
    ? raw.geometry
    : (lambda >= 0.85 ? "collapse" : "sphere");
  const out = {
    lambda: roundN(lambda, 6),
    kappa: roundN(kappa, 6),
    latticePull: roundN(latticePull, 6),
    geometry,
  };
  if (raw.orderN !== undefined && Number.isFinite(Number(raw.orderN))) out.orderN = Math.round(Number(raw.orderN));
  if (raw.xi !== undefined && Number.isFinite(Number(raw.xi))) out.xi = roundN(Number(raw.xi), 6);
  if (raw.residualRms !== undefined && Number.isFinite(Number(raw.residualRms))) out.residualRms = roundN(Number(raw.residualRms), 6);
  if (raw.residualDb !== undefined) {
    out.residualDb = Number.isFinite(Number(raw.residualDb)) ? roundN(Number(raw.residualDb), 3) : null;
  }
  return out;
}

/** Normalize hollow-sphere cavity descriptor enforcing radial identity sin²ψ + cos²ψ = 1 (FOURIER-SPEC §6.5). */
export function normalizeCavity(raw) {
  if (!raw || typeof raw !== "object") return null;
  const R = Number.isFinite(Number(raw.R)) && Number(raw.R) > 0 ? Number(raw.R) : 1;
  const eta = Number.isFinite(Number(raw.eta))
    ? clamp(Number(raw.eta), 0, 1)
    : (Number.isFinite(Number(raw.r)) ? clamp(Number(raw.r) / R, 0, 1) : 0.45);
  const r = Number.isFinite(Number(raw.r)) ? clamp(Number(raw.r), 0, R) : eta * R;
  const sinPsi = Number.isFinite(Number(raw.sinPsi)) ? clamp(Number(raw.sinPsi), 0, 1) : eta;
  const cosPsi = Number.isFinite(Number(raw.cosPsi))
    ? clamp(Number(raw.cosPsi), 0, 1)
    : Math.sqrt(Math.max(0, 1 - sinPsi * sinPsi));
  const throatHalfH = Number.isFinite(Number(raw.throatHalfH)) ? Number(raw.throatHalfH) : R * cosPsi;
  const solidRingArea = Number.isFinite(Number(raw.solidRingArea))
    ? Number(raw.solidRingArea)
    : Math.PI * R * R * cosPsi * cosPsi;
  return {
    r: roundN(r, 6),
    R: roundN(R, 6),
    eta: roundN(eta, 6),
    sinPsi: roundN(sinPsi, 6),
    cosPsi: roundN(cosPsi, 6),
    identitySum: roundN(sinPsi * sinPsi + cosPsi * cosPsi, 6),
    throatHalfH: roundN(throatHalfH, 6),
    solidRingArea: roundN(solidRingArea, 6),
  };
}

/** Normalize Chime's 4-exponent dyadic scale descriptor (TRIAD-COMPRESSION-BRIDGE Law 3). */
export function normalizeDyadic(raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = {};
  if (raw.sigma !== undefined) out.sigma = Math.round(Number(raw.sigma) || 0);
  if (raw.zeta !== undefined) out.zeta = Math.round(Number(raw.zeta) || 0);
  if (raw.xi !== undefined && Number.isFinite(Number(raw.xi))) out.xi = roundN(Number(raw.xi), 6);
  if (raw.xiLock !== undefined) out.xiLock = !!raw.xiLock;
  if (raw.clefM !== undefined) out.clefM = Math.round(Number(raw.clefM) || 0);
  if (raw.harmonicMul !== undefined && Number.isFinite(Number(raw.harmonicMul))) out.harmonicMul = roundN(Number(raw.harmonicMul), 6);
  if (raw.lcsReduce !== undefined) out.lcsReduce = !!raw.lcsReduce;
  if (raw.lcsGcd !== undefined) out.lcsGcd = Math.max(1, Math.round(Number(raw.lcsGcd) || 1));
  if (raw.lfoClef !== undefined) out.lfoClef = Math.round(Number(raw.lfoClef) || 0);
  if (raw.effectiveCycles !== undefined && Number.isFinite(Number(raw.effectiveCycles))) out.effectiveCycles = roundN(Number(raw.effectiveCycles), 4);
  if (raw.recommendedWidthBits !== undefined) out.recommendedWidthBits = Math.round(Number(raw.recommendedWidthBits) || 64);
  if (raw.atomBits !== undefined) out.atomBits = Math.round(Number(raw.atomBits) || 64);
  if (typeof raw.atomHex === "string" && cleanHex(raw.atomHex)) out.atomHex = cleanHex(raw.atomHex);
  if (typeof raw.cosAtomHex === "string" && cleanHex(raw.cosAtomHex)) out.cosAtomHex = cleanHex(raw.cosAtomHex);
  if (typeof raw.repunitHex === "string" && cleanHex(raw.repunitHex)) out.repunitHex = cleanHex(raw.repunitHex);
  return Object.keys(out).length ? out : null;
}

/** Normalize P-Family phase conductor descriptor & unitary 2x2 I/Q rotation matrix (Law 4). */
export function normalizePFamily(raw) {
  if (!raw || typeof raw !== "object") return null;
  const phaseRad = Number.isFinite(Number(raw.phaseRad)) ? Number(raw.phaseRad) : 0;
  const cosPhi = Number.isFinite(Number(raw.cosPhi)) ? Number(raw.cosPhi) : Math.cos(phaseRad);
  const sinPhi = Number.isFinite(Number(raw.sinPhi)) ? Number(raw.sinPhi) : Math.sin(phaseRad);
  const phiDeg = Number.isFinite(Number(raw.phiDeg))
    ? Number(raw.phiDeg)
    : ((((phaseRad * 180) / Math.PI) % 360) + 360) % 360;
  const quadrant = Number.isFinite(Number(raw.quadrant))
    ? clamp(Math.round(Number(raw.quadrant)), 1, 4)
    : Math.min(4, Math.floor(phiDeg / 90) + 1);
  const iqMatrix = Array.isArray(raw.iqMatrix) && raw.iqMatrix.length === 2
    && Array.isArray(raw.iqMatrix[0]) && Array.isArray(raw.iqMatrix[1])
    ? [
      [roundN(raw.iqMatrix[0][0], 6), roundN(raw.iqMatrix[0][1], 6)],
      [roundN(raw.iqMatrix[1][0], 6), roundN(raw.iqMatrix[1][1], 6)],
    ]
    : [
      [roundN(cosPhi, 6), roundN(-sinPhi, 6)],
      [roundN(sinPhi, 6), roundN(cosPhi, 6)],
    ];
  const out = {
    phaseRad: roundN(phaseRad, 6),
    phiDeg: roundN(phiDeg, 3),
    cosPhi: roundN(cosPhi, 6),
    sinPhi: roundN(sinPhi, 6),
    quadrant,
    iqMatrix,
  };
  if (raw.bitShiftK !== undefined && Number.isFinite(Number(raw.bitShiftK))) {
    out.bitShiftK = Math.round(Number(raw.bitShiftK));
  }
  return out;
}

/** Apply unitary 2x2 P-Family I/Q rotation matrix to a (cos, sin) pair: det(iqMatrix) = 1. */
export function applyPFamilyRotation(cosVal, sinVal, iqMatrix) {
  if (!iqMatrix || !Array.isArray(iqMatrix) || iqMatrix.length < 2) {
    return { cos: cosVal, sin: sinVal };
  }
  const m00 = Number(iqMatrix[0][0]) || 0;
  const m01 = Number(iqMatrix[0][1]) || 0;
  const m10 = Number(iqMatrix[1][0]) || 0;
  const m11 = Number(iqMatrix[1][1]) || 0;
  return {
    cos: m00 * cosVal + m01 * sinVal,
    sin: m10 * cosVal + m11 * sinVal,
  };
}

function normalizeLanesArray(rawLanes) {
  if (!Array.isArray(rawLanes)) return [];
  const lanes = [];
  for (let i = 0; i < rawLanes.length; i++) {
    const ln = rawLanes[i];
    if (!ln || typeof ln !== "object") continue;
    const a = cleanHex(ln.a || "");
    const b = cleanHex(ln.b || "");
    const z = cleanHex(ln.z || "");
    if (!a && !b && !z) continue;
    lanes.push({
      id: ln.id !== undefined ? String(ln.id) : String(i + 1),
      label: String(ln.label || `Lane ${ln.id !== undefined ? ln.id : i + 1}`),
      a,
      b,
      op: String(ln.op || ln.binop || "SUB").toUpperCase(),
      z,
      showB: ln.showB !== false,
      bSync: !!ln.bSync,
    });
  }
  return lanes;
}

/**
 * Parse any Triad input (chime-triad/1 packet, stpg-vec/1 JSON, .bitwave.json schemas 1-5,
 * bitwave-chime-out message, or bare/delimited hex register strings) into a normalized descriptor.
 */
export function parseTriadInput(input) {
  if (input === null || input === undefined) {
    return { ok: false, reason: "empty-input" };
  }

  let obj = input;
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) return { ok: false, reason: "empty-input" };
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        obj = JSON.parse(trimmed);
      } catch (_) {
        return { ok: false, reason: "invalid-json" };
      }
    } else {
      // Bare or comma/whitespace-separated hex registers
      const parts = trimmed.split(/[\s,;]+/).map(cleanHex).filter((s) => s.length >= 2);
      if (!parts.length) return { ok: false, reason: "no-hex-registers" };
      const frames = parts.length === 1
        ? expandZ4QuadCycle(parts[0])
        : parts.map((hex, i) => ({
          label: `reg_${String(i).padStart(3, "0")}`,
          hex,
          sinHex: hex,
          cosHex: quadraturePartnerHex(hex),
        }));
      const sinHex = parts[0];
      const cosHex = quadraturePartnerHex(sinHex);
      return {
        ok: true,
        format: "hex",
        label: parts.length === 1 ? `bitwave_${sinHex.slice(0, 8)}` : `bitwave_${parts.length}reg`,
        domain: "waveform",
        widthBits: sinHex.length * 4,
        nibbles: sinHex.length,
        sinHex,
        cosHex,
        freqAxis: "linear",
        quadrature: "iq",
        lanes: [{ id: "1", label: "Quadrature sin / cos", a: sinHex, b: cosHex, op: "XOR", z: "", showB: true, bSync: true }],
        frames,
      };
    }
  }

  if (typeof obj !== "object") return { ok: false, reason: "bad-payload" };

  // 1. Canonical stpg-vec/1 schema (FOURIER-SPEC.md §6.3 + Chime exportStpgVec & fourierTuningFork)
  if (obj.schema === "stpg-vec/1" && Array.isArray(obj.frames) && obj.frames.length) {
    const autoPFamily = obj.automation && Array.isArray(obj.automation.pFamily)
      ? obj.automation.pFamily.map(normalizePFamily)
      : null;

    const frames = obj.frames.map((f, i) => {
      const hex = cleanHex(f.sinHex || f.hex || "");
      const cosHex = cleanHex(f.cosHex || "") || (hex ? quadraturePartnerHex(hex) : "");
      const pf = f.pFamily ? normalizePFamily(f.pFamily) : (autoPFamily && autoPFamily[i] ? autoPFamily[i] : null);
      return {
        label: String(f.label || `reg_${String(i).padStart(3, "0")}`),
        t: Number.isFinite(Number(f.t)) ? Number(f.t) : undefined,
        hex,
        sinHex: hex,
        cosHex,
        rms: Number.isFinite(Number(f.rms)) ? Number(f.rms) : undefined,
        cos: Array.isArray(f.cos) ? Float32Array.from(f.cos, Number) : null,
        sin: Array.isArray(f.sin) ? Float32Array.from(f.sin, Number) : null,
        pFamily: pf,
      };
    });

    const firstHex = frames[0].hex || "";
    const widthBits = Number(obj.widthBits) > 0
      ? Math.round(Number(obj.widthBits))
      : (firstHex ? firstHex.length * 4 : 64);

    return {
      ok: true,
      format: "stpg-vec/1",
      kind: typeof obj.kind === "string" ? obj.kind : null,
      source: typeof obj.source === "string" ? obj.source : null,
      label: String(obj.label || (obj.kind === "fourier-tuning-fork" ? "Chime Fourier Tuning Fork" : `stpg-vec (${frames.length} slots)`)),
      profile: typeof obj.profile === "string" ? obj.profile : undefined,
      freqAxis: obj.freqAxis === "linear" || obj.freqAxis === "log" ? obj.freqAxis : "linear",
      domain: obj.domain === "waveform" ? "waveform" : "spectrum",
      slotDur: Number(obj.slotDur) > 0 ? Number(obj.slotDur) : undefined,
      rows: Number(obj.rows) > 0 ? Math.round(Number(obj.rows)) : undefined,
      widthBits,
      nibbles: Math.round(widthBits / 4),
      quadrature: "iq",
      channel: obj.channel && typeof obj.channel === "object" ? { ...obj.channel } : null,
      collapse: normalizeCollapse(obj.collapse),
      cavity: normalizeCavity(obj.cavity),
      dyadic: normalizeDyadic(obj.dyadic),
      automation: autoPFamily ? { pFamily: autoPFamily } : null,
      pFamily: autoPFamily && autoPFamily.length ? autoPFamily[0] : null,
      lanes: normalizeLanesArray(obj.lanes),
      frames,
    };
  }

  // 2. Full chime-triad/1 packet & legacy bitwave-chime-out broadcast message (SUITE-CAUSALITY §5)
  if (obj.schema === "chime-triad/1" || (obj.type === "bitwave-chime-out" && typeof obj.hex === "string")) {
    const sinHex = cleanHex(obj.sinHex || obj.hex || "");
    if (!sinHex) return { ok: false, reason: "empty-hex" };
    const cosHex = cleanHex(obj.cosHex || "") || quadraturePartnerHex(sinHex);
    const widthBits = Number(obj.widthBits || obj.width) > 0
      ? Math.round(Number(obj.widthBits || obj.width))
      : sinHex.length * 4;
    const nibbles = Number(obj.nibbles) > 0 ? Math.round(Number(obj.nibbles)) : Math.round(widthBits / 4);
    const lanes = normalizeLanesArray(obj.lanes);
    const pFamily = normalizePFamily(obj.pFamily);
    const collapse = normalizeCollapse(obj.collapse || obj.meta);
    const cavity = normalizeCavity(obj.cavity);
    const dyadic = normalizeDyadic(obj.dyadic);
    const frames = expandZ4QuadCycle(sinHex, cosHex, pFamily);

    return {
      ok: true,
      format: obj.schema === "chime-triad/1" ? "chime-triad/1" : "bitwave-chime-out",
      source: typeof obj.source === "string" ? obj.source : "ramanujan-chime",
      label: `chime_${sinHex.slice(0, 8)}`,
      domain: obj.domain === "spectrum" ? "spectrum" : "waveform",
      laneMode: typeof obj.laneMode === "string" ? obj.laneMode : "collapse",
      widthBits,
      nibbles,
      sinHex,
      cosHex,
      freqAxis: "linear",
      quadrature: "iq",
      slotDur: Number(obj.slotDur) > 0 ? Number(obj.slotDur) : undefined,
      floorSpeed: Number.isFinite(Number(obj.floorSpeed)) ? roundN(Number(obj.floorSpeed), 6) : undefined,
      orderN: Number.isFinite(Number(obj.orderN)) ? Math.round(Number(obj.orderN)) : undefined,
      polarity: Number(obj.polarity) < 0 ? -1 : 1,
      twinMode: typeof obj.twinMode === "string" ? obj.twinMode : undefined,
      lfo: obj.lfo && typeof obj.lfo === "object" ? { ...obj.lfo } : null,
      lanes: lanes.length ? lanes : [{
        id: "1",
        label: "Quadrature sin / cos",
        a: sinHex,
        b: cosHex,
        op: "XOR",
        z: "",
        showB: true,
        bSync: true,
      }],
      collapse,
      cavity,
      dyadic,
      pFamily,
      frames,
    };
  }

  // 3. BitWave broadcast wrapper { type: 'bitwave-feed' | 'bitwave:feed', payload }
  if ((obj.type === "bitwave-feed" || obj.type === "bitwave:feed") && obj.payload !== undefined) {
    return parseTriadInput(obj.payload);
  }

  // 4. Native .bitwave.json (schemas 1–5 — parallel lanes share the same T-window, reading op or binop)
  if (obj.app === "bitwave" || (obj.lanes && typeof obj.lanes === "object" && !Array.isArray(obj.lanes))) {
    const frames = [];
    const lanes = [];
    const laneKeys = Object.keys(obj.lanes || {}).sort((a, b) => Number(a) - Number(b));
    for (const key of laneKeys) {
      const lane = obj.lanes[key];
      if (!lane || typeof lane !== "object") continue;
      const ha = cleanHex(lane.a || "");
      const hb = cleanHex(lane.b || "");
      const hz = cleanHex(lane.z || "");
      const op = String(lane.op || lane.binop || "SUB").toUpperCase();
      if (ha || hb) {
        lanes.push({
          id: key,
          label: `Lane ${key}`,
          a: ha,
          b: hb,
          op,
          z: hz,
          showB: !!lane.showB,
          bSync: !!lane.bSync,
        });
      }
      // Keep A and B paired in the same T-window slot (SUITE-CAUSALITY §1) instead of flattening B sequentially
      if (ha) {
        frames.push({
          label: `lane_${key}`,
          hex: ha,
          sinHex: ha,
          cosHex: (hb && lane.showB) ? hb : quadraturePartnerHex(ha),
        });
      } else if (hb) {
        frames.push({
          label: `lane_${key}`,
          hex: hb,
          sinHex: hb,
          cosHex: quadraturePartnerHex(hb),
        });
      }
    }
    if (!frames.length && obj.parked && typeof obj.parked === "object") {
      for (const [k, v] of Object.entries(obj.parked)) {
        const h = cleanHex(typeof v === "string" ? v : (v && v.hex) || "");
        if (h) frames.push({ label: `parked_${k}`, hex: h, sinHex: h, cosHex: quadraturePartnerHex(h) });
      }
    }
    if (!frames.length) return { ok: false, reason: "no-bitwave-lanes" };
    const widthBits = Number(obj.N) > 0 ? Math.round(Number(obj.N)) : (frames[0].hex.length * 4);
    return {
      ok: true,
      format: `bitwave-v${obj.schema || 1}`,
      label: `bitwave_${widthBits}b (${lanes.length || frames.length} lanes)`,
      domain: "waveform",
      widthBits,
      nibbles: Math.round(widthBits / 4),
      freqAxis: "linear",
      quadrature: "iq",
      lanes,
      frames,
    };
  }

  return { ok: false, reason: "unrecognized-triad-format" };
}

function expandZ4QuadCycle(hex, cosHexOverride = "", pFamily = null) {
  const m = hex.length;
  const q = Math.max(1, Math.round(m / 4));
  const f0 = hex;
  const f1 = cosHexOverride || rotateNibblesLeft(hex, q);
  const f2 = rotateNibblesLeft(hex, q * 2);
  const f3 = rotateNibblesLeft(hex, q * 3);
  return [
    { label: "Z4_0_+sin", hex: f0, sinHex: f0, cosHex: f1, pFamily },
    { label: "Z4_1_+cos", hex: f1, sinHex: f1, cosHex: f2, pFamily },
    { label: "Z4_2_-sin", hex: f2, sinHex: f2, cosHex: f3, pFamily },
    { label: "Z4_3_-cos", hex: f3, sinHex: f3, cosHex: f0, pFamily },
  ];
}

/**
 * Project a Triad vector frame (either explicit cos[]/sin[] harmonic arrays or BitWave hex register)
 * onto bottom-anchored [P, C] sine (`plane`) and cosine (`cosPlane`) planes + preview RGBA.
 *
 * Honors unitary 2x2 P-Family I/Q rotation (`frame.pFamily.iqMatrix`) when present so Phase φ
 * automation rotates (I, Q) at zero FFT cost with exact Parseval energy conservation.
 */
export function triadFrameToPlanes(frame, P, C, { pilots = false } = {}) {
  const sinPlane = new Float32Array(P * C);
  const cosPlane = new Float32Array(P * C);
  const iqMat = frame && frame.pFamily && frame.pFamily.iqMatrix ? frame.pFamily.iqMatrix : null;

  const hasSinArr = !!(frame && frame.sin && frame.sin.length > 0);
  const hasCosArr = !!(frame && frame.cos && frame.cos.length > 0);

  if (hasSinArr || hasCosArr) {
    // Explicit harmonic vector frame (stpg-vec/1 or Chime fourierTuningFork)
    const nS = hasSinArr ? frame.sin.length : 0;
    const nC = hasCosArr ? frame.cos.length : 0;
    const refLen = Math.max(nS, nC, 1);
    for (let p = 0; p < P; p++) {
      const idx = Math.min(refLen - 1, Math.floor((p / Math.max(1, P)) * refLen));
      let vs = nS ? clamp(Number(frame.sin[Math.min(nS - 1, idx)]) || 0, -1, 1) : 0;
      let vc = nC ? clamp(Number(frame.cos[Math.min(nC - 1, idx)]) || 0, -1, 1) : 0;
      if (iqMat) {
        const rot = applyPFamilyRotation(vc, vs, iqMat);
        vc = clamp(rot.cos, -1, 1);
        vs = clamp(rot.sin, -1, 1);
      }
      const off = p * C;
      for (let c = 0; c < C; c++) {
        sinPlane[off + c] = vs;
        cosPlane[off + c] = vc;
      }
    }
  } else if (frame && frame.hex) {
    const sNib = hexToNibbles(frame.hex);
    const cNib = hexToNibbles(frame.cosHex || quadraturePartnerHex(frame.hex));
    const M = sNib.unsigned.length;
    const pad = Math.max(4, Math.round(P * 0.1));
    const span = Math.max(8, P - 2 * pad);
    const thickness = Math.max(1, Math.round(P / 96));

    // Paint the luminous sine & cosine BitWave ribbons across columns c = 0..C-1
    for (let c = 0; c < C; c++) {
      const u = (c / Math.max(1, C)) * M;
      const j0 = Math.floor(u) % M;
      const j1 = (j0 + 1) % M;
      const frac = u - Math.floor(u);

      const sv = sNib.unsigned[j0] * (1 - frac) + sNib.unsigned[j1] * frac;
      const cv = cNib.unsigned[j0] * (1 - frac) + cNib.unsigned[j1] * frac;

      const rowS = pad + Math.round(sv * (span - 1));
      const rowC = pad + Math.round(cv * (span - 1));

      for (let dr = -thickness; dr <= thickness; dr++) {
        const w = Math.exp(-0.5 * (dr / Math.max(0.6, thickness * 0.7)) ** 2);
        const rs = rowS + dr;
        if (rs >= 0 && rs < P) sinPlane[rs * C + c] = Math.max(sinPlane[rs * C + c], w);
        const rc = rowC + dr;
        if (rc >= 0 && rc < P) cosPlane[rc * C + c] = Math.max(cosPlane[rc * C + c], w * 0.85);
      }
    }

    if (iqMat) {
      for (let i = 0; i < P * C; i++) {
        if (sinPlane[i] === 0 && cosPlane[i] === 0) continue;
        const rot = applyPFamilyRotation(cosPlane[i], sinPlane[i], iqMat);
        cosPlane[i] = clamp(rot.cos, -1, 1);
        sinPlane[i] = clamp(rot.sin, -1, 1);
      }
    }
  }

  if (pilots && P >= 8) {
    for (let c = 0; c < C; c++) {
      sinPlane[c] = Math.max(sinPlane[c], 0.72);
      sinPlane[(P - 1) * C + c] = Math.max(sinPlane[(P - 1) * C + c], 0.72);
    }
  }

  // Also synthesize a preview RGBA (top-down, green=sin, cyan-tint=cos) for Studio filmstrip/cover
  const rgba = new Uint8ClampedArray(P * C * 4);
  for (let r = 0; r < P; r++) {
    const srcOff = (P - 1 - r) * C;
    const dstOff = r * C;
    for (let c = 0; c < C; c++) {
      const vs = Math.abs(sinPlane[srcOff + c]);
      const vc = Math.abs(cosPlane[srcOff + c]);
      const o = (dstOff + c) * 4;
      rgba[o] = Math.min(255, Math.round(vs * 90 + vc * 40));
      rgba[o + 1] = Math.min(255, Math.round(Math.min(1, vs + vc * 0.6) * 255));
      rgba[o + 2] = Math.min(255, Math.round(vc * 240 + vs * 60));
      rgba[o + 3] = 255;
    }
  }

  return { sinPlane, cosPlane, rgba };
}

/**
 * Universal Calibration Reference ("Fourier Tuning Fork") — FOURIER-SPEC.md §6.3.
 * Pure procedural RGBA frames (no DOM/Canvas required) testing:
 *   1. Analytic Morlet wavelet envelope + frequency ticks
 *   2. Canonical BitWave quadrature pair (8ADEFEDA85210125 / FEDA852101258ADE)
 *   3. Geometric linearity test card (circle, 45° diagonal, crosshairs)
 *   4. Dirac impulse comb & stepped harmonic ladder (timebase & crest verification)
 */
export function buildTuningForkFrames({ width = 256, height = 256 } = {}) {
  const makeBuf = () => new Uint8ClampedArray(width * height * 4);
  const putPx = (rgba, x, y, r, g, b) => {
    const xi = Math.round(x), yi = Math.round(y);
    if (xi < 0 || xi >= width || yi < 0 || yi >= height) return;
    const o = (yi * width + xi) * 4;
    rgba[o] = Math.max(rgba[o], Math.min(255, Math.round(r)));
    rgba[o + 1] = Math.max(rgba[o + 1], Math.min(255, Math.round(g)));
    rgba[o + 2] = Math.max(rgba[o + 2], Math.min(255, Math.round(b)));
    rgba[o + 3] = 255;
  };
  const fillAlpha = (rgba) => { for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255; };
  const drawDot = (rgba, x, y, rad, r, g, b) => {
    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        if (dx * dx + dy * dy <= rad * rad + 0.25) putPx(rgba, x + dx, y + dy, r, g, b);
      }
    }
  };
  const drawLine = (rgba, x0, y0, x1, y1, rad, r, g, b) => {
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      drawDot(rgba, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, rad, r, g, b);
    }
  };

  // Frame 1: Analytic Morlet Wavelet Atom (double-helical cos/sin inside Gaussian envelope)
  const f1 = makeBuf(); fillAlpha(f1);
  for (let x = 8; x < width - 8; x++) {
    const t = ((x / (width - 1)) - 0.5) * 6.0; // [-3, +3]
    const env = Math.exp(-0.5 * t * t);
    const yEnvTop = height * (0.5 - 0.36 * env);
    const yEnvBot = height * (0.5 + 0.36 * env);
    const ySin = height * (0.5 - 0.34 * env * Math.sin(5.0 * t));
    const yCos = height * (0.5 - 0.34 * env * Math.cos(5.0 * t));
    drawDot(f1, x, yEnvTop, 1, 70, 140, 100);
    drawDot(f1, x, yEnvBot, 1, 70, 140, 100);
    drawDot(f1, x, ySin, 2, 90, 255, 140);
    drawDot(f1, x, yCos, 1, 60, 220, 255);
  }
  // Frequency axis reference ticks along left/right margins
  for (let k = 1; k <= 7; k++) {
    const y = Math.round((k / 8) * (height - 1));
    drawLine(f1, 4, y, 16, y, 1, 140, 255, 180);
    drawLine(f1, width - 16, y, width - 4, y, 1, 140, 255, 180);
  }

  // Frame 2: Canonical BitWave Quadrature Pair (8ADEFEDA85210125 + FEDA852101258ADE)
  const f2 = makeBuf(); fillAlpha(f2);
  const sNib = hexToNibbles(CANONICAL_SIN_HEX).unsigned;
  const cNib = hexToNibbles(CANONICAL_COS_HEX).unsigned;
  const M = sNib.length;
  for (let x = 8; x < width - 8; x++) {
    const u = ((x - 8) / Math.max(1, width - 16)) * M;
    const j0 = Math.floor(u) % M;
    const j1 = (j0 + 1) % M;
    const fr = u - Math.floor(u);
    const sv = sNib[j0] * (1 - fr) + sNib[j1] * fr;
    const cv = cNib[j0] * (1 - fr) + cNib[j1] * fr;
    const ys = height * (0.86 - 0.72 * sv);
    const yc = height * (0.86 - 0.72 * cv);
    drawDot(f2, x, ys, 2, 100, 255, 130);
    drawDot(f2, x, yc, 2, 60, 220, 255);
  }
  // 0x8 void pivot centerline
  drawLine(f2, 8, height * 0.5, width - 8, height * 0.5, 0, 60, 120, 90);

  // Frame 3: Geometric Linearity Card (circle + 45° diagonal + crosshairs)
  const f3 = makeBuf(); fillAlpha(f3);
  const cx = width * 0.5, cy = height * 0.5, rad = Math.min(width, height) * 0.34;
  for (let a = 0; a < 360; a++) {
    const th = (a * Math.PI) / 180;
    drawDot(f3, cx + rad * Math.cos(th), cy + rad * Math.sin(th), 2, 110, 255, 140);
  }
  drawLine(f3, width * 0.14, height * 0.86, width * 0.86, height * 0.14, 2, 110, 255, 150);
  drawLine(f3, width * 0.12, cy, width * 0.88, cy, 1, 70, 200, 120);
  drawLine(f3, cx, height * 0.12, cx, height * 0.88, 1, 70, 200, 120);

  // Frame 4: Vertical Impulse Comb & Stepped Harmonic Ladder
  const f4 = makeBuf(); fillAlpha(f4);
  for (let k = 1; k <= 4; k++) {
    const x = Math.round((k / 5) * width);
    drawLine(f4, x, height * 0.12, x, height * 0.88, 2, 120, 255, 145);
  }
  for (let step = 0; step < 5; step++) {
    const x0 = Math.round((step / 5) * width) + 6;
    const x1 = Math.round(((step + 1) / 5) * width) - 6;
    const y = Math.round(height * (0.82 - step * 0.16));
    drawLine(f4, x0, y, x1, y, 2, 80, 235, 220);
  }

  return [
    { name: "01_morlet_pulse", width, height, rgba: f1 },
    { name: "02_bitwave_quad", width, height, rgba: f2 },
    { name: "03_geom_linearity", width, height, rgba: f3 },
    { name: "04_impulses_crest", width, height, rgba: f4 },
  ];
}
