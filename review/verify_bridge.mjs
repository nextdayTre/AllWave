// Independent browser verification of the agent bridge + deeplinks.
//   node review/verify_bridge.mjs http://127.0.0.1:4173
import fs from "node:fs";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "review", "shots");
const BASE = (process.argv[2] || "http://127.0.0.1:4173").replace(/\/$/, "");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = (name, pass, detail = "") => { results.push({ name, pass: !!pass, detail }); };

const profile = path.join(process.env.TEMP, `st-bridge-${Date.now()}`);
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9342", `--user-data-dir=${profile}`,
  "--no-first-run", "--disable-gpu", "--hide-scrollbars", "--window-size=1600,900",
  "--autoplay-policy=no-user-gesture-required", "--remote-allow-origins=*", "about:blank"], { stdio: "ignore" });

let target;
for (let i = 0; i < 120; i++) {
  try {
    const list = await (await fetch("http://127.0.0.1:9342/json/list")).json();
    target = list.find((x) => x.type === "page");
    if (target) break;
  } catch (_) {}
  await sleep(150);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pending = new Map(); const consoleErrors = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
  else if (m.method === "Runtime.exceptionThrown") consoleErrors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  else if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") consoleErrors.push(m.params.args.map(a => a.value ?? a.description).join(" "));
};
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
await send("Runtime.enable"); await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 900, deviceScaleFactor: 1.5, mobile: false });

// counters installed before any page script runs, on every navigation
await send("Page.addScriptToEvaluateOnNewDocument", {
  source: `window.__ev = { ready: 0, change: 0 };
           addEventListener('stpg:ready', () => { window.__ev.ready++; });
           addEventListener('stpg:change', () => { window.__ev.change++; });`,
});

const evalJs = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) return { __err: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
  return r.result.value;
};

async function waitReady() {
  for (let i = 0; i < 400; i++) {
    const v = await evalJs(`!!(window.__stpg && document.body.getAttribute('data-agent-ready') === 'true')`);
    if (v === true) return true;
    await sleep(120);
  }
  return false;
}

const PAGE = `${BASE}/studio/`;
await send("Page.navigate", { url: PAGE });
const ready = await waitReady();
await sleep(600);

check("body[data-agent-ready] after boot", ready);

// ---------------------------------------------------------------- mount semantics
{
  const ev = await evalJs("window.__ev");
  check("exactly one ready event on mount", ev && ev.ready === 1, JSON.stringify(ev));
  check("exactly one change event on mount", ev && ev.change === 1, JSON.stringify(ev));

  const same = await evalJs(`(() => {
    const st = window.__stpg.getState();
    const el = document.getElementById('stpg-state');
    return JSON.stringify(st) === el.textContent;
  })()`);
  check("#stpg-state === getState()", same);

  const before = await evalJs("window.__ev.change");
  await evalJs("window.__stpg.publish()");
  await sleep(120);
  const after = await evalJs("window.__ev.change");
  check("publish() with no change emits nothing", before === after, `${before} -> ${after}`);
}

// ---------------------------------------------------------------- setState
{
  const res = await evalJs(`(() => { const r = window.__stpg.setState({ rows: 256 }); return { ok: r.ok, rows: r.state.rows }; })()`);
  check("setState returns {ok, state}", res && res.ok === true && res.rows === 256, JSON.stringify(res));
  await sleep(900);

  const st = await evalJs(`(() => {
    const s = window.__stpg.getState();
    return { rows: s.rows, el: JSON.parse(document.getElementById('stpg-state').textContent).rows, hash: location.hash, ev: window.__ev.change };
  })()`);
  check("setState applied to state", st.rows === 256, String(st.rows));
  check("setState reflected in #stpg-state", st.el === 256, String(st.el));
  check("setState emitted exactly one change", st.ev === 2, String(st.ev));
  check("hash follows the state", st.hash.startsWith("#stpg="), st.hash.slice(0, 16));
  const encoded = await evalJs(`(() => {
    const url = window.__stpg.getDeeplink();
    const r = window.__stpg.call('resolve_deeplink', { url });
    return r.ok ? r.data.state.rows : null;
  })()`);
  check("deeplink encodes rows=256", encoded === 256, String(encoded));
}

// ---------------------------------------------------------------- no-throw garbage
{
  const bad = await evalJs(`(() => {
    const out = [];
    for (const v of [null, undefined, {}, { rows: 'abc' }, { cols: -5 }, { slotDur: 99 }]) {
      try { const r = window.__stpg.setState(v); out.push(r && typeof r.ok === 'boolean'); }
      catch (e) { out.push('threw:' + e.message); }
    }
    try { out.push(window.__stpg.setDeeplink('nonsense').ok === false); } catch (e) { out.push('threw'); }
    try { out.push(typeof window.__stpg.call('nope').ok === 'boolean'); } catch (e) { out.push('threw'); }
    return out;
  })()`);
  check("setters never throw on garbage", Array.isArray(bad) && bad.every((v) => v === true), JSON.stringify(bad));
}

