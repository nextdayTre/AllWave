// Inspect the live spectro page on the phone via Chrome DevTools.
//   adb forward tcp:9222 localabstract:chrome_devtools_remote
//   node review/phone_eval.mjs
const WS = process.argv[2] || "ws://127.0.0.1:9222/devtools/page/104";
const ws = new WebSocket(WS);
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
await send("Runtime.enable");
const evalJs = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) return { error: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
  return r.result.value;
};
const state = await evalJs(`(() => {
  const s = window.__SPECTRO;
  const c = document.getElementById('plot').getBoundingClientRect();
  return {
    source: s?.state.source, mode: s?.state.mode,
    position: s?.position(),
    engine: s?.demo?.engine ? {
      state: s.demo.engine.state, duration: s.demo.engine.duration,
      ctx: s.demo.engine.ctx.state, currentTime: s.demo.engine.ctx.currentTime,
      sr: s.demo.engine.sampleRate,
    } : null,
    img: s?.demo?.img ? { w: s.demo.W, h: s.demo.H } : null,
    fieldCols: s?.field?.count,
    viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, scrollW: document.documentElement.scrollWidth },
    canvas: { w: Math.round(c.width), h: Math.round(c.height) },
    status: document.getElementById('status').textContent,
    chipRate: document.getElementById('chip-rate').textContent,
    railCurrent: [...document.querySelectorAll('#rail .blk')].findIndex(b => b.classList.contains('on')),
    buttons: [...document.querySelectorAll('#bar .btn')].map(b => ({ t: b.textContent.trim(), disabled: b.disabled })),
  };
})()`);
console.log(JSON.stringify(state, null, 2));
ws.close();
