// Second pass: identify 404s, verify transport actually advances, test responsive widths,
// exercise all three showreels, and run the MP3 cartridge export end-to-end.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "review", "shots");
fs.mkdirSync(OUT, { recursive: true });
const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".png": "image/png", ".json": "application/json" };
const notFound = [];
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]);
  if (p === "/") p = "/index.html";
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    notFound.push(p);
    res.writeHead(404); res.end("nope"); return;
  }
  res.writeHead(200, { "content-type": MIME[path.extname(f)] || "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const PORT = server.address().port;
const URL_ = `http://127.0.0.1:${PORT}/`;
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const profile = path.join(process.env.TEMP, `st-chrome2-${Date.now()}`);
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9334", `--user-data-dir=${profile}`,
  "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--hide-scrollbars",
  "--window-size=1800,1000", "--autoplay-policy=no-user-gesture-required", "--remote-allow-origins=*", URL_], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let target;
for (let i = 0; i < 100; i++) {
  try {
    const list = await (await fetch("http://127.0.0.1:9334/json/list")).json();
    target = list.find((x) => x.type === "page" && x.url.includes("127.0.0.1"));
    if (target) break;
  } catch (_) {}
  await sleep(150);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let msgId = 0; const pending = new Map(); const events = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); }
  else if (m.method) events.push(m);
};
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++msgId; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
await send("Runtime.enable"); await send("Log.enable"); await send("Page.enable");
await send("Network.enable");
const evaluate = async (expression, awaitPromise = false) => {
  const r = await send("Runtime.evaluate", { expression, awaitPromise, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};
const shot = async (name) => { const r = await send("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, "base64")); };

await sleep(1800);
await evaluate(`new Promise(r => document.readyState === "complete" ? r() : addEventListener("load", r, {once:true}))`, true);

const runDemo = async (kind, onPlay) => {
  await evaluate(`(() => { const s = document.getElementById("showreel-select"); s.value = ${JSON.stringify(kind)}; s.dispatchEvent(new Event("change")); })()`);
  for (let i = 0; i < 300; i++) {
    const st = await evaluate(`({ busy: !document.getElementById("busy-badge").classList.contains("hidden"), note: document.getElementById("hud-note").textContent, clips: document.querySelectorAll(".clip-card").length })`);
    if (!st.busy && st.clips > 0 && /ready|error/i.test(st.note)) return st.note;
    await sleep(100);
  }
  return "TIMEOUT";
};

// ---- 1. Transport: is it actually playing, and does the playhead advance?
const note1 = await runDemo("plasma_showreel");
await sleep(300);
const playing0 = await evaluate(`document.getElementById("btn-play").textContent`);
const h1 = await evaluate(`document.getElementById("hud-time").textContent`);
await sleep(700);
const h2 = await evaluate(`document.getElementById("hud-time").textContent`);
// Ensure paused for deterministic screenshots
if (await evaluate(`document.getElementById("btn-play").textContent === "Pause"`)) await evaluate(`document.getElementById("btn-play").click()`);

// ---- 2. Responsive widths
await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await sleep(500); await shot("07-1280x800.png");
const overflow1280 = await evaluate(`({ scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth })`);
await send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 720, deviceScaleFactor: 1, mobile: false });
await sleep(500); await shot("08-1024x720.png");
const overflow1024 = await evaluate(`({ scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth })`);
await send("Emulation.setDeviceMetricsOverride", { width: 1800, height: 1000, deviceScaleFactor: 1, mobile: false });
await sleep(400);

// ---- 3. All three showreels don't throw
const notes = { plasma: note1 };
notes.shape_morph = await runDemo("shape_morph");
notes.secp = await runDemo("secp256k1");
await shot("09-secp.png");

// ---- 4. Cartridge export end-to-end (lamejs + PNG tEXt + ID3 APIC)
const dl = await evaluate(`(() => { window.__dl = []; const o = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function(){ if (this.download) window.__dl.push(this.download); else o.call(this); }; return true; })()`);
const before = await evaluate(`document.getElementById("hud-note").textContent`);
await evaluate(`document.getElementById("btn-export-cartridge").click()`);
let cartNote = "";
for (let i = 0; i < 300; i++) {
  const st = await evaluate(`({ busy: !document.getElementById("busy-badge").classList.contains("hidden"), note: document.getElementById("hud-note").textContent, dl: window.__dl })`);
  if (!st.busy && /Cartridge|error/i.test(st.note)) { cartNote = st.note; break; }
  await sleep(100);
}
const downloads = await evaluate(`window.__dl`);
const deliverNote = await evaluate(`document.getElementById("deliver-note").textContent`);
await evaluate(`[...document.querySelectorAll(".mon-tab")].find(b => b.dataset.mon === "apic").click()`);
await sleep(400); await shot("10-apic-cover.png");

const problems = [];
for (const e of events) {
  if (e.method === "Runtime.exceptionThrown") problems.push("EXCEPTION: " + (e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text));
  else if (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type)) problems.push(e.params.type + ": " + e.params.args.map(a => a.value ?? a.description ?? a.type).join(" "));
  else if (e.method === "Network.responseReceived" && e.params.response.status >= 400) problems.push(`HTTP ${e.params.response.status} ${e.params.response.url}`);
}

console.log(JSON.stringify({ transport: { playing0, h1, h2, advanced: h1 !== h2 }, overflow1280, overflow1024, notes, cartridge: { cartNote, downloads, deliverNote }, notFound: [...new Set(notFound)], problems: [...new Set(problems)] }, null, 2));
ws.close(); chrome.kill(); server.close(); process.exit(0);
