#!/usr/bin/env node
// Agent CLI — the same tool registry as the UI/MCP, driven from a shell.
//
//   node scripts/agent-cli.mjs manifest
//   node scripts/agent-cli.mjs build-timeline --source demo --frames 12 --json
//   node scripts/agent-cli.mjs render-audio --source demo --format wav --out out.wav
//   node scripts/agent-cli.mjs artifacts --check
//
// Exit codes: 0 ok · 2 usage · 3 tool error · 4 internal

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { callTool, toolNames, toJson, getManifest } from "../src/agent/tools.mjs";
import { decodePng } from "../src/agent/png.mjs";
import { encodeMp3 } from "../src/agent/mp3.mjs";
import { generateArtifacts } from "./gen-agent-artifacts.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const COMMANDS = {
  manifest: "manifest",
  "build-timeline": "build_timeline",
  "render-audio": "render_audio",
  "encode-payload": "encode_payload",
  "decode-payload": "decode_payload",
  deeplink: "build_deeplink",
  resolve: "resolve_deeplink",
  "inspect-triad": "inspect_triad",
};

const HELP = `stpg-studio agent CLI

usage: node scripts/agent-cli.mjs <command> [flags] [--json]

commands
  manifest                        tool catalogue
  build-timeline                  demo frames -> planes, trim, level, deeplink
  render-audio                    render wav|mp3 (writes only with --out)
  encode-payload                  build the 64-byte L2 payload
  decode-payload                  decode + verify an L2 payload (base64, hex, or --wav)
  deeplink                        canonical #stpg= link for a state
  resolve                         parse a #stpg= link
  inspect-triad                   inspect chime-triad/1, stpg-vec/1, .bitwave.json, or hex
  artifacts [--check]             write / verify static agent artifacts
  selftest                        run the registry self-test
  help                            this text

common flags
  --source demo|files|tuning-fork|vector   --files a.png,b.png   --vector file.json|HEX
  --profile musical-log|mobile-air|radio-narrow|physical-archive
  --freq-axis log|linear   --cond-mode raw|outline|stroke|event|hybrid
  --quadrature off|pulse|iq   --preamble   --pilots   --speed 1   --sample-rate 48000
  --frames N   --rows N   --cols N   --slot 0.5   --breathing true|false
  --format wav|mp3   --bitrate 192   --out path   --wav path.wav
  --octave-k 0..5   --width-bits 64|256   --chime-base http://127.0.0.1:8080/
  --base URL   --url '...#stpg=...'   --json
`;

// ---------------------------------------------------------------- args
function parseArgv(rest) {
  const flags = {};
  const loose = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) { loose.push(a); continue; }
    const eq = a.indexOf("=");
    if (eq > 2) { flags[a.slice(2, eq)] = a.slice(eq + 1); continue; }
    const key = a.slice(2);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith("--")) { flags[key] = true; }
    else { flags[key] = next; i++; }
  }
  return { flags, loose };
}

const asBool = (v) => v === true || v === "true" || v === "1" || v === "yes";
const asNum = (v) => (v === undefined || v === true ? undefined : Number(v));

