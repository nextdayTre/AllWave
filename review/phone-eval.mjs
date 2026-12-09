// Evaluate a JS expression inside the phone's Chrome tab over CDP.
//
//   adb forward tcp:9222 localabstract:chrome_devtools_remote
//   node review/phone-eval.mjs "<expression>"
//
// Prints the JSON result, or the exception text. Targets the tab whose URL
// contains `--match` (default: localhost:4173).

import http from "node:http";

const expr = process.argv[2];
if (!expr) {
  console.error('usage: node review/phone-eval.mjs "<js expression>" [--match substr]');
  process.exit(2);
}
const mi = process.argv.indexOf("--match");
const match = mi > 0 ? process.argv[mi + 1] : "localhost:4173";

const list = await new Promise((res, rej) => {
  http.get({ host: "127.0.0.1", port: 9222, path: "/json" }, (r) => {
    let b = "";
    r.on("data", (d) => (b += d));
    r.on("end", () => {
      try { res(JSON.parse(b)); } catch (e) { rej(e); }
    });
  }).on("error", rej);
});

const target = list.find((t) => t.type === "page" && (t.url || "").includes(match));
if (!target) {
  console.error(`no page matching "${match}" over CDP`);
  console.log(list.map((t) => `${t.type}  ${t.url}`).join("\n"));
  process.exit(3);
}

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });

let id = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
  }
};
const send = (method, params = {}) => new Promise((res, rej) => {
  const mid = ++id;
  pending.set(mid, { res, rej });
  ws.send(JSON.stringify({ id: mid, method, params }));
});

await send("Runtime.enable");
const r = await send("Runtime.evaluate", {
  expression: expr, returnByValue: true, awaitPromise: true, userGesture: true,
});
if (r.exceptionDetails) {
  console.error("EXCEPTION:", r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  process.exit(4);
}
console.log(JSON.stringify(r.result.value, null, 2));
ws.close();
