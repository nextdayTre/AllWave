# Agent interface — normative contract

**Toolset:** `stpg-studio` · **version:** `0.2.0` · **schemaVersion:** `1`

This document is the contract. If an implementation disagrees with it, the implementation is wrong.
Transports (CLI, browser bridge, MCP) are thin; the registry in `src/agent/tools.mjs` is the single
source of truth.

**Status.** CLI, deeplinks, the browser bridge **and the MCP stdio server** are shipped.

---

## 1. Envelope

Every tool returns exactly one of these. Key order is part of the contract.

```json
{ "ok": true,  "schemaVersion": 1, "tool": "<name>", "data": { }, "deeplink": null | "…", "warnings": [] }
{ "ok": false, "schemaVersion": 1, "tool": "<name>", "error": { "code": "E_…", "message": "…", "hint": "…" }, "deeplink": null, "warnings": [] }
```

- `warnings` is always an array of strings; it never replaces an error.
- `hint` is optional and only appears when it tells the caller how to fix the call.
- **Deterministic:** the same arguments produce byte-identical JSON. No timestamps, no randomness,
  no locale-dependent formatting, no map iteration order.
- **Never throws.** A tool that fails returns `ok:false`.

## 2. Error codes (closed set)

| code | meaning |
|---|---|
| `E_UNKNOWN_TOOL` | no tool with that name |
| `E_BAD_ARGS` | malformed arguments (wrong type, missing required field, unparsable input) |
| `E_EMPTY_INPUT` | a required collection was empty (e.g. `source:"files"` with no files) |
| `E_BAD_ENUM` | a value outside a documented enum |
| `E_TOO_LARGE` | a value above a documented limit |
| `E_UNSUPPORTED` | this transport cannot perform the operation (no file access, no encoder) |
| `E_INTERNAL` | a bug; the message is for a human, the call should be retried differently |

Adding a code is a breaking change (bump `schemaVersion`).

## 3. Tools

| name | purpose |
|---|---|
| `manifest` | catalogue, schema version, Triad schemas, Chime Preset #15 metadata, deeplink grammar |
| `build_timeline` | frames / tuning-fork / Triad vectors → planes, trim, level, validated timeline |
| `render_audio` | timeline → WAV (24-bit) or MP3 (with optional Slot-0 L2 preamble & `sampleRate`); reports size + sha256 |
| `encode_payload` | 64-byte L2 header (macro-block / Slot-0 acoustic payload) |
| `decode_payload` | decode + verify a 64-byte L2 header from `base64`, `hex`, or a WAV file's Slot-0 acoustic preamble (`wavPath`) |
| `build_deeplink` | canonical `#stpg=` link |
| `resolve_deeplink` | link → normalised state |
| `inspect_triad` | parse & validate `chime-triad/1`, `stpg-vec/1`, `.bitwave.json`, or bare hex; resolves parallel lanes, `Attract κ` vs `latticePull`, cavity $\sin^2\psi+\cos^2\psi=1$, dyadic octave-tiling ($R_W^{(2^k)}$), `pFamily` unitary I/Q matrix, Gabor budget & Chime Preset #15 handoff |

### `build_timeline`

```json
{ "source": "demo" | "files" | "tuning-fork" | "vector", "files": ["a.png"],
  "vector": { "schema": "chime-triad/1 | stpg-vec/1" }, "hex": "8ADEFEDA85210125",
  "frames": 12, "rows": 512, "cols": 12, "slotDur": 0.5, "breathing": true,
  "profile": "musical-log" | "mobile-air" | "radio-narrow" | "physical-archive",
  "freqAxis": "log" | "linear", "condMode": "raw" | "outline" | "stroke" | "event" | "hybrid",
  "quadrature": "off" | "pulse" | "iq", "preamble": false, "pilots": false,
  "speed": 1, "sampleRate": 48000 }
```

