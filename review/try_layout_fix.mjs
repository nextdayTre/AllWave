// Try the candidate fix at runtime and screenshot before/after.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "review", "shots");
const BASE = (process.argv[2] || "http://127.0.0.1:4173").replace(/\/$/, "");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const profile = path.join(process.env.TEMP, `st-fix-${Date.now()}`);
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9340", `--user-data-dir=${profile}`,
  "--no-first-run", "--disable-gpu", "--hide-scrollbars", "--window-size=1280,800",
  "--autoplay-policy=no-user-gesture-required", "--remote-allow-origins=*", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let target;
for (let i = 0; i < 120; i++) {
  try {
    const list = await (await fetch("http://127.0.0.1:9340/json/list")).json();
    target = list.find((x) => x.type === "page");
    if (target) break;
  } catch (_) {}
  await sleep(150);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
};
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
await send("Runtime.enable"); await send("Page.enable");

const evalJs = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) return { __err: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
  return r.result.value;
};
const shot = async (name) => {
  const r = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, "base64"));
};
const layout = () => evalJs(`(() => {
  const b = (s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect();
    return { x: Math.round(r.x), w: Math.round(r.width), right: Math.round(r.right) }; };
  return { innerW: innerWidth, main: b('.main'), stage: b('.stage'), arc: b('.arc'),
    arcVisible: (() => { const r = document.querySelector('.arc').getBoundingClientRect(); return r.right <= innerWidth + 1; })(),
    topOverflow: (() => { const e = document.querySelector('.top'); return e.scrollWidth > e.clientWidth + 1; })(),
    btnVisible: (() => { const r = document.getElementById('btn-open').getBoundingClientRect(); return r.right <= innerWidth + 1 && r.width > 0; })(),
    appCols: getComputedStyle(document.querySelector('.app')).gridTemplateColumns };
})()`);

await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1.5, mobile: false });
await send("Page.navigate", { url: `${BASE}/studio/` });
await sleep(2600);

const before = await layout();
await shot("fix-before-1280.png");

await evalJs(`(() => {
  const s = document.createElement('style');
  s.id = 'candidate-fix';
  s.textContent = '.app{grid-template-columns:minmax(0,1fr);} .top{min-width:0;} .proj{flex-shrink:1;min-width:0;}';
  document.head.appendChild(s);
  return true;
})()`);
await sleep(600);

const after = await layout();
await shot("fix-after-1280.png");

console.log(JSON.stringify({ before, after }, null, 2));
ws.close(); chrome.kill(); process.exit(0);
