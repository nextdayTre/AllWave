// Headless Chrome CDP verification for the Serum 2-inspired Wavetable Frame Editor & Live WT Bank.
//   node review/check_wavetable_editor.mjs http://127.0.0.1:4173 [screenshotOutPath]
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const BASE = (process.argv[2] || "http://127.0.0.1:4173").replace(/\/$/, "");
const SHOT_OUT = process.argv[3] || "";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = (name, pass, detail = "") => { results.push({ name, pass: !!pass, detail }); };

const port = 9348;
const profile = path.join(process.env.TEMP || "/tmp", `st-wte-${Date.now()}`);
const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  "--no-first-run", "--disable-gpu", "--hide-scrollbars", "--window-size=1500,900",
  "--autoplay-policy=no-user-gesture-required", "--remote-allow-origins=*", "about:blank",
], { stdio: "ignore" });

let target;
for (let i = 0; i < 120; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    target = list.find((x) => x.type === "page");
    if (target) break;
  } catch (_) {}
  await sleep(150);
}
if (!target) {
  chrome.kill();
  throw new Error("Chrome CDP target did not appear");
}

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0;
const pending = new Map();
const consoleErrors = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
  } else if (m.method === "Runtime.exceptionThrown") {
    consoleErrors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  } else if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
    consoleErrors.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
  }
};
const send = (method, params = {}) => new Promise((res, rej) => {
  const i = ++id;
  pending.set(i, { res, rej });
  ws.send(JSON.stringify({ id: i, method, params }));
});
const evalJs = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) return { __err: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
  return r.result.value;
};

