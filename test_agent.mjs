// Agent-layer tests: registry, envelopes, every error code, determinism, artifacts, PNG.
//   node test_agent.mjs
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  callTool, getManifest, toolNames, toJson, SCHEMA_VERSION, TOOLSET, ERROR_CODES,
} from "./src/agent/tools.mjs";
import { buildArtifacts } from "./scripts/gen-agent-artifacts.mjs";
import { buildDeeplink, parseDeeplink, encodeFragment, normalizeState } from "./src/agent/deeplink.mjs";
import { decodePng } from "./src/agent/png.mjs";
import { buildFromFrames, demoFrames, tuningForkFrames } from "./src/agent/build.mjs";
import { parseTriadInput, CANONICAL_SIN_HEX, CANONICAL_COS_HEX, quadraturePartnerHex } from "./src/agent/triad.mjs";
import { decodeAcousticPreamble, decodeWavMono } from "./src/engine/preamble.js";
import { renderOffline } from "./src/engine/offline.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
let failures = 0;
const check = (name, cond, detail = "") => {
  if (cond) console.log(`[PASS] ${name}${detail ? " (" + detail + ")" : ""}`);
  else { failures++; console.log(`[FAIL] ${name}${detail ? " (" + detail + ")" : ""}`); }
};
const keys = (o) => Object.keys(o);

// ---------------------------------------------------------------- 1. envelope shape
{
  const ok = callTool("manifest");
  check("envelope: success key order", JSON.stringify(keys(ok)) === JSON.stringify(["ok", "schemaVersion", "tool", "data", "deeplink", "warnings"]), keys(ok).join(","));
  check("envelope: schemaVersion", ok.schemaVersion === SCHEMA_VERSION);
  check("envelope: warnings is an array", Array.isArray(ok.warnings));

  const err = callTool("nope");
  check("envelope: error key order", JSON.stringify(keys(err)) === JSON.stringify(["ok", "schemaVersion", "tool", "error", "deeplink", "warnings"]), keys(err).join(","));
}

// ---------------------------------------------------------------- 2. manifest
{
  const m = getManifest();
  check("manifest: id + version", m.id === TOOLSET.id && m.version === TOOLSET.version, `${m.id} ${m.version}`);
  check("manifest: has 8 tools", m.tools.length === 8, String(m.tools.length));
  check("manifest: deeplink grammar", m.deeplink.key === "stpg" && m.deeplink.version === 1);
  check("manifest: advertises triad schemas & Chime Preset #15",
    m.triad && m.triad.schemas.includes("chime-triad/1") && m.triad.chimeDestination.preset === 15);
  check("manifest: no functions", !JSON.stringify(m).includes("function"));
  check("manifest: deterministic", JSON.stringify(getManifest()) === JSON.stringify(getManifest()));
  check("manifest: every tool has a schema", m.tools.every((t) => t.inputSchema && t.inputSchema.type === "object"));
}

// ---------------------------------------------------------------- 3. every tool answers
{
  const payload = callTool("encode_payload", { rows: 512, cols: 12, slotDurS: 0.5, numSlots: 12, trim: [1, 0.5] });
  const link = callTool("build_deeplink", { frames: 12 });
  const cases = [
    ["build_timeline", { source: "demo", rows: 128, cols: 8, slotDur: 0.5 }],
    ["render_audio", { source: "demo", frames: 12, rows: 128, cols: 8, slotDur: 0.5, format: "wav" }],
    ["encode_payload", { rows: 512, cols: 12, slotDurS: 0.5, numSlots: 12 }],
    ["decode_payload", { base64: payload.data.base64 }],
    ["build_deeplink", { frames: 12 }],
    ["resolve_deeplink", { url: link.data.deeplink }],
    ["inspect_triad", { hex: CANONICAL_SIN_HEX, octaveK: 2, widthBits: 256 }],
  ];
  for (const [tool, args] of cases) {
    const env = callTool(tool, args);
    check(`tool ${tool}: ok`, env.ok, env.ok ? "" : `${env.error.code} ${env.error.message}`);
    if (env.ok) {
      const spec = getManifest().tools.find((t) => t.name === tool);
      const missing = spec.outputKeys.filter((k) => !(k in env.data));
      check(`tool ${tool}: documented output keys`, missing.length === 0, missing.join(","));
    }
  }
}

