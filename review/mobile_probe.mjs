// Focused phone probes: what the new Studio exposes at 412px.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "review", "shots", "cohesion");
const BASE = (process.argv[2] || "http://127.0.0.1:4173").replace(/\/$/, "");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9342", `--user-data-dir=${path.join(process.env.TEMP, "st-probe-" + Date.now())}`,
  "--no-first-run", "--disable-gpu", "--hide-scrollbars", "--window-size=900,1000",
  "--autoplay-policy=no-user-gesture-required", "--remote-allow-origins=*", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 120; i++) {
  try { const l = await (await fetch("http://127.0.0.1:9342/json/list")).json(); target = l.find(x => x.type === "page"); if (target) break; } catch (_) {}
  await sleep(150);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pending = new Map();
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); } };
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
await send("Runtime.enable"); await send("Page.enable");
const evalJs = async (expression) => { const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true }); return r.exceptionDetails ? { __err: r.exceptionDetails.text } : r.result.value; };
const shot = async (n) => { const r = await send("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(OUT, n), Buffer.from(r.data, "base64")); };

await send("Emulation.setDeviceMetricsOverride", { width: 412, height: 915, deviceScaleFactor: 1, mobile: true });
await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
await send("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (Linux; Android 16; SM-S166V) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Mobile Safari/537.36", platform: "Linux armv8l" });
await send("Page.navigate", { url: BASE + "/studio/" });
await sleep(4200);

const top = await evalJs(`(() => {
  const r = e => { const b = e.getBoundingClientRect(); return { id: e.id || e.className, l: Math.round(b.left), r: Math.round(b.right), w: Math.round(b.width), h: Math.round(b.height), vis: b.right > 0 && b.left < innerWidth }; };
  return {
    topChildren: [...document.querySelectorAll('.top-left, .top-center, .top-right')].map(g => ({ group: g.className, rect: r(g), kids: [...g.children].map(r) })),
    transport: [...document.querySelectorAll('.transport-btns button, .speed-seg button, #btn-expand-bench, #btn-export-drawer, #btn-spec-settings, #btn-agent, #btn-toggle-sidebar')].map(e => ({ id: e.id, ...r(e), visible: e.getBoundingClientRect().left >= 0 && e.getBoundingClientRect().right <= innerWidth })),
    rows: getComputedStyle(document.querySelector('.app')).gridTemplateRows,
    rackH: document.querySelector('.rack-dock')?.getBoundingClientRect().height,
    strips: [...document.querySelectorAll('.strip-row, .mixer, .synth-spec, .bench-strip')].map(e => ({ c: e.className, h: Math.round(e.getBoundingClientRect().height), top: Math.round(e.getBoundingClientRect().top), bottom: Math.round(e.getBoundingClientRect().bottom) })),
  };
})()`);
console.log(JSON.stringify({ top }, null, 2));

// Bench on phone
await evalJs(`document.getElementById('btn-expand-bench').click()`);
await sleep(1200);
await shot("studio-bench-a16.png");
const bench = await evalJs(`(() => ({
  body: document.body.className,
  canvas: (() => { const c = document.querySelector('.bench canvas, #hero, #bench-canvas'); if (!c) return null; const b = c.getBoundingClientRect(); return { id: c.id, w: Math.round(b.width), h: Math.round(b.height) }; })(),
  rail: [...document.querySelectorAll('.bench-rail button, .rail button')].map(e => { const b = e.getBoundingClientRect(); return { t: (e.title||e.textContent||'').trim().slice(0,18), w: Math.round(b.width), h: Math.round(b.height) }; }),
  overflow: document.documentElement.scrollWidth,
}))()`);

// Export drawer on phone
await evalJs(`document.getElementById('btn-expand-bench').click()`);
await sleep(500);
await evalJs(`document.getElementById('btn-export-drawer').click()`);
await sleep(1200);
await shot("studio-export-a16.png");
const drawer = await evalJs(`(() => { const d = document.getElementById('arc-drawer'); if (!d) return null; const b = d.getBoundingClientRect(); return { cls: d.className, w: Math.round(b.width), h: Math.round(b.height), left: Math.round(b.left) }; })()`);

// Settings sheet on phone
await evalJs(`document.getElementById('btn-export-drawer').click()`);
await sleep(400);
await evalJs(`document.getElementById('btn-spec-settings').click()`);
await sleep(900);
await shot("studio-settings-a16.png");

console.log(JSON.stringify({ bench, drawer }, null, 2));
ws.close(); chrome.kill(); process.exit(0);