// ---------------------------------------------------------------- call() parity with the CLI
{
  await evalJs("window.__stpg.setState({ rows: 512, cols: 12, slotDur: 0.5 })");
  await sleep(900);
  const viaBridge = await evalJs(`(() => { const r = window.__stpg.call('build_timeline', { source: 'demo' }); return r.ok ? r.data : r.error; })()`);
  const cli = JSON.parse(execFileSync(process.execPath, [path.join(ROOT, "scripts/agent-cli.mjs"), "build-timeline", "--source", "demo", "--json"], { encoding: "utf8" }));
  check("bridge call returns an envelope", viaBridge && viaBridge.frames === 12, JSON.stringify(viaBridge).slice(0, 80));
  check("bridge and CLI agree on frames", viaBridge.frames === cli.data.frames, `${viaBridge.frames} vs ${cli.data.frames}`);
  check("bridge and CLI agree on rmsDb", Math.abs(viaBridge.level.rmsDb - cli.data.level.rmsDb) < 0.01, `${viaBridge.level.rmsDb} vs ${cli.data.level.rmsDb}`);
  check("bridge and CLI agree on trim[0]", Math.abs(viaBridge.trim[0] - cli.data.trim[0]) < 1e-4, `${viaBridge.trim[0]} vs ${cli.data.trim[0]}`);
}

// ---------------------------------------------------------------- clock
{
  await evalJs("window.__stpg.setClock(2.0)");
  await sleep(250);
  const pos = await evalJs("window.__STUDIO.state.engine.position");
  check("setClock moves the playhead", Math.abs(pos - 2.0) < 0.05, String(pos));
  await evalJs("window.__stpg.step(0.5)");
  await sleep(200);
  const pos2 = await evalJs("window.__STUDIO.state.engine.position");
  check("step moves relative", Math.abs(pos2 - 2.5) < 0.06, String(pos2));
}

// ---------------------------------------------------------------- deeplink round-trip
{
  const link = await evalJs("window.__stpg.getDeeplink()");
  await send("Page.navigate", { url: PAGE.replace(/\/$/, "") + "/" + link });
  const ready2 = await waitReady();
  await sleep(700);
  const st = await evalJs(`(() => { const s = window.__stpg.getState(); return { frames: s.frames, rows: s.rows, cols: s.cols, slotDur: s.slotDur, hash: location.hash }; })()`);
  check("deeplink reload reproduces the state", ready2 && st.rows === 512 && st.cols === 12 && st.slotDur === 0.5 && st.frames === 12, JSON.stringify(st));
  check("reload leaves the hash unchanged", st.hash === link, st.hash.slice(0, 20));

  // invalid link falls back without throwing
  await send("Page.navigate", { url: `${BASE}/studio/#stpg=not-base64!!` });
  const ready3 = await waitReady();
  await sleep(600);
  const fallback = await evalJs(`(() => { const s = window.__stpg.getState(); return { frames: s.frames, rows: s.rows }; })()`);
  check("invalid deeplink falls back to defaults", ready3 && fallback.frames === 12 && fallback.rows === 512, JSON.stringify(fallback));
}

// ---------------------------------------------------------------- panel + screenshot
{
  await evalJs("document.getElementById('btn-agent').click()");
  await sleep(400);
  const panel = await evalJs(`(() => {
    const p = document.getElementById('agent-panel');
    return { open: !p.classList.contains('hidden'),
      tools: document.getElementById('agent-tools').textContent,
      link: document.getElementById('agent-deeplink').textContent,
      prompt: document.getElementById('agent-prompt').textContent.length };
  })()`);
  check("agent panel opens and fills", panel.open && panel.tools.includes("build_timeline") && panel.link.startsWith("#stpg=") && panel.prompt > 100, JSON.stringify(panel));

  const shot = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT, "agent-panel.png"), Buffer.from(shot.data, "base64"));

  await evalJs("document.getElementById('agent-close').click()");
  await sleep(200);
  const closed = await evalJs("document.getElementById('agent-panel').classList.contains('hidden')");
  check("agent panel closes", closed === true);
}

check("no console errors", consoleErrors.length === 0, consoleErrors.join(" | "));

for (const r of results) console.log(`[${r.pass ? "PASS" : "FAIL"}] ${r.name}${r.detail ? " (" + r.detail + ")" : ""}`);
const failures = results.filter((r) => !r.pass).length;
console.log(failures ? `\n${failures} bridge check(s) FAILED` : "\nALL BRIDGE CHECKS PASSED");
ws.close(); chrome.kill();
process.exit(failures ? 1 : 0);