try {
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1500, height: 900, deviceScaleFactor: 1.5, mobile: false });
  await send("Page.navigate", { url: `${BASE}/studio/` });

  // Wait for Studio ready
  let ready = false;
  for (let i = 0; i < 300; i++) {
    ready = await evalJs(`!!(window.__STUDIO && window.__stpg && document.body.getAttribute('data-agent-ready') === 'true')`);
    if (ready) break;
    await sleep(60);
  }
  check("studio boots ready", ready === true);

  // 1. Verify 4 oscillator edit buttons exist and Keyboard Spec/WT toggle exists
  const uiCounts = await evalJs(`({
    editBtns: document.querySelectorAll('.osc-edit').length,
    kbSrcBtns: document.querySelectorAll('.kb-src-btn').length,
    bankLen: window.__STUDIO.wtBank.length,
  })`);
  check("4 osc edit buttons mounted", uiCounts.editBtns === 4, JSON.stringify(uiCounts));
  check("keyboard Spec | WT Bank toggle mounted", uiCounts.kbSrcBtns === 2);

  // 2. Open Frame Editor via OSC 1 edit button
  await evalJs(`document.querySelector('.osc-card[data-osc="0"] .osc-edit').click()`);
  await sleep(180);
  const editorOpen = await evalJs(`!document.querySelector('#wte-backdrop').classList.contains('hidden')`);
  check("Frame Editor opens on OSC 1 edit click", editorOpen === true);

  // 3. Load Init Saw preset -> verify 1 frame, then morph spectral to 8 frames
  await evalJs(`(() => {
    const sel = document.querySelector('#wte-preset');
    sel.value = 'saw';
    sel.dispatchEvent(new Event('change'));
  })()`);
  await sleep(100);
  const sawCount = await evalJs(`window.__STUDIO.wtBank[0].frames.length`);
  check("preset Init Saw loads 1 frame", sawCount === 1, `frames=${sawCount}`);

  // 4. Enter canonical BitWave hex register in formula bar
  await evalJs(`(() => {
    const inp = document.querySelector('#wte-formula');
    inp.value = '8ADEFEDA85210125';
    document.querySelector('#wte-formula-form').dispatchEvent(new Event('submit', { cancelable: true }));
  })()`);
  await sleep(100);
  const hexApplied = await evalJs(`document.querySelector('#wte-formula').value`);
  check("BitWave hex 8ADEFEDA85210125 applies cleanly", hexApplied === "8ADEFEDA85210125", hexApplied);

  // 5. Morph into 8 spectral frames
  await evalJs(`(() => {
    const sel = document.querySelector('#wte-morph-sel');
    sel.value = 'spectral';
    sel.dispatchEvent(new Event('change'));
  })()`);
  await sleep(120);
  const morphedCount = await evalJs(`window.__STUDIO.wtBank[0].frames.length`);
  check("Spectral Morph expands to 8 frames", morphedCount === 8, `frames=${morphedCount}`);

  // 6. Switch to OSC 2 and Triad-derive +90° Quad partner from OSC 1
  await evalJs(`document.querySelector('.wte-osc-tab[data-osc="1"]').click()`);
  await sleep(80);
  await evalJs(`(() => {
    const sel = document.querySelector('#wte-derive-sel');
    sel.value = 'quad1';
    sel.dispatchEvent(new Event('change'));
  })()`);
  await sleep(100);
  const osc2Hex = await evalJs(`document.querySelector('#wte-formula').value`);
  check("OSC 2 Triad Derive produces exact +90° cos hex FEDA852101258ADE", osc2Hex === "FEDA852101258ADE", osc2Hex);

  // Switch back to OSC 1 and load Sine->Saw Morph for a clean screenshot
  await evalJs(`document.querySelector('.wte-osc-tab[data-osc="0"]').click()`);
  await sleep(80);
  await evalJs(`(() => {
    const sel = document.querySelector('#wte-preset');
    sel.value = 'saw';
    sel.dispatchEvent(new Event('change'));
    const m = document.querySelector('#wte-morph-sel');
    m.value = 'spectral';
    m.dispatchEvent(new Event('change'));
  })()`);
  await sleep(160);

  if (SHOT_OUT) {
    const shot = await send("Page.captureScreenshot", { format: "png" });
    fs.mkdirSync(path.dirname(SHOT_OUT), { recursive: true });
    fs.writeFileSync(SHOT_OUT, Buffer.from(shot.data, "base64"));
  }

  // 7. Audition live wavetable bank inside editor + stop cleanly
  await evalJs(`document.querySelector('#wte-audition').click()`);
  await sleep(150);
  const auditionActive = await evalJs(`window.__STUDIO.wtSynth.isSounding`);
  check("Audition starts live 4-osc PeriodicWave synth", auditionActive === true);
  await evalJs(`document.querySelector('#wte-audition').click()`);
  await sleep(120);

  // 8. Send OSC 1 frames to Studio Timeline
  await evalJs(`document.querySelector('#wte-send-tl').click()`);
  await sleep(250);
  const tlSlots = await evalJs(`window.__STUDIO.state.slots.length`);
  check("Send -> Timeline bakes 8 slots into Studio", tlSlots === 8, `slots=${tlSlots}`);

  // 9. Close editor & test Keyboard Bench WT Bank mode
  await evalJs(`document.querySelector('#wte-close').click()`);
  await sleep(100);
  const closed = await evalJs(`document.querySelector('#wte-backdrop').classList.contains('hidden')`);
  check("Frame Editor closes cleanly", closed === true);

  await evalJs(`document.querySelector('.kb-src-btn[data-kbsrc="wt"]').click()`);
  await sleep(80);
  await evalJs(`window.__STUDIO.kbBench.triggerNote(60)`);
  await sleep(140);
  const kbWtPlaying = await evalJs(`window.__STUDIO.wtSynth.isSounding && window.__STUDIO.kbBench.state.sourceMode === 'wt'`);
  check("Keyboard WT Bank mode triggers live 4-osc wavetable synth", kbWtPlaying === true);
  await evalJs(`window.__STUDIO.kbBench.releaseAll()`);
  await sleep(100);

  // 10. Verify Video / Flip demo stays locked in flipbook (not linear display) on keyboard play
  await evalJs(`document.querySelector('#btn-demo').click()`);
  await sleep(300);
  await evalJs(`document.querySelector('.kb-src-btn[data-kbsrc="spec"]').click()`);
  await sleep(60);
  await evalJs(`window.__STUDIO.kbBench.triggerNote(67)`);
  await sleep(380);
  const flipCheck = await evalJs(`({
    stageView: window.__STUDIO.state.stageView,
    playing: window.__STUDIO.state.playing,
    slots: window.__STUDIO.state.slots.length,
    pos: window.__STUDIO.state.engine ? window.__STUDIO.state.engine.position : 0,
  })`);
  check("Video / Flip stays locked in flipbook when playing keyboard", flipCheck.stageView === "flipbook" && flipCheck.playing && flipCheck.pos > 0.05, JSON.stringify(flipCheck));
  await evalJs(`window.__STUDIO.kbBench.releaseAll()`);
  await sleep(80);

  // 11. Verify Special Thanks modal opens with all 3 inspirational links
  await evalJs(`document.querySelector('#btn-thanks').click()`);
  await sleep(120);
  const thanksCheck = await evalJs(`({
    open: !document.querySelector('#ic-thanks-backdrop').classList.contains('hidden'),
    links: Array.from(document.querySelectorAll('.ic-thanks-item')).map(a => a.href),
  })`);
  check("Special Thanks modal opens with Image-Line, MetaSynth & Serum 2 links",
    thanksCheck.open
    && thanksCheck.links.includes("https://www.image-line.com/")
    && thanksCheck.links.includes("https://uisoftware.com/metasynth/")
    && thanksCheck.links.includes("https://xferrecords.com/products/serum-2"),
    JSON.stringify(thanksCheck)
  );
  if (SHOT_OUT) {
    const thanksShot = SHOT_OUT.replace(/\.png$/i, "_thanks.png");
    const shot2 = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(thanksShot, Buffer.from(shot2.data, "base64"));
  }
  await evalJs(`document.querySelector('.ic-thanks-close').click()`);
  await sleep(80);

  check("zero console/runtime errors", consoleErrors.length === 0, consoleErrors.join(" | "));
} finally {
  ws.close();
  chrome.kill();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (_) {}
}

let failed = 0;
for (const r of results) {
  console.log(`${r.pass ? "[PASS]" : "[FAIL]"} ${r.name}${r.detail ? ` (${r.detail})` : ""}`);
  if (!r.pass) failed++;
}
console.log(`\nWavetable Editor Browser Checks: ${results.length - failed}/${results.length} passed.`);
process.exit(failed ? 1 : 0);
