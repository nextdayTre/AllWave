// Reload the phone's spectro page, start the demo, and capture the result.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const list = await (await fetch("http://127.0.0.1:9222/json")).json();
const page = list.find((p) => p.type === "page" && p.url.includes("spectro.html"));
if (!page) { console.error("no spectro page"); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id); pending.delete(m.id);
    m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
  }
};
const send = (method, params = {}) => new Promise((res, rej) => {
  const i = ++id; pending.set(i, { res, rej });
  ws.send(JSON.stringify({ id: i, method, params }));
});
const evalJs = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) return { error: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
  return r.result.value;
};
await send("Page.enable"); await send("Runtime.enable");
await send("Page.reload", { ignoreCache: true });
await new Promise((r) => setTimeout(r, 2500));
console.log("after reload:", JSON.stringify(await evalJs(`({ href: location.href, has: !!window.__SPECTRO, mode: window.__SPECTRO?.state.mode, cols: window.__SPECTRO?.field.count })`)));
console.log("start demo:", JSON.stringify(await evalJs(`window.__SPECTRO.switchSource('demo')`)));
await new Promise((r) => setTimeout(r, 2500));
const state = await evalJs(`(() => {
  const s = window.__SPECTRO;
  return {
    mode: s.state.mode, source: s.state.source, pos: s.position(),
    img: s.demo.img ? { w: s.demo.W, h: s.demo.H } : null,
    engine: s.demo.engine ? { state: s.demo.engine.state, ctx: s.demo.engine.ctx.state, duration: s.demo.engine.duration } : null,
    viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, scrollW: document.documentElement.scrollWidth },
    status: document.getElementById('status').textContent,
    chip: document.getElementById('chip-rate').textContent,
    rail: [...document.querySelectorAll('#rail .blk')].findIndex(b => b.classList.contains('on')),
  };
})()`);
console.log(JSON.stringify(state, null, 2));
const shot = await send("Page.captureScreenshot", { format: "png" });
fs.writeFileSync(path.join(ROOT, "review", "shots", "cohesion", "phone-spectro-png.png"), Buffer.from(shot.data, "base64"));
ws.close();