Limits: `frames` 1–256 · `rows` 64–2048 · `cols` 8–512 · `slotDur` 0.0625–8 · `speed` 0.125–8 · `sampleRate` 8000–96000.
`source:"files"` reads PNG only in the Node transports; JPEG/WebP require the browser bridge.
When `source:"vector"` is given a `chime-triad/1` or `stpg-vec/1` payload, unspecified fields (`profile`, `freqAxis`, `slotDur`, `rows`, `channel.{fMin,fMax}`) are inherited from the packet, `automation.pFamily[i].iqMatrix` rotates `(cos, sin)` unitarily, and `data.triad` summarizes the parsed Triad metadata.

Result keys: `rows, cols, slotDur, frames, durationS, profile, freqAxis, condMode, quadrature, preamble, pilots, speed, fillRatio, level{rmsDb,peakEstimate,neffMean}, trim[]` (plus `sampleRate` when explicitly set, and `triad` when `source:"vector"`).

```json
{ "ok": true, "schemaVersion": 1, "tool": "build_timeline",
  "data": { "rows": 512, "cols": 12, "slotDur": 0.5, "frames": 12, "durationS": 6,
            "level": { "rmsDb": 19.37, "peakEstimate": 55.806, "neffMean": 349.1 },
            "trim": [1.6609, 0.7678, "…"] },
  "deeplink": "#stpg=eyJ2IjoxLCJzb3VyY2UiOiJkZW1vIiwiZnJhbWVzIjoxMiwicm93cyI6NTEyLCJjb2xzIjoxMiwic2xvdER1ciI6MC41LCJicmVhdGhpbmciOnRydWV9",
  "warnings": [] }
```

> A `warnings` entry appears when the source produces a different frame count than requested (the
> procedural demo has a 12-frame minimum).

### `render_audio`

Same args as `build_timeline` plus `format:"wav"|"mp3"`, `bitrate` (64–320), `outPath`.
Pass `profile:"physical-archive", sampleRate:28000, condMode:"outline", preamble:true` to render WAVs matching **The Ramanujan Chime Preset `#15`**'s native L2 + STFT pipeline.
Gain is the analytic calibration `0.89 / (crestMax · rms)` — no forward render is used to pick it, so
the result is reproducible from the arguments alone.

Result keys: `format, bytes, sha256, durationS, sampleRate, path`.
`path` is the absolute written path, or `null`.

### `encode_payload` / `decode_payload`

`encode_payload` args: `rows, cols, slotDurS, numSlots, gain, knee, brightness, density, seed,
breathing, linearAxis, outline, quadrature, pilots, trim[]`. Result: `length (64), bits (512), base64, hex, crc`.

`decode_payload` args: `base64`, `hex`, **or** `wavPath` (with optional `profile:"auto"|...`, `freqAxis`, `rows`, `durationS`, `fMinHz`, `fMaxHz` to acoustically decode the Slot-0 L2 preamble from a rendered WAV file in Node CLI/MCP). Result: `valid, reason, fields` (plus `acoustic{profile, freqAxis, fMinHz, fMaxHz, durationS, sampleRate, pilotsDetected, pilotRatio}` when decoded from `wavPath`).
A CRC failure or missing acoustic preamble is a **successful call** with `valid:false` — corruption is data, not a tool error.

### `build_deeplink` / `resolve_deeplink`

`build_deeplink` args: state fields plus optional `base`; result `deeplink, state`.
`resolve_deeplink` args: `url`; result `state`. A malformed or absent link is `E_BAD_ARGS`.

### `inspect_triad`

`inspect_triad` args: `vector` (`chime-triad/1` JSON, `stpg-vec/1` JSON, `.bitwave.json`, or bare hex string) or `hex`, plus optional `octaveK` (`0..5`), `widthBits` (`8..256`), `profile`, `chimeBase`.
Result keys: `format, kind, label, domain, widthBits, nibbles, framesCount, lanes[], collapse, cavity, dyadic, pFamily, gabor, chimeDestination`, plus a canonical `#stpg=` `deeplink` in the envelope.

## 4. Deeplink grammar

```
#stpg=<base64url(JSON)>
```

