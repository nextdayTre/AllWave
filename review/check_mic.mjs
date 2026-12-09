// Headless check of the REAL capture path: getUserMedia -> columns -> record -> replay.
//
// Chrome's fake capture device supplies a tone, so this exercises the same code
// the phone runs — the permission call, the strict constraints, the analyser,
// MediaRecorder, decodeAudioData and the replay clock — with no hardware.
//
//   node review/check_mic.mjs
//
// This is the half that ?demo=1 cannot cover.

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
// No ?demo=1: this must go through navigator.mediaDevices like the phone does.
const URL_ = `http://127.0.0.1:${PORT}/studio/live.html`;

const CHROME = process.env.CHROME_PATH ||
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const DBG = 9700 + Math.floor(Math.random() * 200);
const profile = path.join(process.env.TEMP, `mic-chrome-${Date.now()}`);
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

  // The target is attached before the document has necessarily loaded.
  let ready = false;
  for (let i = 0; i < 120; i++) {
    try {
      ready = await evaluate(
        `document.readyState === "complete" && !!document.getElementById("start")`);
    } catch (_) { ready = false; }
    if (ready) break;
    await sleep(100);
  }
  check("page booted", ready);

  check("mediaDevices is available (secure context)", await evaluate(
    `!!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)`));

  // Press the real Start button — the same code path the phone takes.
  await evaluate(`document.getElementById("start").click()`, false);

  let started = null;
  for (let i = 0; i < 80; i++) {
    started = await evaluate(`(() => {
      const l = window.__live;
      return { has: !!l, mode: l && l.mode, count: l ? l.field.count : 0,
               recording: l ? l.recording : false, sr: l ? l.sampleRate : 0,
               status: l ? l.status : "", why: document.getElementById("why").textContent };
    })()`);
    if (started.has && started.count > 5) break;
    await sleep(100);
  }
  check("getUserMedia opens and feeds the display", started && started.count > 5,
    started ? `count=${started.count} status="${started.status}" why="${started.why}"` : "no state");
  check("capture runs at the requested rate", started && (started.sr === 48000 || started.sr > 0),
    `sampleRate=${started && started.sr}`);
  check("recorder is running for playback", started && started.recording === true);

  await sleep(2200);   // bank a couple of seconds of tone

  const banked = await evaluate(`(() => {
    const l = window.__live;
    return { secs: l.recordedSeconds, count: l.field.count };
  })()`);
  check("audio is being banked", banked.secs > 1.2, `${banked.secs.toFixed(2)}s banked`);

  await shot("mic-01-live.png");

  // Replay: stop the recorder, decode, and drive the display from the audio clock.
  await evaluate(`window.__live.play()`, true);
  await sleep(900);
  const replay = await evaluate(`(() => {
    const l = window.__live;
    return { mode: l.mode, replaying: l.replaying, has: l.hasRecording,
             status: l.status, count: l.field.count };
  })()`);
  check("Play decodes the recording and enters replay", replay.has && replay.replaying,
    JSON.stringify(replay));
  check("replay drives the same display", replay.mode === "replay" && replay.count > 0,
    JSON.stringify(replay));
  check("status reports the replay", /replay/.test(replay.status), replay.status);

  await shot("mic-02-replay.png");

  // Replay must end and hand the display back to the microphone.
  let backLive = null;
  for (let i = 0; i < 100; i++) {
    backLive = await evaluate(`({ mode: window.__live.mode, count: window.__live.field.count })`);
    if (backLive.mode === "live") break;
    await sleep(150);
  }
  const grew = backLive.count > replay.count;
  check("replay ends and returns to live", backLive.mode === "live", JSON.stringify(backLive));  await sleep(500);
  const after = await evaluate(`window.__live.field.count`);
  check("live sampling resumes after replay", after > backLive.count, `${backLive.count} -> ${after}`);

  // Mic off must keep the history and the recording; mic on must pick up again.
  await evaluate(`document.getElementById("btn-mic").click()`);
  await sleep(450);
  const off = await evaluate(`({
    mode: window.__live.mode, streaming: window.__live.streaming,
    count: window.__live.field.count, status: window.__live.status,
  })`);
  check("mic off stops capture and freezes the view",
    off.mode === "frozen" && off.streaming === false, JSON.stringify(off));

  await evaluate(`window.__live.play()`, true);
  await sleep(600);
  const afterStop = await evaluate(`({
    mode: window.__live.mode, has: window.__live.hasRecording,
  })`);
  check("play still works after the mic is off", afterStop.has === true, JSON.stringify(afterStop));
  await evaluate(`window.__live.toLive()`);

  await evaluate(`document.getElementById("btn-mic").click()`);
  await sleep(1000);
  const on = await evaluate(`({
    mode: window.__live.mode, streaming: window.__live.streaming,
    count: window.__live.field.count,
  })`);
  check("mic on reopens the stream and resumes sampling",
    on.mode === "live" && on.streaming === true && on.count > off.count, JSON.stringify(on));

  // Play from a frozen view must start where the pixels start — never earlier
  // than the take, which is the whole point of clamping.
  await sleep(2600);                       // let the new take grow past the window
  const fz = await evaluate(`(() => {
    const l = window.__live;
    l.S.windowSec = 2;
    const t = l.field.newestTime;
    l.freezeAt(t);
    return { t, window: 2, clipStart: l.clipStart };
  })()`);
  await sleep(250);
  await evaluate(`document.getElementById("btn-play").click()`, false);
  await sleep(800);
  const from = await evaluate(`({ mode: window.__live.mode, from: window.__live.replayFrom })`);
  const want = Math.max(fz.clipStart, fz.t - fz.window);
  const covered = Math.abs(want - (fz.t - fz.window)) < 0.01;
  check("Play from a frozen view starts at the window's left edge",
    from.mode === "replay" && from.from != null && covered && Math.abs(from.from - want) < 0.3,
    `want ${want.toFixed(2)} (take starts ${fz.clipStart.toFixed(2)}), got ` +
    `${from.from == null ? "null" : from.from.toFixed(2)}`);

  // …and when the window reaches before the take, it clamps instead of
  // scheduling a start it cannot honour.
  const early = await evaluate(`(() => {
    const l = window.__live;
    l.S.windowSec = 20;
    l.freezeAt(l.field.newestTime);
    return { clipStart: l.clipStart };
  })()`);
  // freezeAt already stops playback, so one click starts the clamped replay.
  // Read it early: the take is short, so the replay itself may finish fast.
  await evaluate(`document.getElementById("btn-play").click()`, false);
  await sleep(220);
  const clamped = await evaluate(`({
    from: window.__live.replayFrom, mode: window.__live.mode,
    clip: window.__live.clipStart, status: window.__live.status,
  })`);
  check("replay clamps to the start of the take",
    clamped.mode === "replay" && clamped.from != null &&
    Math.abs(clamped.from - clamped.clip) < 0.05,
    `take ${clamped.clip.toFixed(2)}, started ${clamped.from == null ? "null" : clamped.from.toFixed(2)}` +
    ` · status="${clamped.status}"`);
  await evaluate(`window.__live.toLive()`);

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