function toolArgs(cmd, flags) {
  const a = {};
  if (flags.source) a.source = String(flags.source);
  if (flags.files) a.files = String(flags.files).split(",").map((s) => s.trim()).filter(Boolean);
  if (flags.frames !== undefined) a.frames = asNum(flags.frames);
  if (flags.rows !== undefined) a.rows = asNum(flags.rows);
  if (flags.cols !== undefined) a.cols = asNum(flags.cols);
  if (flags.slot !== undefined) a.slotDur = asNum(flags.slot);
  if (flags.slotdur !== undefined) a.slotDur = asNum(flags.slotdur);
  if (flags["slot-dur"] !== undefined) a.slotDur = asNum(flags["slot-dur"]);
  if (flags.breathing !== undefined) a.breathing = asBool(flags.breathing);
  if (flags.profile) a.profile = String(flags.profile);
  if (flags["freq-axis"] || flags.freqAxis) a.freqAxis = String(flags["freq-axis"] || flags.freqAxis);
  if (flags["cond-mode"] || flags.condMode) a.condMode = String(flags["cond-mode"] || flags.condMode);
  if (flags.quadrature !== undefined) {
    a.quadrature = cmd === "encode-payload" ? asBool(flags.quadrature) : String(flags.quadrature);
  }
  if (flags.preamble !== undefined) a.preamble = asBool(flags.preamble);
  if (flags.pilots !== undefined) a.pilots = asBool(flags.pilots);
  if (flags["linear-axis"] !== undefined || flags.linearAxis !== undefined) {
    a.linearAxis = asBool(flags["linear-axis"] ?? flags.linearAxis);
  }
  if (flags.outline !== undefined) a.outline = asBool(flags.outline);
  if (flags.speed !== undefined) a.speed = asNum(flags.speed);
  if (flags["sample-rate"] !== undefined || flags.sampleRate !== undefined || flags.sr !== undefined) {
    a.sampleRate = asNum(flags["sample-rate"] ?? flags.sampleRate ?? flags.sr);
  }
  if (flags.wav || flags["wav-path"] || flags.wavPath) {
    a.wavPath = String(flags.wav || flags["wav-path"] || flags.wavPath);
  }
  if (flags["duration-s"] !== undefined || flags.durationS !== undefined) {
    a.durationS = asNum(flags["duration-s"] ?? flags.durationS);
  }
  if (flags["octave-k"] !== undefined || flags.octaveK !== undefined) {
    a.octaveK = asNum(flags["octave-k"] ?? flags.octaveK);
  }
  if (flags["width-bits"] !== undefined || flags.widthBits !== undefined) {
    a.widthBits = asNum(flags["width-bits"] ?? flags.widthBits);
  }
  if (flags["chime-base"] || flags.chimeBase) {
    a.chimeBase = String(flags["chime-base"] || flags.chimeBase);
  }
  if (flags.vector) {
    const v = String(flags.vector);
    a.vector = fs.existsSync(path.resolve(v)) ? fs.readFileSync(path.resolve(v), "utf8") : v;
  }
  if (flags.format) a.format = String(flags.format);
  if (flags.bitrate !== undefined) a.bitrate = asNum(flags.bitrate);
  if (flags.out) a.outPath = String(flags.out);
  if (flags.base) a.base = String(flags.base);
  if (flags.url) a.url = String(flags.url);
  if (flags.base64) a.base64 = String(flags.base64);
  if (flags.hex) a.hex = String(flags.hex);
  if (flags.seed !== undefined) a.seed = asNum(flags.seed);
  if (flags.numSlots !== undefined) a.numSlots = asNum(flags.numSlots);
  if (flags.num_slots !== undefined) a.numSlots = asNum(flags.num_slots);
  if (flags.slotDurS !== undefined) a.slotDurS = asNum(flags.slotDurS);
  if (flags.gain !== undefined) a.gain = asNum(flags.gain);
  if (flags.knee !== undefined) a.knee = asNum(flags.knee);
  if (flags.brightness !== undefined) a.brightness = asNum(flags.brightness);
  if (flags.density !== undefined) a.density = asNum(flags.density);
  if (flags.trim) a.trim = String(flags.trim).split(",").map(Number).filter((n) => Number.isFinite(n));
  return a;
}

// ---------------------------------------------------------------- context
const ctx = {
  defaultBase: "",
  readFile(filePath) {
    const abs = path.resolve(filePath);
    if (!fs.existsSync(abs)) throw new Error(`file not found: ${filePath}`);
    return new Uint8Array(fs.readFileSync(abs));
  },
  loadFrames(files) {
    return files.map((file) => {
      const abs = path.resolve(file);
      if (!fs.existsSync(abs)) throw new Error(`file not found: ${file}`);
      const bytes = new Uint8Array(fs.readFileSync(abs));
      if (!(bytes[0] === 0x89 && bytes[1] === 0x50)) {
        throw new Error(`${file}: only PNG is supported headlessly (JPEG/WebP use the browser bridge)`);
      }
      const { width, height, rgba } = decodePng(bytes);
      return { name: path.basename(file), width, height, rgba };
    });
  },
  encodeMp3,
  sha256: (bytes) => crypto.createHash("sha256").update(Buffer.from(bytes)).digest("hex"),
  writeFile(outPath, bytes) {
    const abs = path.resolve(outPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, bytes);
    return abs;
  },
};

