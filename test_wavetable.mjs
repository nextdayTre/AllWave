// Automated test suite for src/engine/wavetable.js (Serum 2 x BitWave x Chime Frame Engine).
// Run: node test_wavetable.mjs

import assert from "node:assert/strict";
import {
  FRAME_SIZE,
  analyzeFrameFFT,
  synthesizeFromFFT,
  frameToBitWaveHex,
  bitWaveHexToFrame,
  quantizeFrameLattice,
  removeDC,
  normalizeFrame,
  invertPolarity,
  rotateFramePhase,
  quadraturePartnerFrame,
  octaveTileFrame,
  mirrorSymmetry,
  applyGeometryEnvelope,
  applyHarmonicPhasePreset,
  interpolateFrames,
  morphFrameRange,
  deriveFrameStack,
  applyBrushSegment,
  evalWaveExpression,
  makePresetStack,
  createDefaultBank,
  exportOscToBitWaveJson,
  exportBankToChimeTriad,
  importTriadToFrames,
  framesToTimelineRGBA,
} from "./src/engine/wavetable.js";
import {
  CANONICAL_SIN_HEX,
  CANONICAL_COS_HEX,
  octaveTileHex,
} from "./src/agent/triad.mjs";

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

console.log("test_wavetable.mjs");

test("FFT analysis & synthesis round-trip pure sine & multi-harmonic wave", () => {
  const wave = new Float32Array(FRAME_SIZE);
  for (let i = 0; i < FRAME_SIZE; i++) {
    const w = (2 * Math.PI * i) / FRAME_SIZE;
    wave[i] = 0.6 * Math.cos(w) + 0.3 * Math.sin(3 * w) - 0.1 * Math.cos(5 * w);
  }
  const fft = analyzeFrameFFT(wave);
  assert.ok(Math.abs(fft.mags[1] - 0.6) < 1e-4, `bin 1 mag=${fft.mags[1]}`);
  assert.ok(Math.abs(fft.mags[3] - 0.3) < 1e-4, `bin 3 mag=${fft.mags[3]}`);
  assert.ok(Math.abs(fft.mags[5] - 0.1) < 1e-4, `bin 5 mag=${fft.mags[5]}`);
  assert.ok(fft.mags[2] < 1e-5, `bin 2 should be ~0, got ${fft.mags[2]}`);

  const recon = synthesizeFromFFT(fft.mags, fft.phases);
  let maxErr = 0;
  for (let i = 0; i < FRAME_SIZE; i++) {
    maxErr = Math.max(maxErr, Math.abs(wave[i] - recon[i]));
  }
  assert.ok(maxErr < 1e-4, `FFT round-trip maxErr=${maxErr}`);
});

test("BitWave 4-bit hex nibble round-trip preserves CANONICAL_SIN_HEX exactly", () => {
  const frame = bitWaveHexToFrame(CANONICAL_SIN_HEX, { smooth: false });
  assert.equal(frame.length, FRAME_SIZE);
  const backHex = frameToBitWaveHex(frame, 16);
  assert.equal(backHex, CANONICAL_SIN_HEX);
});

test("Quadrature partner +90° matches CANONICAL_COS_HEX exactly", () => {
  const sinFrame = bitWaveHexToFrame(CANONICAL_SIN_HEX, { smooth: false });
  const cosFrame = quadraturePartnerFrame(sinFrame);
  assert.equal(frameToBitWaveHex(cosFrame, 16), CANONICAL_COS_HEX);
});

test("Octave-tiling matches BigInt octaveTileHex (bitwise) and doubles harmonic index (continuous)", () => {
  const base = bitWaveHexToFrame(CANONICAL_SIN_HEX, { smooth: false });
  const tiledBitwise = octaveTileFrame(base, 1, { mode: "bitwise" });
  const expected = octaveTileHex(CANONICAL_SIN_HEX, 1, 64).tiledHex;
  assert.equal(frameToBitWaveHex(tiledBitwise, 16), expected);

  const sine = makePresetStack("sine")[0];
  const octUp = octaveTileFrame(sine, 1, { mode: "continuous" });
  const fft = analyzeFrameFFT(octUp);
  assert.ok(fft.mags[2] > 0.99 && fft.mags[1] < 1e-4, "continuous octave tile shifts fundamental k=1 -> k=2");
});

test("Continuous <-> 4-bit lattice quantization respects kappa wet/dry", () => {
  const sine = makePresetStack("sine")[0];
  const dry = quantizeFrameLattice(sine, { bits: 4, kappa: 0, stepsX: 16 });
  const wet = quantizeFrameLattice(sine, { bits: 4, kappa: 1, stepsX: 16 });
  let dryDiff = 0, wetDiff = 0;
  for (let i = 0; i < FRAME_SIZE; i++) {
    dryDiff += Math.abs(dry[i] - sine[i]);
    wetDiff += Math.abs(wet[i] - sine[i]);
  }
  assert.ok(dryDiff < 1e-5, "kappa=0 must equal dry");
  assert.ok(wetDiff > 2.0, "kappa=1 must quantize noticeably");
});

