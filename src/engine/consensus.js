// Acoustic Consensus — Simple, Pure Category Waveshaping Engine
//
// Core model (1D BitWave / Fourier waveshaping):
//   • Category ("Favorite Snack" or Trivia prompt) = one parent sine wave.
//   • Each option (Grapes, Cashews, Jelly Beans, Cookies) = its own pure sine wave
//     occupying a dedicated region of the category wave, with a clean musical Just-Intonation pitch.
//   • Natural waveshaping of the category wave IS the tally:
//       S_room(t) = w_parent(t) + Σ_i s_i(t)
//   • Swapping your vote simply shifts your amplitude from one region to another:
//       S_room' = S_room - s_old + s_new
//   • In Trivia/Boolean mode, the correct answer is an independent reference wave:
//       - Personal check:  s_mine - s_correct === 0  (flat silent line => correct!)
//       - Room Ø check:    S_room - n_correct * s_correct (flattens the right region,
//                          independent of how other responses shaped the category wave)
//   • Validation artifacts = your pre-submission personal audio render (and WAV export)
//     played/compared directly against the live room wave.
//
// Zero dependencies — deterministic in Node and browser.

import { encodeBitWaveHex, measureBuffer } from "./tracks.js";

export const SURVEY_PRESETS = Object.freeze({
  snack: Object.freeze({
    id: "snack",
    mode: "survey",
    title: "Favorite Snack",
    hostId: "Ms. Rivera · Room 204",
    questionId: "snack-q1",
    prompt: "Tap a waveform to cast your vote — the green category wave shapes itself into the tally.",
    correctId: null,
    options: Object.freeze([
      Object.freeze({ id: "grapes",  label: "Grapes",      cycles: 4, freqHz: 261.63 }), // C4 (1/1)
      Object.freeze({ id: "cashews", label: "Cashews",     cycles: 5, freqHz: 327.03 }), // E4 (5/4)
      Object.freeze({ id: "jelly",   label: "Jelly Beans", cycles: 6, freqHz: 392.44 }), // G4 (3/2)
      Object.freeze({ id: "cookies", label: "Cookies",     cycles: 8, freqHz: 523.25 }), // C5 (2/1)
    ]),
  }),
  trivia: Object.freeze({
    id: "trivia",
    mode: "trivia",
    title: "Quick Trivia",
    hostId: "Friday Trivia Host",
    questionId: "trivia-q7",
    prompt: "Which wave property stays flat (0) when a signal is summed with its exact inverse?",
    correctId: "phase",
    options: Object.freeze([
      Object.freeze({ id: "tempo",  label: "Tempo",          cycles: 4, freqHz: 261.63 }),
      Object.freeze({ id: "phase",  label: "Null Sum (Ø)",   cycles: 5, freqHz: 327.03 }),
      Object.freeze({ id: "reverb", label: "Room Reverb",    cycles: 6, freqHz: 392.44 }),
      Object.freeze({ id: "bit",    label: "Bit Depth",      cycles: 8, freqHz: 523.25 }),
    ]),
  }),
});

export const WAVE_CONFIG = Object.freeze({
  sr: 48000,
  durationSec: 0.8,   // 0.8 s total category wave (0.2 s per option region)
  parentAmp: 0.08,    // gentle neutral parent sine carrier when 0 votes exist
  parentFreqHz: 130.81, // C3 warm root beneath the 4 regions
  voteAmp: 0.12,      // exact unit amplitude added by one person's vote
  visPoints: 512,     // 1D visual vector resolution (crisp green BitWave line)
});

