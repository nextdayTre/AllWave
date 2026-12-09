// Generates the static agent artifacts: agent/manifest.json and agent/examples/*.json.
//   node scripts/gen-agent-artifacts.mjs          # write
//   node scripts/gen-agent-artifacts.mjs --check  # exit 1 if stale
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { callTool, toolNames, toJson, toBase64 } from "../src/agent/tools.mjs";
import { encodeFragment } from "../src/agent/deeplink.mjs";
import { encodeMp3 } from "../src/agent/mp3.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "agent");

const ctx = {
  defaultBase: "",
  encodeMp3,
  sha256: (bytes) => crypto.createHash("sha256").update(Buffer.from(bytes)).digest("hex"),
};

const PAYLOAD_ARGS = {
  rows: 512, cols: 12, slotDurS: 0.5, numSlots: 12,
  gain: 0.02, knee: 0.7, brightness: 0.5, density: 0.5, seed: 1,
  breathing: true, trim: [1, 0.5, 2, 1.25],
};

const LINK_STATE = { source: "demo", frames: 12, rows: 512, cols: 12, slotDur: 0.5, breathing: true };

const TRIAD_SAMPLE = {
  schema: "chime-triad/1",
  type: "bitwave-chime-out",
  source: "ramanujan-chime",
  hex: "8ADEFEDA85210125",
  sinHex: "8ADEFEDA85210125",
  cosHex: "FEDA852101258ADE",
  widthBits: 64,
  nibbles: 16,
  domain: "waveform",
  laneMode: "collapse",
  lanes: [
    { id: 1, label: "Collapse A -> K (Z = A-K)", a: "8ADEFEDA85210125", b: "8ADEFEDA85210125", op: "sub", z: "0000000000000000", showB: true, bSync: true },
    { id: 2, label: "Quadrature sin / cos", a: "8ADEFEDA85210125", b: "FEDA852101258ADE", op: "xor", z: "74347BFA84048BF0", showB: true, bSync: true },
  ],
  collapse: { lambda: 1, kappa: 0.95, latticePull: 0.05, geometry: "collapse", residualRms: 0.012, residualDb: -38.4 },
  cavity: { r: 0.45, R: 1, eta: 0.45, sinPsi: 0.45, cosPsi: Math.sqrt(1 - 0.45 * 0.45) },
  dyadic: { sigma: 4, zeta: -4, xi: 1, xiLock: true, clefM: 1, harmonicMul: 2, lcsReduce: true, lcsGcd: 1, lfoClef: 0, effectiveCycles: 2, recommendedWidthBits: 64 },
  slotDur: 1.0,
  orderN: 19,
  polarity: 1,
  pFamily: { phaseRad: 0, phiDeg: 0, cosPhi: 1, sinPhi: 0, quadrant: 1, bitShiftK: 0, iqMatrix: [[1, 0], [0, 1]] },
};

function examplesFor() {
  const encoded = callTool("encode_payload", PAYLOAD_ARGS);
  const payloadB64 = encoded.ok ? encoded.data.base64 : "";
  const link = `#${encodeFragment(LINK_STATE)}`;
  return {
    manifest: {},
    build_timeline: { source: "demo", frames: 12, rows: 512, cols: 12, slotDur: 0.5 },
    render_audio: { source: "demo", frames: 12, rows: 128, cols: 8, slotDur: 0.5, format: "wav" },
    encode_payload: PAYLOAD_ARGS,
    decode_payload: { base64: payloadB64 },
    build_deeplink: LINK_STATE,
    resolve_deeplink: { url: link },
    inspect_triad: { vector: TRIAD_SAMPLE, profile: "physical-archive" },
  };
}

export function buildArtifacts() {
  const files = new Map();
  files.set("manifest.json", toJson(callTool("manifest")));
  const examples = examplesFor();
  for (const tool of toolNames()) {
    if (tool === "manifest") continue; // already written as manifest.json
    const args = examples[tool];
    if (!args) continue;
    files.set(path.join("examples", `${tool}.json`), toJson(callTool(tool, args, ctx)));
  }
  return files;
}

export function generateArtifacts({ check = false } = {}) {
  const files = buildArtifacts();
  const problems = [];
  if (!check) fs.mkdirSync(path.join(OUT, "examples"), { recursive: true });

  for (const [rel, content] of files) {
    const file = path.join(OUT, rel);
    if (check) {
      if (!fs.existsSync(file)) { problems.push(`missing ${rel}`); continue; }
      if (fs.readFileSync(file, "utf8") !== content) problems.push(`stale ${rel}`);
    } else {
      fs.writeFileSync(file, content);
    }
  }

  if (check) {
    for (const p of problems) console.error(`artifact ${p}`);
    if (problems.length) return 1;
    console.log(`agent artifacts up to date (${files.size} files)`);
    return 0;
  }
  console.log(`wrote ${files.size} agent artifacts to agent/`);
  return 0;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) process.exit(generateArtifacts({ check: process.argv.includes("--check") }));