// ---------------------------------------------------------------- 4. every error code
{
  const ctx = { loadFrames: () => { throw new Error("boom"); } };
  const cases = [
    ["E_UNKNOWN_TOOL", () => callTool("does_not_exist")],
    ["E_BAD_ARGS", () => callTool("build_timeline", [])],
    ["E_BAD_ARGS", () => callTool("decode_payload", {})],
    ["E_EMPTY_INPUT", () => callTool("build_timeline", { source: "files", files: [] }, ctx)],
    ["E_BAD_ENUM", () => callTool("render_audio", { source: "demo", format: "ogg" })],
    ["E_TOO_LARGE", () => callTool("build_timeline", { source: "demo", frames: 999 })],
    ["E_UNSUPPORTED", () => callTool("render_audio", { source: "demo", format: "mp3" })],
    ["E_INTERNAL", () => callTool("build_timeline", { source: "files", files: ["x.png"] }, ctx)],
  ];
  for (const [code, run] of cases) {
    const env = run();
    check(`error ${code}`, !env.ok && env.error.code === code, env.ok ? "returned ok" : env.error.code);
  }
  const seen = new Set(cases.map((c) => c[0]));
  check("error set: every documented code exercised", ERROR_CODES.every((c) => seen.has(c)), ERROR_CODES.filter((c) => !seen.has(c)).join(",") || "all");
}

// ---------------------------------------------------------------- 5. determinism
{
  const a = toJson(callTool("build_timeline", { source: "demo", rows: 128, cols: 8, slotDur: 0.5 }));
  const b = toJson(callTool("build_timeline", { source: "demo", rows: 128, cols: 8, slotDur: 0.5 }));
  check("determinism: identical calls serialise byte-identically", a === b);
  check("determinism: no timestamps in output", !/\d{4}-\d{2}-\d{2}T/.test(a));

  const w1 = callTool("render_audio", { source: "demo", frames: 12, rows: 128, cols: 8, slotDur: 0.5, format: "wav" }, {
    sha256: (bytes) => bytes.length + ":" + bytes[0] + ":" + bytes[bytes.length - 1],
  });
  const w2 = callTool("render_audio", { source: "demo", frames: 12, rows: 128, cols: 8, slotDur: 0.5, format: "wav" }, {
    sha256: (bytes) => bytes.length + ":" + bytes[0] + ":" + bytes[bytes.length - 1],
  });
  check("determinism: render is repeatable", w1.data.sha256 === w2.data.sha256, w1.data.sha256);
  check("render: wav size matches duration", w1.data.bytes === 6 * 48000 * 3 + 44, String(w1.data.bytes));
}

// ---------------------------------------------------------------- 6. deeplinks
{
  const link = buildDeeplink({ frames: 12, rows: 512, cols: 12, slotDur: 0.5 });
  check("deeplink: starts with #stpg=", link.startsWith("#stpg="), link.slice(0, 12));
  const back = parseDeeplink(link);
  check("deeplink: round-trips", back.ok && back.state.frames === 12 && back.state.rows === 512);
  check("deeplink: canonical (same state -> same link)", buildDeeplink({ frames: 12 }) === buildDeeplink({ frames: 12, rows: 512 }));
  check("deeplink: base is honoured", buildDeeplink({ frames: 12 }, "https://x.test/studio/").startsWith("https://x.test/studio/#stpg="));
  check("deeplink: bad payload rejected", !parseDeeplink("#stpg=not-base64!!").ok);

  const clamped = normalizeState({ rows: 99999, cols: 2 });
  check("deeplink: clamps and warns", clamped.state.rows === 2048 && clamped.state.cols === 8 && clamped.warnings.length >= 2, clamped.warnings.join(" | "));
  check("deeplink: fragment only encodes state", !encodeFragment({ frames: 3 }).includes("%"));
}

