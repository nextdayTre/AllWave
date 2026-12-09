// Node-only MP3 encoder: loads the vendored lamejs bundle inside a vm sandbox.
// The bundle expects a browser-ish global; a bare `require` yields nothing useful.
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

let cached = null;

export function loadLame() {
  if (cached) return cached;
  const url = new URL("../../js/vendor/lame.min.js", import.meta.url);
  const src = fs.readFileSync(fileURLToPath(url), "utf8");
  const sandbox = { window: {}, self: {}, console };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  cached = sandbox.lamejs || sandbox.window.lamejs || sandbox.self.lamejs;
  if (!cached || typeof cached.Mp3Encoder !== "function") {
    throw new Error("lamejs did not expose Mp3Encoder");
  }
  return cached;
}

/** Mono float [-1,1] -> MP3 bytes. */
export function encodeMp3(samples, sampleRate = 48000, bitrate = 128) {
  const lame = loadLame();
  const encoder = new lame.Mp3Encoder(1, sampleRate, bitrate);
  const n = samples.length;
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    pcm[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  const parts = [];
  const block = 1152;
  for (let i = 0; i < n; i += block) {
    const buf = encoder.encodeBuffer(pcm.subarray(i, Math.min(n, i + block)));
    if (buf.length) parts.push(Buffer.from(buf));
  }
  const tail = encoder.flush();
  if (tail.length) parts.push(Buffer.from(tail));
  return new Uint8Array(Buffer.concat(parts));
}