test("Single-frame DSP ops: removeDC, normalize, invert, symmetry, sphere window, phase presets", () => {
  const shifted = new Float32Array(FRAME_SIZE).fill(0.4);
  for (let i = 0; i < FRAME_SIZE; i++) shifted[i] += 0.25 * Math.sin((2 * Math.PI * i) / FRAME_SIZE);
  const noDc = removeDC(shifted);
  const mean = noDc.reduce((a, b) => a + b, 0) / FRAME_SIZE;
  assert.ok(Math.abs(mean) < 1e-5);

  const norm = normalizeFrame(noDc, 0.98);
  const peak = norm.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  assert.ok(Math.abs(peak - 0.98) < 1e-4);

  const inv = invertPolarity(norm);
  assert.ok(Math.abs(inv[10] + norm[10]) < 1e-6);

  const rot = rotateFramePhase(norm, 0.5);
  assert.ok(Math.abs(rot[0] - norm[FRAME_SIZE / 2]) < 1e-6);

  const even = mirrorSymmetry(makePresetStack("saw")[0], "even");
  assert.ok(Math.abs(even[12] - even[FRAME_SIZE - 1 - 12]) < 1e-6);

  const sph = applyGeometryEnvelope(new Float32Array(FRAME_SIZE).fill(1), "sphere");
  assert.ok(Math.abs(sph[0]) < 1e-6 && Math.abs(sph[FRAME_SIZE - 1]) < 1e-6 && sph[FRAME_SIZE / 2] > 0.99);

  const zp = applyHarmonicPhasePreset(makePresetStack("saw")[0], "zero");
  const zpFft = analyzeFrameFFT(zp);
  assert.ok(Math.abs(zpFft.phases[1]) < 1e-4);
});

test("Morphing (linear, quadrature, spectral) produces smooth endpoints and midpoints", () => {
  const a = makePresetStack("sine")[0];
  const b = makePresetStack("saw")[0];
  for (const mode of ["linear", "quadrature", "spectral"]) {
    const seq = morphFrameRange(a, b, 6, mode);
    assert.equal(seq.length, 6);
    assert.ok(Math.abs(seq[0][64] - a[64]) < 1e-4);
    assert.ok(Math.abs(seq[5][64] - b[64]) < 1e-4);
  }
  // Quadrature midpoint energy check for orthogonal sin & cos
  const sinF = makePresetStack("sine")[0];
  const cosF = makePresetStack("cos")[0];
  const midQ = interpolateFrames(sinF, cosF, 0.5, "quadrature");
  let e = 0;
  for (let i = 0; i < FRAME_SIZE; i++) e += midQ[i] * midQ[i];
  const rms = Math.sqrt(e / FRAME_SIZE);
  assert.ok(Math.abs(rms - Math.SQRT1_2) < 1e-3, `quadrature RMS=${rms}`);
});

test("Cross-oscillator Triad derivation: quad, sub (Null Diff), xor", () => {
  const a = [bitWaveHexToFrame(CANONICAL_SIN_HEX, { smooth: false })];
  const q = deriveFrameStack(a, null, "quad");
  assert.equal(frameToBitWaveHex(q[0], 16), CANONICAL_COS_HEX);

  const diff = deriveFrameStack(a, a, "sub");
  const maxAbs = diff[0].reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  assert.ok(maxAbs < 1e-6, "A - A null diff must cancel to zero");

  const xorZero = deriveFrameStack(a, a, "xor");
  assert.equal(frameToBitWaveHex(xorZero[0], 16), "0000000000000000");
});

test("Safe hex & formula evaluator handles BitWave hex, expressions, and rejects invalid syntax", () => {
  const rHex = evalWaveExpression(CANONICAL_SIN_HEX);
  assert.equal(rHex.ok, true);
  assert.equal(rHex.kind, "hex");
  assert.equal(rHex.hex, CANONICAL_SIN_HEX);

  const rFx = evalWaveExpression("sin(pi * x) + 0.35 * sin(3 * pi * x)");
  assert.equal(rFx.ok, true);
  assert.equal(rFx.kind, "formula");
  assert.equal(rFx.samples.length, FRAME_SIZE);

  const rBad = evalWaveExpression("window.alert(1)");
  assert.equal(rBad.ok, false);
});

test("Interactive brush painting respects 16x16 grid snap and odd mirror", () => {
  const blank = new Float32Array(FRAME_SIZE);
  const painted = applyBrushSegment(blank, 0.1, 0.9, 0.2, 0.9, {
    brush: "step",
    gridX: 16,
    gridY: 16,
    mirror: true,
  });
  assert.ok(painted[Math.floor(0.15 * FRAME_SIZE)] > 0.7);
  assert.ok(painted[FRAME_SIZE - 1 - Math.floor(0.15 * FRAME_SIZE)] < -0.7);
});

test(".bitwave.json & chime-triad/1 export/import round-trip + timeline RGBA baking", () => {
  const bank = createDefaultBank();
  assert.equal(bank.length, 4);

  const bwDoc = exportOscToBitWaveJson(bank[2].frames, { name: "OSC 3 Test" });
  assert.equal(bwDoc.schema, 5);
  assert.equal(Object.keys(bwDoc.lanes).length, bank[2].frames.length);

  const imp = importTriadToFrames(bwDoc);
  assert.equal(imp.ok, true);
  assert.equal(imp.frames.length, bank[2].frames.length);
  assert.equal(frameToBitWaveHex(imp.frames[0], 16), bwDoc.lanes["0"].a);

  const pkt = exportBankToChimeTriad(bank, 0);
  assert.equal(pkt.schema, "chime-triad/1");
  assert.equal(pkt.lanes.length, 4);
  assert.equal(pkt.sinHex.length, 16);

  const specSlots = framesToTimelineRGBA(bank[0].frames.slice(0, 2), { w: 120, h: 80, domain: "spectrum" });
  assert.equal(specSlots.length, 2);
  assert.equal(specSlots[0].rgba.length, 120 * 80 * 4);
  const waveSlots = framesToTimelineRGBA(bank[0].frames.slice(0, 2), { w: 120, h: 80, domain: "waveform" });
  assert.equal(waveSlots.length, 2);
});

console.log(`\nALL ${passed} WAVETABLE TESTS PASSED.`);