// ---------------------------------------------------------------- 7. payload via tools
{
  const enc = callTool("encode_payload", { rows: 512, cols: 12, slotDurS: 0.5, numSlots: 12, gain: 0.02, trim: [1, 0.5, 2] });
  check("payload: 64 bytes / 512 bits", enc.data.length === 64 && enc.data.bits === 512);
  const dec = callTool("decode_payload", { hex: enc.data.hex });
  check("payload: hex round-trip", dec.ok && dec.data.valid && dec.data.fields.rows === 512);
  const decB64 = callTool("decode_payload", { base64: enc.data.base64 });
  check("payload: base64 round-trip", decB64.ok && decB64.data.valid);
  const corrupt = enc.data.hex.slice(0, 8) + (enc.data.hex[8] === "0" ? "1" : "0") + enc.data.hex.slice(9);
  const bad = callTool("decode_payload", { hex: corrupt });
  check("payload: corruption detected", bad.ok && bad.data.valid === false && bad.data.reason === "crc", bad.data.reason);
}

// ---------------------------------------------------------------- 8. builder
{
  const frames = demoFrames({ totalFrames: 12 });
  const built = buildFromFrames(frames, { rows: 128, cols: 8, slotDur: 0.5 });
  check("build: plane count matches frames", built.planes.length === 12);
  check("build: plane size is rows*cols", built.planes[0].length === 128 * 8);
  check("build: trim length matches slots", built.trim.length === 12);
  check("build: timeline validates", built.timeline.P === 128 && built.timeline.planes.length === 12);
  check("build: level is finite", Number.isFinite(built.level.rmsDb) && built.level.rmsDb > -60);
}

// ---------------------------------------------------------------- 9. PNG decode
{
  const w = 3, h = 2;
  const px = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [10, 20, 30, 40], [200, 100, 50, 255], [0, 0, 0, 255]];
  const png = makePng(w, h, px);
  const dec = decodePng(png);
  check("png: dimensions", dec.width === w && dec.height === h);
  const got = Array.from(dec.rgba);
  const want = px.flat();
  check("png: pixels round-trip", got.length === want.length && got.every((v, i) => v === want[i]), `${got.slice(0, 8)} vs ${want.slice(0, 8)}`);
}

// ---------------------------------------------------------------- 10. artifacts
{
  const built = buildArtifacts();
  check("artifacts: manifest + one example per non-manifest tool", built.size === 8, String(built.size));
  let drift = [];
  for (const [rel, content] of built) {
    const file = path.join(ROOT, "agent", rel);
    if (!fs.existsSync(file)) drift.push(`missing ${rel}`);
    else if (fs.readFileSync(file, "utf8") !== content) drift.push(`stale ${rel}`);
  }
  check("artifacts: checked-in files match the registry", drift.length === 0, drift.join(", ") || "in sync");
  check("artifacts: generation is idempotent", JSON.stringify([...buildArtifacts()]) === JSON.stringify([...built]));
}

