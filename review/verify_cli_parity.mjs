// Parity check: the CLI's headless build_timeline must agree with the live UI's own state.
// This is the "one source of truth" proof — both paths run src/agent/build.mjs.
//   node review/verify_cli_parity.mjs http://127.0.0.1:4173
import { spawn, execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = (process.argv[2] || "http://127.0.0.1:4173").replace(/\/$/, "");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 1. CLI, one call, JSON only
const raw = execFileSync(process.execPath, [path.join(ROOT, "scripts/agent-cli.mjs"),
  "build-timeline", "--source", "demo", "--json"], { encoding: "utf8" });
const cli = JSON.parse(raw);

// ---- 2. live UI
const profile = path.join(process.env.TEMP, `st-parity-${Date.now()}`);
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9341", `--user-data-dir=${profile}`,
  "--no-first-run", "--disable-gpu", "--hide-scrollbars", "--window-size=1440,900",
  "--autoplay-policy=no-user-gesture-required", "--remote-allow-origins=*", "about:blank"], { stdio: "ignore" });

let target;
for (let i = 0; i < 120; i++) {
  try {
    const list = await (await fetch("http://127.0.0.1:9341/json/list")).json();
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

await send("Page.navigate", { url: `${BASE}/studio/` });
await sleep(900);
for (let i = 0; i < 300; i++) {
  if (await evalJs("!!(window.__STUDIO && window.__STUDIO.rebuilt())") === true) break;
  await sleep(150);
}
await sleep(800);

const ui = await evalJs(`(() => {
  const st = window.__STUDIO.state;
  return {
    frames: st.slots.length,
    rows: st.rows, cols: st.cols, slotDur: st.slotDur,
    durationS: st.engine.duration,
    rmsDb: st.model ? st.model.predict().rmsDb : null,
    trim: st.trim ? Array.from(st.trim) : null,
  };
})()`);

chrome.kill();

// ---- 3. compare
const problems = [];
const near = (a, b, tol) => Math.abs(a - b) <= tol;
if (!cli.ok) problems.push(`CLI failed: ${cli.error.code} ${cli.error.message}`);
if (!ui || ui.__err) problems.push(`UI probe failed: ${ui && ui.__err}`);

if (cli.ok && ui && !ui.__err) {
  const d = cli.data;
  if (d.frames !== ui.frames) problems.push(`frames ${d.frames} vs ${ui.frames}`);
  if (d.rows !== ui.rows) problems.push(`rows ${d.rows} vs ${ui.rows}`);
  if (d.cols !== ui.cols) problems.push(`cols ${d.cols} vs ${ui.cols}`);
  if (!near(d.slotDur, ui.slotDur, 1e-9)) problems.push(`slotDur ${d.slotDur} vs ${ui.slotDur}`);
  if (!near(d.durationS, ui.durationS, 1e-6)) problems.push(`duration ${d.durationS} vs ${ui.durationS}`);
  if (!near(d.level.rmsDb, ui.rmsDb, 0.01)) problems.push(`rmsDb ${d.level.rmsDb} vs ${ui.rmsDb}`);
  if (!ui.trim || d.trim.length !== ui.trim.length) problems.push(`trim length ${d.trim.length} vs ${ui.trim && ui.trim.length}`);
  else {
    let worst = 0, at = -1;
    for (let i = 0; i < d.trim.length; i++) {
      const e = Math.abs(d.trim[i] - ui.trim[i]);
      if (e > worst) { worst = e; at = i; }
    }
    if (worst > 1e-4) problems.push(`trim[${at}] differs by ${worst}`);
  }
}

const summary = {
  cli: cli.ok ? { frames: cli.data.frames, durationS: cli.data.durationS, rmsDb: cli.data.level.rmsDb, trim0: cli.data.trim[0] } : cli.error,
  ui: ui && !ui.__err ? { frames: ui.frames, durationS: ui.durationS, rmsDb: ui.rmsDb == null ? null : Math.round(ui.rmsDb * 100) / 100, trim0: ui.trim && Math.round(ui.trim[0] * 10000) / 10000 } : ui,
  parity: problems.length === 0 ? "PASS" : "FAIL",
  problems,
};
console.log(JSON.stringify(summary, null, 2));
process.exit(problems.length ? 1 : 0);
