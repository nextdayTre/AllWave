// Headless check for studio/spectro.html — layout, demo clock, mic path.
//   node review/check_spectro.mjs [baseUrl]
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "review", "shots", "cohesion");
fs.mkdirSync(OUT, { recursive: true });
const BASE = (process.argv[2] || "http://127.0.0.1:4173").replace(/\/$/, "");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9345",
  `--user-data-dir=${path.join(process.env.TEMP, "st-spectro-" + Date.now())}`,
  "--no-first-run", "--disable-gpu", "--hide-scrollbars", "--window-size=500,1000",
  "--autoplay-policy=no-user-gesture-required",
  "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
  "--remote-allow-origins=*", "about:blank"], { stdio: "ignore" });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let target;
for (let i = 0; i < 120; i++) {
  try {
    const l = await (await fetch("http://127.0.0.1:9345/json/list")).json();
    target = l.find(x => x.type === "page"); if (target) break;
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
const evalJs = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) return { __err: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
  return r.result.value;
};
const shot = async (n) => {
  const r = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT, n), Buffer.from(r.data, "base64"));
};

await send("Emulation.setDeviceMetricsOverride", { width: 384, height: 832, deviceScaleFactor: 2.8125, mobile: true });
await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
await send("Emulation.setUserAgentOverride", {
  userAgent: "Mozilla/5.0 (Linux; Android 16; SM-S166V) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36",
  platform: "Linux armv8l",
});
await send("Page.navigate", { url: BASE + "/studio/spectro.html" });
await sleep(1600);
await shot("spectro-idle-a16.png");

const layout = await evalJs(`(() => {
  const r = e => { const b = e.getBoundingClientRect(); return { x:Math.round(b.x), y:Math.round(b.y), w:Math.round(b.width), h:Math.round(b.height) }; };
  return {
    vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio,
    scrollW: document.documentElement.scrollWidth,
    canvas: r(document.getElementById('plot')),
    header: r(document.querySelector('header')),
    bar: r(document.getElementById('bar')),
    rail: r(document.getElementById('rail')),
    buttons: [...document.querySelectorAll('button,.btn')].map(e => ({ t:(e.textContent||'').trim().slice(0,18), ...r(e) })),
  };
})()`);

// DEMO
await evalJs(`document.getElementById('btn-start-demo').click()`);
let demoReady = false;
for (let i = 0; i < 80; i++) {
  const st = await evalJs(`window.__SPECTRO ? { mode: __SPECTRO.state.mode, pos: __SPECTRO.position(), cols: __SPECTRO.field.count, eng: __SPECTRO.demo.engine && __SPECTRO.demo.engine.state } : null`);
  if (st && st.mode === "demo") { demoReady = true; break; }
  await sleep(250);
}
await sleep(2400);
await shot("spectro-demo-a16.png");
const demo = await evalJs(`(() => {
  const s = window.__SPECTRO;
  return s ? {
    mode: s.state.mode, pos: s.position(), cols: s.field.count,
    engine: s.demo.engine ? { state: s.demo.engine.state, duration: s.demo.engine.duration, sr: s.demo.engine.sampleRate } : null,
    newest: s.field.newestTime, oldest: s.field.oldestTime,
    railOn: document.getElementById('rail').classList.contains('on'),
    railCurrent: [...document.querySelectorAll('#rail .blk')].findIndex(b => b.classList.contains('on')),
    chip: document.getElementById('chip-rate').textContent,
    status: document.getElementById('status').textContent,
  } : null;
})()`);

// MIC (fake device)
await evalJs(`document.querySelector('#source-seg button[data-source=mic]').click()`);
let micReady = false;
for (let i = 0; i < 60; i++) {
  const st = await evalJs(`window.__SPECTRO ? { mode: __SPECTRO.state.mode, cols: __SPECTRO.field.count } : null`);
  if (st && (st.mode === "live" || st.mode === "frozen")) { micReady = true; break; }
  await sleep(250);
}
await sleep(1300);
await shot("spectro-mic-a16.png");
const mic = await evalJs(`window.__SPECTRO ? { mode: __SPECTRO.state.mode, cols: __SPECTRO.field.count, why: document.getElementById('why').textContent, status: document.getElementById('status').textContent } : null`);

const problems = [];
for (const e of events) {
  if (e.method === "Runtime.exceptionThrown") problems.push("EXCEPTION: " + (e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text));
  else if (e.method === "Runtime.consoleAPICalled" && e.params.type === "error") problems.push("console: " + e.params.args.map(a => a.value ?? a.description ?? a.type).join(" "));
  else if (e.method === "Log.entryAdded" && e.params.entry.level === "error") problems.push("log: " + e.params.entry.text);
}
console.log(JSON.stringify({ layout, demoReady, demo, micReady, mic, problems: problems.slice(0, 20) }, null, 2));
ws.close(); chrome.kill(); process.exit(0);
