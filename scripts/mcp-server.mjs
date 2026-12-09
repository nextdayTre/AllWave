#!/usr/bin/env node
// MCP stdio server — newline-delimited JSON-RPC 2.0 over stdin/stdout.
//
//   npm run mcp   (or: node scripts/mcp-server.mjs)
//
// Rules that matter:
//   • stdout carries protocol messages only; diagnostics go to stderr
//   • notifications (no id) never get a response
//   • every tool call returns an envelope as text content; failures are in-band (ok:false)
//   • a malformed line is a -32700 error, not a crash
//   • EOF on stdin exits cleanly

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import readline from "node:readline";
import { callTool, getManifest, toJson, TOOLSET, SCHEMA_VERSION } from "../src/agent/tools.mjs";
import { decodePng } from "../src/agent/png.mjs";
import { encodeMp3 } from "../src/agent/mp3.mjs";

const PROTOCOL_VERSION = "2025-06-18";

const ctx = {
  defaultBase: "",
  readFile(filePath) {
    const abs = path.resolve(filePath);
    if (!fs.existsSync(abs)) throw new Error(`file not found: ${filePath}`);
    return new Uint8Array(fs.readFileSync(abs));
  },
  loadFrames(files) {
    return files.map((file) => {
      const abs = path.resolve(file);
      if (!fs.existsSync(abs)) throw new Error(`file not found: ${file}`);
      const bytes = new Uint8Array(fs.readFileSync(abs));
      if (!(bytes[0] === 0x89 && bytes[1] === 0x50)) {
        throw new Error(`${file}: only PNG is supported (JPEG/WebP need the browser)`);
      }
      const { width, height, rgba } = decodePng(bytes);
      return { name: path.basename(file), width, height, rgba };
    });
  },
  encodeMp3,
  sha256: (bytes) => crypto.createHash("sha256").update(Buffer.from(bytes)).digest("hex"),
  writeFile(outPath, bytes) {
    const abs = path.resolve(outPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, bytes);
    return abs;
  },
};

const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

function toolList() {
  return getManifest().tools.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
}

function handle(msg) {
  const hasId = Object.prototype.hasOwnProperty.call(msg, "id");
  const id = hasId ? msg.id : null;
  const method = msg.method;

  if (typeof method !== "string") {
    if (hasId) fail(id, -32600, "Invalid Request: missing method");
    return;
  }

  try {
    switch (method) {
      case "initialize":
        reply(id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: TOOLSET.id, version: TOOLSET.version },
          instructions:
            "Spectral Studio tools run headlessly. Every call returns an envelope " +
            "{ok, schemaVersion, tool, data|error, deeplink, warnings}; failures are in-band, " +
            "not protocol errors. See docs/AGENT-INTERFACE.md.",
        });
        return;

      case "notifications/initialized":
        return; // notification: no response

      case "ping":
        reply(id, {});
        return;

      case "tools/list":
        reply(id, { tools: toolList() });
        return;

      case "tools/call": {
        const params = msg.params || {};
        if (typeof params.name !== "string") {
          fail(id, -32602, "Invalid params: name is required");
          return;
        }
        const envelope = callTool(params.name, params.arguments || {}, ctx);
        reply(id, {
          content: [{ type: "text", text: toJson(envelope).replace(/\n$/, "") }],
          isError: false,
        });
        return;
      }

      default:
        if (hasId) fail(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    if (hasId) fail(id, -32603, `Internal error: ${(err && err.message) || err}`);
    else console.error("[mcp] notification handler failed:", err);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  let msg;
  try {
    msg = JSON.parse(text);
  } catch (err) {
    fail(null, -32700, "Parse error");
    return;
  }
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
    fail(null, -32600, "Invalid Request");
    return;
  }
  if (Array.isArray(msg)) {
    // batch: not supported by this server; answer politely
    send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Batch requests are not supported" } });
    return;
  }
  handle(msg);
});

rl.on("close", () => process.exit(0));

process.on("uncaughtException", (err) => {
  console.error("[mcp] uncaught:", err);
  process.exit(1);
});

console.error(`[mcp] ${TOOLSET.id} ${TOOLSET.version} · schema ${SCHEMA_VERSION} · protocol ${PROTOCOL_VERSION}`);
