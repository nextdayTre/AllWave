#!/usr/bin/env node
// phone-loop.mjs — stand up the Galaxy A16 browser/mic loop over USB.
//
//   node scripts/phone-loop.mjs                  # reverse + open + print scrcpy
//   node scripts/phone-loop.mjs --check          # status only, changes nothing
//   node scripts/phone-loop.mjs --page /studio/source.html
//   node scripts/phone-loop.mjs --port 4173 --demo
//
// Why adb reverse instead of the LAN: getUserMedia requires a secure context,
// and http://192.168.x.x is not one. `adb reverse` makes the PHONE's localhost
// forward to this machine, so the page runs at http://localhost:<port> — a
// secure context — with no certificate and no Chrome flag.
//
// Exit codes: 0 ok, 3 no usable device, 4 adb missing, 5 reverse failed.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const val = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

const PORT = Number(val("--port", 4173));
const PAGE = val("--page", "/studio/live.html");
const CHECK_ONLY = has("--check");
const WITH_DEMO = has("--demo");

function findAdb() {
  const candidates = [];
  if (process.env.ADB) candidates.push(process.env.ADB);
  const winget = path.join(os.homedir(), "AppData", "Local", "Microsoft", "WinGet", "Packages");
  if (fs.existsSync(winget)) {
    for (const dir of fs.readdirSync(winget)) {
      const p = path.join(winget, dir);
      if (!fs.statSync(p).isDirectory()) continue;
      for (const sub of fs.readdirSync(p)) {
        const exe = path.join(p, sub, "adb.exe");
        if (fs.existsSync(exe)) candidates.push(exe);
      }
    }
  }
  candidates.push("adb");
  for (const c of candidates) {
    const r = spawnSync(c, ["version"], { encoding: "utf8" });
    if (r.status === 0) return c;
  }
  return null;
}

const adb = findAdb();
if (!adb) {
  console.error("adb not found. Install it with:\n  winget install Google.PlatformTools");
  process.exit(4);
}

const run = (args, timeout = 8000) => {
  const r = spawnSync(adb, args, { encoding: "utf8", timeout });
  if (r.error && r.error.code === "ETIMEDOUT") {
    return {
      ok: false,
      out: "",
      err: "adb timed out (phone adbd wedged — on phone, toggle Settings → Developer options → USB debugging OFF then ON)",
    };
  }
  return { ok: r.status === 0, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
};

const devices = run(["devices"]);
const lines = devices.out.split(/\r?\n|\r/).slice(1).filter((l) => l.trim());
const stateOf = (l) => (l.trim().split(/\s+/)[1] || "").toLowerCase();
const usable = lines.filter((l) => stateOf(l) === "device");
const offline = lines.filter((l) => stateOf(l) === "offline" || stateOf(l) === "unauthorized");

console.log(`adb        ${adb}`);
console.log(`devices    ${lines.length ? lines.join("\n           ") : "(none)"}`);

if (!usable.length) {
  console.log("");
  console.log("No authorized device.");
  if (offline.length) {
    console.log(`  ${offline.length} device(s) listed but offline — replug the cable, or the`);
    console.log("  phone did not answer the authorization prompt.");
  }
  console.log("");
  console.log("On the phone, once:");
  console.log("  1. Settings → About phone → Software information → tap Build number ×7");
  console.log("  2. Settings → Developer options → USB debugging = on");
  console.log("  3. Re-plug, then tap Allow on the RSA fingerprint prompt");
  process.exit(3);
}

const serial = usable[0].split(/\s+/)[0];
console.log(`serial     ${serial}`);

if (CHECK_ONLY) {
  const model = run(["-s", serial, "shell", "getprop", "ro.product.model"]).out;
  const rel = run(["-s", serial, "shell", "getprop", "ro.build.version.release"]).out;
  const sdk = run(["-s", serial, "shell", "getprop", "ro.build.version.sdk"]).out;
  const dump = run(["-s", serial, "shell", "dumpsys", "package", "com.android.chrome"]).out;
  const ver = /versionName=(\S+)/.exec(dump);
  console.log(`model      ${model || "?"}`);
  console.log(`android    ${rel || "?"} (sdk ${sdk || "?"})`);
  console.log(`chrome     ${ver ? ver[1] : "(chrome not installed?)"}`);
  const rev = run(["-s", serial, "reverse", "--list"]).out;
  console.log(`reverse    ${rev || "(none)"}`);
  console.log("");
  console.log("status: ready");
  process.exit(0);
}

// Reverse the port: phone localhost -> this machine.
const rev = run(["-s", serial, "reverse", `tcp:${PORT}`, `tcp:${PORT}`]);
if (!rev.ok) {
  console.error(`adb reverse failed: ${rev.err || rev.out}`);
  process.exit(5);
}
const listed = run(["-s", serial, "reverse", "--list"]).out;
console.log(`reverse    ${listed || `tcp:${PORT} tcp:${PORT}`}`);

const url = `http://localhost:${PORT}${PAGE}${WITH_DEMO ? "?demo=1" : ""}`;
const open = run(["-s", serial, "shell", "am", "start", "-a", "android.intent.action.VIEW",
  "-d", url, "com.android.chrome"]);
console.log(`opening    ${url}  (${open.ok ? "sent" : open.err || "failed"})`);

const model = run(["-s", serial, "shell", "getprop", "ro.product.model"]).out;
const rel = run(["-s", serial, "shell", "getprop", "ro.build.version.release"]).out;
console.log(`device     ${model || "?"} · Android ${rel || "?"}`);
console.log("");
console.log("Mirror it on this machine with:");
console.log("  scrcpy --video-codec=h264 --max-fps=30 --stay-awake");
console.log("");
console.log("The page is at http://localhost on the PHONE — that is what makes");
console.log("getUserMedia legal. A LAN IP would silently refuse the microphone.");
console.log("");
console.log("Start the server first if it is not running:");
console.log(`  node review/serve.mjs ${PORT}`);
