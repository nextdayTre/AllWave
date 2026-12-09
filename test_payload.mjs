// Payload format tests. `node test_payload.mjs`
import {
  encodeLayer2, decodeLayer2, bytesToBlocks, blocksToBytes, crc16,
  L2_BYTES, PAYLOAD_VERSION, FLAG_TRIM, FLAG_BREATHING,
  FLAG_LINEAR_AXIS, FLAG_OUTLINE, FLAG_QUADRATURE, FLAG_PILOTS,
} from "./studio/payload.js";
import {
  buildPreamblePlane, decodePreambleFromPlane, renderPreambleAudio, decodeAcousticPreamble,
  decodeAcousticPreambleAuto, decodeWavMono,
} from "./src/engine/preamble.js";
import { encodeWavMono } from "./js/dsp.js";

let failures = 0;
const check = (name, cond, detail = "") => {
  if (cond) console.log(`[PASS] ${name}${detail ? " (" + detail + ")" : ""}`);
  else { failures++; console.log(`[FAIL] ${name}${detail ? " (" + detail + ")" : ""}`); }
};

const trim = Float32Array.from({ length: 12 }, (_, i) => 0.4 + i * 0.05);
const params = {
  rows: 512, cols: 12, slotDurS: 0.5, numSlots: 12, gain: 0.0228,
  knee: 0.7, brightness: 0.62, density: 0.4, seed: 0xdeadbeef,
  breathing: true, trim,
};

const bytes = encodeLayer2(params);
check("l2 is 64 bytes", bytes.length === L2_BYTES, `${bytes.length}`);

const dec = decodeLayer2(bytes);
check("l2 decodes", dec.ok, dec.reason || "ok");
check("l2 magic + version", dec.ok && dec.fields.version === PAYLOAD_VERSION);
check("l2 rows/cols round-trip", dec.ok && dec.fields.rows === 512 && dec.fields.cols === 12);
check("l2 slotDur round-trip", dec.ok && Math.abs(dec.fields.slotDurS - 0.5) < 1e-6);
check("l2 gain round-trip", dec.ok && Math.abs(dec.fields.gain - 0.0228) < 0.0001, dec.ok ? String(dec.fields.gain) : "");
check("l2 flags", dec.ok && dec.fields.breathing === true && dec.fields.trim.length === 12);
check("l2 trim round-trip", dec.ok && Math.abs(dec.fields.trim[5] - trim[5]) < 0.005,
  dec.ok ? `${dec.fields.trim[5].toFixed(3)} vs ${trim[5].toFixed(3)}` : "");

// corruption must be rejected
{
  const bad = Uint8Array.from(bytes);
  bad[12] ^= 0xff;
  check("l2 rejects corrupt byte", !decodeLayer2(bad).ok, decodeLayer2(bad).reason);
  const badMagic = Uint8Array.from(bytes);
  badMagic[0] = 0;
  check("l2 rejects bad magic", !decodeLayer2(badMagic).ok);
}

// no trim -> no trim flag
{
  const noTrim = decodeLayer2(encodeLayer2({ ...params, trim: null }));
  check("l2 without trim sets no trim flag", noTrim.ok && noTrim.fields.trim.length === 0);
}

// block packing
{
  const blocks = bytesToBlocks(bytes);
  check("blocks: 64 bytes -> 512 bits", blocks.length === 512, `${blocks.length}`);
  check("blocks: values are 0 or 255", blocks.every((v) => v === 0 || v === 255));
  const back = blocksToBytes(blocks);
  check("blocks: round-trip", back.every((v, i) => v === bytes[i]));
}

// crc guard
check("crc16 is deterministic", crc16(bytes, 0, 22) === crc16(bytes, 0, 22));

// large trim must not overflow the strip
{
  const big = decodeLayer2(encodeLayer2({ ...params, numSlots: 200, trim: new Float32Array(200).fill(0.9) }));
  check("l2: >24 slots drops trim rather than overflowing", big.ok && big.fields.trim.length === 0,
    big.ok ? `trim=${big.fields.trim.length}` : big.reason);
}