// ---------------------------------------------------------------- human output
function summarise(tool, env) {
  if (!env.ok) return `${tool}: ${env.error.code} — ${env.error.message}${env.error.hint ? `\n  hint: ${env.error.hint}` : ""}`;
  const d = env.data || {};
  switch (tool) {
    case "manifest":
      return `${d.id} ${d.version} · schema ${d.schemaVersion} · ${d.tools.length} tools\n  ${d.tools.map((t) => t.name).join(", ")}`;
    case "build_timeline":
      return `${d.frames} frames · ${d.durationS}s · ${d.rows}×${d.cols} · rms ${d.level.rmsDb} dB · trim ${d.trim.length}\n  ${env.deeplink}`;
    case "render_audio":
      return `${d.format} · ${d.bytes.toLocaleString()} bytes · ${d.durationS}s · sha256 ${String(d.sha256).slice(0, 16)}…${d.path ? `\n  wrote ${d.path}` : ""}`;
    case "encode_payload":
      return `${d.length} bytes · ${d.bits} bits · crc 0x${Number(d.crc).toString(16).padStart(4, "0")}\n  ${d.hex}`;
    case "decode_payload":
      return d.valid
        ? `valid · rows ${d.fields.rows} cols ${d.fields.cols} slot ${d.fields.slotDurS}s slots ${d.fields.numSlots} trim ${d.fields.trim.length}`
        : `invalid · ${d.reason}`;
    case "build_deeplink":
      return `${d.deeplink}\n  frames ${d.state.frames} rows ${d.state.rows} cols ${d.state.cols} slot ${d.state.slotDur}s`;
    case "resolve_deeplink":
      return `source ${d.state.source} · frames ${d.state.frames} · rows ${d.state.rows} · cols ${d.state.cols} · slot ${d.state.slotDur}s · breathing ${d.state.breathing}`;
    case "inspect_triad":
      return `${d.format} · ${d.domain} · ${d.framesCount} frame(s) · ${d.lanes.length} lane(s) · Chime Preset #${d.chimeDestination.preset}\n  ${env.deeplink}`;
    default:
      return JSON.stringify(d);
  }
}

function selftest() {
  const checks = [];
  const eq = (name, cond, detail = "") => checks.push({ name, pass: !!cond, detail });
  const m = callTool("manifest");
  eq("manifest ok", m.ok && m.data.tools.length >= 8);
  const b = callTool("build_timeline", { source: "demo", rows: 128, cols: 8, slotDur: 0.5 });
  eq("build_timeline ok", b.ok && b.data.frames > 0);
  eq("deeplink resolves back", (() => {
    const r = callTool("resolve_deeplink", { url: b.deeplink });
    return r.ok && r.data.state.rows === 128;
  })());
  const unknown = callTool("nope");
  eq("unknown tool is an envelope", !unknown.ok && unknown.error.code === "E_UNKNOWN_TOOL");
  const payload = callTool("encode_payload", { rows: 512, cols: 12, slotDurS: 0.5, numSlots: 12, trim: [1, 0.5] });
  const dec = callTool("decode_payload", { base64: payload.data.base64 });
  eq("payload round-trips", dec.ok && dec.data.valid);
  const tr = callTool("inspect_triad", { hex: "8ADEFEDA85210125", octaveK: 2, widthBits: 256 });
  eq("inspect_triad ok", tr.ok && tr.data.dyadic && tr.data.dyadic.atomHex === "8ADEFEDA85210125");
  eq("determinism", JSON.stringify(callTool("build_timeline", { source: "demo", rows: 128, cols: 8, slotDur: 0.5 })) === JSON.stringify(b));
  const failed = checks.filter((c) => !c.pass);
  for (const c of checks) console.log(`[${c.pass ? "PASS" : "FAIL"}] ${c.name}${c.detail ? " " + c.detail : ""}`);
  console.log(failed.length ? `\n${failed.length} selftest failure(s)` : "\nselftest passed");
  return failed.length ? 1 : 0;
}

// ---------------------------------------------------------------- main
function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const { flags } = parseArgv(argv.slice(1));
  const json = flags.json === true;

  if (!cmd || cmd === "help" || flags.help) { console.log(HELP); return 0; }

  if (cmd === "artifacts") return generateArtifacts({ check: flags.check === true });
  if (cmd === "selftest") return selftest();

  const tool = COMMANDS[cmd];
  if (!tool) {
    console.error(`unknown command "${cmd}"\n`);
    console.error(HELP);
    return 2;
  }

  const env = callTool(tool, toolArgs(cmd, flags), ctx);
  if (json) {
    process.stdout.write(toJson(env));
  } else {
    console.log(summarise(tool, env));
    for (const w of env.warnings || []) console.log(`  warning: ${w}`);
  }
  if (!env.ok) return 3;
  return 0;
}

try {
  process.exit(main());
} catch (err) {
  console.error(`internal error: ${(err && err.stack) || err}`);
  process.exit(4);
}