// ---------------------------------------------------------------- 11. Fourier-Spec profiles, Tuning Fork & Triad bridge
{
  // Profile + non-default deeplink round-trip while legacy link stays unchanged
  const radioLink = buildDeeplink({ profile: "radio-narrow", frames: 4 });
  const radioBack = parseDeeplink(radioLink);
  check("fourier deeplink: radio-narrow round-trips linear/outline/preamble",
    radioBack.ok && radioBack.state.profile === "radio-narrow" && radioBack.state.freqAxis === "linear"
    && radioBack.state.condMode === "outline" && radioBack.state.preamble === true);

  // Tuning Fork end-to-end: build with Slot-0 preamble -> render WAV -> decode acoustic L2 CRC16
  const tf = buildFromFrames(tuningForkFrames(), {
    profile: "radio-narrow", condMode: "raw", rows: 128, cols: 64, slotDur: 1.0, preamble: true, pilots: true,
  });
  check("tuning-fork: builds 4 calibration cards + Slot-0 preamble (5 slots)", tf.totalSlots === 5 && tf.frames === 4);
  const tfAudio = renderOffline(tf.timeline, { sampleRate: 48000, gain: 0.08, kneeThreshold: 0.7 });
  const tfPre = decodeAcousticPreamble(tfAudio, {
    sr: 48000, fMinHz: tf.fMinHz, fMaxHz: tf.fMaxHz, freqAxis: "linear", rows: 128, durationS: 1.0,
  });
  check("tuning-fork: Slot-0 acoustic preamble decodes from rendered timeline audio",
    tfPre.ok && tfPre.pilotsDetected && tfPre.fields.numSlots === 4 && tfPre.fields.linearAxis,
    tfPre.ok ? `slots=${tfPre.fields.numSlots} pilots=${tfPre.pilotsDetected}` : tfPre.reason);

  // Triad BitWave / Chime parsers
  check("triad: quarter-turn rol(F1, W/4) matches canonical cos hex",
    quadraturePartnerHex(CANONICAL_SIN_HEX) === CANONICAL_COS_HEX);

  const hexParsed = parseTriadInput(CANONICAL_SIN_HEX);
  check("triad: bare hex expands Z4 quadrature ladder (4 rungs)",
    hexParsed.ok && hexParsed.frames.length === 4 && hexParsed.frames[1].hex === CANONICAL_COS_HEX);

  const chimeMsg = parseTriadInput({
    type: "bitwave-chime-out", source: "ramanujan-chime",
    hex: "FD80038FFC80038F", width: 64, meta: { lambda: 1.0, kappa: 0.95 },
  });
  check("triad: bitwave-chime-out message parses cleanly", chimeMsg.ok && chimeMsg.frames.length === 4);

  const vecTool = callTool("build_timeline", {
    source: "vector",
    vector: {
      schema: "stpg-vec/1",
      freqAxis: "linear",
      frames: [
        { label: "reg_000", hex: CANONICAL_SIN_HEX },
        { label: "reg_001", hex: CANONICAL_COS_HEX },
      ],
    },
    rows: 128, cols: 32, slotDur: 0.5, freqAxis: "linear", quadrature: "iq",
  });
  check("triad: build_timeline accepts stpg-vec/1 quadrature frames",
    vecTool.ok && vecTool.data.frames === 2 && vecTool.data.quadrature === "iq",
    vecTool.ok ? `rmsDb=${vecTool.data.level.rmsDb}` : vecTool.error.code);

  const forkTool = callTool("build_timeline", { source: "tuning-fork", profile: "mobile-air" });
  check("triad: build_timeline accepts source=tuning-fork + mobile-air",
    forkTool.ok && forkTool.data.frames === 4 && forkTool.data.freqAxis === "linear" && forkTool.data.preamble === true);

  // Full chime-triad/1 packet + parallel lanes + Attract κ vs latticePull + cavity + dyadic + pFamily
  const chimeTriadPkt = {
    schema: "chime-triad/1",
    type: "bitwave-chime-out",
    source: "ramanujan-chime",
    hex: CANONICAL_SIN_HEX,
    sinHex: CANONICAL_SIN_HEX,
    cosHex: CANONICAL_COS_HEX,
    widthBits: 64,
    nibbles: 16,
    domain: "waveform",
    laneMode: "collapse",
    lanes: [
      { id: 1, label: "Collapse A -> K", a: CANONICAL_SIN_HEX, b: CANONICAL_COS_HEX, op: "sub", z: "0000000000000000", showB: true, bSync: true },
      { id: 2, label: "Quadrature sin / cos", a: CANONICAL_SIN_HEX, b: CANONICAL_COS_HEX, op: "xor", z: "74347BFA84048BF0", showB: true, bSync: true },
    ],
    collapse: { lambda: 0.75, kappa: 0.8, latticePull: 0.2, geometry: "sphere", residualRms: 0.05, residualDb: -26 },
    cavity: { r: 0.75, R: 1.25, eta: 0.6, sinPsi: 0.6, cosPsi: 0.8 },
    dyadic: { sigma: 4, zeta: -4, xi: 1, xiLock: true, clefM: 2, harmonicMul: 4, lcsReduce: true, lcsGcd: 1 },
    slotDur: 1.0,
    orderN: 19,
    polarity: 1,
    pFamily: { phaseRad: Math.PI / 2, phiDeg: 90, cosPhi: 0, sinPhi: 1, quadrant: 2, bitShiftK: 16, iqMatrix: [[0, -1], [1, 0]] },
  };
  const insp = callTool("inspect_triad", { vector: chimeTriadPkt, widthBits: 256 });
  check("triad: inspect_triad preserves chime-triad/1 lanes, kappa/latticePull, cavity & dyadic tiling",
    insp.ok
    && insp.data.format === "chime-triad/1"
    && insp.data.lanes.length === 2
    && insp.data.collapse.kappa === 0.8 && insp.data.collapse.latticePull === 0.2
    && insp.data.cavity.identitySum === 1
    && insp.data.dyadic.atomHex === CANONICAL_SIN_HEX
    && insp.data.pFamily.quadrant === 2
    && insp.data.chimeDestination.preset === 15);

  const builtTriad = callTool("build_timeline", { source: "vector", vector: chimeTriadPkt });
  check("triad: build_timeline inherits chime-triad/1 slotDur and exposes triad summary",
    builtTriad.ok && builtTriad.data.slotDur === 1.0 && builtTriad.data.triad && builtTriad.data.triad.lanes.length === 2);

  // Native .bitwave.json with binop (BitWave schemas 1-5) keeps A & B paired in parallel lanes
  const bwDoc = {
    schema: 3, app: "bitwave", N: 64,
    lanes: {
      "1": { a: CANONICAL_SIN_HEX, b: "FFFFFFFF00000000", showB: true, binop: "xor" },
      "2": { a: "0123456789ABCDEF", b: "FEDCBA9876543210", showB: true, binop: "sub" },
    },
  };
  const bwParsed = parseTriadInput(bwDoc);
  check("triad: .bitwave.json reads binop and keeps A/B paired per lane (no sequential B flattening)",
    bwParsed.ok && bwParsed.lanes.length === 2 && bwParsed.lanes[0].op === "XOR" && bwParsed.frames.length === 2);

  // decode_payload wavPath acoustic L2 preamble round-trip (Chime Preset #15 physical-archive @ 28 kHz)
  let capturedWav = null;
  const rendered28k = callTool("render_audio", {
    source: "tuning-fork", profile: "physical-archive", condMode: "raw",
    rows: 256, cols: 32, slotDur: 1.0, preamble: true, pilots: true, sampleRate: 28000, format: "wav", outPath: "mem.wav",
  }, {
    writeFile: (p, bytes) => { capturedWav = bytes; return p; },
    sha256: (bytes) => String(bytes.length),
  });
  check("render_audio: supports custom sampleRate=28000 for Chime Preset #15 parity",
    rendered28k.ok && rendered28k.data.sampleRate === 28000 && capturedWav && capturedWav.length > 44);
  const wavPayloadDec = callTool("decode_payload", { wavPath: "mem.wav" }, { readFile: () => capturedWav });
  check("decode_payload: wavPath auto-decodes Slot-0 L2 acoustic preamble with CRC16",
    wavPayloadDec.ok && wavPayloadDec.data.valid && wavPayloadDec.data.fields.numSlots === 4
    && wavPayloadDec.data.acoustic && wavPayloadDec.data.acoustic.profile === "physical-archive",
    wavPayloadDec.ok && wavPayloadDec.data.valid ? `${wavPayloadDec.data.acoustic.profile} sr=${wavPayloadDec.data.acoustic.sampleRate}` : JSON.stringify(wavPayloadDec));
  const wavNoFs = callTool("decode_payload", { wavPath: "mem.wav" });
  check("decode_payload: wavPath returns E_UNSUPPORTED without file reader", !wavNoFs.ok && wavNoFs.error.code === "E_UNSUPPORTED");

  // 12. Cross-repo live Chime round-trip (runs automatically when sibling Ramanujan Sphere repo is present)
  const chimeEnginePath = path.resolve(ROOT, "..", "Ramanujan Sphere", "js", "engine.js");
  if (fs.existsSync(chimeEnginePath)) {
    const req = createRequire(import.meta.url);
    const { engine: ChimeEngine } = req(chimeEnginePath);

    // Chime -> AllWave: real buildTriadPacket, exportStpgVec, fourierTuningFork
    const chimeState = {
      r: 1.25, rIn: 0.75, f: 2.0, orderN: 19, twinMode: "both",
      collapseLambda: 1.0, attractKappa: 0.9, sentinelOctave: 4, floorTimeOct: -4, xiLock: true,
      clefRoundM: 1, lcsReduce: true, phaseRad: Math.PI / 2,
      formulas: { x: "r*cos(TAU*f*t+phase)", y: "r*sin(TAU*f*t+phase)", z: "0" },
    };
    const realPkt = ChimeEngine.buildTriadPacket(chimeState, { hex: CANONICAL_SIN_HEX, widthBits: 64, laneMode: "collapse" });
    const pktRes = callTool("inspect_triad", { vector: realPkt });
    check("chime->allwave: real Engine.buildTriadPacket parses through inspect_triad",
      pktRes.ok && pktRes.data.format === "chime-triad/1" && pktRes.data.lanes.length === 2
      && pktRes.data.pFamily.quadrant === 2 && Math.abs(pktRes.data.cavity.cosPsi - 0.8) < 1e-4);

    const realVec = ChimeEngine.exportStpgVec(chimeState, { profile: "mobile-air", rows: 64, frameCount: 4, slotDur: 0.25 });
    const vecRes = callTool("build_timeline", { source: "vector", vector: realVec });
    check("chime->allwave: real Engine.exportStpgVec builds cleanly with pFamily automation",
      vecRes.ok && vecRes.data.frames === 4 && vecRes.data.profile === "mobile-air"
      && vecRes.data.triad && vecRes.data.triad.pFamily.framesCount === 4);

    const realFork = ChimeEngine.fourierTuningFork({ profile: "radio-narrow", rows: 64, slotDur: 0.25 });
    const forkRes = callTool("build_timeline", { source: "vector", vector: realFork });
    check("chime->allwave: real Engine.fourierTuningFork builds all 5 calibration frames",
      forkRes.ok && forkRes.data.frames === 5 && forkRes.data.triad.kind === "fourier-tuning-fork");

    // AllWave -> Chime: real AllWave rendered 28kHz physical-archive WAV -> Chime's Engine.decodeItWaveL2Preamble
    const wavDecoded = decodeWavMono(capturedWav);
    const chimeL2 = ChimeEngine.decodeItWaveL2Preamble(wavDecoded.samples, wavDecoded.sampleRate, { profile: "physical-archive", rows: 256 });
    check("allwave->chime: AllWave rendered WAV Slot-0 L2 preamble decodes inside Chime Engine.decodeItWaveL2Preamble",
      chimeL2.ok && chimeL2.profile === "physical-archive" && chimeL2.fields.rows === 256 && chimeL2.fields.numSlots === 4,
      chimeL2.ok ? `profile=${chimeL2.profile} rows=${chimeL2.fields.rows} slots=${chimeL2.fields.numSlots}` : chimeL2.reason);
  }
}

// ---------------------------------------------------------------- helpers
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function makePng(w, h, pixels) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const p = pixels[y * w + x];
      const o = y * (w * 4 + 1) + 1 + x * 4;
      raw[o] = p[0]; raw[o + 1] = p[1]; raw[o + 2] = p[2]; raw[o + 3] = p[3];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

console.log(failures === 0 ? "\nALL AGENT TESTS PASSED." : `\n${failures} AGENT TEST(S) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
