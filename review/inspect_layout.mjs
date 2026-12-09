// Layout inspector: why does .main overflow at narrow widths?
import { spawn } from "node:child_process";
import path from "node:path";

const BASE = (process.argv[2] || "http://127.0.0.1:4173").replace(/\/$/, "");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const profile = path.join(process.env.TEMP, `st-insp-${Date.now()}`);
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9339", `--user-data-dir=${profile}`,
  "--no-first-run", "--disable-gpu", "--hide-scrollbars", "--window-size=1280,800",
  "--autoplay-policy=no-user-gesture-required", "--remote-allow-origins=*", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let target;
for (let i = 0; i < 120; i++) {
  try {
    const list = await (await fetch("http://127.0.0.1:9339/json/list")).json();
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

const report = async (w, h) => {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  return evalJs(`(() => {
    const q = (s) => document.querySelector(s);
    const box = (s) => { const e = q(s); if (!e) return null; const b = e.getBoundingClientRect();
      return { x: Math.round(b.x), w: Math.round(b.width) }; };
    const cs = (s, p) => { const e = q(s); return e ? getComputedStyle(e)[p] : null; };
    return {
      innerW: innerWidth,
      docScrollW: document.documentElement.scrollWidth,
      bodyW: document.body.getBoundingClientRect().width,
      appW: box('.app'),
      mainW: box('.main'),
      mainCols: cs('.main', 'gridTemplateColumns'),
      mainDisplay: cs('.main', 'display'),
      sources: box('.sources'), stage: box('.stage'), arc: box('.arc'),
      stageMinW: cs('.stage', 'minWidth'),
      appCols: cs('.app', 'gridTemplateColumns'),
      appRows: cs('.app', 'gridTemplateRows'),
      mq1120: matchMedia('(max-width: 1120px)').matches,
      mq860: matchMedia('(max-width: 860px)').matches,
    };
  })()`);
};

await send("Page.navigate", { url: `${BASE}/studio/` });
await sleep(2500);
const out = {};
for (const w of [1600, 1440, 1280, 1120, 1024, 900]) out[w] = await report(w, 800);
console.log(JSON.stringify(out, null, 2));
ws.close(); chrome.kill(); process.exit(0);
