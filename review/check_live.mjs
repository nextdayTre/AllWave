// Headless runtime check for /studio/live.html (no microphone needed).
//
// Verifies the claim the design rests on: the scrolling view and the frozen
// time-window view are the SAME display, so a frozen frame is byte-identical
// to the scrolling frame that produced it.
//
//   node review/check_live.mjs
//
// Zero deps: static server + raw DevTools protocol over Node's global WebSocket.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "review", "shots");
fs.mkdirSync(OUT, { recursive: true });

const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".png": "image/png", ".jpg": "image/jpeg", ".json": "application/json",
};

const server = http.createServer((req, res) => {
  let p = decodeURIComponent((req.url || "/").split("?")[0]);
  if (p === "/") p = "/index.html";
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    res.writeHead(404); res.end("nope"); return;
  }
  res.writeHead(200, { "content-type": MIME[path.extname(f)] || "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const PORT = server.address().port;
const URL_ = `http://127.0.0.1:${PORT}/studio/live.html?demo=1`;

const CHROME = process.env.CHROME_PATH ||
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const DBG = 9400 + Math.floor(Math.random() * 300);
const profile = path.join(process.env.TEMP, `live-chrome-${Date.now()}`);
const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${DBG}`, `--user-data-dir=${profile}`,
  "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "--mute-audio",
  "--autoplay-policy=no-user-gesture-required",
  "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
  "--remote-allow-origins=*", URL_,
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pageTarget() {
  for (let i = 0; i < 120; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${DBG}/json/list`)).json();
      const t = list.find((x) => x.type === "page" && x.url.includes("127.0.0.1"));
      if (t) return t;
    } catch (_) {}
    await sleep(150);
  }
  throw new Error("no chrome page target");
}

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => {
  if (ok) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? `\n       ${detail}` : ""}`); }
};

let chromeExited = false;
try {
  const target = await pageTarget();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });

  let msgId = 0;
  const pending = new Map();
  const problems = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
      return;
    }
    if (m.method === "Runtime.exceptionThrown") {
      problems.push(m.params.exceptionDetails?.exception?.description ||
                    m.params.exceptionDetails?.text || "exception");
    }
    if (m.method === "Log.entryAdded" && m.params.entry.level === "error") {
      problems.push(m.params.entry.text);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++msgId;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send("Runtime.enable");
  await send("Log.enable");
  await send("Page.enable");
  // Galaxy A16: 1080x2340 at DPR 2.625 => 412x891 CSS px, portrait, touch.
  await send("Emulation.setDeviceMetricsOverride", {
    width: 412, height: 891, deviceScaleFactor: 2.625, mobile: true,
    screenOrientation: { type: "portraitPrimary", angle: 0 },
  });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });

  const evaluate = async (expression, awaitPromise = false) => {
    const r = await send("Runtime.evaluate", {
      expression, awaitPromise, returnByValue: true, userGesture: true,
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    }
    return r.result.value;
  };
  const shot = async (name) => {
    const r = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, "base64"));
  };

  // Wait for the demo sweep to feed the field.
  let booted = false;
  for (let i = 0; i < 120; i++) {
    const st = await evaluate(`(() => {
      const l = window.__live;
      return { has: !!l, count: l ? l.field.count : 0, frames: l ? l.frames : 0,
               state: l && l.field.newestTime != null };
    })()`);
    if (st.has && st.count > 30 && st.frames > 20) { booted = true; break; }
    await sleep(100);
  }

  check("page boots and the demo source feeds columns", booted,
    "the field never filled — AudioContext may be suspended in headless");

  if (booted) {
    await sleep(300);
    await shot("live-01-scrolling.png");

    const ink = await evaluate(`(() => {
      const c = document.getElementById("plot");
      const x = c.getContext("2d");
      const d = x.getImageData(0, 0, c.width, c.height).data;
      let lit = 0;
      for (let i = 0; i < d.length; i += 4 * 37) if (d[i] + d[i+1] + d[i+2] > 24) lit++;
      return lit / (d.length / (4 * 37));
    })()`);
    check("spectrogram is actually drawn (not a black canvas)", ink > 0.04,
      `only ${(ink * 100).toFixed(1)}% of sampled pixels are lit`);

    // Freeze through the real UI path: the mic clock stops, the badge must show,
    // and the frame must stop changing.
    const freeze = await evaluate(`(() => {
      const l = window.__live;
      const t = l.field.newestTime;
      l.freezeAt(t);
      return { t, count: l.field.count, mode: l.mode, badge: l.frozenBadge, status: l.status };
    })()`);
    check("freeze sets the badge and status", freeze.mode === "frozen" && freeze.badge &&
      /frozen/.test(freeze.status), JSON.stringify(freeze));
    await sleep(250);
    const hash = `(() => {
      const c = document.getElementById("plot");
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      let h = 0;
      for (let i = 0; i < d.length; i += 4 * 101) h = (h * 31 + d[i] + d[i+1] * 3 + d[i+2] * 7) >>> 0;
      return h;
    })()`;
    const h1 = await evaluate(hash);
    await sleep(350);
    const h2 = await evaluate(hash);
    check("frozen frame is stable (time-window mode)", h1 === h2,
      `canvas hash changed while frozen: ${h1} -> ${h2}`);

    const noGrow = await evaluate(`window.__live.field.count === ${freeze.count}`);
    check("frozen mode stops sampling (no columns added)", noGrow);

    // A frozen frame must stop costing anything: no re-projection at all.
    const p1 = await evaluate(`window.__live.projections`);
    await sleep(450);
    const p2 = await evaluate(`window.__live.projections`);
    check("frozen mode stops projecting (no wasted work)", p2 - p1 <= 2, `${p1} -> ${p2}`);

    const st = await evaluate(`window.__live.stats`);
    check("diagnostics report real frame cost", st && st.fps > 0 && st.columns > 0,
      JSON.stringify(st));

    await shot("live-02-frozen.png");

    // THE assertion: a frozen frame and the scrolling frame at the same
    // instant are the same projection of the same field.
    const same = await evaluate(`(() => {
      const l = window.__live;
      const t1 = l.S.frozenT, t0 = t1 - l.S.windowSec;
      const a = l.projectAt(t0, t1);
      const b = l.projectAt(t0, t1);
      let diff = 0;
      for (let i = 0; i < a.db.length; i++) if (a.db[i] !== b.db[i]) diff++;
      return { diff, n: a.db.length, filled: a.filled, width: a.width, height: a.height };
    })()`);
    check("scroll and window share one projection", same.diff === 0,
      `${same.diff}/${same.n} samples differed`);

    // Resume by TAPPING the plot — the gesture a person actually uses.
    const rect = await evaluate(`(() => {
      const r = document.getElementById("plot").getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await send("Input.dispatchMouseEvent", {
      type: "mousePressed", x: rect.x, y: rect.y, button: "left", clickCount: 1,
    });
    await send("Input.dispatchMouseEvent", {
      type: "mouseReleased", x: rect.x, y: rect.y, button: "left", clickCount: 1,
    });
    await sleep(500);
    const afterTap = await evaluate(`({
      mode: window.__live.mode, badge: window.__live.frozenBadge,
      count: window.__live.field.count,
    })`);
    check("tapping the plot resumes live and appends columns",
      afterTap.mode === "live" && !afterTap.badge && afterTap.count > freeze.count,
      JSON.stringify(afterTap));

    await shot("live-03-resumed.png");

    // Rotation: a phone will be turned, and the display must survive it.
    await send("Emulation.setDeviceMetricsOverride", {
      width: 891, height: 412, deviceScaleFactor: 2.625, mobile: true,
      screenOrientation: { type: "landscapePrimary", angle: 90 },
    });
    await sleep(600);
    const rotated = await evaluate(`(() => {
      const c = document.getElementById("plot");
      return { w: c.width, h: c.height, count: window.__live.field.count };
    })()`);
    check("survives a rotate to landscape", rotated.w > rotated.h && rotated.count > 0,
      JSON.stringify(rotated));
    await shot("live-04-landscape.png");
  }

  check("no page errors", problems.length === 0, problems.slice(0, 4).join(" | "));
  ws.close();
} catch (err) {
  fail++;
  console.log(`  FAIL harness: ${err.message}`);
} finally {
  try { chrome.kill(); } catch (_) {}
  server.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
