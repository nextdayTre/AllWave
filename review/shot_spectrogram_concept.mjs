// Screenshot the mobile-spectrogram concept board.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = (process.argv[2] || "http://127.0.0.1:4173").replace(/\/$/, "");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9344", `--user-data-dir=${path.join(process.env.TEMP, "st-spec-" + Date.now())}`,
  "--no-first-run", "--disable-gpu", "--hide-scrollbars", "--window-size=1600,1040",
  "--force-device-scale-factor=1.5", "--remote-allow-origins=*", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let target;
for (let i = 0; i < 120; i++) {
  try { const l = await (await fetch("http://127.0.0.1:9344/json/list")).json(); target = l.find(x => x.type === "page"); if (target) break; } catch (_) {}
  await sleep(150);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pending = new Map();
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); } };
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
await send("Page.enable"); await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 1040, deviceScaleFactor: 1.5, mobile: false });
await send("Page.navigate", { url: BASE + "/review/mobile-spectrogram-concept.html" });
await sleep(2600);
const h = await send("Runtime.evaluate", { expression: "document.documentElement.scrollHeight", returnByValue: true });
const height = h.result.value || 1040;
await send("Emulation.setDeviceMetricsOverride", { width: 1600, height, deviceScaleFactor: 1.5, mobile: false });
await sleep(700);
const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
const out = path.join(ROOT, "review", "shots", "cohesion", "spectrogram-concept.png");
fs.writeFileSync(out, Buffer.from(r.data, "base64"));
console.log(JSON.stringify({ out, height }));
ws.close(); chrome.kill(); process.exit(0);