// Phase 3: extended Fourier-Spec flags + Acoustic L2 Preamble (Slot 0) round-trip
{
  const extBytes = encodeLayer2({
    rows: 128, cols: 32, slotDurS: 2.0, numSlots: 4, gain: 0.08, knee: 0.7,
    brightness: 0.12, density: 0.06, seed: 0x1337c0de,
    breathing: false, linearAxis: true, outline: true, quadrature: true, pilots: true,
    trim: Float32Array.from([1.0, 0.9, 1.1, 0.95]),
  });
  const extDec = decodeLayer2(extBytes);
  check("l2 extended flags round-trip",
    extDec.ok && extDec.fields.linearAxis && extDec.fields.outline && extDec.fields.quadrature && extDec.fields.pilots && !extDec.fields.breathing,
    extDec.ok ? "all 4 flags ok" : extDec.reason);

  // Plane round-trip
  const plane = buildPreamblePlane(extBytes, 128, 32, { pilots: true });
  const fromPlane = decodePreambleFromPlane(plane, 128, 32);
  check("preamble: plane -> decodeLayer2 CRC16 verified", fromPlane.ok && fromPlane.fields.rows === 128 && fromPlane.fields.seed === 0x1337c0de);

  // Clean acoustic synthesis -> matched DFT decode (Walkie-Talkie radio-narrow band: 350-2950 Hz, 1.0 s)
  const { audio } = renderPreambleAudio(extBytes, {
    sr: 48000, fMinHz: 350, fMaxHz: 2950, freqAxis: "linear", rows: 128, cols: 32, durationS: 1.0, pilots: true,
  });
  const acoustic = decodeAcousticPreamble(audio, {
    sr: 48000, fMinHz: 350, fMaxHz: 2950, freqAxis: "linear", rows: 128, durationS: 1.0,
  });
  check("preamble: 1.0s radio-narrow acoustic decode + CRC16",
    acoustic.ok && acoustic.pilotsDetected && acoustic.fields.rows === 128 && acoustic.fields.linearAxis,
    acoustic.ok ? `pilots=${acoustic.pilotsDetected} ratio=${acoustic.pilotRatio}` : acoustic.reason);

  // Noisy channel survival test (deterministic PRNG additive white noise)
  const noisy = Float32Array.from(audio);
  let prng = 424242;
  for (let i = 0; i < noisy.length; i++) {
    prng = (Math.imul(prng, 1664525) + 1013904223) >>> 0;
    const n = ((prng / 4294967296) * 2 - 1) * 0.08;
    noisy[i] += n;
  }
  const noisyDec = decodeAcousticPreamble(noisy, {
    sr: 48000, fMinHz: 350, fMaxHz: 2950, freqAxis: "linear", rows: 128, durationS: 1.0,
  });
  check("preamble: survives additive white noise channel + CRC16",
    noisyDec.ok && noisyDec.fields.seed === 0x1337c0de,
    noisyDec.ok ? "crc verified under noise" : noisyDec.reason);

  // Auto-profile acoustic decode from a 24-bit WAV file (Chime Preset #15 physical-archive @ 28 kHz)
  const archBytes = encodeLayer2({
    rows: 256, cols: 32, slotDurS: 1.0, numSlots: 24, gain: 0.08, knee: 0.7,
    brightness: 0.08, density: 0.05, seed: 0x0015c41e,
    breathing: false, linearAxis: true, outline: true, quadrature: false, pilots: true,
  });
  const archRender = renderPreambleAudio(archBytes, {
    sr: 28000, fMinHz: 200, fMaxHz: 12000, freqAxis: "linear", rows: 256, cols: 32, durationS: 1.0, pilots: true,
  });
  const wav24 = encodeWavMono(archRender.audio, 28000, 24);
  const wavDec = decodeWavMono(wav24);
  check("wav: 24-bit mono RIFF WAV decodes cleanly", wavDec.ok && wavDec.sampleRate === 28000 && wavDec.samples.length === archRender.audio.length);
  const autoDec = decodeAcousticPreambleAuto(wavDec.samples, { sr: wavDec.sampleRate });
  check("preamble: auto-profile decode locks physical-archive @ 28kHz WAV",
    autoDec.ok && autoDec.profile === "physical-archive" && autoDec.fields.rows === 256 && autoDec.fields.numSlots === 24 && autoDec.fields.outline,
    autoDec.ok ? `profile=${autoDec.profile} slots=${autoDec.fields.numSlots}` : autoDec.reason);
}

console.log(failures === 0 ? "\nALL PAYLOAD TESTS PASSED." : `\n${failures} PAYLOAD TEST(S) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