The JSON object, in this exact key order: `{"v":1,"source","frames","rows","cols","slotDur","breathing"}`.
`base64url` = RFC 4648 §5 without padding.

- Absent/invalid fields fall back to defaults **and** add a warning.
- Out-of-range values are clamped to the documented limits, with a warning.
- `source:"files"` is not link-representable; resolving such a link warns and falls back to demo.
- Unknown `v` is rejected (`resolve_deeplink` → `E_BAD_ARGS`).
- The link is canonical: equal states produce equal strings. `base` is stripped of any existing
  fragment before the new one is appended.

**The studio quantises.** Its controls can only represent `cols` 8–48 and `slotDur` ∈
{0.125, 0.25, 0.5, 1, 2, 4}, so a link carrying other values is snapped on load. Links the studio
itself emits are always exact, so *its* links round-trip pixel-identically. The CLI accepts the full
documented ranges.

## 5. CLI

```
node scripts/agent-cli.mjs <command> [flags] [--json]
```

| command | maps to |
|---|---|
| `manifest` | `manifest` |
| `build-timeline` | `build_timeline` |
| `render-audio` | `render_audio` |
| `encode-payload` | `encode_payload` |
| `decode-payload` | `decode_payload` |
| `deeplink` | `build_deeplink` |
| `resolve` | `resolve_deeplink` |
| `inspect-triad` | `inspect_triad` |
| `artifacts [--check]` | regenerate / verify `agent/` |
| `selftest` | registry end-to-end |

Flags mirror the argument names in kebab-case (`--slot-dur` is accepted as `--slot`/`--slotDur`,
`--sample-rate` as `--sr`, `--wav-path` as `--wav`, `--octave-k`, `--width-bits`, `--chime-base`).
Arrays are comma-separated (`--files a.png,b.png`, `--trim 1,0.5`). Support both `--flag value` and `--flag=value`.

**`--json` prints only the envelope to stdout.** Human mode prints a summary. Diagnostics go to
stderr.

| exit | meaning |
|---|---|
| 0 | envelope `ok:true` |
| 2 | usage error (unknown command, bad flags) |
| 3 | envelope `ok:false` (a tool error) |
| 4 | internal error before/around the registry |

## 6. Static artifacts

`agent/manifest.json` and `agent/examples/<tool>.json` are **generated**, checked in, and verified:

```sh
node scripts/gen-agent-artifacts.mjs           # write
node scripts/gen-agent-artifacts.mjs --check   # exit 1 if stale
```

Generation is idempotent; the files contain no dates. Edit the registry, then regenerate.

## 7. Browser bridge — shipped

`window.__stpg` is installed once the page boots. Types: all setters return `{ok, state}` or
`{ok:false, error:{code,message}, state}` and never throw.

| member | behaviour |
|---|---|
| `getState()` | the canonical state object (same one in `#stpg-state`) |
| `setState(patch)` | `{source?, vector?, hex?, profile?, freqAxis?, condMode?, breathing?, quadrature?, preamble?, pilots?, speed?, rows?, cols?, slotDur?, frames?}`; clamps to what the UI can represent; returns immediately, the rebuild publishes when done |
| `setClock(seconds)` / `step(delta)` | seek absolute / relative |
| `play()` / `pause()` / `toggle()` / `reset()` | transport; `reset` stops and returns to 0 |
| `getDeeplink()` | the `#stpg=…` fragment for the current state (`null` for file projects) |
| `setDeeplink(url)` | parse and apply; `{ok:false}` when it cannot be resolved |
| `call(tool, args)` | run any registry tool in-page; returns the envelope |
| `getManifest()` / `tools()` | catalogue |
| `subscribe(fn)` | calls `fn(state)` immediately, then on genuine changes; returns an idempotent unsubscribe |
| `publish()` | force a publish; emits nothing when the state is unchanged |

**DOM contract**

- `body[data-agent-ready="true"]` — set by the first publish, i.e. after the first completed rebuild.
- `#stpg-state` — always mounted, `data-schema-version="1"`, content is
  `JSON.stringify(getState())` exactly.
