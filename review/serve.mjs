// Minimal static server for the repo. Used by the studio checks and for manual review.
//   node review/serve.mjs [port]
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.argv[2]) || 4173;
// Loopback by default. Pass a host (or HOST=0.0.0.0) to reach the studio from
// another device — note that a plain http LAN origin cannot use the microphone.
const HOST = process.env.HOST || process.argv[3] || "127.0.0.1";
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".json": "application/json", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".wav": "audio/wav", ".mp3": "audio/mpeg",
};

const server = http.createServer((req, res) => {
  let p = decodeURIComponent((req.url || "/").split("?")[0]);
  if (p.endsWith("/")) p += "index.html";
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found: " + p);
    return;
  }
  res.writeHead(200, {
    "content-type": MIME[path.extname(f).toLowerCase()] || "application/octet-stream",
    "cache-control": "no-store",
  });
  fs.createReadStream(f).pipe(res);
});

server.listen(PORT, HOST, () => {
  const shown = HOST === "0.0.0.0" ? "127.0.0.1" : HOST;
  console.log(`serving ${ROOT} on ${HOST}:${PORT}`);
  console.log(`studio:  http://${shown}:${PORT}/studio/`);
  console.log(`live:    http://${shown}:${PORT}/studio/live.html`);
  console.log(`spike:   http://${shown}:${PORT}/spike/`);
  console.log(`engine:  http://${shown}:${PORT}/src/engine/lab/`);
});
