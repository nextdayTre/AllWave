// MCP stdio verification: handshake, tools/list, tools/call, error handling, EOF.
//   node review/verify_mcp.mjs
import { spawn, execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = (name, pass, detail = "") => results.push({ name, pass: !!pass, detail });

const child = spawn(process.execPath, [path.join(ROOT, "scripts/mcp-server.mjs")], {
  stdio: ["pipe", "pipe", "pipe"],
});

let buf = "";
let stdoutLines = [];
let stderrText = "";
const pending = new Map();
let nextId = 0;
let unmatched = [];
let purityViolations = 0;

child.stderr.on("data", (d) => { stderrText += d.toString(); });
child.stdout.on("data", (d) => {
  buf += d.toString();
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    stdoutLines.push(line);
    let msg;
    try { msg = JSON.parse(line); } catch (_) { purityViolations++; continue; }
    if (msg.id !== undefined && msg.id !== null && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      p.resolve(msg);
    } else {
      unmatched.push(msg);
    }
  }
});

function send(obj) { child.stdin.write(JSON.stringify(obj) + "\n"); }
function request(method, params, timeoutMs = 15000) {
  const id = ++nextId;
  const promise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout waiting for ${method}`)); }, timeoutMs);
    pending.set(id, { resolve: (m) => { clearTimeout(timer); resolve(m); } });
  });
  send({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
  return promise;
}

const run = async () => {
  // 1. initialize
  const init = await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "verify_mcp", version: "1.0.0" },
  });
  check("initialize returns a result", !!init.result, JSON.stringify(init.error || "").slice(0, 80));
  check("protocol version", init.result && init.result.protocolVersion === "2025-06-18", init.result && init.result.protocolVersion);
  check("advertises tools capability", !!(init.result && init.result.capabilities && init.result.capabilities.tools));
  check("serverInfo name/version", init.result && init.result.serverInfo.name === "stpg-studio" && init.result.serverInfo.version === "0.2.0",
    init.result && `${init.result.serverInfo.name} ${init.result.serverInfo.version}`);

  // 2. notification gets no response
  {
    const before = stdoutLines.length;
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    await sleep(250);
    check("initialized notification produces no response", stdoutLines.length === before, `${before} -> ${stdoutLines.length}`);
  }

  // 3. ping
  const ping = await request("ping");
  check("ping returns an empty result", ping.result && Object.keys(ping.result).length === 0, JSON.stringify(ping.result));

  // 4. tools/list
  const list = await request("tools/list");
  const tools = (list.result && list.result.tools) || [];
  check("tools/list returns 8 tools", tools.length === 8, String(tools.length));
  check("every tool has name/description/inputSchema", tools.every((t) => t.name && t.description && t.inputSchema && t.inputSchema.type === "object"));
  check("tools/list matches the manifest", JSON.stringify(tools.map((t) => t.name)) === JSON.stringify(
    JSON.parse(execFileSync(process.execPath, [path.join(ROOT, "scripts/agent-cli.mjs"), "manifest", "--json"], { encoding: "utf8" })).data.tools.map((t) => t.name)));

  // 5. tools/call manifest
  {
    const res = await request("tools/call", { name: "manifest", arguments: {} });
    const content = res.result && res.result.content && res.result.content[0];
    let env = null;
    try { env = JSON.parse(content.text); } catch (_) {}
    check("tools/call returns text content", !!content && content.type === "text");
    check("tools/call content is an envelope", env && env.ok === true && env.tool === "manifest");
    check("tools/call is not a protocol error", res.result && res.result.isError === false);
  }

  // 6. build_timeline matches the CLI
  {
    const res = await request("tools/call", { name: "build_timeline", arguments: { source: "demo" } });
    const env = JSON.parse(res.result.content[0].text);
    const cli = JSON.parse(execFileSync(process.execPath, [path.join(ROOT, "scripts/agent-cli.mjs"), "build-timeline", "--source", "demo", "--json"], { encoding: "utf8" }));
    check("build_timeline over MCP matches the CLI", JSON.stringify(env) === JSON.stringify(cli), `${env.data.frames}/${env.data.level.rmsDb} vs ${cli.data.frames}/${cli.data.level.rmsDb}`);
  }

  // 7. determinism over the wire + inspect_triad
  {
    const a = await request("tools/call", { name: "build_timeline", arguments: { source: "demo", rows: 128, cols: 8 } });
    const b = await request("tools/call", { name: "build_timeline", arguments: { source: "demo", rows: 128, cols: 8 } });
    check("repeated calls are byte-identical", a.result.content[0].text === b.result.content[0].text);

    const tri = await request("tools/call", { name: "inspect_triad", arguments: { hex: "8ADEFEDA85210125", octaveK: 2, widthBits: 256 } });
    const triEnv = JSON.parse(tri.result.content[0].text);
    check("inspect_triad works over MCP", triEnv.ok === true && triEnv.data.chimeDestination.preset === 15 && triEnv.data.dyadic.atomHex === "8ADEFEDA85210125");
  }

  // 8. unknown tool is an in-band failure, not a protocol error
  {
    const res = await request("tools/call", { name: "does_not_exist", arguments: {} });
    const env = JSON.parse(res.result.content[0].text);
    check("unknown tool is in-band", env.ok === false && env.error.code === "E_UNKNOWN_TOOL", env.error && env.error.code);
    check("unknown tool is not isError", res.result.isError === false);
  }

  // 9. tool-level errors stay in-band
  {
    const res = await request("tools/call", { name: "render_audio", arguments: { source: "demo", format: "ogg" } });
    const env = JSON.parse(res.result.content[0].text);
    check("bad enum is in-band E_BAD_ENUM", env.ok === false && env.error.code === "E_BAD_ENUM", env.error && env.error.code);
  }

  // 10. unknown method
  {
    const res = await request("bogus/method");
    check("unknown method is -32601", res.error && res.error.code === -32601, JSON.stringify(res.error));
  }

  // 11. malformed line
  {
    const before = stdoutLines.length;
    child.stdin.write("this is not json\n");
    await sleep(300);
    const added = stdoutLines.slice(before);
    let parsed = null;
    try { parsed = JSON.parse(added[added.length - 1]); } catch (_) {}
    check("malformed line is -32700", parsed && parsed.error && parsed.error.code === -32700, added.join(" ").slice(0, 60));
    const pong = await request("ping");
    check("server survives a parse error", pong.result && Object.keys(pong.result).length === 0);
  }

  // 12. unknown notification gets no response
  {
    const before = stdoutLines.length;
    send({ jsonrpc: "2.0", method: "some/notification" });
    await sleep(250);
    check("unknown notification produces no response", stdoutLines.length === before, `${before} -> ${stdoutLines.length}`);
  }

  // 13. stdout purity + clean EOF
  check("stdout is pure JSON", purityViolations === 0, `${purityViolations} violations`);
  check("no startup banner on stdout", !stdoutLines.some((l) => l.startsWith("[mcp]")));
  check("stderr carries the banner", stderrText.includes("[mcp] stpg-studio"));

  const exitCode = await new Promise((resolve) => {
    child.on("exit", resolve);
    child.stdin.end();
    setTimeout(() => resolve("timeout"), 5000);
  });
  check("clean EOF exit", exitCode === 0, String(exitCode));
};

run().then(() => {
  for (const r of results) console.log(`[${r.pass ? "PASS" : "FAIL"}] ${r.name}${r.detail ? " (" + r.detail + ")" : ""}`);
  const failures = results.filter((r) => !r.pass).length;
  console.log(failures ? `\n${failures} MCP check(s) FAILED` : "\nALL MCP CHECKS PASSED");
  try { child.kill(); } catch (_) {}
  process.exit(failures ? 1 : 0);
}).catch((err) => {
  console.error("verification crashed:", err);
  try { child.kill(); } catch (_) {}
  process.exit(1);
});