- `[data-agent-input="rows|cols|slot"]` on the controls, `[data-agent-clock]` on the seek bar.
- `stpg:ready` and `stpg:change` window events, `detail` = state. **Exactly one** of each fires on
  mount; no-op writes emit nothing.

**State shape**

```json
{ "schemaVersion": 1, "ready": true, "source": "demo", "frames": 12,
  "rows": 512, "cols": 12, "slotDur": 0.5, "durationS": 6,
  "playing": false, "gain": 0.0164, "calibrated": true,
  "level": { "rmsDb": 19.37, "neff": 349.1 },
  "payload": { "bytes": 64, "readBackOk": true },
  "deeplink": "#stpg=…" }
```

The playhead is **not** in the state — it changes continuously. Use `setClock`/`step` and the
engine's position via the UI. This is what keeps published state stable during playback.

## 8. MCP stdio server — shipped

```sh
npm run mcp        # or: node scripts/mcp-server.mjs
```

Newline-delimited JSON-RPC 2.0 on stdin/stdout, zero dependencies. **stdout carries protocol
messages only**; the startup banner and any diagnostics go to stderr.

| method | response |
|---|---|
| `initialize` | `{protocolVersion:"2025-06-18", capabilities:{tools:{listChanged:false}}, serverInfo:{name:"stpg-studio", version}, instructions}` |
| `notifications/initialized` | none (notification) |
| `ping` | `{}` |
| `tools/list` | `{tools:[{name,title,description,inputSchema}]}` — the same 8 tools as the CLI |
| `tools/call` | `{content:[{type:"text", text:"<envelope JSON>"}], isError:false}` |

**`tools/call` is never `isError:true`.** Tool failures are in-band in the envelope
(`ok:false, error.code`), exactly as over the CLI. A client that only inspects `isError` will miss
failures — read the envelope.

**Protocol errors** (JSON-RPC level, not tool level):

| code | when |
|---|---|
| `-32700` | unparsable line (id `null`); the server stays alive |
| `-32600` | not an object, or missing `method` |
| `-32601` | unknown method |
| `-32602` | `tools/call` without a `name` |
| `-32603` | unexpected internal error |

Batch requests are not supported (`-32600`). EOF on stdin exits 0.

**Client config** (absolute paths — the server resolves files relative to the client's cwd, so pass
absolute image paths in `files[]`):

```json
{
  "mcpServers": {
    "stpg-studio": {
      "command": "node",
      "args": ["C:\\path\\to\\allwave\\scripts\\mcp-server.mjs"]
    }
  }
}
```

`render_audio` returns metadata only (bytes, sha256, duration) unless `outPath` is supplied, in which
case it writes the file and returns the absolute path.

## 9. Not yet shipped

Nothing in the agent layer is outstanding. Known limits are documented above: PNG-only headless input,
no batch JSON-RPC, and the studio's control quantisation of deeplinks.

## 10. Acceptance checks

```sh
node scripts/gen-agent-artifacts.mjs --check
node test_agent.mjs
node scripts/agent-cli.mjs selftest
node review/verify_mcp.mjs
node test_engine.mjs
node test_payload.mjs
```

All six must exit 0. `test_agent.mjs` exercises every error code, envelope key order, determinism,
deeplink round-trip, payload corruption, PNG decode and artifact freshness. `verify_mcp.mjs` drives
the real server over stdio: handshake, `tools/list`, `tools/call`, in-band failures, protocol errors,
stdout purity and clean EOF.

The browser checks need the static server running:

```sh
node review/serve.mjs 4173
node review/verify_bridge.mjs http://127.0.0.1:4173
node review/verify_cli_parity.mjs http://127.0.0.1:4173
```

## 11. Change control

- Additive tool fields: no bump.
- New tool: minor version, no schema bump.
- New/removed error code, changed envelope keys, changed deeplink grammar: major — bump
  `schemaVersion` and migrate the examples.
