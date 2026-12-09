// Headless smoke + function test for the wired studio.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "review", "shots");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".json": "application/json" };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]);
  if (p.endsWith("/")) p += "index.html";
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end("no"); return; }
  res.writeHead(200, { "content-type": MIME[path.extname(f)] || "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const PORT = server.address().port;

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const profile = path.join(process.env.TEMP, `st-studio-${Date.now()}`);
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9337", `--user-data-dir=${profile}`,
  "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--hide-scrollbars",
  "--window-size=1600,900", "--autoplay-policy=no-user-gesture-required",
  "--remote-allow-origins=*", "about:blank"], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 120; i++) {
  try {
    const list = await (await fetch("http://127.0.0.1:9337/json/list")).json();
    target = list.find((x) => x.type === "page");
    if (target) break;
  } catch (_) {}
  await sleep(150);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pending = new Map(); const events = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
  else if (m.method) events.push(m);
};
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
await send("Runtime.enable"); await send("Log.enable"); await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 900, deviceScaleFactor: 1.5, mobile: false });
await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/studio/` });
await sleep(900);

const evalJs = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) return { __err: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
  return r.result.value;
};

// wait for the demo to be built
let ready = false;
for (let i = 0; i < 300; i++) {
  const v = await evalJs("!!(window.__STUDIO && window.__STUDIO.rebuilt())");
  if (v === true) { ready = true; break; }
  await sleep(150);
}
await sleep(1500); // let calibration finish

const stateInfo = await evalJs(`(() => {
  const st = window.__STUDIO.state;
  return {
    slots: st.slots.length,
    rows: st.rows, cols: st.cols, slotDur: st.slotDur,
    duration: st.engine ? st.engine.duration : 0,
    engineState: st.engine ? st.engine.state : null,
    payloadLen: st.payloadBytes ? st.payloadBytes.length : 0,
    trimLen: st.trim ? st.trim.length : 0,
    gain: st.gain,
    calibrated: !!st.calib,
    crest: st.calib ? st.calib.crest : null,
    lame: !!window.lamejs,
    cover: (() => {
      const c = document.getElementById('cover');
      const g = c.getContext('2d');
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let lit = 0;
      for (let i = 0; i < d.length; i += 400) if (d[i] + d[i+1] + d[i+2] > 60) lit++;
      return { w: c.width, h: c.height, litSamples: lit };
    })(),
    filmstrip: document.querySelectorAll('#strip .card').length,
    sources: document.querySelectorAll('#src-list .src').length,
    badges: document.getElementById('state-badge').textContent,
    level: document.getElementById('lvl').textContent.trim(),
    payloadText: document.getElementById('payload').textContent.replace(/\\s+/g, ' ').trim(),
    diff: (() => {
      const a = st.payloadBytes, b = st.readBack || [];
      const out = [];
      for (let i = 0; i < (a ? a.length : 0); i++) if (a[i] !== b[i]) out.push([i, a[i], b[i]]);
      return out.slice(0, 12);
    })(),
  };
})()`);

// score view (before anything plays)
const shotScore = await send("Page.captureScreenshot", { format: "png" });
fs.writeFileSync(path.join(OUT, "studio.png"), Buffer.from(shotScore.data, "base64"));

// transport
await evalJs(`document.getElementById('btn-play').click()`);
await sleep(1600);
const shotLive = await send("Page.captureScreenshot", { format: "png" });
fs.writeFileSync(path.join(OUT, "studio-live.png"), Buffer.from(shotLive.data, "base64"));
const pos1 = await evalJs(`window.__STUDIO.state.engine.position`);
await sleep(500);
const pos2 = await evalJs(`window.__STUDIO.state.engine.position`);
await evalJs(`document.getElementById('btn-play').click()`);

// downloads
await evalJs(`(() => { window.__dl = []; const o = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function(){ if (this.download) window.__dl.push(this.download); else o.call(this); }; return true; })()`);

await evalJs(`document.getElementById('btn-wav').click()`);
for (let i = 0; i < 200; i++) {
  const t = await evalJs(`document.getElementById('export-note').textContent`);
  if (/WAV/.test(t)) break;
  await sleep(100);
}
const wavNote = await evalJs(`document.getElementById('export-note').textContent`);

await evalJs(`document.getElementById('btn-mp3').click()`);
for (let i = 0; i < 400; i++) {
  const t = await evalJs(`document.getElementById('export-note').textContent`);
  if (/MP3|failed|unavailable/.test(t)) break;
  await sleep(100);
}
const mp3Note = await evalJs(`document.getElementById('export-note').textContent`);
const downloads = await evalJs(`window.__dl`);

// cover export
await evalJs(`document.getElementById('btn-cover').click()`);
await sleep(400);
const coverNote = await evalJs(`document.getElementById('export-note').textContent`);

const shot = await send("Page.captureScreenshot", { format: "png" });
fs.writeFileSync(path.join(OUT, "studio-after.png"), Buffer.from(shot.data, "base64"));

const problems = [];
for (const e of events) {
  if (e.method === "Runtime.exceptionThrown") problems.push("EXCEPTION: " + (e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text));
  else if (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type)) problems.push(e.params.type + ": " + e.params.args.map(a => a.value ?? a.description ?? a.type).join(" "));
}

console.log(JSON.stringify({ ready, stateInfo, transport: { pos1, pos2, advanced: pos2 > pos1 }, wavNote, mp3Note, coverNote, downloads, problems }, null, 2));
ws.close(); chrome.kill(); server.close(); process.exit(0);
