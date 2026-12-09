// Timeline shape shared by every engine and by the level model.
//
// { P, C, slotDur, freqs, planes[], slotGain? }
//   P, C      partial rows / columns per slot
//   slotDur   seconds per slot (also the frame/page duration)
//   freqs     Float64Array(P) partial frequencies in Hz
//   planes    Array of Float32Array(P*C), values in [0,1]
//   slotGain  optional Float32Array(slots) — the level-model trim stage

export function makeTimeline({
  P, C, slotDur, freqs, planes, slotGain = null,
  cosPlanes = null, quadratureMode = "off", freqAxis = "log", speed = 1,
}) {
  const tl = { P, C, slotDur, freqs, planes, slotGain, cosPlanes, quadratureMode, freqAxis, speed };
  const errs = validateTimeline(tl);
  if (errs.length) throw new Error("Invalid timeline: " + errs.join("; "));
  return tl;
}

export function validateTimeline(tl) {
  const errs = [];
  if (!tl || typeof tl !== "object") return ["timeline is not an object"];
  if (!Number.isInteger(tl.P) || tl.P <= 0) errs.push(`P must be a positive integer (got ${tl.P})`);
  if (!Number.isInteger(tl.C) || tl.C <= 0) errs.push(`C must be a positive integer (got ${tl.C})`);
  if (!(tl.slotDur > 0)) errs.push(`slotDur must be > 0 (got ${tl.slotDur})`);
  if (!tl.freqs || tl.freqs.length !== tl.P) errs.push(`freqs must have P entries (got ${tl.freqs && tl.freqs.length})`);
  if (!Array.isArray(tl.planes)) errs.push("planes must be an array");
  else {
    const want = tl.P * tl.C;
    for (let i = 0; i < tl.planes.length; i++) {
      const pl = tl.planes[i];
      if (!pl || pl.length !== want) { errs.push(`plane ${i} must have ${want} samples (got ${pl && pl.length})`); break; }
    }
    if (tl.cosPlanes) {
      if (!Array.isArray(tl.cosPlanes) || tl.cosPlanes.length !== tl.planes.length) {
        errs.push(`cosPlanes must have ${tl.planes.length} entries`);
      } else {
        for (let i = 0; i < tl.cosPlanes.length; i++) {
          const cp = tl.cosPlanes[i];
          if (cp && cp.length !== want) { errs.push(`cosPlane ${i} must have ${want} samples`); break; }
        }
      }
    }
    if (tl.slotGain && tl.slotGain.length !== tl.planes.length) {
      errs.push(`slotGain must have ${tl.planes.length} entries (got ${tl.slotGain.length})`);
    }
  }
  return errs;
}

export function timelineDuration(tl) {
  const speed = Number(tl.speed) > 0 ? Number(tl.speed) : 1;
  return (tl.planes ? tl.planes.length : 0) * (tl.slotDur / speed);
}

export function timelineSamples(tl, sampleRate) {
  const speed = Number(tl.speed) > 0 ? Number(tl.speed) : 1;
  return (tl.planes ? tl.planes.length : 0) * Math.round((tl.slotDur / speed) * sampleRate);
}

/** Deep-enough clone (planes and slotGain copied) so an engine can own its data. */
export function cloneTimeline(tl) {
  return {
    P: tl.P, C: tl.C, slotDur: tl.slotDur,
    freqs: Float64Array.from(tl.freqs),
    planes: tl.planes.map((p) => Float32Array.from(p)),
    cosPlanes: tl.cosPlanes ? tl.cosPlanes.map((p) => (p ? Float32Array.from(p) : null)) : null,
    slotGain: tl.slotGain ? Float32Array.from(tl.slotGain) : null,
    quadratureMode: tl.quadratureMode || "off",
    freqAxis: tl.freqAxis || "log",
    speed: tl.speed || 1,
  };
}
