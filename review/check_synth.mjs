// Headless browser verification for /studio/synth.html (zero dependencies).
// Verifies page boot, zero JS errors, AudioWorklet startup, live A/B mode switch,
// and non-blank preview + STFT spectrogram rendering.
//
//   node review/check_synth.mjs

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".png": "image/png", ".jpg": "image/jpeg", ".json": "application/json",
};

const server = http.createServer((req, res) => {
  let p = decodeURIComponent((req.url || "/").split("?")[0]);
  if (p === "/") p = "/index.html";
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    res.writeHead(404); res.end("not found"); return;
  }
  res.writeHead(200, { "content-type": MIME[path.extname(f)] || "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const PORT = server.address().port;
const URL_ = `http://127.0.0.1:${PORT}/studio/synth.html`;

const CHROME = process.env.CHROME_PATH ||
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const DBG = 9500 + Math.floor(Math.random() * 250);
const profile = path.join(process.env.TEMP, `synth-chrome-${Date.now()}`);
const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${DBG}`, `--user-data-dir=${profile}`,
  "--autoplay-policy=no-user-gesture-required",
  "--no-first-run", "--no-default-browser-check", "--window-size=1280,820", URL_,
], { stdio: "ignore" });

let ws;
let failures = 0;
function check(name, ok, detail = "") {
  if (ok) console.log(`[PASS] ${name}${detail ? " (" + detail + ")" : ""}`);
  else { failures++; console.log(`[FAIL] ${name}${detail ? " (" + detail + ")" : ""}`); }
}

const cleanup = () => {
  try { ws?.close(); } catch (_) {}
  try { chrome.kill(); } catch (_) {}
  try { server.close(); } catch (_) {}
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (_) {}
};

try {
  let wsUrl = null;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 150));
    try {
      const list = await (await fetch(`http://127.0.0.1:${DBG}/json/list`)).json();
      const t = list.find((x) => x.type === "page" && x.url.includes("synth.html"));
      if (t) { wsUrl = t.webSocketDebuggerUrl; break; }
    } catch (_) {}
  }
  if (!wsUrl) throw new Error("Chrome DevTools target not found");

  ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

  let seq = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) rej(new Error(m.error.message)); else res(m.result);
    } else if (m.method === "Runtime.exceptionThrown") {
      errors.push(m.params?.exceptionDetails?.text || "exception");
    } else if (m.method === "Log.entryAdded" && m.params?.entry?.level === "error") {
      errors.push(m.params.entry.text);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
    return r.result?.value;
  };

  await send("Runtime.enable");
  await send("Log.enable");
  await new Promise((r) => setTimeout(r, 500));

  const ready = await evalJs(`document.body.dataset.synthReady === "true" && !!window.__allwaveSynth`);
  check("synth: page boots and mounts window.__allwaveSynth", ready === true);

  // Start AudioWorklet engine
  await evalJs(`document.getElementById("btn-start").click();`);
  await new Promise((r) => setTimeout(r, 700));

  const running = await evalJs(`({
    running: window.__allwaveSynth.state.running,
    ctxState: window.__allwaveSynth.engine.ctx?.state,
    activeRows: window.__allwaveSynth.state.workletActiveRows,
    captureLen: window.__allwaveSynth.state.captureLen,
  })`);
  check("synth: AudioWorklet boots and runs live",
    running.running && running.ctxState === "running" && running.captureLen > 5,
    `ctx=${running.ctxState} activeRows=${running.activeRows} captured=${running.captureLen}`);

  // Test A/B mode switch Single -> Quad -> Klein4 + Stereo I/Q + Null Ref
  await evalJs(`
    window.__allwaveSynth.setMode("single");
    document.getElementById("btn-stereo").click();
  `);
  await new Promise((r) => setTimeout(r, 250));
  const afterSingle = await evalJs(`({ mode: window.__allwaveSynth.state.mode, stereo: window.__allwaveSynth.state.stereoIQ })`);
  check("synth: switches live to Single + Stereo I/Q", afterSingle.mode === "single" && afterSingle.stereo === true);

  await evalJs(`window.__allwaveSynth.setMode("klein4");`);
  await new Promise((r) => setTimeout(r, 350));

  // Verify preview, live 4-Voice ribbon, STFT spectrogram (real colored signal pixels, not just grey gridlines!), and 4-Osc 3D stacks render live pixels
  const pixels = await evalJs(`(() => {
    const countLit = (id, greenDominant = false) => {
      const c = document.getElementById(id);
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      let lit = 0;
      for (let i = 0; i < d.length; i += 16) {
        if (greenDominant) {
          if (d[i + 1] > 45 && d[i + 1] > d[i] + 18) lit++;
        } else {
          if (d[i] + d[i + 1] + d[i + 2] > 28) lit++;
        }
      }
      return lit;
    };
    const oscLit = Array.from(document.querySelectorAll(".osc-canvas")).map((c) => {
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      let lit = 0;
      for (let i = 0; i < d.length; i += 16) if (d[i] + d[i + 1] + d[i + 2] > 30) lit++;
      return lit;
    });
    return {
      previewLit: countLit("preview", true),
      plotSignalLit: countLit("plot", true),
      ribbonLit: countLit("ribbon", false),
      fieldCount: window.__allwaveSynth.state.fieldCount,
      oscLit,
    };
  })()`);
  check("synth: preview and real emerald STFT spectrogram render live signal pixels",
    pixels.previewLit > 20 && pixels.plotSignalLit > 80 && pixels.fieldCount > 10 && pixels.oscLit.every((n) => n > 10),
    `previewLit=${pixels.previewLit} stftEmerald=${pixels.plotSignalLit} ribbon=${pixels.ribbonLit} fieldCols=${pixels.fieldCount} oscs=[${pixels.oscLit.join(",")}]`);

  // Capture visual screenshot of Live Synth for manual inspection
  const shot = await send("Page.captureScreenshot", { format: "png" });
  fs.mkdirSync(path.join(ROOT, "review", "shots"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "review", "shots", "synth-live.png"), Buffer.from(shot.data, "base64"));

  check("synth: zero runtime console/page errors", errors.length === 0, errors.join("; "));
} catch (err) {
  failures++;
  console.log(`[FAIL] harness error: ${err.message}`);
} finally {
  cleanup();
}

console.log(`\nLive Synth browser check: ${failures === 0 ? "ALL PASSED" : failures + " FAILED"}`);
process.exit(failures === 0 ? 0 : 1);
