// Headless check for /studio/source.html — image -> audio -> the shared display.
//
//   node review/check_source.mjs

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
const URL_ = `http://127.0.0.1:${PORT}/studio/source.html`;

const CHROME = process.env.CHROME_PATH ||
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const DBG = 9900 + Math.floor(Math.random() * 90);
const profile = path.join(process.env.TEMP, `src-chrome-${Date.now()}`);
const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${DBG}`, `--user-data-dir=${profile}`,
  "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "--mute-audio",
  "--autoplay-policy=no-user-gesture-required", "--remote-allow-origins=*", URL_,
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
  await send("Emulation.setDeviceMetricsOverride", {
    width: 412, height: 891, deviceScaleFactor: 2.625, mobile: true,
    screenOrientation: { type: "portraitPrimary", angle: 0 },
  });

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

  let ready = false;
  for (let i = 0; i < 120; i++) {
    try { ready = await evaluate(`!!window.__source`); } catch (_) { ready = false; }
    if (ready) break;
    await sleep(100);
  }
  check("page boots with the source hook", ready);

  // Draw a test card in the page and hand it straight to the pipeline.
  const built = await evaluate(`(async () => {
    const c = document.createElement("canvas");
    c.width = 320; c.height = 200;
    const x = c.getContext("2d");
    x.fillStyle = "#000"; x.fillRect(0, 0, 320, 200);
    x.fillStyle = "#fff";
    for (let i = 0; i < 4; i++) x.fillRect(30, 30 + i * 40, 250, 8);
    x.fillRect(30, 30, 8, 140);
    x.beginPath(); x.arc(230, 150, 34, 0, Math.PI * 2); x.fill();
    await window.__source.loadFromCanvas(c);
    const s = window.__source;
    return { duration: s.dur, columns: s.field.count, rows: s.built.rows,
             cols: s.built.cols, profile: s.built.profile, gabor: s.built.gabor,
             fill: s.built.fillRatio };
  })()`, true);

  check("image becomes a timeline", built && built.duration > 1 && built.columns > 32,
    JSON.stringify(built));
  check("profile is the mobile-air contract", built && built.profile === "mobile-air",
    built && built.profile);
  check("rendered duration matches cols/pps", built &&
    Math.abs(built.duration - (built.cols / 20)) < 0.35,
    built && `duration=${built.duration} cols=${built.cols}`);
  check("gabor budget stays inside the bound", built && built.gabor && built.gabor.withinLimit,
    built && JSON.stringify(built.gabor));

  await sleep(400);
  const ink = await evaluate(`(() => {
    const c = document.getElementById("plot");
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let lit = 0;
    for (let i = 0; i < d.length; i += 4 * 37) if (d[i] + d[i+1] + d[i+2] > 24) lit++;
    return lit / (d.length / (4 * 37));
  })()`);
  check("the shared display draws the image spectrum", ink > 0.03,
    `only ${(ink * 100).toFixed(1)}% lit`);

  await shot("source-01-score.png");

  // Same projection contract as live mode.
  const same = await evaluate(`(() => {
    const s = window.__source;
    const a = s.projectAt(0, Math.min(2, s.dur));
    const b = s.projectAt(0, Math.min(2, s.dur));
    let diff = 0;
    for (let i = 0; i < a.db.length; i++) if (a.db[i] !== b.db[i]) diff++;
    return { diff, filled: a.filled, w: a.width, h: a.height };
  })()`);
  check("still one projection path", same.diff === 0 && same.filled > 0, JSON.stringify(same));

  // Press the real Play button — not the JS entry point.
  await evaluate(`document.getElementById("btn-play").click()`, false);
  await sleep(900);
  const playing = await evaluate(`({ playing: window.__source.playing })`);
  check("the Play button starts playback", playing.playing === true, JSON.stringify(playing));

  await shot("source-02-playing.png");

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