/** Deterministic 32-bit FNV-1a hash for polling-entity FM provenance. */
function fnv1a32(str) {
  let h = 0x811c9dc5;
  const s = String(str || "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Derive a deterministic FM provenance profile for a polling entity (teacher, trivia host,
 * prediction market) + question ID at question creation time:
 *   • carrierHz & modRatio & modIndex identify the polling entity consistently across polls
 *   • questionPhaseRad & questionTag uniquely stamp this specific starting category wave
 */
export function buildHostFmProfile(
  hostId = "Room Host",
  questionId = "q1",
  cfg = WAVE_CONFIG,
  { continuityPhaseRad = null, seq = 1, timestampMs = null } = {}
) {
  const cleanHost = String(hostId || "Room Host").trim();
  const cleanQ = String(questionId || "q1").trim();
  const hHost = fnv1a32(`allwave-host|${cleanHost}`);
  const hQ = fnv1a32(`allwave-q|${cleanHost}|${cleanQ}|${seq}|${timestampMs ?? ""}`);

  // Warm low carrier (110..175 Hz) + clean musical FM modulator ratio (1.5..3.5x)
  const carrierHz = Number((110 + ((hHost & 0xff) / 255) * 65).toFixed(2));
  const modRatio = Number((1.5 + (((hHost >>> 8) & 0xff) / 255) * 2.0).toFixed(2));
  const modHz = Number((carrierHz * modRatio).toFixed(2));
  const modIndex = Number((0.9 + (((hHost >>> 16) & 0xff) / 255) * 1.4).toFixed(2));
  const questionPhaseRad = Number.isFinite(continuityPhaseRad)
    ? (((continuityPhaseRad % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI))
    : ((hQ & 0xffff) / 65536) * 2 * Math.PI;
  const visModCycles = 2 + ((hHost >>> 24) % 4); // 2..5 visible ripples on the 1D parent line

  return Object.freeze({
    hostId: cleanHost,
    questionId: cleanQ,
    seq,
    timestampMs,
    carrierHz,
    modRatio,
    modHz,
    modIndex,
    questionPhaseRad,
    visModCycles,
    fingerprint: (hQ.toString(16).padStart(8, "0")).toUpperCase(),
  });
}

/** Smooth Hann taper inside one region so boundaries are click-free and visually organic. */
function regionWindow(u) {
  return 0.5 * (1 - Math.cos(2 * Math.PI * u));
}

/**
 * Render the Host's FM-Signed Parent Sine Wave (the permanent starting category wave).
 *   w_parent(t) = A_parent * sin(2π·f_host·t + β·sin(2π·f_mod·t + φ_q))
 *
 * FM = Polling Entity Provenance (who created the question).
 * AM = Anonymous Responder Waveshaping (what the room answered).
 */
export function renderParentWave(cfg = WAVE_CONFIG, hostFm = null) {
  const n = Math.round(cfg.sr * cfg.durationSec);
  const audio = new Float32Array(n);
  const vis = new Float32Array(cfg.visPoints);

  if (hostFm) {
    const wC = 2 * Math.PI * hostFm.carrierHz;
    const wM = 2 * Math.PI * hostFm.modHz;
    const beta = hostFm.modIndex;
    const phiQ = hostFm.questionPhaseRad;
    for (let i = 0; i < n; i++) {
      const t = i / cfg.sr;
      const u = i / (n - 1);
      audio[i] = cfg.parentAmp * Math.sin(wC * t + beta * Math.sin(wM * t + phiQ)) * regionWindow(u);
    }
    for (let x = 0; x < cfg.visPoints; x++) {
      const u = x / (cfg.visPoints - 1);
      const fmPhase = 2 * Math.PI * u + (beta * 0.55) * Math.sin(2 * Math.PI * hostFm.visModCycles * u + phiQ);
      vis[x] = cfg.parentAmp * Math.sin(fmPhase);
    }
  } else {
    const twoPiF = 2 * Math.PI * cfg.parentFreqHz;
    for (let i = 0; i < n; i++) {
      const t = i / cfg.sr;
      const u = i / (n - 1);
      audio[i] = cfg.parentAmp * Math.sin(twoPiF * t) * regionWindow(u);
    }
    for (let x = 0; x < cfg.visPoints; x++) {
      const u = x / (cfg.visPoints - 1);
      vis[x] = cfg.parentAmp * Math.sin(2 * Math.PI * u);
    }
  }

  return {
    audio,
    vis,
    hostFm,
    hexVector: encodeBitWaveHex(vis, { nibbles: 32 }),
  };
}

/**
 * Render one option's own pure sine wave localized cleanly to its region of the category wave.
 * Every voter who selects `optionIndex` produces this exact deterministic unit wave.
 */
export function renderOptionWave(preset, optionIndex, cfg = WAVE_CONFIG) {
  const opts = preset.options;
  const count = opts.length;
  if (optionIndex < 0 || optionIndex >= count) {
    throw new Error(`Invalid optionIndex ${optionIndex}`);
  }
  const opt = opts[optionIndex];

  // Audio buffer (exact regional sine wave at the option's Just-Intonation pitch)
  const n = Math.round(cfg.sr * cfg.durationSec);
  const audio = new Float32Array(n);
  const startS = Math.floor((optionIndex / count) * n);
  const endS = Math.floor(((optionIndex + 1) / count) * n);
  const lenS = Math.max(1, endS - startS);
  const twoPiF = 2 * Math.PI * opt.freqHz;

  for (let i = startS; i < endS; i++) {
    const localU = (i - startS) / Math.max(1, lenS - 1);
    const localT = (i - startS) / cfg.sr;
    audio[i] = cfg.voteAmp * Math.sin(twoPiF * localT) * regionWindow(localU);
  }

  // 1D Visual vector (clean sine cycles inside the option's region on the category wave)
  const vis = new Float32Array(cfg.visPoints);
  const startV = Math.floor((optionIndex / count) * cfg.visPoints);
  const endV = Math.floor(((optionIndex + 1) / count) * cfg.visPoints);
  const lenV = Math.max(1, endV - startV);

  for (let x = startV; x < endV; x++) {
    const localU = (x - startV) / Math.max(1, lenV - 1);
    vis[x] = cfg.voteAmp * Math.sin(2 * Math.PI * opt.cycles * localU) * regionWindow(localU);
  }

  // Energy for exact inner-product tally projection
  let audioEnergy = 0;
  for (let i = startS; i < endS; i++) audioEnergy += audio[i] * audio[i];

  return {
    optionId: opt.id,
    optionIndex,
    label: opt.label,
    freqHz: opt.freqHz,
    audio,
    vis,
    audioEnergy,
    hexVector: encodeBitWaveHex(vis, { nibbles: 16 }),
  };
}

/** Precompute all canonical option waves + FM-signed starting parent wave for a preset. */
export function buildCategoryPack(
  preset,
  cfg = WAVE_CONFIG,
  { hostId = null, questionId = null, hostFm = null } = {}
) {
  const resolvedHost = hostId ?? (hostFm && hostFm.hostId) ?? preset.hostId ?? "Room Host";
  const resolvedQ = questionId ?? (hostFm && hostFm.questionId) ?? preset.questionId ?? preset.id;
  const fm = hostFm || buildHostFmProfile(resolvedHost, resolvedQ, cfg);
  const parent = renderParentWave(cfg, fm);
  const options = preset.options.map((_, idx) => renderOptionWave(preset, idx, cfg));
  const byId = {};
  for (const o of options) byId[o.optionId] = o;
  return { preset, cfg, hostFm: fm, parent, options, byId };
}

/**
 * Self-Generative Entity Continuity & Trust Vector:
 * Each poll created by an entity at timestamp `t_k` advances its FM phase continuously
 * from the previous poll (`t_{k-1}` + elapsed Δt + previous starting-wave handoff).
 *
 *   • Zoomed in  (single poll):  one FM-signed starting category wave at moment `t_k`
 *   • Zoomed out (over time):    the cumulative sum of their polls = the entity's Trust Vector,
 *                                making impersonation break phase-continuity immediately.
 */
export function createEntityContinuity(hostId = "Room Host", cfg = WAVE_CONFIG) {
  const n = Math.round(cfg.sr * cfg.durationSec);
  return {
    hostId: String(hostId || "Room Host").trim(),
    cfg,
    history: [],
    trustAudio: new Float32Array(n),
    trustVis: new Float32Array(cfg.visPoints),
    trustHex: "8".repeat(32),
  };
}

/** Compute the exact expected FM phase handoff from `prevEntry` to a new poll at `timestampMs`. */
export function expectedNextContinuityPhase(prevEntry, timestampMs) {
  const dtSec = Math.max(0.001, (Number(timestampMs) - Number(prevEntry.timestampMs)) / 1000);
  const prevDrift = (fnv1a32(prevEntry.parentHex) / 4294967296) * Math.PI;
  const raw = prevEntry.hostFm.questionPhaseRad + 2 * Math.PI * prevEntry.hostFm.modHz * dtSec + prevDrift;
  return ((raw % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
}

/**
 * Mint the next poll along the entity's continuous time-zoom trajectory and fold its
 * starting category wave into the entity's cumulative Trust Vector.
 */
export function mintNextPollWave(chain, { questionId = null, timestampMs = Date.now() } = {}) {
  const seq = chain.history.length + 1;
  const qId = questionId || `poll-${seq}`;
  const prev = chain.history.length ? chain.history[chain.history.length - 1] : null;
  const nextPhase = prev ? expectedNextContinuityPhase(prev, timestampMs) : null;

  const hostFm = buildHostFmProfile(chain.hostId, qId, chain.cfg, {
    continuityPhaseRad: nextPhase,
    seq,
    timestampMs,
  });
  const parent = renderParentWave(chain.cfg, hostFm);

  // Accumulate into the self-generative Trust Vector (sum of entity's published starting waves)
  for (let i = 0; i < chain.trustAudio.length; i++) chain.trustAudio[i] += parent.audio[i];
  for (let x = 0; x < chain.trustVis.length; x++) chain.trustVis[x] += parent.vis[x];
  chain.trustHex = encodeBitWaveHex(chain.trustVis, { nibbles: 32 });

  const entry = {
    seq,
    questionId: qId,
    timestampMs,
    hostFm,
    parent,
    parentHex: parent.hexVector,
    prevFingerprint: prev ? prev.hostFm.fingerprint : null,
  };
  chain.history.push(entry);
  return entry;
}

/**
 * Verify Time-Continuity Handoff between two consecutive polls from the same polling entity.
 * A genuine poll lands with ~0 phase jump along the entity's continuous FM curve;
 * an impostor minting outside the continuity chain produces an unmistakable phase break.
 */
export function verifyContinuityHandoff(prevEntry, nextEntry) {
  if (!prevEntry || !nextEntry) return { continuous: false, phaseJumpRad: Math.PI };
  if (prevEntry.hostFm.hostId !== nextEntry.hostFm.hostId) {
    return { continuous: false, phaseJumpRad: Math.PI };
  }
  const expected = expectedNextContinuityPhase(prevEntry, nextEntry.timestampMs);
  const actual = nextEntry.hostFm.questionPhaseRad;
  let diff = Math.abs(actual - expected) % (2 * Math.PI);
  if (diff > Math.PI) diff = 2 * Math.PI - diff;
  return {
    continuous: diff < 1e-4 && nextEntry.prevFingerprint === prevEntry.hostFm.fingerprint,
    phaseJumpRad: diff,
    expectedPhaseRad: expected,
    actualPhaseRad: actual,
  };
}

/**
 * Verify Polling-Entity Origin (Permanent Record Check):
 * Strips the tallied option waves from `shapedWave` to recover the underlying starting
 * category wave, then null-tests it against `expectedParentWave` (the host's archived start wave).
 * Exact zero residual proves the room wave originated from that authentic host & question!
 */
export function verifyHostOrigin(pack, shapedWave, expectedParentWave = pack.parent) {
  const tally = readWaveTally(pack, shapedWave, { includeParent: true });
  const n = shapedWave.audio.length;
  const recovered = new Float32Array(n);
  recovered.set(shapedWave.audio);

  for (const opt of pack.options) {
    const cnt = tally.counts[opt.optionId] || 0;
    if (!cnt) continue;
    for (let i = 0; i < n; i++) recovered[i] -= cnt * opt.audio[i];
  }

  const ref = expectedParentWave.audio;
  let maxErr = 0;
  for (let i = 0; i < n; i++) {
    const d = Math.abs(recovered[i] - ref[i]);
    if (d > maxErr) maxErr = d;
  }
  return {
    authentic: maxErr < 1e-4,
    maxErr,
    recoveredParentAudio: recovered,
    hostFm: expectedParentWave.hostFm || null,
  };
}

/**
 * Sum votes directly onto the parent sine wave.
 * The natural waveshaping of the category wave IS the tally.
 */
export function shapeCategoryWave(pack, voteOptionIds, { includeParent = true } = {}) {
  const n = pack.parent.audio.length;
  const vLen = pack.parent.vis.length;
  const audio = new Float32Array(n);
  const vis = new Float32Array(vLen);

  if (includeParent) {
    audio.set(pack.parent.audio);
    vis.set(pack.parent.vis);
  }

  let totalVotes = 0;
  for (const id of voteOptionIds || []) {
    const opt = pack.byId[id];
    if (!opt) continue;
    for (let i = 0; i < n; i++) audio[i] += opt.audio[i];
    for (let x = 0; x < vLen; x++) vis[x] += opt.vis[x];
    totalVotes++;
  }

  return {
    audio,
    vis,
    totalVotes,
    level: measureBuffer(audio),
    hexVector: encodeBitWaveHex(vis, { nibbles: 32 }),
  };
}

/**
 * Swap a vote directly on the shaped category wave by shifting one unit of amplitude
 * from `fromOptionId` to `toOptionId`:
 *   S' = S - s_from + s_to
 */
export function shiftVoteAmplitude(pack, shapedWave, fromOptionId, toOptionId) {
  const fromOpt = pack.byId[fromOptionId];
  const toOpt = pack.byId[toOptionId];
  const n = shapedWave.audio.length;
  const vLen = shapedWave.vis.length;
  const audio = new Float32Array(shapedWave.audio);
  const vis = new Float32Array(shapedWave.vis);

  if (fromOpt) {
    for (let i = 0; i < n; i++) audio[i] -= fromOpt.audio[i];
    for (let x = 0; x < vLen; x++) vis[x] -= fromOpt.vis[x];
  }
  if (toOpt) {
    for (let i = 0; i < n; i++) audio[i] += toOpt.audio[i];
    for (let x = 0; x < vLen; x++) vis[x] += toOpt.vis[x];
  }

  return {
    audio,
    vis,
    totalVotes: shapedWave.totalVotes + (toOpt ? 1 : 0) - (fromOpt ? 1 : 0),
    level: measureBuffer(audio),
    hexVector: encodeBitWaveHex(vis, { nibbles: 32 }),
  };
}

/**
 * Read exact vote counts directly from the shaped category wave (after removing the neutral parent).
 */
export function readWaveTally(pack, shapedWave, { includeParent = true } = {}) {
  const n = pack.parent.audio.length;
  const counts = {};
  const exact = {};
  let total = 0;
  let maxCount = 0;
  let winners = [];

  for (const opt of pack.options) {
    let dot = 0;
    for (let i = 0; i < n; i++) {
      const sample = includeParent ? shapedWave.audio[i] - pack.parent.audio[i] : shapedWave.audio[i];
      dot += sample * opt.audio[i];
    }
    const est = opt.audioEnergy > 0 ? dot / opt.audioEnergy : 0;
    const rounded = Math.max(0, Math.round(est));
    exact[opt.optionId] = est;
    counts[opt.optionId] = rounded;
    total += rounded;
    if (rounded > maxCount) {
      maxCount = rounded;
      winners = [opt.optionId];
    } else if (rounded === maxCount && rounded > 0) {
      winners.push(opt.optionId);
    }
  }

  return { counts, exact, total, maxCount, winners };
}

/**
 * Room Capacity & Even-Participation Invariant (non-identifying):
 *   A_max = total_polled_users * max_amp_choice(A | B | C | D)
 *
 * Guarantees identical per-person weight, honest visual/audio headroom without
 * misleading auto-zoom, anonymous participation progress, and overflow detection.
 */
export function evaluateRoomCapacity(pack, shapedWave, roomSize, { includeParent = true } = {}) {
  const polledUsers = Math.max(1, Math.floor(Number(roomSize) || 1));
  const unitAmp = pack.cfg.voteAmp;
  const maxAmplitude = polledUsers * unitAmp;
  const tally = readWaveTally(pack, shapedWave, { includeParent });
  const usedAmplitude = tally.total * unitAmp;
  const participationRatio = maxAmplitude > 0 ? usedAmplitude / maxAmplitude : 0;
  const remainingUsers = polledUsers - tally.total;

  let status = "WAITING";
  if (tally.total === polledUsers) status = "COMPLETE";
  else if (tally.total > polledUsers) status = "OVERFLOW";

  return {
    polledUsers,
    unitAmp,
    maxAmplitude,
    usedAmplitude,
    participationRatio,
    remainingUsers,
    totalResponses: tally.total,
    status,
    // Peak ceiling including the neutral parent sine wave
    visualCeiling: (includeParent ? pack.cfg.parentAmp : 0) + maxAmplitude,
  };
}

/**
 * Trivia / Boolean Polarity Null Test (Ø):
 *   1. Personal check:  myWave - correctWave === 0 (exact flat silent line iff correct!)
 *   2. Room Ø check:    roomWave - n_correct * correctWave (flattens the correct region to
 *      neutral parent level, revealing all other responses independently of popularity)
 */
export function nullTestWave(pack, shapedWave, { myOptionId = null, correctId = null, includeParent = true } = {}) {
  const key = correctId || pack.preset.correctId;
  const ref = key ? pack.byId[key] : null;
  if (!ref) return null;

  const tally = readWaveTally(pack, shapedWave, { includeParent });
  const nCorrect = tally.counts[key] || 0;
  const n = pack.parent.audio.length;
  const vLen = pack.parent.vis.length;

  // Room residual with the correct region nulled out
  const roomResidualAudio = new Float32Array(n);
  const roomResidualVis = new Float32Array(vLen);
  for (let i = 0; i < n; i++) roomResidualAudio[i] = shapedWave.audio[i] - nCorrect * ref.audio[i];
  for (let x = 0; x < vLen; x++) roomResidualVis[x] = shapedWave.vis[x] - nCorrect * ref.vis[x];

  // Personal check: myWave - correctWave
  let personalCorrect = null;
  let personalResidualAudio = null;
  let personalResidualVis = null;
  if (myOptionId && pack.byId[myOptionId]) {
    const mine = pack.byId[myOptionId];
    personalResidualAudio = new Float32Array(n);
    personalResidualVis = new Float32Array(vLen);
    let maxAbs = 0;
    for (let i = 0; i < n; i++) {
      const d = mine.audio[i] - ref.audio[i];
      personalResidualAudio[i] = d;
      const a = d < 0 ? -d : d;
      if (a > maxAbs) maxAbs = a;
    }
    for (let x = 0; x < vLen; x++) personalResidualVis[x] = mine.vis[x] - ref.vis[x];
    personalCorrect = maxAbs < 1e-6;
  }

  return {
    correctId: key,
    correctLabel: ref.label,
    nCorrect,
    totalVotes: tally.total,
    roomResidualAudio,
    roomResidualVis,
    personalCorrect,
    personalResidualAudio,
    personalResidualVis,
  };
}

/**
 * Personal Validation Playback Artifact:
 * Subtract your personal archived option wave from the room wave (`room - mine`)
 * so you can see and hear your exact unit of amplitude lift cleanly out of its region.
 */
export function subtractMyWave(pack, shapedWave, myOptionId) {
  const mine = pack.byId[myOptionId];
  if (!mine) return null;
  const n = shapedWave.audio.length;
  const vLen = shapedWave.vis.length;
  const audio = new Float32Array(n);
  const vis = new Float32Array(vLen);
  for (let i = 0; i < n; i++) audio[i] = shapedWave.audio[i] - mine.audio[i];
  for (let x = 0; x < vLen; x++) vis[x] = shapedWave.vis[x] - mine.vis[x];

  const before = readWaveTally(pack, shapedWave);
  const after = readWaveTally(pack, { audio, vis });
  return {
    audio,
    vis,
    countBefore: before.counts[myOptionId],
    countAfter: after.counts[myOptionId],
    presentInRegion: before.counts[myOptionId] >= 1,
  };
}

/**
 * Safe speaker playback scaling.
 * When `ceilingAmp` (= parentAmp + total_polled_users * max_amp_choice) is provided,
 * playback preserves true relative room loudness against the room's max amplitude ceiling!
 */
export function normalizeForPlayback(samples, targetPeak = 0.85, ceilingAmp = null) {
  const n = samples.length;
  const out = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const a = samples[i] < 0 ? -samples[i] : samples[i];
    if (a > peak) peak = a;
  }
  if (peak < 1e-6) return out;
  const ref = Number.isFinite(ceilingAmp) && ceilingAmp > 0 ? Math.max(ceilingAmp, peak) : peak;
  const scale = targetPeak / ref;
  for (let i = 0; i < n; i++) out[i] = samples[i] * scale;
  return out;
}

/** Encode a mono Float32Array as a clean 16-bit PCM WAV (portable personal validation artifact). */
export function encodeWav16(samples, sr = WAVE_CONFIG.sr) {
  const norm = normalizeForPlayback(samples, 0.85);
  const numSamples = norm.length;
  const dataBytes = numSamples * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);

  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);

  let off = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, norm[i]));
    view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    off += 2;
  }
  return new Uint8Array(buf);
}
