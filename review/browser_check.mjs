// Local runtime check for Spectral Timeline via headless Chrome + CDP.
// Zero deps: static server + raw DevTools protocol over Node's global WebSocket.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "review", "shots");
fs.mkdirSync(OUT, { recursive: true });

const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".png": "image/png", ".jpg": "image/jpeg", ".json": "application/json",
};

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]);
  if (p === "/") p = "/index.html";
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    res.writeHead(404); res.end("nope"); return;
  }
  res.writeHead(200, { "content-type": MIME[path.extname(f)] || "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const PORT = server.address().port;
const URL_ = `http://127.0.0.1:${PORT}/`;

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const profile = path.join(process.env.TEMP, `st-chrome-${Date.now()}`);
const chrome = spawn(CHROME, [
  "--headless=new", "--remote-debugging-port=9333", `--user-data-dir=${profile}`,
  "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--hide-scrollbars",
  "--window-size=1800,1000", "--autoplay-policy=no-user-gesture-required",
  "--remote-allow-origins=*", "--font-render-hinting=none", URL_,
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pageTarget() {
  for (let i = 0; i < 100; i++) {
    try {
      const list = await (await fetch("http://127.0.0.1:9333/json/list")).json();
      const t = list.find((x) => x.type === "page" && x.url.includes("127.0.0.1"));
      if (t) return t;
    } catch (_) {}
    await sleep(150);
  }
  throw new Error("no chrome page target");
}

const target = await pageTarget();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });

let msgId = 0;
const pending = new Map();
const events = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
  } else if (m.method) {
    events.push(m);
  }
};
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++msgId;
  pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params }));
});

await send("Runtime.enable");
await send("Log.enable");
await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1800, height: 1000, deviceScaleFactor: 1, mobile: false });

const evaluate = async (expression, awaitPromise = false) => {
  const r = await send("Runtime.evaluate", { expression, awaitPromise, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};

const shot = async (name) => {
  const r = await send("Page.captureScreenshot", { format: "png" });
  const file = path.join(OUT, name);
  fs.writeFileSync(file, Buffer.from(r.data, "base64"));
  return file;
};

const t0 = Date.now();
await sleep(1500);
await evaluate(`new Promise(r => { if (document.readyState === "complete") r(); else addEventListener("load", r, {once:true}); })`, true);
const tReady = Date.now() - t0;

const boot = await evaluate(`(() => {
  const errs = [];
  return {
    title: document.title,
    cards: document.querySelectorAll(".clip-card").length,
    media: document.querySelectorAll(".media-card").length,
    tabs: [...document.querySelectorAll(".mon-tab")].map(b => b.textContent.trim()),
    status: document.getElementById("hud-note").textContent,
    engine: document.getElementById("engine-badge").textContent,
  };
})()`);

await shot("01-boot.png");

// Load Showreel 2: Plasma Sphere + Aura + Cut, which auto-synthesizes offline audio.
const tDemo0 = Date.now();
await evaluate(`(() => {
  const sel = document.getElementById("showreel-select");
  sel.value = "plasma_showreel";
  sel.dispatchEvent(new Event("change"));
  return true;
})()`);

// Wait for the offline render to finish (busy badge hides itself).
let renderMs = null;
for (let i = 0; i < 240; i++) {
  const st = await evaluate(`({
    busy: !document.getElementById("busy-badge").classList.contains("hidden"),
    note: document.getElementById("hud-note").textContent,
    clips: document.querySelectorAll(".clip-card").length
  })`);
  if (!st.busy && /ready|Exported|error/i.test(st.note) && st.clips > 0) { renderMs = Date.now() - tDemo0; break; }
  await sleep(100);
}

const afterDemo = await evaluate(`(() => ({
  clips: document.querySelectorAll(".clip-card").length,
  summary: document.getElementById("tl-summary").textContent,
  note: document.getElementById("hud-note").textContent,
  engine: document.getElementById("engine-badge").textContent,
  info: document.getElementById("mon-info").textContent,
  frameBadge: document.getElementById("video-frame-badge").textContent,
  hasWav: !!document.querySelector("#btn-dl-wav:not(.hidden)"),
  peakCut: document.getElementById("btn-jump-cut").textContent,
}))()`);

await sleep(400);
await shot("02-plasma-video-event.png");

// Switch the video-as-audio monitor to the raw (breathing) and original views.
await evaluate(`[...document.querySelectorAll(".vmode-btn")].find(b => b.dataset.vmode === "raw").click()`);
await sleep(300);
await shot("03-plasma-video-raw.png");

await evaluate(`[...document.querySelectorAll(".vmode-btn")].find(b => b.dataset.vmode === "orig").click()`);
await sleep(300);
await shot("04-plasma-video-orig.png");

// Master offline STFT spectrogram — this is the actual "image rendered to audio" proof.
await evaluate(`[...document.querySelectorAll(".mon-tab")].find(b => b.dataset.mon === "master").click()`);
await sleep(500);
await shot("05-master-stft.png");
const masterInfo = await evaluate(`document.getElementById("mon-info").textContent`);

// Play briefly and confirm the transport/playhead advances.
await evaluate(`document.getElementById("btn-play").click()`);
await sleep(1200);
const play1 = await evaluate(`document.getElementById("hud-time").textContent`);
await sleep(900);
const play2 = await evaluate(`document.getElementById("hud-time").textContent`);
await evaluate(`document.getElementById("btn-play").click()`);

// Seam tab + timeline tab for layout screenshots.
await evaluate(`[...document.querySelectorAll(".mon-tab")].find(b => b.dataset.mon === "timeline").click()`);
await sleep(300);
await shot("06-timeline-stream.png");

// Collect console/page errors.
const problems = [];
for (const e of events) {
  if (e.method === "Runtime.exceptionThrown") {
    problems.push("EXCEPTION: " + (e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text));
  } else if (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type)) {
    problems.push(e.params.type.toUpperCase() + ": " + e.params.args.map(a => a.value ?? a.description ?? a.type).join(" "));
  } else if (e.method === "Log.entryAdded" && e.params.entry.level !== "info") {
    problems.push(e.params.entry.level.toUpperCase() + ": " + e.params.entry.text);
  }
}

console.log(JSON.stringify({
  url: URL_, tReady, boot, renderMs, afterDemo, masterInfo,
  playhead: [play1, play2],
  problems,
}, null, 2));

ws.close();
chrome.kill();
server.close();
process.exit(0);
