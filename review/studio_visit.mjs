// Visual + functional visit against an already-running server.
//   node review/studio_visit.mjs http://127.0.0.1:4173
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "review", "shots");
const BASE = (process.argv[2] || "http://127.0.0.1:4173").replace(/\/$/, "");
const PAGE = `${BASE}/studio/`;

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const profile = path.join(process.env.TEMP, `st-visit-${Date.now()}`);
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9338", `--user-data-dir=${profile}`,
  "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--hide-scrollbars",
  "--window-size=1600,900", "--autoplay-policy=no-user-gesture-required",
  "--remote-allow-origins=*", "about:blank"], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 120; i++) {
  try {
    const list = await (await fetch("http://127.0.0.1:9338/json/list")).json();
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

const evalJs = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) return { __err: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
  return r.result.value;
};
const view = async (w, h, scale = 1.5) => {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: scale, mobile: false });
  await sleep(450);
};
const shot = async (name) => {
  const r = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, "base64"));
};

await view(1600, 900);
await send("Page.navigate", { url: PAGE });
await sleep(900);

let ready = false;
for (let i = 0; i < 300; i++) {
  if (await evalJs("!!(window.__STUDIO && window.__STUDIO.rebuilt())") === true) { ready = true; break; }
  await sleep(150);
}
await sleep(1600);

const metrics = await evalJs(`(() => {
  const r = (sel) => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect();
    return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
  const st = window.__STUDIO.state;
  return {
    viewport: { w: innerWidth, h: innerHeight },
    scroll: { w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight },
    top: r('.top'), main: r('.main'), sources: r('.sources'), stage: r('.stage'),
    hero: r('.hero-wrap'), arc: r('.arc'), cover: r('#cover'), dock: r('.dock'), strip: r('#strip'),
    slots: st.slots.length,
    duration: st.engine ? st.engine.duration : 0,
    payload: st.payloadBytes ? st.payloadBytes.length : 0,
    readBackOk: !!st.readBackOk,
    calibrated: !!st.calib,
    engineLabel: document.getElementById('engine-label').textContent,
    badges: document.getElementById('state-badge').textContent,
    level: document.getElementById('lvl').textContent.replace(/\\s+/g,' ').trim(),
    payloadText: document.getElementById('payload').textContent.replace(/\\s+/g,' ').trim(),
  };
})()`);

await shot("visit-1600.png");

// playing state
await evalJs(`document.getElementById('btn-play').click()`);
await sleep(1400);
await shot("visit-playing.png");
const pos = await evalJs(`window.__STUDIO.state.engine.position`);
await evalJs(`document.getElementById('btn-play').click()`);

// responsive passes
await view(1440, 900);
await shot("visit-1440.png");
const m1440 = await evalJs(`({ scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
  hero: (() => { const b = document.querySelector('.hero-wrap').getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) }; })() })`);

await view(1280, 800);
await shot("visit-1280.png");
const m1280 = await evalJs(`({ scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
  hero: (() => { const b = document.querySelector('.hero-wrap').getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) }; })(),
  cover: (() => { const b = document.querySelector('#cover').getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) }; })(),
  dockH: Math.round(document.querySelector('.dock').getBoundingClientRect().height) })`);

await view(1024, 768);
await shot("visit-1024.png");
const m1024 = await evalJs(`({ scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
  hero: (() => { const b = document.querySelector('.hero-wrap').getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) }; })(),
  cover: (() => { const b = document.querySelector('#cover').getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) }; })() })`);

const problems = [];
for (const e of events) {
  if (e.method === "Runtime.exceptionThrown") problems.push("EXCEPTION: " + (e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text));
  else if (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type)) problems.push(e.params.type + ": " + e.params.args.map(a => a.value ?? a.description ?? a.type).join(" "));
  else if (e.method === "Log.entryAdded" && e.params.entry.level !== "info") problems.push(e.params.entry.level + ": " + e.params.entry.text);
}

console.log(JSON.stringify({ ready, metrics, playing: { pos }, m1440, m1280, m1024, problems }, null, 2));
ws.close(); chrome.kill(); process.exit(0);
