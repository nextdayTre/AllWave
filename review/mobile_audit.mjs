// Mobile / responsive audit for the AllWave suite.
//   node review/mobile_audit.mjs [baseUrl]
// Captures each surface at A16 portrait (412x915), A16 landscape (915x412),
// tablet (768x1024) and desktop (1440x900), and records overflow + tap metrics.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "review", "shots", "cohesion");
fs.mkdirSync(OUT, { recursive: true });
const BASE = (process.argv[2] || "http://127.0.0.1:4173").replace(/\/$/, "");

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const profile = path.join(process.env.TEMP, `st-mobile-${Date.now()}`);
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9341", `--user-data-dir=${profile}`,
  "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--hide-scrollbars",
  "--window-size=1500,1000", "--autoplay-policy=no-user-gesture-required",
  "--remote-allow-origins=*", "about:blank"], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 140; i++) {
  try {
    const list = await (await fetch("http://127.0.0.1:9341/json/list")).json();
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
const view = async (w, h, mobile, scale = 1) => {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: scale, mobile });
  if (mobile) {
    await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await send("Emulation.setUserAgentOverride", {
      userAgent: "Mozilla/5.0 (Linux; Android 16; SM-S166V) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Mobile Safari/537.36",
      platform: "Linux armv8l",
    });
  } else {
    await send("Emulation.setTouchEmulationEnabled", { enabled: false });
  }
  await sleep(450);
};
const shot = async (name) => {
  const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, "base64"));
};

const METRICS = `(() => {
  const vw = innerWidth, vh = innerHeight;
  const all = [...document.querySelectorAll('button,a,input,select,[role="button"]')].filter(e => {
    const s = getComputedStyle(e); const b = e.getBoundingClientRect();
    return s.display !== 'none' && s.visibility !== 'hidden' && b.width > 0 && b.height > 0;
  });
  const small = all.filter(e => { const b = e.getBoundingClientRect(); return b.height < 40 || b.width < 40; })
    .map(e => { const b = e.getBoundingClientRect(); return { t: (e.id ? '#'+e.id : e.tagName.toLowerCase()+'.'+(e.className||'').toString().split(' ')[0]), w: Math.round(b.width), h: Math.round(b.height), txt: (e.textContent||'').trim().slice(0,24) }; });
  const overflow = [...document.querySelectorAll('*')].filter(e => {
    const b = e.getBoundingClientRect(); return b.right > vw + 1.5 || b.left < -1.5;
  }).slice(0, 25).map(e => ({ t: e.tagName.toLowerCase() + (e.id ? '#'+e.id : '') + '.' + (e.className||'').toString().split(' ').slice(0,2).join('.'), l: Math.round(e.getBoundingClientRect().left), r: Math.round(e.getBoundingClientRect().right) }));
  const clippedText = [...document.querySelectorAll('button,a,span,div,h1,h2')].filter(e => e.children.length === 0 && e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 && getComputedStyle(e).overflow !== 'visible').slice(0,15).map(e => (e.textContent||'').trim().slice(0,30));
  const fonts = [...new Set([...document.querySelectorAll('body *')].slice(0, 600).map(e => getComputedStyle(e).fontSize))].sort((a,b)=>parseFloat(a)-parseFloat(b));
  const canvas = [...document.querySelectorAll('canvas')].map(c => { const b = c.getBoundingClientRect(); return { id: c.id || c.className, w: Math.round(b.width), h: Math.round(b.height), bw: c.width, bh: c.height }; });
  return {
    viewport: { vw, vh, dpr: devicePixelRatio },
    doc: { scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight },
    overflow, smallCount: small.length, small: small.slice(0, 18), clippedText,
    fonts, canvas,
    bodyFont: getComputedStyle(document.body).fontFamily,
    topbar: (() => { const t = document.querySelector('.top') || document.querySelector('header'); if (!t) return null; const b = t.getBoundingClientRect(); return { h: Math.round(b.height), scrollW: t.scrollWidth, clientW: t.clientWidth }; })(),
    visibleText: (document.body.innerText || '').replace(/\\s+/g,' ').slice(0, 220),
  };
})()`;

const PAGES = [
  { id: "studio", url: "/studio/" },
  { id: "live", url: "/studio/live.html" },
  { id: "source", url: "/studio/source.html" },
  { id: "synth", url: "/studio/synth.html" },
  { id: "consensus", url: "/studio/consensus.html" },
];
const VIEWS = [
  { id: "a16", w: 412, h: 915, mobile: true, scale: 1 },
  { id: "a16-land", w: 915, h: 412, mobile: true, scale: 1 },
  { id: "tablet", w: 768, h: 1024, mobile: true, scale: 1 },
  { id: "desktop", w: 1440, h: 900, mobile: false, scale: 1 },
];

const report = {};
for (const p of PAGES) {
  report[p.id] = {};
  for (const v of VIEWS) {
    await view(v.w, v.h, v.mobile, v.scale);
    await send("Page.navigate", { url: BASE + p.url });
    await sleep(p.id === "studio" ? 3200 : 1600);
    if (p.id === "studio") {
      for (let i = 0; i < 40; i++) {
        if (await evalJs("!!(window.__STUDIO && window.__STUDIO.rebuilt && window.__STUDIO.rebuilt())") === true) break;
        await sleep(150);
      }
      await sleep(900);
    }
    await shot(`${p.id}-${v.id}.png`);
    report[p.id][v.id] = await evalJs(METRICS);
  }
}

const problems = [];
for (const e of events) {
  if (e.method === "Runtime.exceptionThrown") problems.push("EXCEPTION: " + (e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text));
  else if (e.method === "Runtime.consoleAPICalled" && ["error"].includes(e.params.type)) problems.push("error: " + e.params.args.map(a => a.value ?? a.description ?? a.type).join(" "));
}
report.problems = problems.slice(0, 30);
fs.writeFileSync(path.join(OUT, "metrics.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify({
  shots: fs.readdirSync(OUT).length,
  summary: Object.fromEntries(Object.entries(report).filter(([k]) => k !== "problems").map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([vid, m]) => [vid, m && m.viewport ? { doc: m.doc, overflow: m.overflow.length, small: m.smallCount, minFont: m.fonts[0], top: m.topbar } : m]))])),
  problems: report.problems,
}, null, 2));
ws.close(); chrome.kill(); process.exit(0);
